import type {Mode,ToolSchema} from "./types.js";
export type ActiveMode=Exclude<Mode,"agent">;
export const MODE_OPTIONS=Object.freeze([
  {id:"code",label:"Code",description:"Review sensitive reads, file changes and commands. Default.",confirmation:false},
  {id:"plan",label:"Plan",description:"Investigate and plan with approved local read-only tools; no file changes or commands.",confirmation:false},
  {id:"auto",label:"Auto",description:"Allow bounded project reads to the selected model; review writes and commands.",confirmation:true},
  {id:"bypass",label:"Bypass",description:"Allow bounded project reads and text edits without individual review. Commands, Git, external tools and web access still require approval.",confirmation:true},
  {id:"read-only",label:"Read-only",description:"Review project reads; no filesystem modifications or commands.",confirmation:false}
] as const);
export function normalizeMode(value:unknown):ActiveMode{
  if(value==="agent")return "code";
  return MODE_OPTIONS.some(x=>x.id===value)?value as ActiveMode:"plan";
}
export function parseMode(value:unknown):ActiveMode{
  if(value==="agent")return "code";
  if(!MODE_OPTIONS.some(x=>x.id===value))throw Error("Use code, plan, auto, bypass or read-only");
  return value as ActiveMode;
}
export const modeLabel=(value:unknown)=>MODE_OPTIONS.find(x=>x.id===normalizeMode(value))!.label;
export const modeDescription=(value:unknown)=>MODE_OPTIONS.find(x=>x.id===normalizeMode(value))!.description;
export const modeConfirmation=(value:unknown)=>MODE_OPTIONS.find(x=>x.id===normalizeMode(value))!.confirmation;
const planning=new Set(["list_files","read_file","search_text","search_repository","project_brief","inspect_project","repository_dependencies","get_plan","update_plan"]);
const readOnly=new Set(["read_file","list_files","search_text","search_repository","project_brief","inspect_project","repository_dependencies","get_plan","update_plan","delegate","delegate_parallel",
  "git_status","git_diff","git_branches","git_history","git_show","git_blame","git_remotes","web_search","web_fetch"]);
const readAuto=new Set(["read_file","search_text","search_repository"]);
const writeAuto=new Set(["edit_file","write_file","apply_patch","make_directory"]);
export function toolsForMode(mode:Mode,schemas:ToolSchema[]):ToolSchema[]{
  const active=normalizeMode(mode);
  if(active==="plan")return schemas.filter(s=>planning.has(s.name));
  if(active==="read-only")return schemas.filter(s=>readOnly.has(s.name));
  return schemas;
}
/** Explicit allowlist, not a generic risk or title-based bypass. Registry still
 * validates arguments/path/size and performs stale-write checks independently. */
export function modeApproval(mode:Mode,tool:string):"allow"|"review"{
  const active=normalizeMode(mode);
  return ((active==="auto"||active==="bypass")&&readAuto.has(tool))||(active==="bypass"&&writeAuto.has(tool))?"allow":"review";
}
