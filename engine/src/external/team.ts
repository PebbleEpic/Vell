/**
 * User-declared, versioned hybrid orchestration with review-oriented roles.
 * A role is not a sandbox: installed OpenCode retains its OS authority.
 * The scheduler never starts a CLI itself or discovers/executes repo configs.
 * The explicitly supplied executor callback selects the audited adapter.
 */
import {performance} from "node:perf_hooks";
import {asObject,byteLength,safeTerminal} from "../core/limits.js";
import {DELEGATE_ROLES,type DelegateRole} from "../core/delegation.js";
import type {Usage} from "../core/types.js";

export const TEAM_EXECUTORS=["native","codex","claude","opencode"] as const;
export type TeamExecutor=typeof TEAM_EXECUTORS[number];
export const TEAM_LIMITS=Object.freeze({
  jobs:8, concurrency:8, taskBytes:4*1024, summaryJsonBytes:2*1024, predecessorJsonBytes:3584,
  defaultDeadlineMs:300_000, maximumDeadlineMs:3_600_000, defaultJobTimeoutMs:120_000, maximumJobTimeoutMs:300_000,
});
export type TeamJob={
  id:string;executor:TeamExecutor;provider:string;model?:string;
  role:DelegateRole;task:string;dependsOn:string[];timeoutMs:number;
};
export type TeamConfig={version:1;concurrency:number;deadlineMs:number;jobs:TeamJob[]};
export type TeamRoute={jobId:string;executor:TeamExecutor;provider:string;model?:string};
export type TeamPredecessor=TeamRoute&{summary:string};
export type TeamHandoff={from:TeamRoute;to:TeamRoute;summary:string};
export type TeamExecutionInput={task:string;predecessors:TeamPredecessor[]};
export type TeamExecutionResult={ok:boolean;summary:string;reason?:string;usage?:Usage};
export type TeamJobStatus="queued"|"running"|"completed"|"failed"|"blocked"|"cancelled"|"timed-out";
export type TeamJobResult=TeamRoute&{
  role:DelegateRole;status:Exclude<TeamJobStatus,"queued"|"running">;durationMs:number;
  summary?:string;reason?:string;usage?:Usage;
};
export type TeamEvent=
  | ({type:"job";role:DelegateRole;status:TeamJobStatus;durationMs?:number;reason?:string}&TeamRoute)
  | {type:"handoff";fromJobId:string;toJobId:string;status:"awaiting-approval"|"approved"|"denied"|"cancelled"|"failed"};
export type TeamRunReport={ok:boolean;jobs:TeamJobResult[];usage:Usage;usageReports:number;reason?:string};
export type TeamOptions={
  config:unknown;
  execute:(job:TeamJob,input:TeamExecutionInput,signal:AbortSignal)=>Promise<TeamExecutionResult>;
  approveHandoff:(handoff:TeamHandoff,signal:AbortSignal)=>Promise<boolean>;
  signal?:AbortSignal;redact?:(s:string)=>string;onEvent?:(event:TeamEvent)=>void;
};

const validId=(value:unknown):value is string=>typeof value==="string"&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/u.test(value);
const validProvider=(value:unknown):value is string=>typeof value==="string"&&/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,63}$/u.test(value);
const validModel=(value:unknown):value is string=>typeof value==="string"&&/^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,255}$/u.test(value);
function boundedInteger(value:unknown,fallback:number,min:number,max:number,label:string):number{
  if(value===undefined)return fallback;
  if(typeof value!=="number"||!Number.isInteger(value)||value<min||value>max)throw Error("Invalid "+label+" ("+min+"–"+max+")");
  return value;
}
function exactKeys(value:Record<string,unknown>,keys:readonly string[],label:string):void{
  if(Object.keys(value).some(key=>!keys.includes(key)))throw Error("Unknown "+label+" field");
}

