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
export type ObservedState={observation:Observation;observedHash?:string;observedIdentity?:string};
export type WriteIntent={phase:"reserved"|"staged";tempName:string;parentIdentity:string;expectedIdentity:string;stagedIdentity?:string};
export type ChangeFile={
  path:string;beforeHash:string;afterHash:string;state:FileState;observation?:Observation;observedHash?:string;observedIdentity?:string;
  beforeIdentity?:string;applyIntent?:WriteIntent;afterIdentity?:string;rollbackIntent?:WriteIntent;restoredIdentity?:string;
};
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
const IDENTITY=/^\d+:\d+:\d+:\d+:1:-?\d+:-?\d+$/u;
const PARENT=/^\d+:\d+$/u;
export const TEMP_NAME=/^\.vell-change-[a-f0-9]{32}\.tmp$/u;
export function changeId(x:unknown):string{
  if(typeof x!=="string"||!UUID.test(x))throw Error("Invalid change-set ID");
  return x;
}
function integer(n:unknown,min=0):number{
  if(typeof n!=="number"||!Number.isSafeInteger(n)||n<min)throw Error("Invalid journal integer");
  return n;
}
function readIdentity(x:unknown,pattern=IDENTITY):string{
  if(typeof x!=="string"||x.length>180||!pattern.test(x))throw Error("Invalid journal file identity");
  return x;
}
const fileStates:readonly FileState[]=["pending","applying","applied","not_applied","rolling_back","rolled_back","conflict","uncertain"];
const recordStates:readonly RecordState[]=["running","applied","unchanged","rolled_back","partial","uncertain","reconciled"];
const observations:readonly Observation[]=["before","after","other","unavailable"];
const exact=(o:Record<string,unknown>,keys:readonly string[])=>{
  if(Object.keys(o).length!==keys.length||keys.some(k=>!Object.hasOwn(o,k)))throw Error("Unexpected journal fields");
};
const optional=(o:Record<string,unknown>,keys:string[])=>keys.filter(k=>Object.hasOwn(o,k));
function decodeIntent(x:unknown):WriteIntent{
  const o=asObject(x);
  exact(o,["phase","tempName","parentIdentity","expectedIdentity",...optional(o,["stagedIdentity"])]);
  if((o.phase!=="reserved"&&o.phase!=="staged")||typeof o.tempName!=="string"||!TEMP_NAME.test(o.tempName))throw Error("Invalid prepared-write intent");
  if((o.phase==="staged")!==Object.hasOwn(o,"stagedIdentity"))throw Error("Inconsistent stage receipt");
  return {phase:o.phase,tempName:o.tempName,parentIdentity:readIdentity(o.parentIdentity,PARENT),expectedIdentity:readIdentity(o.expectedIdentity),...(o.phase==="staged"?{stagedIdentity:readIdentity(o.stagedIdentity)}:{})};
}
function decodeFile(v:unknown):ChangeFile{
  const o=asObject(v);
  exact(o,["path","beforeHash","afterHash","state",...optional(o,["observation","observedHash","observedIdentity","beforeIdentity","applyIntent","afterIdentity","rollbackIntent","restoredIdentity"])]);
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
  const observedIdentity=Object.hasOwn(o,"observedIdentity")?readIdentity(o.observedIdentity):undefined;
  if(observedIdentity&&(!observation||observation==="unavailable"||!observedHash))throw Error("Inconsistent observed identity");
  const beforeIdentity=Object.hasOwn(o,"beforeIdentity")?readIdentity(o.beforeIdentity):undefined;
  const afterIdentity=Object.hasOwn(o,"afterIdentity")?readIdentity(o.afterIdentity):undefined;
  const restoredIdentity=Object.hasOwn(o,"restoredIdentity")?readIdentity(o.restoredIdentity):undefined;
  const applyIntent=Object.hasOwn(o,"applyIntent")?decodeIntent(o.applyIntent):undefined;
  const rollbackIntent=Object.hasOwn(o,"rollbackIntent")?decodeIntent(o.rollbackIntent):undefined;
  const stable=(s:string)=>s.split(":").slice(0,6).join(":");
  if(applyIntent&&applyIntent.expectedIdentity!==beforeIdentity||rollbackIntent&&rollbackIntent.expectedIdentity!==afterIdentity||
    afterIdentity&&(!applyIntent?.stagedIdentity||stable(applyIntent.stagedIdentity)!==stable(afterIdentity))||
    restoredIdentity&&(!rollbackIntent?.stagedIdentity||stable(rollbackIntent.stagedIdentity)!==stable(restoredIdentity)))throw Error("Inconsistent write ownership receipt");
  if(beforeIdentity&&(state==="applying"&&!applyIntent||state==="rolling_back"&&!rollbackIntent||["applied","rolling_back","rolled_back"].includes(state)&&!afterIdentity||state==="rolled_back"&&!restoredIdentity||
    state==="pending"&&(applyIntent||afterIdentity||rollbackIntent||restoredIdentity)||
    afterIdentity&&!["applied","rolling_back","rolled_back","conflict","uncertain"].includes(state)||
    (rollbackIntent||restoredIdentity)&&!["rolling_back","rolled_back","conflict","uncertain"].includes(state)))throw Error("Missing or premature ownership receipt");
  return {path:o.path,beforeHash:o.beforeHash,afterHash:o.afterHash,state,...(observation?{observation}:{}),...(observedHash?{observedHash}:{}),...(observedIdentity?{observedIdentity}:{}),
    ...(beforeIdentity?{beforeIdentity}:{}),...(applyIntent?{applyIntent}:{}),...(afterIdentity?{afterIdentity}:{}),...(rollbackIntent?{rollbackIntent}:{}),...(restoredIdentity?{restoredIdentity}:{})};
}
export function pathKey(p:string):string {
  return p.normalize("NFC").toLowerCase();
}
export function decodeRecord(v:unknown):ChangeRecord {
  const o=asObject(v);exact(o,["version","id","state","revision","ownerPid","startedAt","updatedAt","files"]);
  const state=recordStates.find(x=>x===o.state);
  if(o.version!==1||!state||!Array.isArray(o.files)||o.files.length<2||o.files.length>CHANGE_LIMITS.files)throw Error("Invalid change-set journal record");
  const files=o.files.map(decodeFile);
  if(new Set(files.map(f=>pathKey(f.path))).size!==files.length)throw Error("Duplicate change-set paths");
  const tempNames=files.flatMap(f=>[f.applyIntent?.tempName,f.rollbackIntent?.tempName].filter(Boolean));
  if(new Set(tempNames).size!==tempNames.length)throw Error("Duplicate stage name");
  const startedAt=integer(o.startedAt),updatedAt=integer(o.updatedAt);
  if(updatedAt<startedAt)throw Error("Invalid record timestamps");
  if(state==="applied"&&files.some(f=>f.state!=="applied"||f.observation!=="after"))throw Error("Inconsistent applied record");
  if(state==="rolled_back"&&files.some(f=>f.observation!=="before"||!["rolled_back","not_applied"].includes(f.state)))throw Error("Inconsistent restored record");
  if(state==="unchanged"&&files.some(f=>f.state!=="not_applied"||!f.observation))throw Error("Inconsistent no-dispatch record");
  if(["partial","uncertain"].includes(state)&&files.some(f=>!f.observation||["pending","applying","rolling_back"].includes(f.state)))throw Error("Incomplete terminal evidence");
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

const allowedSteps:Record<FileState,readonly FileState[]>={
  pending:["pending","applying","not_applied","uncertain"],applying:["applying","applied","not_applied","conflict","uncertain"],
  applied:["applied","rolling_back","conflict"],not_applied:["not_applied"],
  rolling_back:["rolling_back","rolled_back","conflict","uncertain"],rolled_back:["rolled_back","conflict"],
  conflict:["conflict"],uncertain:["uncertain"]
};
function intentFollows(previous:WriteIntent|undefined,next:WriteIntent|undefined,canAdd:boolean):boolean{
  if(!previous)return !next||canAdd&&next.phase==="reserved";
  if(!next||previous.tempName!==next.tempName||previous.parentIdentity!==next.parentIdentity||previous.expectedIdentity!==next.expectedIdentity)return false;
  return previous.phase==="reserved"||next.phase==="staged"&&previous.stagedIdentity===next.stagedIdentity;
}
/** Only an executing owner can advance a running record; reconciliation is a
 * separate, read-only acknowledgment path that preserves historical states. */
export function validateTransition(previous:ChangeRecord,next:ChangeRecord):void{
  if(previous.state!=="running"||next.state==="reconciled"||next.ownerPid!==previous.ownerPid||next.startedAt!==previous.startedAt||
    next.id!==previous.id||next.revision!==previous.revision||next.files.length!==previous.files.length)throw Error("Invalid change-set record transition");
  for(let i=0;i<previous.files.length;i++){
    const a=previous.files[i]!,b=next.files[i]!;
    if(a.afterIdentity===undefined&&b.afterIdentity!==undefined&&(b.observation!=="after"||b.observedIdentity!==b.afterIdentity)||
      a.restoredIdentity===undefined&&b.restoredIdentity!==undefined&&(b.observation!=="before"||b.observedIdentity!==b.restoredIdentity))throw Error("New write receipt does not match observed state");
    if(a.path!==b.path||a.beforeHash!==b.beforeHash||a.afterHash!==b.afterHash||a.beforeIdentity!==b.beforeIdentity||!allowedSteps[a.state].includes(b.state)||
      !intentFollows(a.applyIntent,b.applyIntent,b.state==="applying")||!intentFollows(a.rollbackIntent,b.rollbackIntent,b.state==="rolling_back")||
      a.afterIdentity!==undefined&&a.afterIdentity!==b.afterIdentity||a.restoredIdentity!==undefined&&a.restoredIdentity!==b.restoredIdentity||
      a.afterIdentity===undefined&&b.afterIdentity!==undefined&&!["applied","uncertain"].includes(b.state)||a.restoredIdentity===undefined&&b.restoredIdentity!==undefined&&!["rolled_back","uncertain"].includes(b.state))throw Error("Invalid change-set file-state transition");
  }
}
