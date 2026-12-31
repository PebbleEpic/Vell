import {randomUUID} from "node:crypto";
import path from "node:path";
import {safeTerminal} from "../core/limits.js";
import type {Approve} from "../core/types.js";
import type {Workspace} from "../tools/workspace.js";
import {WorktreeStore,statIf,validateObjective,workbenchLocation,ID,type WorktreeRecord} from "./persistence.js";
import {WorktreeGit,MAX_PATCH_BYTES,type Review,type Candidate} from "./git-worktree.js";

export interface WorkbenchOptions{baseDir?:string;signal?:AbortSignal}
export interface WorkbenchStatus {
 record:WorktreeRecord;
 directory:string;
 registration:boolean;
 originalHead:string;
 originalBranch:string|null;
 baselineMatches:boolean;
 candidateHead?:string;
 candidateBranch?:string|null;
 changes?:string[];
 problem?:string;
}
const approvalCap=40*1024;
const plainStatus=(s:string)=>s.split("\0").filter(Boolean).map(line=>safeTerminal(line).replace(/\ufffd/gu,"?"));
function aborted(signal?:AbortSignal){if(signal?.aborted)throw Error("Workbench operation cancelled");}
function describe(r:WorktreeRecord,target:string){
 return "Task: "+(r.objective||"(untitled)")+"\nOriginal: "+r.root+"\nBranch: "+r.branch+"\nBaseline: "+r.base+"\nIsolated directory: "+target;
}
function assertRecord(repo:WorktreeGit,r:WorktreeRecord){
 if(r.root!==repo.workspace.root||r.rootIdentity!==repo.rootIdentity||r.gitIdentity!==repo.gitIdentity)throw Error("Workbench ownership does not match the original repository");
}
function assertPhase(r:WorktreeRecord,allowed:WorktreeRecord["phase"][]){
 if(!allowed.includes(r.phase))throw Error("Workbench is "+r.phase+"; expected "+allowed.join(" or "));
}
function updateCandidate(r:WorktreeRecord,candidate:Candidate){
 r.candidateIdentity=candidate.identity;r.adminName=candidate.adminName;r.adminIdentity=candidate.adminIdentity;
}
export function formatReview(r:WorktreeRecord,v:Review):string{
 const summary=["Review committed workbench changes", "Original: "+r.root,"Original branch: "+r.branch,"Baseline: "+v.base,"Candidate: "+v.head,
   "Review fingerprint: "+v.fingerprint,v.changes.length+" regular changed files",
   ...v.changes.map(x=>x.kind+" "+x.path),"","Commit object:",""+v.commitText,"Full patch:",v.patch].join("\n");
 if(Buffer.byteLength(summary)>approvalCap||Buffer.byteLength(v.patch)>MAX_PATCH_BYTES)throw Error("Full review is too large; split the task");
 return summary;
}
export class WorkbenchService{
 constructor(readonly workspace:Workspace,readonly options:WorkbenchOptions={}){}
 private get signal(){return this.options.signal;}
 private async store(create=false):Promise<WorktreeStore>{
  const s=await WorktreeStore.open(this.workspace,this.options.baseDir,create);
  if(!s)throw Error("No workbenches recorded for this project");
  return s;
 }
 private async repo(){return WorktreeGit.open(this.workspace,this.signal);}
 private async confirm(approve:Approve,title:string,detail:string){
  if(Buffer.byteLength(detail)>approvalCap)throw Error("Workbench approval detail exceeds complete review bounds");
  // Exact visible content, not a stripped preview differing from the action.
  if(safeTerminal(detail)!==detail)throw Error("Workbench approval contains unsupported terminal control content");
  const result=await approve({title,detail,risk:"write"},this.signal);
  aborted(this.signal);return result;
 }
 async create(objective:string,approve:Approve):Promise<WorktreeRecord|null>{
  const label=validateObjective(objective),repo=await this.repo();
  await repo.clean(undefined,false,this.signal);
  const origin=await repo.head(undefined,this.signal);
  if(!origin.branch)throw Error("A named clean original branch with an existing commit is required");
  const inventory=await repo.inventory(origin.commit,this.signal);
  // Validate the intended state directory without writing it. Default storage
  // is created only once the human explicitly approves the checkout.
  await WorktreeStore.open(this.workspace,this.options.baseDir,false);
  const now=new Date().toISOString(),r:WorktreeRecord={
   version:1,id:randomUUID(),root:this.workspace.root,rootIdentity:repo.rootIdentity,gitIdentity:repo.gitIdentity,
   base:origin.commit,branch:origin.branch,objective:label,createdAt:now,updatedAt:now,phase:"creating"
  };
  if(!await this.confirm(approve,"Create isolated task workbench",
   ["Original: "+r.root,"Task: "+(label||"(untitled)"),"Baseline: "+origin.branch+" @ "+origin.commit,
   inventory.files+" tracked files / "+inventory.bytes+" blob bytes in a detached Git worktree.",
   "Destination: "+path.join(workbenchLocation(this.workspace,this.options.baseDir),r.id,"tree"),
   "Creates a private checkout outside the project and registers it in the shared local .git metadata.",
   "The branch, working directory and index of your original project stay unchanged.",
   "No dependencies installed, no provider calls, no hooks or network, no branch or remote publication.",
   "The new checkout shares Git objects; this is not an operating-system sandbox."].join("\n")))return null;
  const store=await this.store(true);
  return store.lease(async()=>{
   await repo.unchangedOriginal(r,this.signal);
   await repo.inventory(r.base,this.signal);
   aborted(this.signal);
   await store.newRecord(r);
   // Preserve creating state when interrupted; recovery inspects the actual
   // registration, ownership linkage and baseline, never reruns checkout.
   await repo.add(store.candidate(r.id),r.base,this.signal);
   const candidate=await repo.candidate(store,r,this.signal),head=await repo.head(candidate,this.signal);
   if(head.branch||head.commit!==r.base)throw Error("Unexpected workbench HEAD; recover the retained record");
   await repo.clean(candidate,false,this.signal);
   updateCandidate(r,candidate);
   r.phase="ready";await store.save(r);return r;
  });
 }
 async list(){
  const store=await WorktreeStore.open(this.workspace,this.options.baseDir,false);
  return store?store.list():[];
 }
 async inspect(id:string):Promise<WorkbenchStatus>{
  const store=await this.store(),r=await store.read(id),repo=await this.repo();
  assertRecord(repo,r);
  const original=await repo.head(undefined,this.signal),directory=store.candidate(id),registration=await repo.findRegistration(directory,this.signal);
  const status:WorkbenchStatus={record:r,directory,registration,originalHead:original.commit,originalBranch:original.branch,baselineMatches:original.commit===r.base&&original.branch===r.branch};
  if(r.phase==="removed"&&registration)status.problem="Unexpected registered checkout after recorded removal; investigate manually";
  else if(registration){
   try{
    const candidate=await repo.candidate(store,r,this.signal),head=await repo.head(candidate,this.signal);
    status.candidateHead=head.commit;status.candidateBranch=head.branch;
    status.changes=plainStatus(await repo.status(candidate,true,this.signal));
   }catch(e){status.problem=safeTerminal(e instanceof Error?e.message:String(e));}
  }else if(r.phase!=="removed")status.problem=await statIf(directory)?"Unregistered checkout path retained; inspect manually":"Registered checkout not present";
  return status;
 }
 async path(id:string):Promise<string>{
  const store=await this.store(),r=await store.read(id),repo=await this.repo();
  assertRecord(repo,r);assertPhase(r,["ready","promoted","cancelled"]);
  const candidate=await repo.candidate(store,r,this.signal);
  return candidate.workspace.root;
 }
 async diff(id:string):Promise<string>{
  const store=await this.store(),r=await store.read(id),repo=await this.repo();
  assertRecord(repo,r);assertPhase(r,["ready","cancelled","promoted"]);
  const candidate=await repo.candidate(store,r,this.signal);
  return formatReview(r,await repo.review(r,candidate,this.signal));
 }
 async promote(id:string,approve:Approve):Promise<WorktreeRecord|null>{
  const store=await this.store();
  return store.lease(async()=>{
   const r=await store.read(id),repo=await this.repo();
   assertRecord(repo,r);assertPhase(r,["ready"]);
   const candidate=await repo.candidate(store,r,this.signal);
   await repo.unchangedOriginal(r,this.signal);
   const review=await repo.review(r,candidate,this.signal);
   for(const c of review.changes)await repo.destinationPath(c);
   if(!await this.confirm(approve,"Promote one reviewed isolated commit",
    formatReview(r,review)+"\n\nFast-forward the original local branch to this exact commit. No automatic stash, merge commit, force, or push."))return null;
   // The approved fingerprint includes commit object and entire textual patch.
   // Changes to candidate, source branch, index or destination require review again.
   const latest=await repo.candidate(store,r,this.signal);
   await repo.unchangedOriginal(r,this.signal);
   const reconsidered=await repo.review(r,latest,this.signal);
   if(reconsidered.fingerprint!==review.fingerprint)throw Error("Candidate changed after approval; request review again");
   for(const c of reconsidered.changes)await repo.destinationPath(c);
   aborted(this.signal);
   r.phase="promoting";r.pendingHead=review.head;await store.save(r);
   await repo.promote(r,review,this.signal);
   r.phase="promoted";r.promotedHead=review.head;delete r.pendingHead;
   await store.save(r);return r;
  });
 }
 async cancel(id:string,approve:Approve):Promise<WorktreeRecord|null>{
  const store=await this.store();
  return store.lease(async()=>{
   const r=await store.read(id),repo=await this.repo();
   assertRecord(repo,r);assertPhase(r,["ready"]);
   await repo.candidate(store,r,this.signal);
   if(!await this.confirm(approve,"Pause isolated workbench",describe(r,store.candidate(id))+
     "\nPreserve all local files, commits and Git registration. Prevent promotion until you explicitly recover. No running external process is killed."))return null;
   r.phase="cancelled";await store.save(r);return r;
  });
 }
 async recover(id:string,approve:Approve):Promise<WorktreeRecord|null>{
  if(!ID.test(id))throw Error("Invalid worktree ID");
  const store=await this.store(),r=await store.read(id);
  const stale=await store.staleLease();
  if(stale){
   if(!await this.confirm(approve,"Release stale workbench operation lease","Original: "+r.root+
    "\nVerified exited owner PID: "+stale.pid+"\nConfirm no Git child or other process is still modifying either checkout. Release only this ownership marker. Do not replay a Git mutation."))return null;
   await store.releaseStale(stale);
  }
  return store.lease(async()=>{
   const current=await store.read(id),repo=await this.repo();
   assertRecord(repo,current);
   if(current.phase==="removed"||current.phase==="ready"||current.phase==="promoted")return current;
   const target=store.candidate(id),registered=await repo.findRegistration(target,this.signal),exists=!!await statIf(target);
   const candidate=registered&&exists?await repo.candidate(store,current,this.signal):undefined;
   let next:WorktreeRecord["phase"]="interrupted";
   let note:string;
   if(current.phase==="cancelled"&&candidate){
    next="ready";note="Reactivate the retained checkout without changing its files.";
   }else if((current.phase==="creating"||current.phase==="interrupted")&&candidate&&!current.candidateIdentity){
    const head=await repo.head(candidate,this.signal);
    await repo.clean(candidate,true,this.signal);
    if(head.branch||head.commit!==current.base)throw Error("Interrupted creation no longer matches clean detached baseline; inspect manually");
    next="ready";note="Adopt the complete, clean checkout matching the recorded baseline.";
   }else if(current.phase==="promoting"||current.phase==="interrupted"&&current.pendingHead){
    const original=await repo.head(undefined,this.signal);
    await repo.clean(undefined,false,this.signal);
    if(original.branch!==current.branch)throw Error("Original branch changed during interrupted promotion; inspect manually");
    if(original.commit===current.pendingHead){
     next="promoted";note="Record verified completed promotion. No additional merge.";
    }else if(original.commit===current.base&&candidate){
     next="ready";note="Original remains at the baseline. A future promotion requires fresh review.";
    }else throw Error("Interrupted promotion outcome is ambiguous; inspect original Git history manually");
   }else if(current.phase==="removing"&&!registered&&!exists){
    next="removed";note="Record verified removal. No additional deletion.";
   }else if(current.phase==="removing"&&candidate){
    next=current.promotedHead?"promoted":"ready";note="Checkout remains present; preserve it for a fresh removal review.";
   }else if(!registered&&!exists&&!current.candidateIdentity){
    next="interrupted";note="No checkout and no registration exist. Preserve failed creation record; create a new workbench if needed.";
   }else{
    throw Error("Workbench recovery is ambiguous; retain all files and inspect Git registration manually");
   }
   if(!await this.confirm(approve,"Reconcile interrupted workbench",describe(current,target)+"\n"+note))return null;
   // External actions during confirmation invalidate recovered evidence.
   if(await repo.findRegistration(target,this.signal)!==registered||!!await statIf(target)!==exists)throw Error("Checkout changed during recovery; inspect again");
   if(candidate){
    const actual=await repo.candidate(store,current,this.signal);
    if(actual.identity!==candidate.identity||actual.adminIdentity!==candidate.adminIdentity)throw Error("Checkout replaced during recovery");
    if(!current.candidateIdentity){
     const head=await repo.head(actual,this.signal);
     if(head.branch||head.commit!==current.base)throw Error("Interrupted creation changed during recovery");
     await repo.clean(actual,true,this.signal);
     updateCandidate(current,actual);
    }
   }
   if(current.pendingHead){
    if(next==="ready"||next==="promoted"){
     const origin=await repo.head(undefined,this.signal);
     await repo.clean(undefined,false,this.signal);
     if(origin.branch!==current.branch||origin.commit!==(next==="promoted"?current.pendingHead:current.base))throw Error("Original changed during recovery");
    }
    if(next==="promoted")current.promotedHead=current.pendingHead;
    delete current.pendingHead;
   }
   current.phase=next;await store.save(current);return current;
  });
 }
 async remove(id:string,approve:Approve):Promise<WorktreeRecord|null>{
  const store=await this.store();
  return store.lease(async()=>{
   const r=await store.read(id),repo=await this.repo();
   assertRecord(repo,r);assertPhase(r,["ready","cancelled","promoted"]);
   const candidate=await repo.candidate(store,r,this.signal);
   await repo.clean(candidate,true,this.signal);
   const head=await repo.head(candidate,this.signal);
   if(head.branch||head.commit!==(r.promotedHead??r.base))throw Error("Unpromoted commits or a changed branch are retained; do not remove this workbench");
   if(r.promotedHead){
    const original=await repo.head(undefined,this.signal);
    // Since arbitrary later merges are unsupported here, only verify exact
    // promotion head before cleanup. If original advanced or rewound, retain.
    if(original.branch!==r.branch||original.commit!==r.promotedHead)throw Error("Verify the promoted commit is retained in your original branch before removing");
   }
   if(!await this.confirm(approve,"Remove verified clean workbench",describe(r,candidate.workspace.root)+
    "\nHEAD: "+head.commit+"\nConfirm no external process is working in the isolated directory. No staged, modified, untracked or ignored files; no unpromoted commits. Remove only this registered checkout without force. Retain its ownership record."))return null;
   const actual=await repo.candidate(store,r,this.signal);
   const current=await repo.head(actual,this.signal);
   if(current.branch!==head.branch||current.commit!==head.commit)throw Error("Checkout changed after removal approval");
   await repo.clean(actual,true,this.signal);
   if(r.promotedHead){
    const original=await repo.head(undefined,this.signal);
    if(original.branch!==r.branch||original.commit!==r.promotedHead)throw Error("Original changed after removal approval");
   }
   aborted(this.signal);
   r.phase="removing";await store.save(r);
   await repo.remove(actual,this.signal);
   if(await statIf(store.candidate(id))||await repo.findRegistration(store.candidate(id),this.signal))throw Error("Removal outcome is uncertain; recover the retained record");
   r.phase="removed";await store.save(r);return r;
  });
 }
}
