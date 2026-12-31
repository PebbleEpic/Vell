import {lstat,realpath} from "node:fs/promises";
import path from "node:path";
import type {Workspace} from "../tools/workspace.js";
import {ChangeJournal} from "./journal.js";
import {TEMP_NAME,type ChangeRecord,type ChangeFile,type ObservedState,type WriteIntent} from "./model.js";
import {abort,inspectExact,observe,renameIdentity} from "./snapshot.js";

export type Evidence="exact-original"|"exact-applied"|"exact-restored"|"stage-consistent"|"content-only"|"externally-changed"|"unavailable";
export type StageAssessment={kind:"application"|"restoration";relative:string;status:"absent"|"matching"|"unverified"|"unavailable"};
export type RecoveryFile={path:string;historical:ChangeFile["state"];current:ObservedState;evidence:Evidence;recommendation:string;stages:StageAssessment[]};
export type RecoveryPlan={record:ChangeRecord;canReconcile:boolean;files:RecoveryFile[];undoSupported:false;note:string};
function classify(file:ChangeFile,actual:ObservedState):Evidence{
  if(actual.observation==="unavailable")return "unavailable";
  if(actual.observation==="other")return "externally-changed";
  if(actual.observation==="before"&&file.restoredIdentity&&actual.observedIdentity===file.restoredIdentity)return "exact-restored";
  if(actual.observation==="before"&&file.beforeIdentity&&actual.observedIdentity===file.beforeIdentity)return "exact-original";
  if(actual.observation==="after"&&file.afterIdentity&&actual.observedIdentity===file.afterIdentity)return "exact-applied";
  const stage=actual.observation==="after"?file.applyIntent?.stagedIdentity:file.rollbackIntent?.stagedIdentity;
  if(stage&&actual.observedIdentity&&renameIdentity(stage)===renameIdentity(actual.observedIdentity))return "stage-consistent";
  return "content-only";
}
function advice(evidence:Evidence):string{
  switch(evidence){
    case "exact-original":return "Original file identity and bytes still match. No restoration needed.";
    case "exact-restored":return "Verified restoration receipt still matches. No restoration needed.";
    case "exact-applied":return "Verified applied receipt still matches. Retain, or manually review an inverse from a trusted pre-change copy.";
    case "stage-consistent":return "Current inode is consistent with a staged replacement, but no exact completed-write receipt matches. Do not assume application or restoration completed.";
    case "content-only":return "Bytes match a recorded hash, but identity does not prove ownership. Preserve the current file.";
    case "externally-changed":return "Current bytes differ from both reviewed states. Preserve and compare manually; never overwrite them with a guessed inverse.";
    case "unavailable":return "File is missing, linked, unreadable, oversized or not valid UTF-8. Retain and inspect manually.";
  }
}
async function stageAssessment(workspace:Workspace,file:ChangeFile,kind:StageAssessment["kind"],intent:WriteIntent):Promise<StageAssessment>{
  const relative=path.posix.join(path.posix.dirname(file.path),intent.tempName);
  const row:StageAssessment={kind,relative,status:"unavailable"};
  if(!TEMP_NAME.test(intent.tempName))return row;
  // Only inspect a named private stage underneath the recorded file's verified
  // parent. Existing stage contents are not reported or sent to a model.
  try{
    const named=await workspace.checked(path.posix.dirname(file.path),"directory"),parent=await lstat(named.absolute,{bigint:true});
    if(parent.dev+":"+parent.ino!==intent.parentIdentity||!parent.isDirectory()||parent.isSymbolicLink()||await realpath(named.absolute)!==named.absolute)return row;
    const stage=path.join(named.absolute,intent.tempName);
    try{await lstat(stage);}catch(e){if((e as NodeJS.ErrnoException).code==="ENOENT")return {...row,status:"absent"};throw e;}
    if(!intent.stagedIdentity)return {...row,status:"unverified"};
    const snap=await inspectExact(stage);
    const expected=kind==="application"?file.afterHash:file.beforeHash;
    return {...row,status:snap.identity===intent.stagedIdentity&&snap.hash===expected?"matching":"unverified"};
  }catch{return row;}
}
export async function planRecovery(workspace:Workspace,id:string,options:{stateDir?:string;signal?:AbortSignal}={}):Promise<RecoveryPlan|null>{
  abort(options.signal);
  const journal=await ChangeJournal.open(workspace,{readOnly:true,...(options.stateDir?{stateDir:options.stateDir}:{})});
  if(!journal)return null;
  try{
    const record=journal.get(journal.resolve(id)),files:RecoveryFile[]=[];
    for(const file of record.files){
      abort(options.signal);
      const actual=await observe(workspace,file),evidence=classify(file,actual),stages:StageAssessment[]=[];
      if(file.applyIntent)stages.push(await stageAssessment(workspace,file,"application",file.applyIntent));
      if(file.rollbackIntent)stages.push(await stageAssessment(workspace,file,"restoration",file.rollbackIntent));
      files.push({path:file.path,historical:file.state,current:actual,evidence,recommendation:advice(evidence),stages});
    }
    abort(options.signal);
    // Do not present a stale journal revision as a coherent recovery plan.
    const latest=journal.get(record.id);
    if(latest.revision!==record.revision||latest.state!==record.state)throw Error("Change-set changed during inspection; review again");
    return {record,canReconcile:journal.canReconcile(record),files,undoSupported:false,note:"Hash-only journal: original file content was never retained. No automatic undo, stage removal or replay is available. Observations are not a filesystem transaction or proof of causation."};
  }finally{journal.close();}
}
export function formatRecoveryPlan(plan:RecoveryPlan):string{
  return ["Change-set recovery plan · "+plan.record.id,"State: "+plan.record.state+" · revision "+plan.record.revision,
    "Journal reconciliation: "+(plan.canReconcile?"available after inspection and interactive approval":"not currently available"),
    ...plan.files.flatMap(f=>[
      "",f.path+" · "+f.evidence+" · historical "+f.historical,
      "  Current: "+f.current.observation+(f.current.observedHash?" · "+f.current.observedHash:""),
      "  "+f.recommendation,
      ...f.stages.map(s=>"  "+s.kind+" stage: "+s.status+" · "+s.relative+(s.status==="absent"?"":" (do not delete automatically)"))
    ]),
    "",plan.note,"If reconciliation is appropriate: vell changes reconcile "+plan.record.id].join("\n");
}
