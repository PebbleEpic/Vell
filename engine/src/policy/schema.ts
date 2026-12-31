import {createHash} from "node:crypto";
import {byteLength} from "../core/limits.js";
import {validRelative} from "../tools/workspace.js";

export const POLICY_LIMITS=Object.freeze({profileBytes:64*1024,rules:256,auditBytes:512*1024,auditRecords:1000,rulePathBytes:1024});
export type PolicyAction="baseline"|"review"|"deny";
export type Restriction=Exclude<PolicyAction,"baseline">;
export type Rule={tool:string;action:Restriction;pathPrefix?:string};
export type PolicyBinding={workspace:string;identity:string};
export type Profile={version:1;binding:PolicyBinding;revision:number;enabled:boolean;defaultAction:PolicyAction;audit:boolean;
  rules:Rule[];updated:string};
export const POLICY_REASONS=["no-profile","disabled","baseline","default-deny","default-review",
  "rule-deny","rule-review","invalid-path","invalid-profile","invalid-tool"] as const;
export type Reason=typeof POLICY_REASONS[number];
export type PolicyDecision={action:PolicyAction;reason:Reason;profileRevision:number};
export const OUTCOMES=["not-executed","review-requested","review-denied","ok","denied","error","cancelled","unknown"] as const;
export type Outcome=typeof OUTCOMES[number];
export type AuditRecord={version:1;id:string;at:string;tool:string;action:PolicyAction;reason:Reason;revision:number;outcome:Outcome};
export type AuditLog={version:1;binding:PolicyBinding;dropped:number;records:AuditRecord[]};
export const uuidPattern=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
export const digest=(data:Buffer|string)=>createHash("sha256").update(data).digest("hex");
export const safeTool=(v:unknown):v is string=>typeof v==="string"&&/^[a-z][a-z0-9_]{0,63}$/u.test(v);
export function toolName(v:unknown):string{if(!safeTool(v))throw Error("Invalid policy tool name");return v;}
const pathFields:Readonly<Record<string,{key:string;directory:boolean;optional?:boolean}>>=Object.freeze({
  read_file:{key:"path",directory:false},write_file:{key:"path",directory:false},
  edit_file:{key:"path",directory:false},apply_patch:{key:"path",directory:false},
  make_directory:{key:"path",directory:true},list_files:{key:"path",directory:true},
  search_text:{key:"path",directory:true},search_repository:{key:"directory",directory:true},
  lsp_query:{key:"path",directory:false},git_diff:{key:"path",directory:true,optional:true},
  git_history:{key:"path",directory:true,optional:true},git_show:{key:"path",directory:true,optional:true},
  git_blame:{key:"path",directory:false},git_stage:{key:"path",directory:false},
  git_unstage:{key:"path",directory:false},
});
export function scopedField(tool:string){return Object.hasOwn(pathFields,tool)?pathFields[tool]:undefined;}
export function checkedPath(v:unknown,allowRoot=false):string{
  if(typeof v!=="string"||byteLength(v)>POLICY_LIMITS.rulePathBytes||!validRelative(v,allowRoot))
    throw Error("Use a safe workspace-relative policy path prefix with forward slashes");
  return v;
}
export function policyAction(v:unknown):PolicyAction{
  if(v!=="baseline"&&v!=="review"&&v!=="deny")throw Error("Policy action must be baseline, review, or deny");
  return v;
}
export function restriction(v:unknown):Restriction{
  if(v!=="review"&&v!=="deny")throw Error("Rule action must be review or deny (rules cannot grant)");
  return v;
}
export function record(v:unknown,keys:readonly string[],label:string):Record<string,unknown>{
  if(!v||typeof v!=="object"||Array.isArray(v))throw Error("Invalid "+label);
  const o=v as Record<string,unknown>;
  if(Object.keys(o).sort().join("\0")!==[...keys].sort().join("\0"))throw Error("Unexpected fields in "+label);
  return o;
}
export function int(v:unknown,min:number,max:number,label:string):number{
  if(typeof v!=="number"||!Number.isSafeInteger(v)||v<min||v>max)throw Error("Invalid "+label);
  return v;
}
export function isoDate(v:unknown):string{
  if(typeof v!=="string"||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(v)
      ||!Number.isFinite(Date.parse(v))||new Date(v).toISOString()!==v)throw Error("Invalid policy timestamp");
  return v;
}
function bind(raw:unknown,binding:PolicyBinding):PolicyBinding{
  const b=record(raw,["workspace","identity"],"policy binding");
  if(b.workspace!==binding.workspace||b.identity!==binding.identity)throw Error("Policy belongs to a different workspace identity");
  return {...binding};
}
const cmp=(a:string,b:string)=>a<b?-1:a>b?1:0;
export const ruleKey=(r:Pick<Rule,"tool"|"pathPrefix">)=>r.tool+"\0"+(r.pathPrefix??"");
export function validateRule(raw:unknown):Rule{
  const hasPath=raw&&typeof raw==="object"&&Object.hasOwn(raw,"pathPrefix");
  const v=record(raw,hasPath?["tool","action","pathPrefix"]:["tool","action"],"policy rule");
  const tool=toolName(v.tool),action=restriction(v.action);
  if(hasPath){
    if(!scopedField(tool))throw Error("This tool has no verified path argument; use an unscoped rule");
    return {tool,action,pathPrefix:checkedPath(v.pathPrefix,false)};
  }
  return {tool,action};
}
export function validateProfile(raw:unknown,binding:PolicyBinding):Profile{
  const v=record(raw,["version","binding","revision","enabled","defaultAction","audit","rules","updated"],"policy profile");
  if(v.version!==1||typeof v.enabled!=="boolean"||typeof v.audit!=="boolean")throw Error("Invalid policy profile version or flags");
  if(!Array.isArray(v.rules)||v.rules.length>POLICY_LIMITS.rules)throw Error("Invalid policy rule count");
  const rules=v.rules.map(validateRule).sort((a,b)=>cmp(ruleKey(a),ruleKey(b)));
  if(new Set(rules.map(ruleKey)).size!==rules.length)throw Error("Duplicate policy rule");
  return {version:1,binding:bind(v.binding,binding),revision:int(v.revision,1,Number.MAX_SAFE_INTEGER,"profile revision"),
    enabled:v.enabled,defaultAction:policyAction(v.defaultAction),audit:v.audit,rules,updated:isoDate(v.updated)};
}
export function blankProfile(binding:PolicyBinding):Profile{
  return {version:1,binding:{...binding},revision:1,enabled:true,defaultAction:"baseline",audit:false,rules:[],updated:new Date().toISOString()};
}
export function validateAuditRecord(raw:unknown):AuditRecord{
  const v=record(raw,["version","id","at","tool","action","reason","revision","outcome"],"audit record");
  if(v.version!==1||typeof v.id!=="string"||!uuidPattern.test(v.id)||
      !(POLICY_REASONS as readonly unknown[]).includes(v.reason)||!(OUTCOMES as readonly unknown[]).includes(v.outcome))
    throw Error("Invalid policy audit record");
  return {version:1,id:v.id,at:isoDate(v.at),tool:toolName(v.tool),action:policyAction(v.action),
    reason:v.reason as Reason,revision:int(v.revision,0,Number.MAX_SAFE_INTEGER,"audit revision"),outcome:v.outcome as Outcome};
}
export function emptyAudit(binding:PolicyBinding):AuditLog{return {version:1,binding:{...binding},dropped:0,records:[]};}
export function validateAudit(raw:unknown,binding:PolicyBinding):AuditLog{
  const v=record(raw,["version","binding","dropped","records"],"audit log");
  if(v.version!==1||!Array.isArray(v.records)||v.records.length>POLICY_LIMITS.auditRecords)throw Error("Invalid audit log");
  const records=v.records.map(validateAuditRecord);
  if(new Set(records.map(r=>r.id)).size!==records.length)throw Error("Duplicate policy audit record id");
  return {version:1,binding:bind(v.binding,binding),dropped:int(v.dropped,0,Number.MAX_SAFE_INTEGER,"audit omission count"),records};
}
type Format="vell-policy-v1"|"vell-policy-audit-v1";
export function envelope(format:Format,payload:Profile|AuditLog,limit:number):Buffer{
  const json=JSON.stringify(payload),bytes=Buffer.from(JSON.stringify({format,sha256:digest(json),payload}));
  if(bytes.length>limit)throw Error("Policy state limit exceeded");return bytes;
}
export function unseal<T extends Profile|AuditLog>(bytes:Buffer,format:Format,binding:PolicyBinding,
  validate:(raw:unknown,b:PolicyBinding)=>T,limit:number):T{
  if(bytes.length>limit)throw Error("Oversized policy state");
  const v=record(JSON.parse(new TextDecoder("utf8",{fatal:true}).decode(bytes)),["format","sha256","payload"],"policy envelope");
  if(v.format!==format||typeof v.sha256!=="string"||v.sha256!==digest(JSON.stringify(v.payload)))
    throw Error("Policy state checksum mismatch");
  const payload=validate(v.payload,binding);
  if(!envelope(format,payload,limit).equals(bytes))throw Error("Noncanonical or corrupt policy state");
  return payload;
}
