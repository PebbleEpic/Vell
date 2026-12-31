import type {Approve,ToolSchema} from "../core/types.js";
import {asObject,byteLength,LIMITS} from "../core/limits.js";
import type {Workspace} from "./workspace.js";
import {preparePatch,commitPatch,type PreparedPatch} from "./patch.js";
import {ChangeJournal} from "../changes/journal.js";
import {CHANGE_LIMITS as L,pathKey,hashText,type ChangeFile,type ChangeSetResult,type ChangeRecord,type RecordState} from "../changes/model.js";
import {abort,snapshot,sameSnapshot,observe,type ExactSnapshot} from "../changes/snapshot.js";

export const changeSetSchema:ToolSchema={
  name:"apply_changes",
  description:"Review exact hunks across 2–8 existing files before writes. Durable local journal. Roll back confirmed edits on failure only when exact state still matches; not a filesystem transaction.",
  parameters:{type:"object",additionalProperties:false,required:["files"],properties:{
    files:{type:"array",minItems:2,maxItems:L.files,items:{type:"object",additionalProperties:false,required:["path","hunks"],properties:{
      path:{type:"string",description:"Existing safe project-relative text file"},
      hunks:{type:"array",minItems:1,maxItems:L.hunksPerFile,items:{type:"object",additionalProperties:false,required:["old","new"],properties:{
        old:{type:"string",description:"Unique nonempty exact original text"},
        new:{type:"string",description:"Exact replacement text"}
      }}}
    }}}
  }}
};
export type ChangeSetOptions={
  save?:boolean;
  stateDir?:string;
  signal?:AbortSignal;
  redact?:(text:string)=>string;
  onStatus?:(phase:"awaiting_approval"|"running",detail:string)=>void;
};
type PreparedFile={patch:PreparedPatch;before:ExactSnapshot;after?:ExactSnapshot};
type Preparation={files:PreparedFile[];rows:ChangeFile[]};
function exactInput(raw:unknown):unknown[]{
  const o=asObject(raw);
  if(Object.keys(o).length!==1||!Object.hasOwn(o,"files")||!Array.isArray(o.files)||o.files.length<2||o.files.length>L.files)throw Error("Expected files array with 2–8 existing file patches");
  // Bound input independently of the outer Registry, which is not the only
  // possible caller of this function.
  if(byteLength(JSON.stringify(raw))>LIMITS.promptBytes)throw Error("Change-set input exceeds prompt limit");
  const names=new Set<string>();let hunks=0;
  for(const file of o.files){
    const f=asObject(file);
    if(typeof f.path!=="string"||!Array.isArray(f.hunks)||f.hunks.length<1||f.hunks.length>L.hunksPerFile)throw Error("Invalid file patch");
    const key=pathKey(f.path);if(names.has(key))throw Error("Duplicate or case-equivalent file path");names.add(key);
    hunks+=f.hunks.length;if(hunks>L.hunksTotal)throw Error("Change-set exceeds total hunk limit");
  }
  return o.files;
}
async function prepare(workspace:Workspace,input:unknown,options:ChangeSetOptions):Promise<Preparation>{
  const files:PreparedFile[]=[],rows:ChangeFile[]=[],identities=new Set<string>();
  let previewBytes=0,contentBytes=0;
  for(const raw of exactInput(input)){
    abort(options.signal);
    const patch=await preparePatch(workspace,raw,options.signal);
    const before=await snapshot(workspace,patch.path,options.signal);
    if(before.text!==patch.before)throw Error("File changed during change-set preparation");
    if(identities.has(before.fileKey))throw Error("Two paths refer to the same existing file");
    identities.add(before.fileKey);
    previewBytes+=byteLength(patch.approval.detail);
    contentBytes+=byteLength(patch.before)+byteLength(patch.after);
    if(previewBytes>L.previewBytesTotal||contentBytes>L.contentBytesTotal)throw Error("Change-set exceeds complete review or memory bounds; split it");
    if(options.redact&&options.redact(patch.approval.detail)!==patch.approval.detail)throw Error("Change-set preview contains configured sensitive text; refused instead of redacting an exact preview");
    files.push({patch,before});
    rows.push({path:patch.path,beforeHash:before.hash,afterHash:hashText(patch.after),state:"pending"});
  }
  return {files,rows};
}
function status(options:ChangeSetOptions,phase:"awaiting_approval"|"running",detail:string){
  try{options.onStatus?.(phase,detail);}catch{/* UI does not control execution */}
}
function result(status:ChangeSetResult["status"],summary:string,files:ChangeFile[],id?:string):ChangeSetResult{
  return {status,summary,files:files.map(f=>({...f})),...(id?{id}:{})};
}
async function preflight(workspace:Workspace,files:PreparedFile[],signal?:AbortSignal):Promise<void>{
  const seen=new Set<string>();
  for(const file of files){
    abort(signal);
    const current=await snapshot(workspace,file.patch.path,signal);
    if(!sameSnapshot(file.before,current)||seen.has(current.fileKey))throw Error("File changed since change-set review: "+file.patch.path);
    seen.add(current.fileKey);
  }
}
async function observeAll(workspace:Workspace,rows:ChangeFile[]):Promise<void>{
  for(const row of rows){
    const state=await observe(workspace,row);delete row.observedHash;Object.assign(row,state);
  }
}
/**
 * Approve every hunk of every file before any effect. Journal the intent
 * and each file's execution boundary durably. On an execution failure,
 * compensate only writes whose observed exact post-state still matches.
 */
