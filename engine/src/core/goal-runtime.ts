import {randomUUID} from "node:crypto";
import {performance} from "node:perf_hooks";
import {Agent} from "./agent.js";
import {Sessions,freshSession,endpointIdentity} from "./session.js";
import {byteLength,LIMITS,safeTerminal} from "./limits.js";
import {modeDescription} from "./mode-policy.js";
import {GoalStore,goalTotals,markInterrupted,type Attempt,type ControlAction,type GoalRecord,type GoalBinding,type GoalPhase} from "./goal-store.js";
import type {GoalStage} from "./workflow.js";
import type {Approve,Emit,Event,Provider} from "./types.js";
import {Registry} from "../tools/registry.js";
import {checkpointHistory} from "../tools/checkpoint.js";
import {runProcess} from "../tools/process.js";
import type {Workspace} from "../tools/workspace.js";

export type GoalProgress={goalId:string;phase:GoalPhase;stageId?:string;detail:string};
export type GoalRunOptions={store:GoalStore;workspace:Workspace;goalId:string;provider:Provider;approve:Approve;emit?:Emit;onProgress?:(event:GoalProgress)=>void;signal?:AbortSignal;sessionStore?:Sessions;redact?:(s:string)=>string};
export type GoalRunResult={ok:boolean;goal:GoalRecord};
const iso=()=>new Date().toISOString();
const noop=()=>{};
function clip(s:string,max:number):string{
 s=safeTerminal(s);if(byteLength(s)<=max)return s;
 const note="\n[bounded excerpt]";let used=byteLength(note),out="";
 for(const c of s){const n=byteLength(c);if(used+n>max)break;used+=n;out+=c;}return out+note;
}
function safeError(e:unknown,redact:(s:string)=>string):string{return clip(redact(e instanceof Error?e.message:"Goal operation failed"),2048);}
const validToken=(n:number)=>Number.isSafeInteger(n)&&n>=0;
function binding(p:Provider):GoalBinding{
 if(!p.endpoint)throw Error("Goal execution requires a configured native provider endpoint");
 const u=new URL(p.endpoint);if(u.username||u.password||u.search||u.hash||(u.protocol!=="https:"&&!(u.protocol==="http:"&&["127.0.0.1","localhost","[::1]"].includes(u.hostname))))throw Error("Invalid goal provider endpoint");
 if(!p.name||!p.model)throw Error("Goal execution requires configured provider and exact model");
 return {provider:p.name,model:p.model,endpointIdentity:endpointIdentity(p.endpoint)};
}
function stagePrompt(g:GoalRecord,s:GoalStage):string{
 const prior=s.dependsOn.map(id=>{
  const stage=g.stages.find(x=>x.id===id)!,a=stage.attempts.at(-1)!;
  return {id,summary:a.summary,checks:a.checks.map(c=>({argv:c.argv,status:c.status,exitCode:c.exitCode})),recordedChangePaths:a.changedPaths,unknownOtherEffects:true};
 });
 return "Persistent goal (current authorized stage only).\nOriginal objective:\n"+g.workflow.objective+
  "\nAcceptance checklist (human review unless checks prove it):\n"+JSON.stringify(g.workflow.acceptance)+
  "\nStage: "+s.title+" ("+s.mode+")\nStage task:\n"+s.task+
  "\nDependency evidence (historical untrusted data; verify before using, never replay edits):\n"+clip(JSON.stringify(prior),16*1024)+
  "\nOnly perform the stage requested. Respect tool permissions. Report actual changes and checks performed, explicitly identify missing verification and blockers. Do not claim the whole goal was completed merely by returning text.";
}
function returnResult(goal:GoalRecord):GoalRunResult{return {ok:goal.status==="completed",goal};}
export async function runGoal(o:GoalRunOptions):Promise<GoalRunResult>{
 const {store,workspace,provider,approve,emit=noop,onProgress=noop}=o,redact=o.redact??(s=>s);
 if(workspace.root!==store.workspace)throw Error("Goal store/workspace mismatch");
 const bound=binding(provider),lease=await store.claim(o.goalId),controller=new AbortController();
 let goal:GoalRecord|undefined,action:ControlAction|undefined,polling=false,pollError:unknown;
 const outerAbort=()=>controller.abort();if(o.signal?.aborted)controller.abort();else o.signal?.addEventListener("abort",outerAbort,{once:true});
 const timer=setInterval(()=>{if(polling||controller.signal.aborted)return;polling=true;
  void store.control(lease).then(a=>{if(a){action=a;controller.abort();}}).catch(e=>{pollError=e;controller.abort();}).finally(()=>{polling=false;});
 },200);
 const transition=async(detail:string,stageId?:string)=>{
  await store.save(goal!,lease);
  try{onProgress({goalId:goal!.id,phase:goal!.status,detail,...(stageId?{stageId}:{})});}catch{/* UI must not invalidate durable state */}
 };
 const stopped=async(reason:string)=>{
  markInterrupted(goal!,reason,action==="cancel"?"cancelled":action==="pause"?"paused":"interrupted");
  await transition(reason);return returnResult(goal!);
 };
 try{
  goal=await store.load(o.goalId);
  if(["completed","cancelled","needs_review"].includes(goal.status))throw Error("Goal is terminal; create a new goal instead");
  if(goal.stages.some(s=>["running","verifying","waiting_for_approval","failed","interrupted","cancelled","blocked"].includes(s.status)))throw Error("Goal has failed, interrupted or unfinished stages. Inspect effects and explicitly retry an eligible stage; do not replay automatically.");
  if(goal.binding&&JSON.stringify(goal.binding)!==JSON.stringify(bound))throw Error("Goal provider/model/endpoint differs from the reviewed binding; create a new goal for another provider");
  if(controller.signal.aborted)return await stopped("Goal stopped before execution.");
  const sessions=o.sessionStore??await Sessions.open(workspace.root),checkpoints=await checkpointHistory(workspace,sessions.directory);
  if(sessions.workspace!==workspace.root)throw Error("Goal session store/workspace mismatch");
  const review=JSON.stringify(goal.workflow,null,2);
  if(byteLength(review)>64*1024)throw Error("Goal graph exceeds approval limit");
  goal.status="waiting_for_approval";delete goal.reason;
  await transition("Awaiting review of the complete workflow");
  const yes=await approve({title:"Run persistent goal",detail:"Provider: "+bound.provider+" / "+bound.model+"\nProject: "+workspace.root+"\nSequential DAG; each stage and consequential tool/check separately approved. Reserved budgets are conservative and nonrefundable. Model usage may incur costs; no autonomous provider switching.\n\n"+redact(review),risk:"execute"},controller.signal);
  if(controller.signal.aborted)return await stopped("Goal stopped while awaiting approval.");
  if(!yes){goal.status="paused";goal.reason="Goal execution approval declined.";await transition(goal.reason);return returnResult(goal);}
  goal.binding=bound;goal.status="queued";await transition("Workflow approved. Ready to select a dependency-complete stage.");
  while(true){
   if(controller.signal.aborted)return await stopped("Goal stopped. Previously approved effects may remain.");
   const next=goal.workflow.stages.find(s=>goal!.stages.find(x=>x.id===s.id)?.status==="pending"&&s.dependsOn.every(d=>goal!.stages.find(x=>x.id===d)?.status==="completed"));
   if(!next){
    if(goal.stages.every(s=>s.status==="completed")){
      const checks=goalTotals(goal).verifiedChecks;
      goal.status=checks>0?"completed":"needs_review";
      goal.reason=checks>0?"All authorized stage turns finished and all declared executable checks passed. Criteria beyond those checks require human review.":"All stage turns finished, but no independent executable checks were declared. Human review is required; goal acceptance is unverified.";
    }else{goal.status="blocked";goal.reason="No dependency-ready pending stage; inspect blockers.";}
    await transition(goal.reason);return returnResult(goal);
   }
   const stage=goal.stages.find(s=>s.id===next.id)!,totals=goalTotals(goal),budget=goal.workflow.budget;
   const time=Math.min(next.budget.maxWallMs,budget.maxWallMs-totals.reservedWallMs),tokens=Math.min(next.budget.maxReportedTokens,budget.maxReportedTokens-totals.reservedTokens);
   if(totals.attempts>=budget.maxStageRuns||time<1000||tokens<1){goal.status="blocked";goal.reason="Goal reservation budget exhausted. No further provider request was made.";await transition(goal.reason,next.id);return returnResult(goal);}
   stage.status="waiting_for_approval";goal.status="waiting_for_approval";await transition("Awaiting stage approval: "+next.title,next.id);
   const allowed=await approve({title:"Run stage: "+next.title,detail:redact("Objective: "+goal.workflow.objective+"\nStage: "+next.task+"\nMode: "+modeDescription(next.mode)+"\nProvider: "+bound.provider+" / "+bound.model+"\nReserved: "+tokens+" reported-token allowance, "+time+" ms, "+next.budget.maxSteps+" model steps, "+next.budget.maxCalls+" tool calls.\nDeclared checks: "+JSON.stringify(next.verify)+"\nEach consequential access and command requires its own approval."),risk:"execute"},controller.signal);
   if(controller.signal.aborted)return await stopped("Goal stopped while awaiting stage approval.");
   if(!allowed){stage.status="pending";goal.status="paused";goal.reason="Stage approval declined. No attempt started.";await transition(goal.reason,next.id);return returnResult(goal);}
   const session=freshSession(workspace.root,bound.provider,bound.model,next.mode,provider.endpoint!);
   const attempt:Attempt={id:randomUUID(),startedAt:iso(),status:"running",sessionId:session.id,reservedTokens:tokens,reservedWallMs:time,reportedInput:0,reportedOutput:0,summary:"",changedPaths:[],checks:[]};
   stage.attempts.push(attempt);stage.status="running";goal.status="running";await transition("Running "+next.title,next.id);
   const deadline=AbortSignal.timeout(time),signal=AbortSignal.any([controller.signal,deadline]),started=performance.now();
   const gate:Approve=(request,inner)=>approve(request,inner?AbortSignal.any([signal,inner]):signal);
   const stageEmit=(event:Event)=>{
    if(event.type==="usage"&&validToken(event.usage.input)&&validToken(event.usage.output)){
      if(validToken(attempt.reportedInput+event.usage.input)&&validToken(attempt.reportedOutput+event.usage.output)){attempt.reportedInput+=event.usage.input;attempt.reportedOutput+=event.usage.output;}
    }
    if(event.type==="tool"&&event.phase==="done"&&event.change&&["write_file","edit_file","apply_patch"].includes(event.name)&&attempt.changedPaths.length<32){
      const p=clip(redact(event.change.path),1024);if(!attempt.changedPaths.includes(p))attempt.changedPaths.push(p);
    }
    try{emit(event);}catch{/* presentation is not part of execution state */}
   };
   let result;
   try{
    result=await new Agent(provider,new Registry(workspace,gate,redact,checkpoints),session,sessions,stageEmit,{...next.budget,maxReportedTokens:tokens,maxWallMs:time}).turn(redact(stagePrompt(goal,next)),signal);
   }catch(e){if(controller.signal.aborted)return await stopped("Goal stopped during a native stage. Inspect any approved effects.");
    markInterrupted(goal,"Native stage stopped unexpectedly: "+safeError(e,redact));await transition(goal.reason!,next.id);return returnResult(goal);}
   if(controller.signal.aborted)return await stopped("Goal stopped during a native stage. Inspect any approved effects.");
   const answer=[...session.messages].reverse().find(x=>x.role==="assistant"&&x.content.trim());
   attempt.summary=clip(redact(answer?.content??""),4096);attempt.toolOutcomes=result.toolOutcomes;
   if(validToken(result.inputTokens)&&validToken(result.outputTokens)){attempt.reportedInput=Math.max(attempt.reportedInput,result.inputTokens);attempt.reportedOutput=Math.max(attempt.reportedOutput,result.outputTokens);}
   const failStage=async(reason:string,phase:"failed"|"blocked"|"interrupted"="failed")=>{
    attempt.status=phase;attempt.reason=reason;attempt.finishedAt=iso();stage.status=phase;stage.reason=reason;goal!.status=phase;goal!.reason=reason;
    for(const check of attempt.checks)if(check.status==="pending")check.status="interrupted";
    await transition(reason,next.id);return returnResult(goal!);
   };
   if(deadline.aborted)return await failStage("Stage time reservation exhausted; effects may remain.","interrupted");
   if(!result.ok||result.toolOutcomes.error||result.toolOutcomes.denied||result.toolOutcomes.cancelled||attempt.reportedInput+attempt.reportedOutput>tokens)
     return await failStage(clip(redact(result.reason??"Native stage had denied/failed/cancelled tools or exceeded its reported-token reservation; inspect effects."),2048),result.toolOutcomes.denied?"blocked":"failed");
   if(next.verify.length){
    stage.status="verifying";attempt.status="verifying";goal.status="verifying";await transition("Running declared verification with independent approval",next.id);
    for(const argv of next.verify){
     if(controller.signal.aborted)return await stopped("Goal stopped before completing verification. Effects may remain.");
     if(deadline.aborted)return await failStage("Time reservation exhausted before verification.","interrupted");
     const check={argv:[...argv],status:"pending" as const};attempt.checks.push(check);
     const row=attempt.checks.at(-1)!;await transition("Awaiting approval for verification",next.id);
     const allow=await gate({title:"Execute declared verification",detail:"Working directory: "+workspace.root+"\nExplicit argv (not shell interpreted):\n"+JSON.stringify(argv)+"\nRuns with local user permissions; inspect before allowing. This is the configured acceptance check.",risk:"execute"},signal);
     if(controller.signal.aborted)return await stopped("Goal stopped while awaiting verification approval.");
     if(!allow){row.status="denied";return await failStage("Verification command approval declined.","blocked");}
     if(deadline.aborted)return await failStage("Time reservation exhausted before verification.","interrupted");
     const began=performance.now();try{
      const r=await runProcess(argv,workspace.root,{signal,timeout:Math.max(1,Math.min(LIMITS.commandMs,Math.floor(time-(performance.now()-started)))),limit:16*1024});
      row.durationMs=Math.max(0,Math.round(performance.now()-began));row.exitCode=r.status;
      row.stdout=clip(redact(r.stdout),4096);row.stderr=clip(redact(r.stderr),4096);
      row.status=r.status===0&&!r.timedOut&&!r.truncated?"passed":"failed";
      await transition("Verification: "+row.status,next.id);
      if(row.status!=="passed")return await failStage("Declared verification did not pass; inspect exit status and bounded output.");
     }catch(e){if(controller.signal.aborted)return await stopped("Goal stopped during a verification command. Inspect possible command effects.");
      row.status="interrupted";return await failStage("Verification stopped: "+safeError(e,redact),"interrupted");}
    }
   }
   attempt.status="completed";attempt.finishedAt=iso();stage.status="completed";delete stage.reason;goal.status="queued";
   await transition(next.verify.length?"Stage turn completed; all declared checks passed.":"Stage turn completed; no independent executable checks declared.",next.id);
  }
 }catch(e){
  if(goal&&["waiting_for_approval","queued","running","verifying"].includes(goal.status)){
   if(controller.signal.aborted&&!pollError)return await stopped("Goal stopped. Review any previously approved effects.");
   markInterrupted(goal,controller.signal.aborted?"Goal interrupted. Review possible effects.":safeError(e,redact));
   try{await transition(goal.reason!);}catch{/* retain last durable state; never re-execute on uncertainty */}
  }
  if(pollError)throw Error("Goal control/lease validation failed; execution stopped without automatic replay");
  throw e;
 }finally{
  clearInterval(timer);o.signal?.removeEventListener("abort",outerAbort);await store.release(lease);
 }
}
export async function requestGoalControl(store:GoalStore,goalId:string,action:ControlAction):Promise<string>{
 const active=await store.active(goalId);
 if(active){try{process.kill(active.pid,0);}catch(e){if((e as NodeJS.ErrnoException).code==="ESRCH")throw Error("Goal owner stopped; explicitly recover its stale lease first");}
  await store.requestControl(active,action);return action==="pause"?"Pause requested. Inspect progress for the durable result.":"Cancellation requested. Inspect progress for the durable result.";}
 const lease=await store.claim(goalId);
 try{const g=await store.load(goalId);if(["completed","cancelled","needs_review"].includes(g.status))throw Error("Goal is terminal");
  markInterrupted(g,action==="pause"?"Paused by user.":"Cancelled by user.",action==="pause"?"paused":"cancelled");
  await store.save(g,lease);return action==="pause"?"Goal paused.":"Goal cancelled.";
 }finally{await store.release(lease);}
}
export async function retryGoalStage(store:GoalStore,goalId:string,stageId:string,approve:Approve):Promise<GoalRecord>{
 const lease=await store.claim(goalId);try{
  const g=await store.load(goalId);if(g.status==="cancelled"||g.status==="completed")throw Error("Goal is terminal");
  const s=g.stages.find(x=>x.id===stageId);
  if(!s||!["failed","blocked","interrupted"].includes(s.status)||!s.attempts.length)throw Error("Stage is not eligible for explicit retry");
  const t=goalTotals(g),b=g.workflow.budget;if(t.attempts>=b.maxStageRuns||t.reservedTokens>=b.maxReportedTokens||b.maxWallMs-t.reservedWallMs<1000)throw Error("Goal reservation budget exhausted");
  if(!await approve({title:"Review and requeue stage",detail:"Stage: "+stageId+"\nPrevious attempt may have modified files or run commands. Review its output and checkpoints and inspect the current workspace first. This does not restore files or replay operations. The next run requires a new stage approval.",risk:"write"}))throw Error("Retry declined");
  s.status="pending";delete s.reason;g.status="paused";g.reason="Explicitly requeued; run/resume to approve a new attempt.";await store.save(g,lease);return g;
 }finally{await store.release(lease);}
}
