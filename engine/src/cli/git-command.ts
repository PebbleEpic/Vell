import type {Workspace} from "../tools/workspace.js";
import type {Terminal} from "../ui/terminal.js";
import type {ToolCall} from "../core/types.js";
import {invokeGit} from "../tools/git.js";

const HELP="vell git status|branches|history [limit] [path]|show <commit> [path]|blame <path> [start] [end]|diff [--staged] [path]|stage <path>|unstage <path>|branch-create <name>|branch-switch <name>|commit <message>|remotes";
export function parseGitCommand(values:string[]):ToolCall|null{
  const action=values[0]??"status",v=values.slice(1);
  let name:string,args:Record<string,unknown>={};
  const integer=(s:string)=>{if(!/^\d+$/u.test(s))throw Error(HELP);return Number(s);};
  switch(action){
    case "help":case "--help":return null;
    case "status":case "branches":case "remotes":if(v.length)throw Error(HELP);name="git_"+action;break;
    case "history":if(v.length>2)throw Error(HELP);name="git_history";args={...(v[0]!==undefined?{limit:integer(v[0])}:{}),...(v[1]!==undefined?{path:v[1]}:{})};break;
    case "show":if(v.length<1||v.length>2)throw Error(HELP);name="git_show";args={commit:v[0],...(v[1]!==undefined?{path:v[1]}:{})};break;
    case "blame":if(v.length<1||v.length>3)throw Error(HELP);name="git_blame";args={path:v[0],...(v[1]!==undefined?{start:integer(v[1])}:{}),...(v[2]!==undefined?{end:integer(v[2])}:{})};break;
    case "diff":{if(v.length>2)throw Error(HELP);name="git_diff";const staged=v[0]==="--staged",paths=staged?v.slice(1):v;if(paths.length>1)throw Error(HELP);args={staged,...(paths[0]!==undefined?{path:paths[0]}:{})};break;}
    case "stage":case "unstage":if(v.length!==1)throw Error(HELP);name="git_"+action;args={path:v[0]};break;
    case "branch-create":case "branch-switch":if(v.length!==1)throw Error(HELP);name="git_"+action.replace("-","_");args={name:v[0]};break;
    case "commit":if(!v.length)throw Error(HELP);name="git_commit";args={message:v.join(" ")};break;
    default:throw Error(HELP);
  }
  return {id:"git-cli",name,arguments:JSON.stringify(args)};
}
/** A typed local command is explicit permission to inspect and display local
 * data, not to send it to any model. Mutations still receive interactive review. */
export async function runGitCommand(values:string[],ui:Terminal,workspace:Workspace,signal?:AbortSignal):Promise<number>{
  const call=parseGitCommand(values);if(!call){ui.info(HELP);return 0;}
  const readOnly=!["git_stage","git_unstage","git_branch_create","git_branch_switch","git_commit"].includes(call.name);
  const r=await invokeGit(workspace,call,readOnly?async()=>true:ui.approve,s=>s,signal);
  ui.info(r.content);return r.status==="ok"?0:r.status==="denied"?2:1;
}
