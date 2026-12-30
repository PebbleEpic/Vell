import {constants as flags} from "node:fs";
import {mkdir,lstat,realpath,open,rename,link,unlink,opendir} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {createHash,randomUUID,randomBytes} from "node:crypto";
import {asObject,byteLength} from "./limits.js";
import {validateWorkflow,workflowText,type Workflow} from "./workflow.js";

export const GOAL_PHASES=["created","queued","waiting_for_approval","running","verifying","paused","needs_review","completed","failed","cancelled","interrupted","blocked"] as const;
export const STAGE_PHASES=["pending","waiting_for_approval","running","verifying","completed","failed","cancelled","interrupted","blocked"] as const;
export type GoalPhase=typeof GOAL_PHASES[number];export type StagePhase=typeof STAGE_PHASES[number];
export type ControlAction="pause"|"cancel";
export type CheckRecord={argv:string[];status:"pending"|"passed"|"failed"|"denied"|"interrupted";exitCode?:number|null;durationMs?:number;stdout?:string;stderr?:string};
export type Attempt={id:string;startedAt:string;finishedAt?:string;status:"running"|"verifying"|"completed"|"failed"|"interrupted"|"cancelled"|"blocked";sessionId:string;reservedTokens:number;reservedWallMs:number;reportedInput:number;reportedOutput:number;summary:string;reason?:string;changedPaths:string[];checks:CheckRecord[];toolOutcomes?:{ok:number;denied:number;error:number;cancelled:number}};
export type StageRecord={id:string;status:StagePhase;attempts:Attempt[];reason?:string};
export type GoalBinding={provider:string;model:string;endpointIdentity:string};
const revision=Symbol("goal-revision");
export type GoalRecord={version:1;id:string;workspace:string;createdAt:string;updatedAt:string;workflow:Workflow;status:GoalPhase;stages:StageRecord[];binding?:GoalBinding;reason?:string;[revision]?:string};
export type Lease={goalId:string;token:string;pid:number;createdAt:string};
const idPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const hash=(v:string|Uint8Array)=>createHash("sha256").update(v).digest("hex");
const now=()=>new Date().toISOString();
const MAX_RECORD=8*1024*1024;
const mutations=new Set<string>();
type Identity={dev:bigint;ino:bigint;size:bigint;mtimeNs:bigint;ctimeNs:bigint};
const same=(a:Identity,b:Identity)=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
const missing=(e:unknown)=>(e as NodeJS.ErrnoException).code==="ENOENT";
function id(v:unknown):string{if(typeof v!=="string"||!idPattern.test(v))throw Error("Invalid goal identifier");return v;}
function text(v:unknown,max=4096):string{if(typeof v!=="string"||byteLength(v)>max)throw Error("Invalid goal text");return v;}
function date(v:unknown):string{const t=text(v,40);if(!Number.isFinite(Date.parse(t)))throw Error("Invalid goal timestamp");return t;}
function count(v:unknown,max=Number.MAX_SAFE_INTEGER):number{if(typeof v!=="number"||!Number.isSafeInteger(v)||v<0||v>max)throw Error("Invalid goal count");return v;}
function status<T extends readonly string[]>(v:unknown,options:T):T[number]{if(typeof v!=="string"||!options.includes(v))throw Error("Invalid goal status");return v as T[number];}
function decodeAttempt(v:unknown):Attempt{
 const a=asObject(v),checks=a.checks,paths=a.changedPaths;
 if(!Array.isArray(checks)||checks.length>4||!Array.isArray(paths)||paths.length>32)throw Error("Invalid goal evidence");
 const outcomes=a.toolOutcomes===undefined?undefined:asObject(a.toolOutcomes);
 const result:Attempt={id:id(a.id),sessionId:id(a.sessionId),startedAt:date(a.startedAt),status:status(a.status,["running","verifying","completed","failed","interrupted","cancelled","blocked"] as const),
  reservedTokens:count(a.reservedTokens,250000),reservedWallMs:count(a.reservedWallMs,1800000),reportedInput:count(a.reportedInput),reportedOutput:count(a.reportedOutput),
  summary:text(a.summary,4096),changedPaths:paths.map(p=>text(p,1024)),checks:checks.map(c=>{
   const x=asObject(c);if(!Array.isArray(x.argv)||x.argv.length<1||x.argv.length>64)throw Error("Invalid goal check record");
   return {argv:x.argv.map(t=>text(t,4096)),status:status(x.status,["pending","passed","failed","denied","interrupted"] as const),...(x.exitCode===null?{exitCode:null}:x.exitCode!==undefined?{exitCode:count(x.exitCode,2147483647)}:{}),...(x.durationMs!==undefined?{durationMs:count(x.durationMs)}:{}),...(x.stdout!==undefined?{stdout:text(x.stdout,4096)}:{}),...(x.stderr!==undefined?{stderr:text(x.stderr,4096)}:{})};
  }),...(a.finishedAt!==undefined?{finishedAt:date(a.finishedAt)}:{}),...(a.reason!==undefined?{reason:text(a.reason,4096)}:{}),...(outcomes?{toolOutcomes:{ok:count(outcomes.ok),denied:count(outcomes.denied),error:count(outcomes.error),cancelled:count(outcomes.cancelled)}}:{})};
 if(result.reservedTokens<1||result.reservedWallMs<1000)throw Error("Invalid reserved goal budget");
 return result;
}
function decode(raw:unknown,workspace:string,goalId:string):GoalRecord{
 const x=asObject(raw);if(x.version!==1||x.id!==goalId||x.workspace!==workspace)throw Error("Goal does not belong to this workspace");
 const workflow=validateWorkflow(x.workflow);
 if(!Array.isArray(x.stages)||x.stages.length!==workflow.stages.length)throw Error("Invalid stage records");
 const stages:StageRecord[]=x.stages.map((v,i)=>{
  const s=asObject(v);if(s.id!==workflow.stages[i]!.id||!Array.isArray(s.attempts)||s.attempts.length>32)throw Error("Invalid stage identity");
  const attempts=s.attempts.map(decodeAttempt),ids=new Set(attempts.map(a=>a.id));if(ids.size!==attempts.length)throw Error("Duplicate attempt ID");
  const phase=status(s.status,STAGE_PHASES);
  if(phase==="completed"&&attempts.at(-1)?.status!=="completed")throw Error("Missing completed attempt");
  if(attempts.some((a,i)=>i!==attempts.length-1&&["running","verifying"].includes(a.status)))throw Error("Unfinished historical attempt");
  // Executable verification arguments must remain identical to reviewed spec.
  for(const a of attempts)if(a.checks.length>workflow.stages[i]!.verify.length||a.checks.some((c,j)=>JSON.stringify(c.argv)!==JSON.stringify(workflow.stages[i]!.verify[j])))throw Error("Verification records differ from workflow");
  return {id:s.id as string,status:phase,attempts,...(s.reason!==undefined?{reason:text(s.reason,4096)}:{})};
 });
 const binding=x.binding===undefined?undefined:asObject(x.binding);
 if(binding&&(typeof binding.endpointIdentity!=="string"||!/^[0-9a-f]{64}$/u.test(binding.endpointIdentity)))throw Error("Invalid provider binding");
 const result:GoalRecord={version:1,id:goalId,workspace,createdAt:date(x.createdAt),updatedAt:date(x.updatedAt),workflow,stages,status:status(x.status,GOAL_PHASES),...(binding?{binding:{provider:workflowText(binding.provider,128,"provider"),model:workflowText(binding.model,512,"model"),endpointIdentity:binding.endpointIdentity as string}}:{}),...(x.reason!==undefined?{reason:text(x.reason,4096)}:{})};
 const budget=goalTotals(result);
 if(budget.attempts>workflow.budget.maxStageRuns||budget.reservedTokens>workflow.budget.maxReportedTokens||budget.reservedWallMs>workflow.budget.maxWallMs)throw Error("Invalid persisted budget totals");
 for(const s of stages)if(s.status==="completed"&&workflow.stages.find(x=>x.id===s.id)!.dependsOn.some(d=>stages.find(z=>z.id===d)?.status!=="completed"))throw Error("Completed stage lacks completed prerequisites");
 if((result.status==="completed"||result.status==="needs_review")&&stages.some(s=>s.status!=="completed"))throw Error("Incomplete goal marked complete");
 if(stages.some(s=>s.attempts.length>0)&&!result.binding)throw Error("Missing goal provider binding");
 return result;
}
export function goalTotals(goal:GoalRecord){
 const attempts=goal.stages.flatMap(s=>s.attempts);
 return {attempts:attempts.length,reservedTokens:attempts.reduce((n,a)=>n+a.reservedTokens,0),reservedWallMs:attempts.reduce((n,a)=>n+a.reservedWallMs,0),
  reportedInput:attempts.reduce((n,a)=>n+a.reportedInput,0),reportedOutput:attempts.reduce((n,a)=>n+a.reportedOutput,0),verifiedChecks:attempts.flatMap(a=>a.checks).filter(c=>c.status==="passed").length};
}
export function markInterrupted(goal:GoalRecord,reason:string,phase:GoalPhase="interrupted"):void{
 for(const stage of goal.stages){
  if(stage.status==="waiting_for_approval"){stage.status="pending";stage.reason=reason;continue;}
  if(stage.status!=="running"&&stage.status!=="verifying")continue;
  stage.status=phase==="cancelled"?"cancelled":"interrupted";stage.reason=reason;
  const a=stage.attempts.at(-1);if(a){a.status=stage.status;a.finishedAt=now();a.reason=reason;for(const check of a.checks)if(check.status==="pending")check.status="interrupted";}
 }
 goal.status=phase;goal.reason=reason;
}
type Snapshot={raw:unknown;digest:string;identity:Identity};
export class GoalStore{
 private constructor(readonly directory:string,readonly workspace:string,private readonly directoryId:{dev:bigint;ino:bigint}){}
 static async open(workspace:string,base=process.env.VELL_GOAL_DIR??path.join(process.env.VELL_STATE_DIR??path.join(os.homedir(),".vell","state"),"goals")):Promise<GoalStore>{
  const dir=path.join(base,hash(workspace).slice(0,32));await mkdir(dir,{recursive:true,mode:0o700});
  const s=await lstat(dir,{bigint:true});if(!s.isDirectory()||s.isSymbolicLink())throw Error("Invalid goal directory");
  const canonical=await realpath(dir),c=await lstat(canonical,{bigint:true});if(c.dev!==s.dev||c.ino!==s.ino||!c.isDirectory())throw Error("Goal directory changed");
  return new GoalStore(canonical,workspace,{dev:s.dev,ino:s.ino});
 }
 private async checkDir(){const s=await lstat(this.directory,{bigint:true});if(!s.isDirectory()||s.isSymbolicLink()||s.dev!==this.directoryId.dev||s.ino!==this.directoryId.ino||await realpath(this.directory)!==this.directory)throw Error("Goal directory changed");}
 private path(goalId:string,suffix:string){return path.join(this.directory,id(goalId)+suffix);}
 private leaseFile(){return path.join(this.directory,"workspace.lease");}
 private recoveryGate(){return path.join(this.directory,"workspace.recover");}
 private async identity(file:string,max=MAX_RECORD):Promise<Identity|null>{
  try{const s=await lstat(file,{bigint:true});if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1n||s.size>BigInt(max))throw Error("Invalid goal state file");return s;}catch(e){if(missing(e))return null;throw e;}
 }
 private async snapshot(file:string,max=MAX_RECORD):Promise<Snapshot|null>{
  await this.checkDir();const i=await this.identity(file,max);if(!i)return null;
  const h=await open(file,flags.O_RDONLY|(flags.O_NOFOLLOW??0));
  try{
   const s=await h.stat({bigint:true});if(!s.isFile()||s.nlink!==1n||!same(i,s))throw Error("Goal state changed during open");
   const b=Buffer.alloc(Number(s.size)+1);let n=0;while(n<b.length){const r=await h.read(b,n,b.length-n,n);if(!r.bytesRead)break;n+=r.bytesRead;}
   const after=await h.stat({bigint:true}),named=await this.identity(file,max);await this.checkDir();
   if(!named||!same(s,after)||!same(after,named)||BigInt(n)!==after.size)throw Error("Goal state changed during read");
   return {raw:JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(b.subarray(0,n))),digest:hash(b.subarray(0,n)),identity:named};
  }finally{await h.close();}
 }
 private async persist(file:string,value:unknown,expected:Identity|null):Promise<string>{
  const body=JSON.stringify(value,null,2);if(byteLength(body)>MAX_RECORD)throw Error("Goal state limit reached");
  await this.checkDir();const temp=path.join(this.directory,".tmp-"+randomBytes(16).toString("hex"));
  try{
   const h=await open(temp,"wx",0o600);try{await h.writeFile(body,"utf8");await h.sync();}finally{await h.close();}
   await this.checkDir();const current=await this.identity(file);
   if(!!current!==!!expected||(current&&expected&&!same(current,expected)))throw Error("Goal state changed; operation stopped");
   if(expected)await rename(temp,file);else await link(temp,file);return hash(body);
  }finally{await unlink(temp).catch(()=>{});}
 }
 async create(spec:unknown):Promise<GoalRecord>{
  const workflow=validateWorkflow(spec),goalId=randomUUID(),t=now();
  const g:GoalRecord={version:1,id:goalId,workspace:this.workspace,createdAt:t,updatedAt:t,workflow,status:"created",stages:workflow.stages.map(s=>({id:s.id,status:"pending",attempts:[]}))};
  g[revision]=await this.persist(this.path(goalId,".json"),g,null);return g;
 }
 async load(goalId:string):Promise<GoalRecord>{
  const s=await this.snapshot(this.path(goalId,".json"));if(!s)throw Error("Goal not found");const g=decode(s.raw,this.workspace,goalId);g[revision]=s.digest;return g;
 }
 async resolve(prefix:string):Promise<string>{
  if(idPattern.test(prefix)){await this.load(prefix);return prefix;}
  if(!/^[0-9a-f]{8,32}$/u.test(prefix))throw Error("Use a full goal ID or unique 8+ hexadecimal prefix");
  await this.checkDir();const matches:string[]=[];let n=0;const dir=await opendir(this.directory);
  for await(const entry of dir){if(++n>10000)throw Error("Too many goal state entries; use the full ID");if(entry.isFile()&&entry.name.endsWith(".json")){const name=entry.name.slice(0,-5);if(idPattern.test(name)&&name.replaceAll("-","").startsWith(prefix))matches.push(name);}}
  if(matches.length!==1)throw Error(matches.length?"Ambiguous goal prefix":"Goal not found");return matches[0]!;
 }
 async list():Promise<GoalRecord[]>{
  await this.checkDir();const out:GoalRecord[]=[];let n=0,bytes=0;const dir=await opendir(this.directory);
  for await(const entry of dir){if(++n>1000||out.length>=100)break;if(!entry.isFile()||!entry.name.endsWith(".json")||!idPattern.test(entry.name.slice(0,-5)))continue;
   try{const g=await this.load(entry.name.slice(0,-5));bytes+=byteLength(JSON.stringify(g));if(bytes>16*1024*1024)break;out.push(g);}catch{/* invalid records are not adopted */}
  }return out.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)||a.id.localeCompare(b.id));
 }
 private async leaseSnapshot(goalId:string):Promise<{value:Lease;identity:Identity}|null>{
  const snap=await this.snapshot(this.leaseFile(),1024);if(!snap)return null;const l=asObject(snap.raw);
  if(l.workspace!==this.workspace||typeof l.pid!=="number"||!Number.isSafeInteger(l.pid)||l.pid<1)throw Error("Invalid goal lease");
  if(id(l.goalId)!==goalId)return null;
  return {value:{goalId,token:id(l.token),pid:l.pid,createdAt:date(l.createdAt)},identity:snap.identity};
 }
 async active(goalId:string):Promise<Lease|null>{await this.load(goalId);return (await this.leaseSnapshot(goalId))?.value??null;}
 async claim(goalId:string):Promise<Lease>{
  await this.load(goalId);const gate=this.recoveryGate();
  if(await this.identity(gate,1024))throw Error("Goal recovery in progress");
  const l:Lease={goalId,token:randomUUID(),pid:process.pid,createdAt:now()};
  try{await this.persist(this.leaseFile(),{...l,workspace:this.workspace},null);}catch{throw Error("Workspace has an active or stale goal lease. Inspect goals and explicitly recover the owner after its process stops.");}
  if(await this.identity(gate,1024)){await this.release(l);throw Error("Goal recovery in progress");}return l;
 }
 private async assertLease(lease:Lease){const current=await this.leaseSnapshot(lease.goalId);if(!current||current.value.token!==lease.token||current.value.pid!==lease.pid)throw Error("Goal execution lease lost");}
 async save(goal:GoalRecord,lease:Lease):Promise<void>{
  if(goal.id!==lease.goalId||goal.workspace!==this.workspace)throw Error("Invalid goal lease scope");
  const file=this.path(goal.id,".json");if(mutations.has(file))throw Error("Concurrent goal state write refused");
  mutations.add(file);try{
   await this.assertLease(lease);const before=await this.snapshot(file);
   if(!before||before.digest!==goal[revision])throw Error("Goal was changed; reopen instead of overwriting");
   const stored=decode({...goal,updatedAt:now()},this.workspace,goal.id);
   await this.assertLease(lease);const digest=await this.persist(file,stored,before.identity);goal.updatedAt=stored.updatedAt;goal[revision]=digest;
  }finally{mutations.delete(file);}
 }
 async release(lease:Lease):Promise<void>{
  await this.assertLease(lease);await unlink(this.leaseFile());await unlink(this.controlPath(lease)).catch(()=>{});
 }
 private controlPath(lease:Lease){return this.path(lease.goalId,".control-"+id(lease.token));}
 async requestControl(lease:Lease,action:ControlAction):Promise<void>{
  await this.assertLease(lease);
  const file=this.controlPath(lease);
  if(await this.identity(file,1024))throw Error("A control request is already pending");
  await this.persist(file,{goalId:lease.goalId,token:lease.token,action},null);
 }
 async control(lease:Lease):Promise<ControlAction|null>{
  await this.assertLease(lease);const record=await this.snapshot(this.controlPath(lease),1024);if(!record)return null;
  const x=asObject(record.raw);if(x.goalId!==lease.goalId||x.token!==lease.token)throw Error("Control request scope mismatch");
  return status(x.action,["pause","cancel"] as const);
 }
 /** Explicit stale lease recovery. Abort rather than reclaim a live/unknown
  * process; a surviving recovery lock requires operator inspection. */
 async recover(goalId:string):Promise<GoalRecord>{
  const gate=this.recoveryGate();await this.persist(gate,{pid:process.pid,at:now()},null);
  try{
   const stale=await this.leaseSnapshot(goalId);if(!stale)throw Error("No stale goal lease");
   try{process.kill(stale.value.pid,0);throw Error("Goal owner may still be running; refuse recovery");}
   catch(e){if((e as NodeJS.ErrnoException).code!=="ESRCH")throw Error("Goal owner is running or cannot be confirmed stopped");}
   const goal=await this.load(goalId);
   if(["queued","waiting_for_approval","running","verifying"].includes(goal.status)){
    markInterrupted(goal,"Recovered after an interrupted process. Inspect possible effects; explicit retry required for unfinished stages.");
    // The stale lease remains until safe state is durably written. This recovery
    // gate prevents any fresh claim from racing the old lease removal.
    await this.save(goal,stale.value);
   }
   await this.assertLease(stale.value);await unlink(this.leaseFile());await unlink(this.controlPath(stale.value)).catch(()=>{});
   return goal;
  }finally{await unlink(gate).catch(()=>{});}
 }
}