export async function applyChanges(workspace:Workspace,input:unknown,approve:Approve,options:ChangeSetOptions={}):Promise<ChangeSetResult>{
  if(options.save===false)throw Error("No-save mode refuses durable multi-file changes; use reviewed single-file tools instead");
  const {files,rows}=await prepare(workspace,input,options);
  for(let i=0;i<files.length;i++){
    const f=files[i]!;
    if(options.signal?.aborted)return result("cancelled","Cancelled before any changes or journal creation.",rows);
    const title="Change set · file "+(i+1)+" of "+files.length;
    const detail=f.patch.approval.detail+"\n\nAll "+files.length+" files are reviewed before any write. Individual replacements are not one atomic transaction. If later work fails, Vell attempts to restore confirmed earlier writes only while their exact state still matches. Local journal contains hashes and outcomes, not file content.";
    if(options.redact&&options.redact(detail)!==detail)throw Error("Change-set approval contains configured sensitive text; refused");
    status(options,"awaiting_approval",title);
    let allowed=false;
    try{allowed=await approve({title,detail,risk:"write"},options.signal);}
    catch{return result(options.signal?.aborted?"cancelled":"denied","Review interrupted; no files changed.",rows);}
    if(options.signal?.aborted)return result("cancelled","Cancelled before any changes or journal creation.",rows);
    if(!allowed)return result("denied","One or more files were not approved; no files changed.",rows);
  }
  // Check all files together after review. Another process may still modify
  // one later; commitPatch and the per-file check catch ordinary stale writes.
  try{await preflight(workspace,files,options.signal);}
  catch{return result(options.signal?.aborted?"cancelled":"unchanged","Preflight failed or a reviewed file changed; no files changed.",rows);}
  const journal=await ChangeJournal.open(workspace,{...(options.stateDir?{stateDir:options.stateDir}:{})});
  if(!journal)throw Error("Unable to open durable change-set journal");
  let record:ChangeRecord|undefined,fence="",writesAttempted=0;
  let journalFailure=false;
  const failures:string[]=[];
  const save=(state:RecordState="running")=>{
    if(!record)throw Error("Missing change-set journal claim");
    try{record=journal.save({...record,state,files:rows.map(f=>({...f}))},fence);}
    catch(e){journalFailure=true;throw e;}
  };
  try{
    ({record,fence}=journal.begin(rows));
    // Serialize cooperating multi-file tools; perform a final all-before
    // preflight while holding the persistent unresolved record.
    try{await preflight(workspace,files,options.signal);}
    catch{
      for(const row of rows)row.state="not_applied";
      await observeAll(workspace,rows);
      save("unchanged");
      return result(options.signal?.aborted?"cancelled":"unchanged","Final preflight stopped the batch before any file write.",rows,record.id);
    }
    for(let i=0;i<files.length;i++){
      const f=files[i]!,row=rows[i]!;
      try{
        abort(options.signal);
        if(!sameSnapshot(f.before,await snapshot(workspace,f.patch.path,options.signal)))throw Error("File changed before replacement");
      }catch{
        row.state="not_applied";failures.push("Pre-write conflict or cancellation: "+row.path);break;
      }
      row.state="applying";save();
      // If cancellation arrives after recording applying but before invoking
      // the write, avoid dispatching and explicitly record not_applied.
      if(options.signal?.aborted){row.state="not_applied";save();failures.push("Cancelled before replacement");break;}
      status(options,"running","Applying "+row.path);
      writesAttempted++;
      try{
        await commitPatch(workspace,f.patch,options.signal);
        const after=await snapshot(workspace,f.patch.path);
        if(after.text!==f.patch.after||after.hash!==row.afterHash)throw Error("Post-write verification mismatch");
        f.after=after;row.state="applied";row.observation="after";row.observedHash=after.hash;
      }catch{
        const observed=await observe(workspace,row),observation=observed.observation;delete row.observedHash;Object.assign(row,observed);
        // A failed/uncertain writer may have completed an effect. Never take
        // ownership of an observed after-state solely on hash equality.
        row.state=observation==="before"?"not_applied":observation==="other"?"conflict":"uncertain";
        failures.push("Replacement did not verify: "+row.path);
        save();
        break;
      }
      save();
    }
    if(!failures.length&&!options.signal?.aborted&&rows.every(r=>r.state==="applied")){
      // Final all-after verification detects edits made after each file's
      // individual write. A mismatch is not successful batch completion.
      for(let i=0;i<files.length;i++){
        const f=files[i]!,row=rows[i]!;
        try{
          if(!f.after||!sameSnapshot(f.after,await snapshot(workspace,row.path)))throw Error("Changed after write");
          row.observation="after";row.observedHash=f.after.hash;
        }catch{row.state="conflict";failures.push("File changed after replacement: "+row.path);}
      }
      if(!failures.length){
        save("applied");
        return result("applied","Every replacement was written and its exact post-write state verified. No project tests were run.",rows,record.id);
      }
    }
    // Cancellation stops new edits. Compensating an already-approved change
    // is separately included in the original review; don't pass the aborted
    // forward signal to a bounded best-effort restoration.
    for(let i=files.length-1;i>=0;i--){
      const f=files[i]!,row=rows[i]!;
      if(row.state!=="applied"||!f.after)continue;
      try{
        if(!sameSnapshot(f.after,await snapshot(workspace,row.path)))throw Error("Post-write state changed");
      }catch{row.state="conflict";failures.push("Compensation refused for changed file: "+row.path);continue;}
      row.state="rolling_back";save();
      status(options,"running","Restoring "+row.path);
      try{
        if(!sameSnapshot(f.after,await snapshot(workspace,row.path)))throw Error("Post-write state changed before restoration");
        await workspace.atomicWrite(row.path,f.after.text,f.before.text);
        const restored=await snapshot(workspace,row.path);
        if(restored.text!==f.before.text)throw Error("Restoration did not verify");
        row.state="rolled_back";row.observation="before";row.observedHash=restored.hash;
      }catch{
        row.state="uncertain";failures.push("Restoration did not verify: "+row.path);
      }
      save();
    }
    for(const row of rows)if(row.state==="pending")row.state="not_applied";
    await observeAll(workspace,rows);
    if(writesAttempted===0){
      save("unchanged");
      return result(options.signal?.aborted?"cancelled":"unchanged","No replacement was dispatched.",rows,record.id);
    }
    if(rows.every(r=>r.observation==="before"&&(r.state==="rolled_back"||r.state==="not_applied"))){
      save("rolled_back");
      return result("rolled_back","The batch did not complete; confirmed earlier edits were restored and all original contents verified.",rows,record.id);
    }
    const terminal=rows.some(r=>r.state==="uncertain"||r.observation==="unavailable")?"uncertain":"partial";
    save(terminal);
    return result(terminal,"The batch did not complete. Inspect the listed file states before any further multi-file changes. No retry was performed.",rows,record.id);
  }catch(e){
    if(!record)throw e;
    if(journalFailure){
      // If a durable boundary could not be recorded, do not initiate even a
      // compensating write. Reconciliation can observe actual hashes later.
      return result("uncertain","Journal update failed; no further file writes attempted. Inspect change-set "+record.id+" before retrying.",rows,record.id);
    }
    return result("uncertain","Unexpected interruption; the durable record remains unresolved. Inspect before retrying.",rows,record.id);
  }finally{journal.close();}
}
