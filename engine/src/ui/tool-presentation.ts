import {safeTerminal} from "../core/limits.js";
const labels:Record<string,string>={read_file:"Read",write_file:"Write",edit_file:"Edit",apply_patch:"Patch",list_files:"List",search_text:"Search",search_repository:"Index",repository_dependencies:"Dependencies",run_command:"Run",git_diff:"Diff",update_plan:"Plan",get_plan:"Plan",make_directory:"Create",delegate:"Delegate",delegate_parallel:"Parallel",mcp_list:"MCP",mcp_call:"MCP",lsp_query:"LSP"};
export const toolLabel=(name:string)=>labels[name]??safeTerminal(name).replaceAll("_"," ");
const tidy=(s:string,max=160)=>safeTerminal(s).replace(/\s+/gu," ").trim().slice(0,max);
function record(s:string|undefined):Record<string,unknown>|undefined{try{const r=JSON.parse(s??"");return r&&typeof r==="object"&&!Array.isArray(r)?r:undefined;}catch{return;}}
const str=(x:unknown)=>typeof x==="string"?tidy(x):"";
const count=(n:unknown)=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=0?n:undefined;
const plural=(n:number,unit:string)=>n+" "+(n===1?unit:unit==="match"?"matches":unit==="entry"?"entries":unit+"s");
export function toolTarget(name:string,args:string|undefined):string{
 const a=record(args);if(!a)return "";
 if(name==="run_command"&&Array.isArray(a.argv))return tidy(a.argv.map(v=>typeof v==="string"?(v.includes(" ")?JSON.stringify(v):v):"?").join(" "));
 if(name==="search_text"||name==="search_repository")return [str(a.query)?JSON.stringify(str(a.query)):"",str(a.path??a.directory)].filter(Boolean).join(" in ");
 if(name==="delegate")return str(a.role);
 if(name==="delegate_parallel"&&Array.isArray(a.jobs))return plural(a.jobs.length,"specialist");
 if(name.startsWith("mcp_"))return [str(a.server),str(a.tool)].filter(Boolean).join(" / ");
 if(name==="read_file"&&count(a.startLine)!==undefined&&count(a.endLine)!==undefined)return tidy(str(a.path)+" · "+a.startLine+"–"+a.endLine);
 if(name==="lsp_query")return [str(a.path),str(a.action??a.operation??a.method)].filter(Boolean).join(" · ");
 return str(a.path);
}
export function toolSummary(name:string,phase:string|undefined,detail:string|undefined):string{
 if(phase==="proposed")return "queued";
 if(phase==="awaiting_approval")return "awaiting approval";
 if(phase==="running")return "running";
 if(phase==="historical")return "saved result";
 const text=detail??"",r=record(text);
 if(name==="run_command"&&r){
  if(r.timedOut===true)return "timed out";
  if(r.truncated===true)return "output limit reached";
  if(count(r.status)!==undefined)return "exit "+r.status;
  if(typeof r.signal==="string")return "signal "+tidy(r.signal,30);
 }
 if(phase==="denied")return "denied";
 if(phase==="cancelled")return "cancelled";
 if(phase==="error")return r?"failed · details available":tidy(text,140)||"failed";
 if((name==="search_text"||name==="search_repository")&&Array.isArray(r?.hits))return plural(r.hits.length,"match")+(r.truncated===true?" · limited":"");
 if(name==="list_files"&&Array.isArray(r?.files))return plural(r.files.length,"entry")+(r.truncated===true?" · limited":"");
 if(name==="read_file"&&r?.kind==="line-range"&&Array.isArray(r.lines))return plural(r.lines.length,"line")+(r.limited===true?" · limited":"");
 if(name==="read_file"&&text)return plural(text.split(/\r?\n/u).length,"displayed line");
 if(name==="delegate"&&r&&count(r.steps)!==undefined)return plural(Number(r.steps),"request")+(r.ok===true?" · report ready":"");
 if(name==="delegate_parallel"&&Array.isArray(r?.jobs))return plural(r.jobs.filter(j=>j&&j.status==="completed").length,"completed job")+" / "+r.jobs.length;
 if(name==="edit_file"||name==="write_file"||name==="apply_patch")return "applied";
 if(name==="mcp_call")return "response received";
 if(name==="lsp_query")return "response received";
 return "";
}
export function elapsedLabel(ms:number|undefined){return ms===undefined||!Number.isFinite(ms)?"":ms<1000?Math.round(ms)+"ms":(ms/1000).toFixed(1)+"s";}
