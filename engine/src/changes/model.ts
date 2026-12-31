import {createHash} from "node:crypto";
import {asObject,byteLength} from "../core/limits.js";
import {validRelative} from "../tools/workspace.js";

export const CHANGE_LIMITS=Object.freeze({
  files:8,
  hunksPerFile:16,
  hunksTotal:48,
  previewBytesTotal:96*1024,
  contentBytesTotal:1024*1024,
  journalBytes:8*1024*1024,
  records:512
});
export type FileState="pending"|"applying"|"applied"|"not_applied"|"rolling_back"|"rolled_back"|"conflict"|"uncertain";
export type RecordState="running"|"applied"|"unchanged"|"rolled_back"|"partial"|"uncertain"|"reconciled";
export type Observation="before"|"after"|"other"|"unavailable";
export type ObservedState={observation:Observation;observedHash?:string};
export type ChangeFile={path:string;beforeHash:string;afterHash:string;state:FileState;observation?:Observation;observedHash?:string};
export type ChangeRecord={
  version:1;
  id:string;
  state:RecordState;
  revision:number;
  ownerPid:number;
  startedAt:number;
  updatedAt:number;
  files:ChangeFile[];
};
export type ChangeSetResult={
  status:"applied"|"denied"|"cancelled"|"unchanged"|"rolled_back"|"partial"|"uncertain";
  id?:string;
  files:ChangeFile[];
  summary:string;
};
export const hashText=(s:string)=>createHash("sha256").update(s,"utf8").digest("hex");
const UUID=/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/u;
const HASH=/^[a-f\d]{64}$/u;
export function changeId(x:unknown):string{
  if(typeof x!=="string"||!UUID.test(x))throw Error("Invalid change-set ID");
  return x;
}
function integer(n:unknown,min=0):number{
  if(typeof n!=="number"||!Number.isSafeInteger(n)||n<min)throw Error("Invalid journal integer");
  return n;
}
const fileStates:readonly FileState[]=["pending","applying","applied","not_applied","rolling_back","rolled_back","conflict","uncertain"];
const recordStates:readonly RecordState[]=["running","applied","unchanged","rolled_back","partial","uncertain","reconciled"];
const observations:readonly Observation[]=["before","after","other","unavailable"];
const exact=(o:Record<string,unknown>,keys:readonly string[])=>{
  if(Object.keys(o).length!==keys.length||keys.some(k=>!Object.hasOwn(o,k)))throw Error("Unexpected journal fields");
};
function decodeFile(v:unknown):ChangeFile{
  const o=asObject(v);
  exact(o,["path","beforeHash","afterHash","state",...(Object.hasOwn(o,"observation")?["observation"]:[]),...(Object.hasOwn(o,"observedHash")?["observedHash"]:[])]);
  if(typeof o.path!=="string"||!validRelative(o.path)||typeof o.beforeHash!=="string"||!HASH.test(o.beforeHash)||typeof o.afterHash!=="string"||!HASH.test(o.afterHash)||o.beforeHash===o.afterHash)throw Error("Invalid journal file");
  const state=fileStates.find(x=>x===o.state);
  if(!state)throw Error("Invalid journal file state");
  const observation=observations.find(x=>x===o.observation);
  if(Object.hasOwn(o,"observation")&&!observation)throw Error("Invalid journal observation");
  const observedHash=typeof o.observedHash==="string"&&HASH.test(o.observedHash)?o.observedHash:undefined;
  if(Object.hasOwn(o,"observedHash")&&!observedHash)throw Error("Invalid observed hash");
  if(observation==="unavailable"&&observedHash||observation==="before"&&observedHash!==o.beforeHash||observation==="after"&&observedHash!==o.afterHash||
     observation==="other"&&(!observedHash||observedHash===o.beforeHash||observedHash===o.afterHash)||!observation&&observedHash)
    throw Error("Inconsistent observed hash");
  return {path:o.path,beforeHash:o.beforeHash,afterHash:o.afterHash,state,...(observation?{observation}:{}),...(observedHash?{observedHash}:{})};
}
export function pathKey(p:string):string {
  // Case-insensitive conflicts are disallowed on every platform. This also
  // avoids portability surprises when moving projects to Windows/macOS.
  return p.normalize("NFC").toLowerCase();
}
export function decodeRecord(v:unknown):ChangeRecord {
  const o=asObject(v);exact(o,["version","id","state","revision","ownerPid","startedAt","updatedAt","files"]);
  const state=recordStates.find(x=>x===o.state);
  if(o.version!==1||!state||!Array.isArray(o.files)||o.files.length<2||o.files.length>CHANGE_LIMITS.files)throw Error("Invalid change-set journal record");
  const files=o.files.map(decodeFile);
  if(new Set(files.map(f=>pathKey(f.path))).size!==files.length)throw Error("Duplicate change-set paths");
  const startedAt=integer(o.startedAt),updatedAt=integer(o.updatedAt);
  if(updatedAt<startedAt)throw Error("Invalid record timestamps");
  if(state==="applied"&&files.some(f=>f.state!=="applied"||f.observation!=="after"))throw Error("Inconsistent applied record");
  if(state==="rolled_back"&&files.some(f=>f.observation!=="before"))throw Error("Inconsistent restored record");
  if(state==="unchanged"&&files.some(f=>f.state!=="not_applied"||!f.observation))throw Error("Inconsistent no-dispatch record");
  if(state==="reconciled"&&files.some(f=>!f.observation))throw Error("Missing reconciliation evidence");
  return {version:1,id:changeId(o.id),state,revision:integer(o.revision),ownerPid:integer(o.ownerPid,1),startedAt,updatedAt,files};
}
export function encodeRecord(r:ChangeRecord):string{
  const s=JSON.stringify(decodeRecord(r));
  if(byteLength(s)>64*1024)throw Error("Change-set record exceeds storage limit");
  return s;
}
export function parseRecord(s:unknown):ChangeRecord{
  if(typeof s!=="string"||byteLength(s)>64*1024)throw Error("Invalid change-set record size");
  return decodeRecord(JSON.parse(s));
}
