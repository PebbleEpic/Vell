import type {Workspace} from "../tools/workspace.js";
import {BUILTIN_MANIFEST} from "../eval/builtin.js";
import {parseManifest,MAX_MANIFEST_BYTES,MAX_TRIALS} from "../eval/manifest.js";
import {runEvaluation} from "../eval/run.js";
import {compareReports,formatComparison,formatReport,readReport,writeReport} from "../eval/report.js";
export interface EvalUI{info(text:string):void;setAbort?(controller:AbortController|undefined):void}
const HELP=[
 "vell eval list",
 "vell eval run [builtin|MANIFEST.json] [repeats=1] [NEW-REPORT.json]",
 "vell eval show REPORT.json",
 "vell eval compare BASELINE.json CANDIDATE.json",
 "Runs original synthetic exercises through the actual agent and tool registry with an offline scripted provider.",
 "Manifest and report paths are relative to this workspace; existing reports are never overwritten.",
 "No credentials, network access, model inference, or untrusted executable code."
].join("\n");
export async function runEvalCommand(values:string[],ui:EvalUI,workspace:Workspace,save=true,externalSignal?:AbortSignal):Promise<number>{
 if(externalSignal?.aborted)throw Error("Evaluation cancelled");
 const [action,...args]=values;
 if(!action||action==="help"){if(args.length)throw Error(HELP);ui.info(HELP);return 0;}
 if(action==="list"){
  if(args.length)throw Error(HELP);
  ui.info("Built-in · "+BUILTIN_MANIFEST.id+"\n"+BUILTIN_MANIFEST.scenarios.map(s=>"  "+s.id+" · "+s.family+" · "+s.description).join("\n"));return 0;
 }
 if(action==="show"){
  if(args.length!==1)throw Error(HELP);
  const report=await readReport(workspace,args[0]!);ui.info(formatReport(report));return report.trials.every(t=>t.pass)?0:1;
 }
 if(action==="compare"){
  if(args.length!==2)throw Error(HELP);
  const a=await readReport(workspace,args[0]!),b=await readReport(workspace,args[1]!);
  const c=compareReports(a,b);ui.info(formatComparison(a,b,c));return c.regressedCases.length?1:0;
 }
 if(action!=="run"||args.length>3)throw Error(HELP);
 const [manifestPath="builtin",repeatText="1",output]=args;
 if(!/^[1-5]$/u.test(repeatText)||Number(repeatText)>MAX_TRIALS)throw Error("Trial repetitions must be 1–"+MAX_TRIALS);
 if(output&&!save)throw Error("No-save mode cannot export an evaluation report");
 if(output){
  if(!output.endsWith(".json"))throw Error("Report path must end in .json");
  if((await workspace.checked(output,"write")).exists)throw Error("Evaluation report already exists; choose a new path");
 }
 const manifest=manifestPath==="builtin"?BUILTIN_MANIFEST:parseManifest(await workspace.read(manifestPath,MAX_MANIFEST_BYTES));
 const controller=new AbortController(),cancel=()=>controller.abort();
 const signal=externalSignal??controller.signal;
 if(!externalSignal){process.once("SIGINT",cancel);ui.setAbort?.(controller);}
 try{
  const report=await runEvaluation(manifest,Number(repeatText),{signal});
  ui.info(formatReport(report));
  if(signal.aborted)throw Error("Evaluation cancelled before report export");
  if(output){await writeReport(workspace,output,report);ui.info("Complete evaluation evidence saved: "+output);}
  return report.trials.every(t=>t.pass)?0:1;
 }finally{if(!externalSignal){ui.setAbort?.(undefined);process.removeListener("SIGINT",cancel);}}
}
