import {createHash} from "node:crypto";
import type {Workspace} from "../tools/workspace.js";
import {inspectProject} from "../tools/project-profile.js";
import {verifyProject,checkCleanupUnconfirmed,type VerificationReport} from "../core/verification.js";
import type {Approve} from "../core/types.js";
import {AUTOMATION_LIMITS as L,type Claim,type Evidence,type Run,type RunStatus} from "./types.js";
import {AutomationStore} from "./store.js";
import {describeSchedule,utcIso} from "./schedule.js";
import type {Due} from "./types.js";
type Outcome=Exclude<RunStatus,"running">;
export type RunOptions={signal?:AbortSignal;onStatus?:(message:string)=>void};
export type RunResult={kind:"finished";run:Run}|{kind:"denied"|"changed"|"cancelled"};
function log(options:RunOptions,s:string){try{options.onStatus?.(s);}catch{/* Reporting cannot dispatch or change a job. */}}
export function verificationEvidence(report:VerificationReport):{status:Outcome;evidence:Evidence}{
  // Persist concrete process outcomes and redacted output digests, rather
  // than raw output that may contain project secrets or personal data.
  const checks=report.checks.map(c=>({
    name:c.name,
    id:c.id,
    status:c.status,
    exitCode:c.exitCode,
    signal:c.signal,
    durationMs:c.durationMs,
    timedOut:c.timedOut,
    truncated:c.truncated,
    stdoutBytes:Buffer.byteLength(c.stdout),
    stderrBytes:Buffer.byteLength(c.stderr),
    stdoutSha256:createHash("sha256").update(c.stdout).digest("hex"),
    stderrSha256:createHash("sha256").update(c.stderr).digest("hex"),
    cleanupUnconfirmed:checkCleanupUnconfirmed(c),
    ...(c.termination?{termination:c.termination}:{})
  }));
  const allDenied=checks.length>0&&checks.every(c=>c.status==="denied");
  const uncertain=checks.some(c=>c.cleanupUnconfirmed);
  const status:Outcome=uncertain?"interrupted":report.status==="passed"?"passed":report.status==="failed"?"failed":report.status==="cancelled"?"cancelled":"incomplete";
  return {
    status,
    evidence:{
      kind:"verify",
      summary:uncertain?"Process cleanup unconfirmed; future occurrences paused.":allDenied?"Every check denied; no check was run.":"Verification "+report.status,
      facts:{reportId:report.id,candidateCount:report.candidateCount,selectedCount:report.selectedCount,durationMs:report.durationMs,checks,rawOutputPersisted:false}
    }
  };
}
function system(summary:string,facts:Record<string,unknown>={}):Evidence{return {kind:"system",summary,facts};}
async function runClaim(store:AutomationStore,claim:Claim,workspace:Workspace,approve:Approve,options:RunOptions):Promise<Run>{
  const action=claim.job.action;
  let outcome:{status:Outcome;evidence:Evidence};
  const signal=options.signal;
  if(signal?.aborted)return store.finish(claim,"cancelled",system("Cancelled after claim, before work started."));
  try{
    await workspace.verifyRoot();
    await store.assertWorkspace(workspace.root);
    if(!store.leaseCurrent(claim))throw Error("Automation lease expired");
    if(action.kind==="inspect"){
      const started=performance.now(),profile=await inspectProject(workspace,signal);
      outcome={status:"passed",evidence:{kind:"inspect",summary:"Bounded manifest inspection completed. No checks were executed.",facts:{
        durationMs:Math.round(performance.now()-started),
        files:profile.files,
        languages:profile.languages,
        packageManagers:profile.packageManagers,
        dependencyDeclarationCount:profile.declaredDependencies.length,
        verificationCandidates:profile.verificationCandidates.map(c=>({name:c.name,manager:c.argv[0],notExecuted:true})),
        noteCount:profile.notes.length
      }}};
    }else{
      const profile=await inspectProject(workspace,signal);
      const missing=action.checks.filter(n=>!profile.verificationCandidates.some(c=>c.name===n));
      if(missing.length)return store.finish(claim,"incomplete",{
        kind:"verify",summary:"Requested checks not declared; no command executed.",facts:{missingChecks:missing}
      });
      const guardedApproval:Approve=async (request,abort)=>{
        if(abort?.aborted||!store.leaseCurrent(claim))return false;
        const yes=await approve(request,abort);
        return yes&&!abort?.aborted&&store.leaseCurrent(claim);
      };
      const report=await verifyProject(workspace,guardedApproval,{
        save:false,names:action.checks,timeoutMs:L.checkTimeoutMs,
        ...(signal?{signal}:{}),
        onEvent:e=>{if(e.type==="check"&&(e.phase==="running"||e.phase==="finished"))log(options,e.check.name+" · "+(e.phase==="running"?"running":e.check.status));}
      });
      outcome=verificationEvidence(report);
    }
  }catch{
    // Unknown execution/cleanup state is not a failure claim or retry permit.
    // If verification throws after any subprocess starts, pause the job.
    outcome=action.kind==="verify"
      ?{status:"interrupted",evidence:system("Verification did not return a complete report; outcome unknown. Inspect local process state.")}
      :{status:signal?.aborted?"cancelled":"failed",evidence:system(signal?.aborted?"Inspection cancelled.":"Inspection could not be completed.")};
  }
  // Never silently retry on a failed ledger write: lease recovery will
  // mark the already-consumed occurrence unknown.
  return store.finish(claim,outcome.status,outcome.evidence);
}
/** Review the exact due occurrence before atomically taking its lease.
 * verifyProject independently prompts for each exact declared command.
 */
export async function runDue(
  store:AutomationStore,due:Due,workspace:Workspace,approve:Approve,options:RunOptions={}
):Promise<RunResult>{
  if(options.signal?.aborted)return {kind:"cancelled"};
  await store.assertWorkspace(workspace.root);
  const action=due.job.action;
  const detail=[
    "Workspace: "+workspace.root,
    "Job: "+due.job.name+" ("+due.job.id+")",
    "Schedule: "+describeSchedule(due.job.schedule),
    "Occurrence: "+utcIso(due.at),
    "Missed occurrences coalesced: "+due.missed,
    "Next: "+(due.next===null?"none":utcIso(due.next)),
    action.kind==="inspect"
      ?"Inspect bounded root manifests only; no execution, no external delivery."
      :"Review declared project checks independently: "+action.checks.join(", ")+". Repository scripts may write files or access the network. A separate exact command approval is required for each check.",
    "This occurrence is consumed if claimed. It will not be retried after interruption."
  ].join("\n");
  let allow=false;
  try{allow=await approve({title:"Run due automation · "+due.job.name,detail,risk:action.kind==="inspect"?"read":"execute"},options.signal);}catch{return {kind:options.signal?.aborted?"cancelled":"denied"};}
  if(options.signal?.aborted)return {kind:"cancelled"};
  if(!allow)return {kind:"denied"};
  await workspace.verifyRoot();
  const claim=store.claim(due);
  if(!claim)return {kind:"changed"};
  log(options,"Claimed "+utcIso(claim.run.at)+" · "+claim.run.id.slice(0,8));
  const run=await runClaim(store,claim,workspace,approve,options);
  return {kind:"finished",run};
}
