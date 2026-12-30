import type {Config} from "../core/config.js";
import {readConfig,redactor} from "../core/config.js";
import {makeProvider} from "../providers/index.js";
import {compareImplementations,listCompareReports,readCompareReport,type CompareReport} from "../core/compare-runtime.js";
import type {Approve,Emit} from "../core/types.js";
import type {Workspace} from "../tools/workspace.js";
import {safeTerminal} from "../core/limits.js";
export interface CompareUI{interactive:boolean;info(text:string):void;approve:Approve;event:Emit;setAbort?(controller:AbortController|undefined):void}
const HELP="vell compare run OBJECTIVE | verify OBJECTIVE | list | show ID\nTwo independent bounded native source copies; both candidates require explicit approval. No automatic merge or publish. verify offers separately approved manifest checks.";
export function formatCompare(r:CompareReport):string{
 return safeTerminal(["Comparison "+r.id+" · "+r.status,"Objective: "+r.objective,"Model: "+r.provider+"/"+r.model,"Copied "+r.baseline.length+" eligible source files; hidden/non-source paths omitted. Original selected snapshot "+(r.originalUnchanged===true?"unchanged":r.originalUnchanged===false?"changed (inspect original)":"not independently confirmed"),...r.candidates.flatMap(c=>[
 "Candidate "+c.id+" · "+c.status+" · "+c.changes.length+" observed changes",c.directory,
 ...(c.turn?["Reported tokens: "+c.turn.inputTokens+" input / "+c.turn.outputTokens+" output"]:[]),
 ...(c.summary?["Model report (not independent proof): "+c.summary]:[]),...(c.reason?[c.reason]:[]),
 ...(c.verification?["Verification: "+c.verification.status,...c.verification.checks.map(k=>"  "+k.name+" · "+k.status+(k.exitCode===null?"":" · exit "+k.exitCode))]:[r.verificationRequested?"No independent executable verification completed.":"No independent executable verification requested."]),
 ...c.changes.map(d=>"  "+d.kind+" · "+d.path+" · "+(d.before?.slice(0,12)??"new")+" → "+(d.after?.slice(0,12)??"removed")+(d.preview?"\n"+d.preview:"")),
 ...(!c.evidenceComplete?["Candidate file evidence incomplete."]:[])
 ]),"Alternatives retained. Vell did not automatically merge or publish. Approved verification commands may have OS-level effects."].join("\n"));
}
export async function runCompareCommand(values:string[],ui:CompareUI,workspace:Workspace,config?:Config,save=true):Promise<number>{
 const [action,...args]=values;if(!action||action==="help"){ui.info(HELP);return 0;}
 if(!save)throw Error("Comparisons retain private alternative copies and reports; unavailable with --no-save");
 if(action==="list"){if(args.length)throw Error(HELP);const rows=await listCompareReports(workspace);ui.info(rows.length?rows.map(x=>x.id+" · "+x.status+(x.objective?" · "+x.objective:"")).join("\n"):"No saved comparisons.");return 0;}
 if(action==="show"){if(args.length!==1)throw Error(HELP);ui.info(formatCompare(await readCompareReport(workspace,args[0]!)));return 0;}
 if(action!=="run"&&action!=="verify")throw Error(HELP);
 if(!ui.interactive)throw Error("Competing implementations require an interactive approval terminal");
 const verify=action==="verify",objective=args.join(" ").trim();if(!objective)throw Error(HELP);
 const selected=config??readConfig();if(!selected.model)throw Error("Choose an exact provider model first");
 const controller=new AbortController(),cancel=()=>controller.abort();process.once("SIGINT",cancel);ui.setAbort?.(controller);
 try{const result=await compareImplementations({workspace,objective,provider:makeProvider(selected),providerFactory:()=>makeProvider(selected),approve:ui.approve,signal:controller.signal,verify,redact:redactor(selected.key),emit:ui.event,onProgress:ui.info.bind(ui)});
  if(!result){ui.info("Comparison denied; no files copied or provider requests started.");return 1;}
  ui.info(formatCompare(result));return result.status==="needs_review"?0:1;
 }finally{ui.setAbort?.(undefined);process.removeListener("SIGINT",cancel);}
}
