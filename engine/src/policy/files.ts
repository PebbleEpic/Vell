import {constants,type BigIntStats} from "node:fs";
import {mkdir,lstat,realpath,open,link,rename,unlink} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {randomUUID} from "node:crypto";
import type {Workspace} from "../tools/workspace.js";
import {digest,record,int,isoDate,uuidPattern,type PolicyBinding} from "./schema.js";

export const policyBase=()=>process.env.VELL_STATE_DIR??path.join(os.homedir(),".vell","state");
const isMissing=(e:unknown)=>(e as NodeJS.ErrnoException)?.code==="ENOENT";
const code=(e:unknown)=>(e as NodeJS.ErrnoException)?.code;
const privateMode=(s:BigIntStats)=>process.platform==="win32"||(s.mode&0o077n)===0n;
const dirOk=(s:BigIntStats)=>s.isDirectory()&&!s.isSymbolicLink()&&privateMode(s);
const fileOk=(s:BigIntStats,max:number)=>s.isFile()&&!s.isSymbolicLink()&&s.nlink===1n&&s.size<=BigInt(max)&&privateMode(s);
const id=(s:BigIntStats)=>[s.dev,s.ino].join(":");
const stamp=(s:BigIntStats)=>[s.dev,s.ino,s.mode,s.nlink,s.size,s.mtimeNs,s.ctimeNs].join(":");
const inTree=(parent:string,child:string)=>{const relative=path.relative(parent,child);return relative===""||(!relative.startsWith(".."+path.sep)&&relative!==".."&&!path.isAbsolute(relative));};
export type PolicyFile="profile"|"audit";
type Lease={version:1;token:string;pid:number;at:string};
type FileRead={bytes:Buffer;stamp:string};
const cancelled=(signal?:AbortSignal)=>{if(signal?.aborted)throw Error("Policy operation cancelled");};
async function exists(file:string):Promise<BigIntStats|undefined>{
  try{return await lstat(file,{bigint:true});}catch(e){if(isMissing(e))return;throw e;}
}
async function strictRead(file:string,max:number):Promise<FileRead|undefined>{
  const leaf=await exists(file);if(!leaf)return;
  if(!fileOk(leaf,max))throw Error("Unsafe or oversized policy state file");
  const h=await open(file,constants.O_RDONLY|(constants.O_NONBLOCK??0)|(constants.O_NOFOLLOW??0));
  try{
    const first=await h.stat({bigint:true});
    if(!fileOk(first,max)||stamp(first)!==stamp(leaf))throw Error("Policy file changed during open");
    const bytes=Buffer.alloc(Number(first.size));let at=0;
    while(at<bytes.length){const read=await h.read(bytes,at,bytes.length-at,at);if(!read.bytesRead)throw Error("Incomplete policy read");at+=read.bytesRead;}
    if(stamp(first)!==stamp(await h.stat({bigint:true}))||stamp(first)!==stamp(await lstat(file,{bigint:true})))
      throw Error("Policy state changed during read");
    return {bytes,stamp:stamp(first)};
  }finally{await h.close();}
}
function leaseFrom(bytes:Buffer):Lease{
  const v=record(JSON.parse(new TextDecoder("utf8",{fatal:true}).decode(bytes)),["version","token","pid","at"],"policy lease");
  if(v.version!==1||typeof v.token!=="string"||!uuidPattern.test(v.token))throw Error("Malformed policy writer lease");
  return {version:1,token:v.token,pid:int(v.pid,1,2147483647,"writer pid"),at:isoDate(v.at)};
}
async function privateDirectory(file:string,create:boolean):Promise<BigIntStats|undefined>{
  if(create)await mkdir(file,{mode:0o700}).catch(e=>{if(code(e)!=="EEXIST")throw e;});
  const st=await exists(file);if(!st)return;
  if(!dirOk(st)||await realpath(file)!==file)throw Error("Unsafe private policy state directory");
  return st;
}
async function syncDirectory(file:string):Promise<void>{
  if(process.platform==="win32")return;
  const h=await open(file,constants.O_RDONLY);
  try{await h.sync();}catch(e){if(!["EINVAL","ENOTSUP","EOPNOTSUPP"].includes(code(e)??""))throw e;}
  finally{await h.close();}
}
export class PolicyFiles{
  private constructor(readonly workspace:Workspace,readonly directory:string,readonly binding:PolicyBinding,private readonly dirId:string){}
  static async open(workspace:Workspace,base=policyBase(),create=false):Promise<PolicyFiles|undefined>{
    await workspace.verifyRoot();
    if(create&&inTree(workspace.root,path.resolve(base)))throw Error("Policy state must be outside the workspace");
    if(create)await mkdir(base,{recursive:true,mode:0o700});
    const baseInfo=await exists(base);if(!baseInfo)return;
    const resolved=await realpath(base);
    const namespace=path.join(resolved,"project-policy-v1");
    if(inTree(workspace.root,resolved)){
      // A caller may use a workspace-local state root for legacy sessions.
      // An absent policy is not a corrupt policy; never create one there.
      if(!create&&!await exists(namespace))return;
      throw Error("Policy state must be outside the workspace");
    }
    if(!await privateDirectory(namespace,create))return;
    const dir=path.join(namespace,digest(workspace.root).slice(0,32)),st=await privateDirectory(dir,create);
    if(!st)return;
    const ws=await lstat(workspace.root,{bigint:true});
    const files=new PolicyFiles(workspace,dir,{workspace:workspace.root,identity:id(ws)},id(st));
    await files.check();return files;
  }
  async check(){
    await this.workspace.verifyRoot();
    const st=await lstat(this.directory,{bigint:true}),ws=await lstat(this.workspace.root,{bigint:true});
    if(!dirOk(st)||id(st)!==this.dirId||await realpath(this.directory)!==this.directory||id(ws)!==this.binding.identity)
      throw Error("Policy directory or workspace was replaced");
  }
  private file(kind:PolicyFile){return path.join(this.directory,kind+".json");}
  private lease(kind:PolicyFile){return path.join(this.directory,kind+".lock");}
  async read(kind:PolicyFile,max:number):Promise<FileRead|undefined>{
    await this.check();const result=await strictRead(this.file(kind),max);await this.check();return result;
  }
  async lockStatus(kind:PolicyFile):Promise<Lease|undefined>{
    await this.check();const result=await strictRead(this.lease(kind),256);
    const lease=result?leaseFrom(result.bytes):undefined;await this.check();return lease;
  }
  private async acquire(kind:PolicyFile,signal?:AbortSignal):Promise<Lease>{
    cancelled(signal);await this.check();
    const lease:Lease={version:1,token:randomUUID(),pid:process.pid,at:new Date().toISOString()};
    let h;
    try{h=await open(this.lease(kind),"wx",0o600);}catch(e){
      if(code(e)==="EEXIST")throw Error("Policy "+kind+" has a writer lease; inspect policy status");
      throw e;
    }
    try{await h.writeFile(JSON.stringify(lease));await h.sync();}finally{await h.close();}
    await this.check();return lease;
  }
  private async release(kind:PolicyFile,lease:Lease){
    await this.check();const current=await strictRead(this.lease(kind),256);
    if(!current||leaseFrom(current.bytes).token!==lease.token)throw Error("Policy lease ownership changed");
    if(stamp(await lstat(this.lease(kind),{bigint:true}))!==current.stamp)throw Error("Policy lease changed");
    await unlink(this.lease(kind));
  }
  async recover(kind:PolicyFile,token:string):Promise<void>{
    if(!uuidPattern.test(token))throw Error("Invalid policy recovery token");
    await this.check();const current=await strictRead(this.lease(kind),256);
    if(!current)throw Error("No policy lease to recover");
    const lease=leaseFrom(current.bytes);
    if(lease.token!==token)throw Error("Policy recovery token changed");
    try{process.kill(lease.pid,0);}catch(e){
      if(code(e)!=="ESRCH")throw Error("Cannot prove the policy writer stopped");
      await this.check();
      if(stamp(await lstat(this.lease(kind),{bigint:true}))!==current.stamp)throw Error("Policy lease changed");
      await unlink(this.lease(kind));return;
    }
    throw Error("Policy writer PID is still alive");
  }
  /** The lock is held only during a local atomic transaction. Readers do not
   * wait on locks; they see a complete old or new revision, or fail closed. */
  async transaction<T>(kind:PolicyFile,work:()=>Promise<T>,signal?:AbortSignal):Promise<T>{
    const lease=await this.acquire(kind,signal);
    try{cancelled(signal);return await work();}finally{await this.release(kind,lease);}
  }
  async publish(kind:PolicyFile,bytes:Buffer,previous:string|null,limit:number):Promise<void>{
    if(bytes.length>limit)throw Error("Policy file exceeds limit");
    await this.check();
    const dest=this.file(kind),temp=path.join(this.directory,"."+kind+"-"+randomUUID()+".tmp"),h=await open(temp,"wx",0o600);
    try{
      try{await h.writeFile(bytes);await h.sync();}finally{await h.close();}
      await this.check();
      const latest=await this.read(kind,limit);
      if((latest?.stamp??null)!==previous)throw Error("Policy state changed during transaction");
      // Atomic no-overwrite initialization; replacement only when old file identity is unchanged.
      if(previous===null){await link(temp,dest);await unlink(temp);}else await rename(temp,dest);
      await syncDirectory(this.directory);await this.check();
    }finally{
      await this.check();
      await unlink(temp).catch(e=>{if(!isMissing(e))throw e;});
    }
  }
  async remove(kind:PolicyFile,previous:string|null,limit:number):Promise<void>{
    await this.check();
    const latest=await this.read(kind,limit);
    if((latest?.stamp??null)!==previous)throw Error("Policy state changed during removal");
    if(latest){await unlink(this.file(kind));await syncDirectory(this.directory);}
    await this.check();
  }
}
