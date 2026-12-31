import {Workspace} from "../tools/workspace.js";
import {buildProjectBrief,formatProjectBrief,localProjectInventory} from "../intelligence/project-brief.js";
export const BRIEF_HELP="vell brief [inventory|search QUERY]\nRead a bounded local architectural inventory or evidence-based project brief. No inference, edits, command execution or network requests. In the interactive console /brief attach QUERY requires explicit review and shows the provider destination.";
export async function runBriefCommand(values:string[],ui:{info(text:string):void},workspace:Workspace,signal?:AbortSignal):Promise<number>{
 const [action,...args]=values;
 if(!action||action==="inventory"){
  if(args.length)throw Error(BRIEF_HELP);
  const inv=await localProjectInventory(workspace,signal);
  ui.info(JSON.stringify(inv,null,2));return 0;
 }
 if(action==="help"&&!args.length){ui.info(BRIEF_HELP);return 0;}
 if(action==="search"&&args.join(" ").trim()){
  const brief=await buildProjectBrief(workspace,args.join(" "),signal?{signal}:{});
  ui.info(formatProjectBrief(brief).text);
  return 0;
 }
 throw Error(BRIEF_HELP);
}