/** Strictly validate input data; no shell, executable path, API key or env field. */
export function validateTeamConfig(raw:unknown):TeamConfig{
  const config=asObject(raw);
  exactKeys(config,["version","concurrency","deadlineMs","jobs"],"team config");
  if(config.version!==1)throw Error("Unsupported team config version");
  const concurrency=boundedInteger(config.concurrency,2,1,TEAM_LIMITS.concurrency,"team concurrency");
  const deadlineMs=boundedInteger(config.deadlineMs,TEAM_LIMITS.defaultDeadlineMs,1000,TEAM_LIMITS.maximumDeadlineMs,"team deadlineMs");
  if(!Array.isArray(config.jobs)||config.jobs.length<1||config.jobs.length>TEAM_LIMITS.jobs)
    throw Error("Expected one to eight team jobs");
  const ids=new Set<string>();
  const jobs:Array<TeamJob>=[];
  for(const rawJob of config.jobs){
    const job=asObject(rawJob);
    exactKeys(job,["id","executor","provider","model","role","task","dependsOn","timeoutMs"],"team job");
    if(!validId(job.id)||ids.has(job.id))throw Error("Invalid or duplicate team job ID");
    if(typeof job.executor!=="string"||!TEAM_EXECUTORS.includes(job.executor as TeamExecutor))throw Error("Unsupported team executor");
    if(!validProvider(job.provider))throw Error("Invalid team provider");
    if(job.model!==undefined&&!validModel(job.model))throw Error("Invalid team model");
    if(typeof job.role!=="string"||!DELEGATE_ROLES.includes(job.role as DelegateRole))throw Error("Unsupported team role (read-only only)");
    if(typeof job.task!=="string"||!job.task.trim()||byteLength(job.task)>TEAM_LIMITS.taskBytes||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(job.task)||/\r(?!\n)/u.test(job.task))
      throw Error("Invalid team task (nonempty, at most 4 KiB, no hidden controls)");
    const rawDeps=job.dependsOn===undefined?[]:job.dependsOn;
    if(!Array.isArray(rawDeps)||rawDeps.length>=TEAM_LIMITS.jobs||rawDeps.some(id=>!validId(id)||id===job.id)||new Set(rawDeps).size!==rawDeps.length)
      throw Error("Invalid or duplicate team dependencies");
    const timeoutMs=boundedInteger(job.timeoutMs,Math.min(deadlineMs,TEAM_LIMITS.defaultJobTimeoutMs),1000,TEAM_LIMITS.maximumJobTimeoutMs,"job timeoutMs");
    jobs.push({
      id:job.id,executor:job.executor as TeamExecutor,provider:job.provider,
      ...(job.model===undefined?{}:{model:job.model as string}),
      role:job.role as DelegateRole,task:job.task,dependsOn:[...rawDeps] as string[],timeoutMs,
    });
    ids.add(job.id);
  }
  const index=new Map(jobs.map(job=>[job.id,job]));
  for(const job of jobs)for(const id of job.dependsOn)if(!index.has(id))throw Error("Unknown team dependency: "+id);
  const visiting=new Set<string>(),visited=new Set<string>();
  function visit(id:string):void{
    if(visited.has(id))return;
    if(visiting.has(id))throw Error("Team dependency cycle");
    visiting.add(id);
    for(const dep of index.get(id)!.dependsOn)visit(dep);
    visiting.delete(id);visited.add(id);
  }
  for(const job of jobs)visit(job.id);
  return {version:1,concurrency,deadlineMs,jobs};
}

function route(job:TeamJob):TeamRoute{return {jobId:job.id,executor:job.executor,provider:job.provider,...(job.model===undefined?{}:{model:job.model})};}
/** Installed CLI accounts/endpoints are not proved equal by a provider label. */
function needsHandoff(from:TeamRoute,to:TeamRoute):boolean{
  return from.executor!=="native"||to.executor!=="native"||from.provider!==to.provider||from.model!==to.model;
}
function fitJson(text:string,max:number):string{
  if(byteLength(JSON.stringify(text))<=max)return text;
  const marker="\n[truncated]";
  // All internal allocations exceed the marker; keep function robust anyway.
  if(max<byteLength(JSON.stringify(marker)))return "";
  let result="",size=byteLength(JSON.stringify(marker));
  for(const ch of text){const cost=byteLength(JSON.stringify(ch))-2;if(size+cost>max)break;result+=ch;size+=cost;}
  return result+marker;
}
function fitText(text:string,max:number):string{
  if(byteLength(text)<=max)return text;
  const marker="\n[truncated]";
  let result="",size=byteLength(marker);
  for(const ch of text){const cost=byteLength(ch);if(size+cost>max)break;result+=ch;size+=cost;}
  return result+marker;
}
function elapsed(started:number):number{return Math.max(0,Math.round(performance.now()-started));}
function validUsage(value:unknown):value is Usage{
  if(!value||typeof value!=="object")return false;
  const u=value as Usage;
  return Number.isSafeInteger(u.input)&&u.input>=0&&Number.isSafeInteger(u.output)&&u.output>=0;
}
function deadline(ms:number){
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(Error("Deadline exceeded")),ms);
  return {signal:controller.signal,close:()=>clearTimeout(timer)};
}
type PermissionDecision="approved"|"denied"|"cancelled";

