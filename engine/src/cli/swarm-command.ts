import type {Terminal} from "../ui/terminal.js";
import type {Workspace} from "../tools/workspace.js";
import {buildSwarmConfig,parseSwarmRequest,swarmLabel} from "../external/swarm-intent.js";
import {runTeamConfig} from "./team-command.js";
import {prepareSwarmEvidence} from "../external/swarm-context.js";
const HELP="vell swarm plan 3 claude 2 opencode : review the project\nvell swarm run 3 claude 2 opencode : review the project\nPlan launches nothing. Run reviews exact providers, tasks and local executables before dispatch.";
export async function runSwarmCommand(values:string[],ui:Terminal,workspace:Workspace,save:boolean):Promise<number>{
 const [action,...rest]=values;
 if(!action||action==="help"){ui.info(HELP);return 0;}
 if(action!=="plan"&&action!=="run")throw Error(HELP);
 const request=parseSwarmRequest(rest.join(" "),true);
 if(!request)throw Error(HELP);
 if(!request.objective){ui.info("Prepared: "+swarmLabel(request.counts)+". Provide an objective after ':'. No worker launched.");return action==="plan"?0:2;}
 const cfg=buildSwarmConfig(request);
 if(action==="plan"){ui.info(JSON.stringify({launchesNothing:true,request,config:cfg},null,2));return 0;}
 if(!ui.interactive)throw Error("Swarm execution requires an interactive approval terminal");
 const ctl=new AbortController(),cancel=()=>ctl.abort();process.once("SIGINT",cancel);ui.setAbort(ctl);
 try{const shared=await prepareSwarmEvidence(workspace,request.objective,ctl.signal);const result=await runTeamConfig(cfg,ui,workspace,save,ctl.signal,shared);return result.exitCode;}finally{ui.setAbort(undefined);process.removeListener("SIGINT",cancel);}
}
