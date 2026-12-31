import type {Workspace} from "../tools/workspace.js";
import type {Approve} from "../core/types.js";
import {safeTerminal} from "../core/limits.js";
import {schemas} from "../tools/registry.js";
import {loadProjectPolicy} from "../policy/index.js";
import {PolicyStore,auditFingerprint} from "../policy/store.js";
import {POLICY_LIMITS,policyAction,restriction,toolName,validateRule,validateProfile,scopedField,checkedPath,ruleKey,uuidPattern,
  type Rule,type Profile} from "../policy/schema.js";

export type PolicyUI={interactive:boolean;info(message:string):void;approve:Approve};
export const POLICY_HELP=`vell policy status|show|init|set|unset|default|enable|disable|remove|test|audit|audit-on|audit-off|audit-clear|recover
  vell policy status
  vell policy show
  vell policy init
  vell policy set <tool> <review|deny> [path-prefix]
  vell policy unset <tool> [path-prefix]
  vell policy default baseline|review|deny
  vell policy enable|disable|remove
  vell policy test <tool> [path]
  vell policy audit [limit]
  vell policy audit-on|audit-off|audit-clear
  vell policy recover <profile|audit> <stale-lease-token>
A policy may require additional review or deny a native tool; it never grants access.
Changes, enable/disable, removal, audit clearing, and lease recovery require interactive approval.
The optional path prefix is supported only for native tools with a verified path argument.
The audit is optional and stores bounded decision metadata, not prompts, paths, arguments or output.
--no-save prevents policy edits (existing restrictions still apply).`;
const mutating=new Set(["init","set","unset","default","enable","disable","remove","audit-on","audit-off","audit-clear","recover"]);
const fail=():never=>{throw Error(POLICY_HELP);};
function knownTool(name:unknown):string{
  const valid=toolName(name);
  if(valid!=="discover_tools"&&!schemas.some(s=>s.name===valid))throw Error("Unknown native tool; use a tool name from Vell's registered native tools");
  return valid;
}
function limit(s:string|undefined):number{
  if(s===undefined)return 30;
  if(!/^\d{1,3}$/u.test(s)||Number(s)<1||Number(s)>100)throw Error("Audit list limit must be 1–100");
  return Number(s);
}
export function validatePolicyArguments(values:string[]):void{
  const [action="status",...args]=values;
  switch(action){
    case "help":case "status":case "show":case "init":case "enable":case "disable":case "remove":case "audit-on":case "audit-off":case "audit-clear":
      if(args.length)fail();break;
    case "set":
      if(args.length<2||args.length>3)fail();
      validateRule({tool:knownTool(args[0]),action:restriction(args[1]),...(args[2]!==undefined?{pathPrefix:args[2]}:{})});break;
    case "unset":
      if(args.length<1||args.length>2)fail();
      validateRule({tool:knownTool(args[0]),action:"review",...(args[1]!==undefined?{pathPrefix:args[1]}:{})});break;
    case "default":if(args.length!==1)fail();policyAction(args[0]);break;
    case "test":{
      if(args.length<1||args.length>2)fail();
      const name=knownTool(args[0]),field=scopedField(name);
      if(args[1]!==undefined){if(!field)throw Error("This tool does not accept a policy path test");checkedPath(args[1],field.directory);}
      break;
    }
    case "audit":if(args.length>1)fail();limit(args[0]);break;
    case "recover":
      if(args.length!==2||!["profile","audit"].includes(args[0]!)||!uuidPattern.test(args[1]!))fail();break;
    default:fail();
  }
}
function describe(profile:Profile|null):string{
  if(!profile)return "No project policy profile. Existing mode and approval rules apply.";
  return "Project policy · "+(profile.enabled?"enabled":"disabled")+" · revision "+profile.revision+
    "\nDefault: "+profile.defaultAction+" · audit "+(profile.audit?"enabled":"disabled")+"\n"+
    (profile.rules.length?profile.rules.map(r=>"  "+r.action.padEnd(6)+" "+r.tool+(r.pathPrefix?" · "+r.pathPrefix:"")).join("\n"):"No additional rules")+
    "\nBaseline leaves mode and approval checks unchanged.";
}
function review(old:Profile|null,next:Profile|null):string{
  // Show exact approved policy fields, including scoped rule names and paths.
  // Workspace binding is not changeable and is omitted from visual comparison.
  const render=(p:Profile|null)=>p?{
    revision:p.revision,enabled:p.enabled,defaultAction:p.defaultAction,audit:p.audit,rules:p.rules
  }:null;
  return "Before:\n"+JSON.stringify(render(old),null,2)+"\n\nAfter:\n"+JSON.stringify(render(next),null,2)+
    "\n\nThis changes only additional restrictions and optional local audit metadata. It cannot grant a tool unavailable in the current mode.";
}
export async function runPolicyCommand(values:string[],ui:PolicyUI,workspace:Workspace,save:boolean):Promise<number>{
  validatePolicyArguments(values);
  const [action="status",...args]=values,print=(s:string)=>ui.info(safeTerminal(s));
  if(action==="help"){print(POLICY_HELP);return 0;}
  if(mutating.has(action)){
    if(!save)throw Error("Policy changes disabled by --no-save; existing policy remains enforced");
    if(!ui.interactive)throw Error("Policy changes require an interactive approval terminal");
  }
  if(action==="test"){
    const p=await loadProjectPolicy(workspace),tool=args[0]!,field=scopedField(tool);
    const proposed=field&&args[1]!==undefined?{[field.key]:args[1]}:{};
    const decision=p.decide(tool,proposed);
    print("Policy "+decision.action+" · "+decision.reason+" · revision "+decision.profileRevision+
      "\nLocal simulation only; mode and all baseline approvals still apply. No tool executed.");
    return 0;
  }
  const store=await PolicyStore.open(workspace,undefined,action==="init");
  if(!store){if(action==="status"||action==="show"||action==="audit"){print(describe(null));return 0;}throw Error("No project policy state. Run vell policy init.");}
  if(action==="recover"){
    const kind=args[0] as "profile"|"audit",token=args[1]!,lease=await store.lockStatus(kind);
    if(!lease||lease.token!==token)throw Error("Policy lease changed; inspect status first");
    const ok=await ui.approve({title:"Recover stopped policy writer",detail:"State: "+kind+"\nPID: "+lease.pid+"\nLease started: "+lease.at+
      "\nOnly a confirmed stopped writer's lease will be removed. No interrupted transaction is replayed.",risk:"write"});
    if(!ok)return 1;
    await store.recover(kind,token);print("Stopped policy writer lease recovered; inspect current state.");return 0;
  }
  if(action==="audit"){
    const log=await store.audit(),rows=log.records.slice(-limit(args[0])).reverse();
    print("Policy evidence log · "+log.records.length+" retained · "+log.dropped+" rotated out"+
      (rows.length?"\n"+rows.map(r=>r.at+" · "+r.tool+" · "+r.action+" ("+r.reason+") · revision "+r.revision+" · "+r.outcome).join("\n"):"\nNo retained decision events."));
    return 0;
  }
  if(action==="audit-clear"){
    const log=await store.audit(),fingerprint=auditFingerprint(log);
    if(!await ui.approve({title:"Clear local policy evidence log",detail:"Remove "+log.records.length+
      " retained metadata events and their rotation count. Profile restrictions will not change.",risk:"write"}))return 1;
    await store.clearAudit(fingerprint);print("Local policy evidence log cleared.");return 0;
  }
  const old=await store.profile();
  if(action==="show"){print(describe(old));return 0;}
  if(action==="status"){
    const lines=[describe(old),"Local state: "+store.directory];
    for(const kind of ["profile","audit"] as const){
      try{const lease=await store.lockStatus(kind);if(lease)lines.push(kind+" writer PID "+lease.pid+" · recovery token "+lease.token);}catch{
        lines.push(kind+" writer lease is malformed; inspect private state only with all writers stopped");
      }
    }
    print(lines.join("\n"));return 0;
  }
  let next:Profile|null;
  if(action==="init"){
    if(old)throw Error("Profile already exists; inspect with vell policy show");
    next=store.proposeInitial();
  }else{
    if(!old)throw Error("No project policy profile. Run vell policy init.");
    if(action==="remove")next=null;
    else{
      if(old.revision===Number.MAX_SAFE_INTEGER)throw Error("Policy revision exhausted");
      next={...old,revision:old.revision+1,updated:new Date(Math.max(Date.now(),Date.parse(old.updated))).toISOString(),rules:[...old.rules]};
      switch(action){
        case "enable":next.enabled=true;break;
        case "disable":next.enabled=false;break;
        case "audit-on":next.audit=true;break;
        case "audit-off":next.audit=false;break;
        case "default":next.defaultAction=policyAction(args[0]);break;
        case "set":{
          const rule:Rule=validateRule({tool:args[0],action:args[1],...(args[2]!==undefined?{pathPrefix:args[2]}:{})});
          next.rules=next.rules.filter(r=>ruleKey(r)!==ruleKey(rule)).concat(rule);
          break;
        }
        case "unset":{
          const key=ruleKey({tool:args[0]!,...(args[1]!==undefined?{pathPrefix:args[1]}:{})});
          const count=next.rules.length;next.rules=next.rules.filter(r=>ruleKey(r)!==key);
          if(count===next.rules.length)throw Error("Policy rule not found");
          break;
        }
        default:fail();
      }
      next=validateProfile(next,store.binding);
    }
  }
  if(!await ui.approve({title:"Change project policy · "+action,detail:review(old,next),risk:"write"}))return 1;
  const saved=await store.replace(next,old);
  print(describe(saved));return 0;
}
