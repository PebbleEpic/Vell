import {byteLength} from "../core/limits.js";
import {decodeSchedule,isOccurrence,timestamp,type Schedule} from "./schedule.js";
export const AUTOMATION_LIMITS=Object.freeze({
  jobs:256,
  runs:2_048,
  evidenceBytes:24*1024,
  nameBytes:120,
  maxChecks:3,
  checkTimeoutMs:30_000,
  dueBatch:10,
  leaseMs:30*60_000,
  databaseBytes:96*1024*1024
});
export type Action={kind:"inspect"}|{kind:"verify";checks:string[]};
export type JobState="active"|"paused"|"cancelled"|"completed";
export type RunStatus="running"|"passed"|"failed"|"incomplete"|"cancelled"|"interrupted";
export type Evidence = {
  kind:"inspect"|"verify"|"system";
  summary:string;
  facts:Record<string,unknown>;
};
export type Job = {
  id:string;
  name:string;
  schedule:Schedule;
  action:Action;
  state:JobState;
  nextAt:number|null;
  createdAt:number;
  updatedAt:number;
  revision:number;
};
export type Run={
  id:string;
  jobId:string;
  at:number;
  missed:number;
  status:RunStatus;
  startedAt:number;
  finishedAt:number|null;
  expiresAt:number;
  evidence:Evidence|null;
};
export type Claim={job:Job;run:Run;fence:string};
export type Due={job:Job;at:number;missed:number;next:number|null};
const validUUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
export function id(value:unknown):string{
  if(typeof value!=="string"||!validUUID.test(value))throw Error("Invalid automation ID");
  return value;
}
export function name(value:unknown):string{
  if(typeof value!=="string"||!value.length||byteLength(value)>AUTOMATION_LIMITS.nameBytes||
    value!==value.trim()||/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value))
    throw Error("Use a nonempty job name of at most 120 UTF-8 bytes without control characters");
  return value;
}
function object(v:unknown):Record<string,unknown>{
  if(!v||typeof v!=="object"||Array.isArray(v))throw Error("Invalid automation record");
  return v as Record<string,unknown>;
}
function exact(o:Record<string,unknown>,keys:string[]):void {
  if(Object.keys(o).length!==keys.length||keys.some(k=>!Object.hasOwn(o,k)))throw Error("Invalid automation record shape");
}
function boundedCount(v:unknown,max=Number.MAX_SAFE_INTEGER):number {
  if(typeof v!=="number"||!Number.isSafeInteger(v)||v<0||v>max)throw Error("Invalid automation count");
  return v;
}
export function parseAction(kind:string,args:string[]):Action {
  if(kind==="inspect"&&!args.length)return {kind:"inspect"};
  if(kind==="verify"&&args.length>=1&&args.length<=AUTOMATION_LIMITS.maxChecks&&
    args.every(a=>/^(test|build|lint|typecheck|check|format:check)$/u.test(a))&&new Set(args).size===args.length)
    return {kind:"verify",checks:[...args]};
  throw Error("Use inspect, or verify with 1–3 unique named checks: test, build, lint, typecheck, check, format:check");
}
export function decodeAction(v:unknown):Action{
  const o=object(v);
  if(o.kind==="inspect"){exact(o,["kind"]);return {kind:"inspect"};}
  if(o.kind==="verify"){
    exact(o,["kind","checks"]);
    if(!Array.isArray(o.checks)||!o.checks.every(c=>typeof c==="string"))throw Error("Invalid verification checks");
    return parseAction(o.kind,o.checks);
  }
  throw Error("Unknown automation action");
}
export function validateEvidence(v:unknown):Evidence {
  const o=object(v);exact(o,["kind","summary","facts"]);
  if(o.kind!=="inspect"&&o.kind!=="verify"&&o.kind!=="system")throw Error("Invalid evidence type");
  if(typeof o.summary!=="string"||byteLength(o.summary)>1024||/[\p{Cc}\p{Cf}]/u.test(o.summary))throw Error("Invalid evidence summary");
  const facts=object(o.facts);
  if(byteLength(JSON.stringify(o))>AUTOMATION_LIMITS.evidenceBytes)throw Error("Automation evidence exceeds cap");
  return {kind:o.kind,summary:o.summary,facts};
}
function boundedJson(v:unknown):unknown {
  if(typeof v!=="string"||byteLength(v)>AUTOMATION_LIMITS.evidenceBytes)throw Error("Invalid serialized automation record");
  return JSON.parse(v);
}
export function decodeJob(row:unknown):Job {
  const o=object(row),schedule=decodeSchedule(boundedJson(o.schedule)),action=decodeAction(boundedJson(o.action));
  if(o.state!=="active"&&o.state!=="paused"&&o.state!=="cancelled"&&o.state!=="completed")throw Error("Invalid job state");
  const next=o.next_at===null?null:timestamp(o.next_at);
  if(next!==null&&!isOccurrence(schedule,next))throw Error("Stored job cursor is off schedule");
  if((o.state==="active"&&next===null)||(o.state==="completed"&&next!==null))throw Error("Invalid job cursor/state");
  const createdAt=timestamp(o.created_at),updatedAt=timestamp(o.updated_at);
  if(updatedAt<createdAt)throw Error("Invalid job timestamps");
  return {id:id(o.id),name:name(o.name),schedule,action,state:o.state,nextAt:next,createdAt,updatedAt,revision:boundedCount(o.revision)};
}
const STATUSES:readonly RunStatus[]=["running","passed","failed","incomplete","cancelled","interrupted"];
export function decodeRun(row:unknown):Run{
  const o=object(row),status=STATUSES.find(s=>s===o.status);
  if(!status)throw Error("Invalid run state");
  const at=timestamp(o.at),started=timestamp(o.started_at),expires=timestamp(o.expires_at),finished=o.finished_at===null?null:timestamp(o.finished_at);
  if(started<at||expires<started||(finished!==null&&finished<started))throw Error("Invalid run timestamps");
  const evidence=o.evidence===null?null:validateEvidence(boundedJson(o.evidence));
  if(status==="running"?(finished!==null||evidence!==null):(finished===null||evidence===null))throw Error("Inconsistent run evidence state");
  return {id:id(o.id),jobId:id(o.job_id),at,missed:boundedCount(o.missed),status,startedAt:started,finishedAt:finished,expiresAt:expires,evidence};
}
