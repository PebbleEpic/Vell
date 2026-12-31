import type {Workspace} from "../tools/workspace.js";
import {byteLength,LIMITS} from "../core/limits.js";
import {policyBase} from "./files.js";
import {PolicyStore} from "./store.js";
import {type PolicyDecision,type Profile,type Outcome,type Rule,type Reason,type PolicyAction,
  safeTool,scopedField,checkedPath} from "./schema.js";
export type {PolicyDecision,Profile,Rule,Restriction,Outcome} from "./schema.js";
export type PolicyState="absent"|"active"|"disabled"|"blocked";
const ACTION_ORDER:Record<PolicyAction,number>={baseline:0,review:1,deny:2};
// Keep audit evidence limited to established native tool identifiers. Unknown
// caller-controlled labels are replaced rather than persisting a possible secret.
const NATIVE=new Set(["discover_tools","update_plan","get_plan","delegate","delegate_parallel","apply_patch","apply_changes","project_brief","mcp_list","mcp_call",
  "lsp_query","search_repository","inspect_project","list_files","read_file","search_text","edit_file","write_file",
  "make_directory","run_command","repository_dependencies","git_status","git_branches","git_history","git_show",
  "git_blame","git_diff","git_stage","git_unstage","git_branch_create","git_branch_switch","git_commit","git_remotes",
  "web_search","web_fetch"]);
const fold=(s:string)=>s.normalize("NFKC").toLowerCase();
const contains=(parent:string,child:string)=>parent==="."||fold(parent)===fold(child)||fold(child).startsWith(fold(parent)+"/");
function target(tool:string,rawArgs:unknown):string{
  const field=scopedField(tool);
  if(!field)throw Error("No verified policy path field");
  let args:unknown=rawArgs;
  if(typeof args==="string"){
    if(byteLength(args)>LIMITS.promptBytes)throw Error("Tool args exceed limit");
    args=JSON.parse(args);
  }
  if(!args||typeof args!=="object"||Array.isArray(args))throw Error("Invalid scoped tool arguments");
  const value=(args as Record<string,unknown>)[field.key];
  if(value===undefined&&field.optional)return ".";
  return checkedPath(value,field.directory);
}
function overlaps(rule:Rule,tool:string,rawArgs:unknown):boolean{
  if(!rule.pathPrefix)return true;
  const field=scopedField(tool)!;
  const proposed=target(tool,rawArgs);
  // Directory scans of ancestors could include the restricted subtree; deny or
  // review the whole operation rather than pretending the tool filters results.
  return contains(rule.pathPrefix,proposed)||(field.directory&&contains(proposed,rule.pathPrefix));
}
export class ProjectPolicy{
  constructor(readonly state:PolicyState,private readonly profileData:Profile|null,private readonly store?:PolicyStore){}
  get revision():number{return this.profileData?.revision??0;}
  get auditEnabled():boolean{return this.state==="active"&&this.profileData?.audit===true;}
  decide(tool:string,rawArgs?:unknown):PolicyDecision{
    const make=(action:PolicyAction,reason:Reason):PolicyDecision=>({action,reason,profileRevision:this.revision});
    if(this.state==="blocked")return make("deny","invalid-profile");
    if(!safeTool(tool))return make("deny","invalid-tool");
    if(this.state==="absent")return make("baseline","no-profile");
    if(this.state==="disabled")return make("baseline","disabled");
    const profile=this.profileData!;
    let action=profile.defaultAction,reason:Reason=action==="deny"?"default-deny":action==="review"?"default-review":"baseline";
    for(const rule of profile.rules){
      if(rule.tool!==tool)continue;
      let match:boolean;
      try{match=overlaps(rule,tool,rawArgs);}catch{return make("deny","invalid-path");}
      if(!match)continue;
      const order=ACTION_ORDER[rule.action]-ACTION_ORDER[action];
      if(order>0||(order===0&&reason.startsWith("default-"))){
        action=rule.action;reason=action==="deny"?"rule-deny":"rule-review";
      }
    }
    return make(action,reason);
  }
  /** Metadata-only audit. Callers can distinguish an unrecorded event (false).
   * No arbitrary reason strings, prompts, paths, arguments or output are saved.
   * Outcome is the caller's actual observed result, not predicted success. */
  async recordDecision(tool:string,decision:PolicyDecision,outcome:Outcome="unknown"):Promise<boolean>{
    if(!this.auditEnabled)return true;
    if(!this.store||decision.profileRevision!==this.revision)return false;
    try{return await this.store.appendAudit(NATIVE.has(tool)?tool:"unknown_tool",decision,outcome);}
    catch{return false;}
  }
}
/** Local asynchronous file read; no state directory is created for absent
 * policy. An invalid, unsafe or inaccessible profile fails closed. Re-load
 * before each invocation; a prior decision is not a standing authorization. */
export async function loadProjectPolicy(workspace:Workspace,base=policyBase()):Promise<ProjectPolicy>{
  try{
    const store=await PolicyStore.open(workspace,base,false);
    if(!store)return new ProjectPolicy("absent",null);
    const profile=await store.profile();
    if(!profile)return new ProjectPolicy("absent",null);
    return new ProjectPolicy(profile.enabled?"active":"disabled",profile,store);
  }catch{return new ProjectPolicy("blocked",null);}
}