/** Run the validated DAG. Executors and approval callbacks must honor their signal. */
export async function runTeam(options:TeamOptions):Promise<TeamRunReport>{
  const config=validateTeamConfig(options.config);
  if(typeof options.execute!=="function"||typeof options.approveHandoff!=="function")
    throw Error("Team requires explicit executor and handoff approval callbacks");
  const {jobs}=config,redact=options.redact??((text:string)=>text);
  const clean=(text:string,max:number)=>fitJson(safeTerminal(redact(text)),max);
  const errorReason=(error:unknown)=>clean(error instanceof Error?error.message:"Team scheduler failure",512);
  const controller=new AbortController(),globalDeadline=deadline(config.deadlineMs);
  const signal=AbortSignal.any([controller.signal,globalDeadline.signal,...(options.signal?[options.signal]:[])]);
  const index=new Map(jobs.map(job=>[job.id,job]));
  const pending=new Set(jobs.map(j=>j.id)),active=new Map<string,Promise<void>>(),finished=new Map<string,TeamJobResult>();
  const usage:Usage={input:0,output:0};let usageReports=0;
  let failure:string|undefined;
  let approvalTail:Promise<void>=Promise.resolve();

  function globalTimedOut():boolean{return globalDeadline.signal.aborted&&signal.reason===globalDeadline.signal.reason;}
  function abortReason():string{return globalTimedOut()?"Team deadline exceeded":controller.signal.aborted&&signal.reason===controller.signal.reason?failure??"Team scheduler failure":"Team cancelled";}
  function stop(error:unknown){if(!failure)failure=errorReason(error);controller.abort(Error(failure));}
  function notify(event:TeamEvent){try{options.onEvent?.(event);}catch(error){stop(error);}}
  function complete(job:TeamJob,status:TeamJobResult["status"],durationMs:number,extra:{summary?:string;reason?:string;usage?:Usage}={}){
    pending.delete(job.id);
    const result:TeamJobResult={...route(job),role:job.role,status,durationMs,...extra};
    finished.set(job.id,result);
    notify({type:"job",...route(job),role:job.role,status,durationMs,...(extra.reason?{reason:extra.reason}:{})});
  }

  function approval(handoff:TeamHandoff,jobSignal:AbortSignal):Promise<PermissionDecision>{
    // The edge's exact redacted summary is fixed before invoking the callback.
    // Only pass frozen copies; mutation cannot substitute a different summary.
    const immutable=Object.freeze({...handoff,from:Object.freeze({...handoff.from}),to:Object.freeze({...handoff.to})});
    let started=false;
    const operation=approvalTail.then(async():Promise<PermissionDecision>=>{
      if(jobSignal.aborted)return "cancelled";
      started=true;
      notify({type:"handoff",fromJobId:immutable.from.jobId,toJobId:immutable.to.jobId,status:"awaiting-approval"});
      if(jobSignal.aborted){notify({type:"handoff",fromJobId:immutable.from.jobId,toJobId:immutable.to.jobId,status:"cancelled"});return "cancelled";}
      let yes:boolean;
      try{yes=await options.approveHandoff(immutable,jobSignal);}
      catch(error){if(jobSignal.aborted)yes=false;else {notify({type:"handoff",fromJobId:immutable.from.jobId,toJobId:immutable.to.jobId,status:"failed"});throw error;}}
      const status:PermissionDecision=jobSignal.aborted?"cancelled":yes===true?"approved":"denied";
      notify({type:"handoff",fromJobId:immutable.from.jobId,toJobId:immutable.to.jobId,status});
      return status;
    });
    approvalTail=operation.then(()=>{},()=>{});
    // A cancelled waiter must not keep its job alive behind an unrelated modal.
    // We still await an approval already started; the caller must close it on
    // abort. The queue slot is never released early while a modal is active.
    let onAbort:()=>void=()=>{};
    const cancelled=new Promise<PermissionDecision>(resolve=>{
      onAbort=()=>{if(!started)resolve("cancelled");};
      if(jobSignal.aborted)onAbort();
      else jobSignal.addEventListener("abort",onAbort,{once:true});
    });
    return Promise.race([operation,cancelled]).finally(()=>jobSignal.removeEventListener("abort",onAbort));
  }

  function predecessorEvidence(job:TeamJob):TeamPredecessor[]{
    const evidence=job.dependsOn.map(id=>({...route(index.get(id)!),summary:""}));
    if(!evidence.length)return evidence;
    const available=Math.max(0,TEAM_LIMITS.predecessorJsonBytes-byteLength(JSON.stringify(evidence)));
    const each=Math.floor(available/evidence.length);
    for(const item of evidence)item.summary=fitJson(finished.get(item.jobId)!.summary??"",each+2);
    return evidence;
  }

  function launch(job:TeamJob){
    pending.delete(job.id);
    const started=performance.now(),jobDeadline=deadline(job.timeoutMs);
    const jobSignal=AbortSignal.any([signal,jobDeadline.signal]);
    const interruption=():{status:"cancelled"|"timed-out";reason:string}=>{
      if(jobDeadline.signal.aborted&&jobSignal.reason===jobDeadline.signal.reason)return {status:"timed-out",reason:"Specialist job deadline exceeded"};
      return {status:globalTimedOut()?"timed-out":"cancelled",reason:abortReason()};
    };
    const interrupted=()=>{const result=interruption();complete(job,result.status,elapsed(started),{reason:result.reason});};
    const task=Promise.resolve().then(async()=>{
      let measured:Usage|undefined;
      try{
        if(jobSignal.aborted){interrupted();return;}
        const predecessors=predecessorEvidence(job);
        for(const predecessor of predecessors){
          const from=route(index.get(predecessor.jobId)!),to=route(job);
          if(!needsHandoff(from,to))continue;
          const decision=await approval({from,to,summary:predecessor.summary},jobSignal);
          if(jobSignal.aborted||decision==="cancelled"){interrupted();return;}
          if(decision!=="approved"){
            complete(job,"blocked",elapsed(started),{reason:"Cross-route handoff denied from "+from.jobId});
            return;
          }
        }
        if(jobSignal.aborted){interrupted();return;}
        // Pass a sanitized copy of the explicit task, never raw parent history.
        // The receiver gets only approved predecessor summaries; no source
        // transcripts, tokens, credentials, or arbitrary executor arguments.
        const safeTask=fitText(safeTerminal(redact(job.task)),TEAM_LIMITS.taskBytes);
        if(!safeTask.trim())throw Error("Team task is empty after redaction");
        const executionJob:TeamJob={...job,task:safeTask,dependsOn:[...job.dependsOn]};
        const input:TeamExecutionInput={task:safeTask,predecessors:predecessors.map(item=>({...item}))};
        const raw=await options.execute(executionJob,input,jobSignal);
        // Usage may be returned after cancellation; retain measured values, not
        // fabricated costs. Never interpret it as a hard token cap.
        if(validUsage(raw?.usage)&&Number.isSafeInteger(usage.input+raw.usage.input)&&Number.isSafeInteger(usage.output+raw.usage.output)){
          measured={input:raw.usage.input,output:raw.usage.output};usage.input+=measured.input;usage.output+=measured.output;usageReports++;
        }
        if(jobSignal.aborted){
          const result=interruption();
          complete(job,result.status,elapsed(started),{reason:result.reason,...(measured?{usage:measured}:{})});
          return;
        }
        if(!raw||typeof raw.ok!=="boolean"||typeof raw.summary!=="string"||
          (raw.reason!==undefined&&typeof raw.reason!=="string"))throw Error("Malformed team executor result");
        const summary=clean(raw.summary,TEAM_LIMITS.summaryJsonBytes);
        if(raw.ok&&!summary.trim())throw Error("Executor completed without a summary");
        const outcome=raw.ok?"completed":"failed";
        const reason=raw.reason?clean(raw.reason,512):raw.ok?undefined:"Executor reported failure";
        complete(job,outcome,elapsed(started),{summary,...(reason?{reason}:{}),...(measured?{usage:measured}:{})});
      }catch(error){
        if(jobSignal.aborted){interrupted();return;}
        complete(job,"failed",elapsed(started),{reason:errorReason(error),...(measured?{usage:measured}:{})});
      }
    }).finally(()=>{jobDeadline.close();active.delete(job.id);});
    active.set(job.id,task);
    notify({type:"job",...route(job),role:job.role,status:"running"});
  }

  try{
    for(const job of jobs)notify({type:"job",...route(job),role:job.role,status:"queued"});
    while(pending.size||active.size){
      if(signal.aborted){
        for(const job of jobs)if(pending.has(job.id))complete(job,"cancelled",0,{reason:abortReason()+" before admission"});
      }else{
        let changed=true;
        while(changed&&!signal.aborted){
          changed=false;
          for(const job of jobs)if(pending.has(job.id)){
            const blockers=job.dependsOn.filter(id=>finished.has(id)&&finished.get(id)!.status!=="completed");
            if(blockers.length){complete(job,"blocked",0,{reason:"Prerequisite did not complete: "+blockers.join(", ")});changed=true;}
          }
        }
        if(!signal.aborted)for(const job of jobs){
          if(active.size>=config.concurrency||signal.aborted)break;
          if(pending.has(job.id)&&job.dependsOn.every(id=>finished.get(id)?.status==="completed"))launch(job);
        }
      }
      if(active.size)await Promise.race(active.values());
      else if(pending.size&&!signal.aborted)stop(Error("No ready jobs after validated team graph"));
    }
    const results=jobs.map(job=>finished.get(job.id)!);
    return {ok:!signal.aborted&&results.every(job=>job.status==="completed"),jobs:results,usage:{...usage},usageReports,
      ...(signal.aborted?{reason:abortReason()}:{})};
  }finally{globalDeadline.close();}
}
