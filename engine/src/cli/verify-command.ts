import type {Terminal} from "../ui/terminal.js";
import type {Workspace} from "../tools/workspace.js";
import type {Provider} from "../core/types.js";
import {verifyProject,latestVerification,formatVerification,reviewProject,formatReview,type VerifyOptions,type ReviewOptions} from "../core/verification.js";
export async function runVerifyCommand(values:string[],ui:Terminal,workspace:Workspace,options:VerifyOptions={}):Promise<number>{
  if(values[0]==="latest"){
    if(values.length!==1)throw Error("Use vell verify latest");
    if(options.save===false){ui.info("No-save mode: saved verification history was not loaded.");return 1;}
    const last=await latestVerification(workspace,options.stateDir);ui.info(last?"Historical verification · "+last.finishedAt+"\n"+formatVerification(last):"No saved verification report.");
    return last?0:1;
  }
  const report=await verifyProject(workspace,ui.approve,{...options,...(values.length?{names:values}:{}),onEvent:e=>{
    options.onEvent?.(e);
    if(e.type==="output")ui.info(e.text);
    else if(e.phase==="running")ui.info("Running "+e.check.name+"…");
  }});
  ui.info(formatVerification(report));
  return report.status==="passed"?0:report.status==="incomplete"?2:1;
}
export async function runReviewCommand(values:string[],ui:Terminal,workspace:Workspace,provider:Provider,options:ReviewOptions={}):Promise<number>{
  const review=await reviewProject(workspace,provider,ui.approve,{...options,...(values.length?{task:values.join(" ")}:{}),onEvent:e=>{
    options.onEvent?.(e);if(e.type==="request")ui.info("Reviewer · request "+e.step);
    else ui.info("Reviewer · "+e.name+" · "+e.phase);
  }});
  ui.info(formatReview(review));return review.status==="completed"?0:review.status==="denied"?2:1;
}
