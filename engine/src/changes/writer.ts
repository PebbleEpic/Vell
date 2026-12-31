/** Staged replacement owned by one reviewed change set. No arbitrary paths,
 * caller-created staging file or unreviewed data are accepted. */
import {constants} from "node:fs";
import {lstat,open,realpath,rename,unlink} from "node:fs/promises";
import {randomBytes} from "node:crypto";
import path from "node:path";
import type {Workspace} from "../tools/workspace.js";
import {LIMITS,byteLength} from "../core/limits.js";
import {hashText,TEMP_NAME,type WriteIntent} from "./model.js";
import {abort,fileIdentity,inspectExact,renameIdentity,sameSnapshot,snapshot,type ExactSnapshot} from "./snapshot.js";

const missing=(e:unknown)=>(e as NodeJS.ErrnoException).code==="ENOENT";
async function optionalStat(p:string){
  try{return await lstat(p,{bigint:true});}catch(e){if(missing(e))return null;throw e;}
}
async function parentIdentity(p:string):Promise<string>{
  const s=await lstat(p,{bigint:true});
  if(!s.isDirectory()||s.isSymbolicLink()||await realpath(p)!==p)throw Error("Unsafe change-set parent directory");
  return s.dev+":"+s.ino;
}
export async function syncParent(parent:string):Promise<void>{
  // POSIX directory fsync makes the rename durable on supported local filesystems.
  // Windows directory handle semantics differ; do not claim power-loss durability.
  if(process.platform==="win32")return;
  const handle=await open(parent,constants.O_RDONLY|(constants.O_DIRECTORY??0));
  try{await handle.sync();}finally{await handle.close();}
}

export class GuardedReplacement {
  private staged:ExactSnapshot|undefined;
  private createdIdentity:string|undefined;
  private used=false;
  private constructor(
    private readonly workspace:Workspace,readonly relative:string,private readonly absolute:string,private readonly parent:string,
    readonly expected:ExactSnapshot,private readonly next:string,private readonly mode:number,
    readonly reserved:WriteIntent
  ){}
  static async prepare(workspace:Workspace,relative:string,expected:ExactSnapshot,next:string,signal?:AbortSignal):Promise<GuardedReplacement>{
    abort(signal);
    if(next===expected.text||byteLength(next)>LIMITS.fileBytes||next.startsWith("\ufeff")||/[\x00\ud800-\udfff]/u.test(next))throw Error("Invalid guarded replacement text");
    const named=await workspace.checked(relative,"write");
    if(!named.exists||!sameSnapshot(await snapshot(workspace,relative,signal),expected))throw Error("File changed before reserving replacement");
    const original=await lstat(named.absolute,{bigint:true});
    if(fileIdentity(original)!==expected.identity||(original.mode&0o7000n)!==0n)throw Error("File mode or identity cannot be preserved safely");
    const parent=path.dirname(named.absolute);
    const reserved:WriteIntent={phase:"reserved",tempName:".vell-change-"+randomBytes(16).toString("hex")+".tmp",parentIdentity:await parentIdentity(parent),expectedIdentity:expected.identity};
    return new GuardedReplacement(workspace,relative,named.absolute,parent,expected,next,Number(original.mode&0o777n),reserved);
  }
  get temporary():string{return path.join(this.parent,this.reserved.tempName);}
  private async verifyParent(){
    if(!TEMP_NAME.test(this.reserved.tempName))throw Error("Invalid staged file name");
    const target=await this.workspace.checked(this.relative,"write");
    if(!target.exists||target.absolute!==this.absolute||await parentIdentity(this.parent)!==this.reserved.parentIdentity)throw Error("Change-set parent or target replaced");
  }
  private async verifyOriginal(signal?:AbortSignal){
    abort(signal);await this.verifyParent();
    if(!sameSnapshot(this.expected,await snapshot(this.workspace,this.relative,signal)))throw Error("File changed before guarded replacement");
  }
  /**
   * Called only after reserving the intent durably. A successful stage
   * produces the identity of Vell's actual newly-created file. It is not
   * permission to dispatch until that proof is journaled separately.
   */
  async stage(signal?:AbortSignal):Promise<WriteIntent>{
    if(this.staged||this.used)throw Error("Replacement stage already used");
    await this.verifyOriginal(signal);
    const handle=await open(this.temporary,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|(constants.O_NOFOLLOW??0),0o600);
    try{
      this.createdIdentity=fileIdentity(await handle.stat({bigint:true}));
      await handle.writeFile(this.next,"utf8");
      if(process.platform!=="win32")await handle.chmod(this.mode);
      await handle.sync();
      this.createdIdentity=fileIdentity(await handle.stat({bigint:true}));
    }catch(e){
      try{this.createdIdentity=fileIdentity(await handle.stat({bigint:true}));}catch{/* preserve unknown staging file */}
      throw e;
    }finally{await handle.close();}
    await this.verifyParent();
    const staged=await inspectExact(this.temporary,signal);
    if(staged.identity!==this.createdIdentity||staged.text!==this.next||staged.hash!==hashText(this.next))throw Error("Staged file changed");
    // Ensure the directory entry is durable before persisting its identity.
    await syncParent(this.parent);
    this.staged=staged;
    return {...this.reserved,phase:"staged",stagedIdentity:staged.identity};
  }
  /**
   * Dispatch after the staged proof has been durably recorded. A post-write
   * hash alone is insufficient: Vell must see the same inode that it staged.
   * No filesystem-wide CAS is claimed; external writers must still stop.
   */
  async dispatch(receipt:WriteIntent,signal?:AbortSignal,onVerify?:()=>void):Promise<ExactSnapshot>{
    if(this.used||!this.staged||receipt.phase!=="staged"||receipt.stagedIdentity!==this.staged.identity||
      receipt.tempName!==this.reserved.tempName||receipt.expectedIdentity!==this.expected.identity||receipt.parentIdentity!==this.reserved.parentIdentity)throw Error("Invalid or consumed staged-write receipt");
    this.used=true;
    await this.verifyOriginal(signal);
    if(!sameSnapshot(this.staged,await inspectExact(this.temporary,signal)))throw Error("Staged file changed before dispatch");
    // Recheck the original after inspecting temporary data, minimizing the
    // final validation/rename window (which cannot be closed with Node rename).
    await this.verifyOriginal(signal);abort(signal);
    await rename(this.temporary,this.absolute);
    onVerify?.();
    await syncParent(this.parent);
    await this.verifyParent();
    const actual=await snapshot(this.workspace,this.relative);
    if(actual.hash!==this.staged.hash||actual.text!==this.next||renameIdentity(actual.identity)!==renameIdentity(this.staged.identity))throw Error("Post-write ownership or content mismatch");
    return actual;
  }
  /**
   * Only unlink the exact private temporary entry this object created, never
   * a new/replaced path or an unverified orphan left after an interruption.
   */
  async release():Promise<boolean>{
    try{
      const existing=await optionalStat(this.temporary);
      if(!existing)return true;
      await this.verifyParent();
      if(!this.createdIdentity||fileIdentity(existing)!==this.createdIdentity||!existing.isFile()||existing.isSymbolicLink()||existing.nlink!==1n||await realpath(this.temporary)!==this.temporary)return false;
      if(fileIdentity(await lstat(this.temporary,{bigint:true}))!==this.createdIdentity)return false;
      await unlink(this.temporary);await syncParent(this.parent);return true;
    }catch{return false;}
  }
}
