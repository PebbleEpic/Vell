import {constants,type BigIntStats} from "node:fs";
import {lstat,realpath,mkdir,open,rename,unlink,link,opendir} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {randomUUID} from "node:crypto";
import type {Workspace} from "../tools/workspace.js";
import {type Entry,type MemoryInput,type Snapshot,type Binding,type Origin,MEMORY_LIMITS,
  sha256,validId,newEntry,validateInput,encodeSnapshot,decodeSnapshot,object,integer,timestamp,uuidPattern} from "./types.js";

const missing=(e:unknown)=> (e as NodeJS.ErrnoException)?.code==="ENOENT";
const identity=(s:BigIntStats)=>[s.dev,s.ino].join(":");
const fingerprint=(s:BigIntStats)=>[s.dev,s.ino,s.mode,s.nlink,s.size,s.mtimeNs,s.ctimeNs].join(":");
const abort=(signal?:AbortSignal)=>{if(signal?.aborted)throw Error("Memory operation cancelled");};
const privateMode=(st:BigIntStats)=>process.platform==="win32"||(st.mode&0o077n)===0n;
const regular=(s:BigIntStats,max:number)=>s.isFile()&&!s.isSymbolicLink()&&s.nlink===1n&&s.size<=BigInt(max)&&privateMode(s);
const directory=(s:BigIntStats)=>s.isDirectory()&&!s.isSymbolicLink()&&privateMode(s);
const within=(parent:string,child:string)=>{const r=path.relative(parent,child);return r===""||(!r.startsWith(".."+path.sep)&&r!==".."&&!path.isAbsolute(r));};
export const defaultMemoryBase=()=>process.env.VELL_STATE_DIR??path.join(os.homedir(),".vell","state");
type Lease={version:1;pid:number;token:string;at:string};
type ReadResult={bytes:Buffer;fingerprint:string};
export type MemoryStatus={entries:number;revision:number;storageBytes:number;lease?:Lease};
type MutationStamp={snapshot:Snapshot;fingerprint:string|null};

async function boundedRead(file:string,max:number):Promise<ReadResult>{
  const initial=await lstat(file,{bigint:true});
  if(!regular(initial,max))throw Error("Unsafe or oversized memory state file");
  const fd=await open(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
  try{
    const before=await fd.stat({bigint:true});
    if(!regular(before,max)||fingerprint(before)!==fingerprint(initial))throw Error("Memory state changed during open");
    const buf=Buffer.alloc(Number(before.size));let offset=0;
    while(offset<buf.length){
      const {bytesRead}=await fd.read(buf,offset,buf.length-offset,offset);
      if(!bytesRead)throw Error("Incomplete memory state read");
      offset+=bytesRead;
    }
    const after=await fd.stat({bigint:true}),leaf=await lstat(file,{bigint:true});
    if(fingerprint(before)!==fingerprint(after)||fingerprint(after)!==fingerprint(leaf))
      throw Error("Memory state changed during read");
    return {bytes:buf,fingerprint:fingerprint(before)};
  }finally{await fd.close();}
}
async function syncDirectory(dir:string):Promise<void>{
  if(process.platform==="win32")return; // Windows directory fsync is not exposed reliably by Node.
  const fd=await open(dir,constants.O_RDONLY);
  try{await fd.sync();}catch(e){
    if(!["EINVAL","ENOTSUP","EOPNOTSUPP"].includes((e as NodeJS.ErrnoException).code??""))throw e;
  }finally{await fd.close();}
}
function decodeLease(bytes:Buffer):Lease{
  const v=object(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes)),["version","pid","token","at"],"memory lease");
  if(v.version!==1||typeof v.token!=="string"||!uuidPattern.test(v.token))throw Error("Malformed memory lease; inspect before recovery");
  return {version:1,pid:integer(v.pid,1,2147483647,"lease pid"),token:v.token,at:timestamp(v.at)};
}
export class MemoryStore{
  private constructor(readonly workspace:Workspace,readonly directory:string,readonly binding:Binding,
    private readonly dirIdentity:string){}
  static async open(workspace:Workspace,base=defaultMemoryBase()):Promise<MemoryStore>{
    await workspace.verifyRoot();
    if(within(workspace.root,path.resolve(base)))throw Error("Memory state must be outside the workspace");
    await mkdir(base,{recursive:true,mode:0o700});
    const root=await realpath(base);
    if(within(workspace.root,root))
      throw Error("Memory state must be outside the workspace; set VELL_STATE_DIR to a private directory");
    const namespace=path.join(root,"project-memory-v1");
    await mkdir(namespace,{mode:0o700}).catch(e=>{if((e as NodeJS.ErrnoException).code!=="EEXIST")throw e;});
    if(!directory(await lstat(namespace,{bigint:true}))||await realpath(namespace)!==namespace)throw Error("Unsafe memory namespace");
    const dir=path.join(namespace,sha256(workspace.root).slice(0,32));
    await mkdir(dir,{mode:0o700}).catch(e=>{if((e as NodeJS.ErrnoException).code!=="EEXIST")throw e;});
    const st=await lstat(dir,{bigint:true});
    if(!directory(st)||await realpath(dir)!==dir)throw Error("Unsafe memory directory");
    const ws=await lstat(workspace.root,{bigint:true});
    await workspace.verifyRoot();
    const store=new MemoryStore(workspace,dir,{workspace:workspace.root,identity:identity(ws)},identity(st));
    await store.check();
    return store;
  }
  private get file(){return path.join(this.directory,"memory.json");}
  private get lockFile(){return path.join(this.directory,"write.lock");}
  private async check(){
    await this.workspace.verifyRoot();
    const ws=await lstat(this.workspace.root,{bigint:true});
    const ds=await lstat(this.directory,{bigint:true});
    if(!directory(ds)||identity(ds)!==this.dirIdentity||await realpath(this.directory)!==this.directory
       ||identity(ws)!==this.binding.identity)throw Error("Memory or workspace directory was replaced");
  }
  private async current():Promise<MutationStamp>{
    await this.check();
    let saved:ReadResult;
    try{saved=await boundedRead(this.file,MEMORY_LIMITS.snapshotBytes);}catch(e){
      if(missing(e)){await this.check();return {snapshot:{version:1,binding:{...this.binding},revision:0,entries:[]},fingerprint:null};}
      throw e;
    }
    const snapshot=decodeSnapshot(saved.bytes,this.binding);
    await this.check();
    return {snapshot,fingerprint:saved.fingerprint};
  }
  async snapshot():Promise<Snapshot>{return (await this.current()).snapshot;}
  async status():Promise<MemoryStatus>{
    const current=await this.current(),result:MemoryStatus={
      entries:current.snapshot.entries.length,revision:current.snapshot.revision,
      storageBytes:current.fingerprint?Buffer.byteLength(encodeSnapshot(current.snapshot)):0};
    try{result.lease=decodeLease((await boundedRead(this.lockFile,512)).bytes);}catch(e){if(!missing(e))throw e;}
    await this.check();return result;
  }
  private async acquire(signal?:AbortSignal):Promise<Lease>{
    abort(signal);await this.check();
    const lease:Lease={version:1,pid:process.pid,token:randomUUID(),at:new Date().toISOString()};
    let h;
    try{h=await open(this.lockFile,"wx",0o600);}catch(e){
      if((e as NodeJS.ErrnoException).code==="EEXIST")throw Error("Memory is locked by another writer. Use memory status; retry after it exits.");
      throw e;
    }
    // If the process dies before creating valid metadata, never silently steal
    // the lock. The recovery docs cover malformed leases.
    try{await h.writeFile(JSON.stringify(lease));await h.sync();}
    finally{await h.close();}
    await this.check();
    return lease;
  }
  private async release(lease:Lease){
    await this.check();
    const now=await boundedRead(this.lockFile,512),owner=decodeLease(now.bytes);
    if(owner.token!==lease.token||owner.pid!==lease.pid)throw Error("Memory lock ownership changed");
    const last=await lstat(this.lockFile,{bigint:true});
    if(fingerprint(last)!==now.fingerprint)throw Error("Memory lock changed");
    await unlink(this.lockFile);
  }
  // Recovery never takes a live PID, and requires the exact token the user
  // reviewed. PID reuse therefore fails closed rather than risking a live write.
  async recoverLock(token:string):Promise<void>{
    validId(token);await this.check();
    const saved=await boundedRead(this.lockFile,512),owner=decodeLease(saved.bytes);
    if(owner.token!==token)throw Error("Memory lock token changed; inspect status again");
    try{process.kill(owner.pid,0);}catch(e){
      if((e as NodeJS.ErrnoException).code!=="ESRCH")throw Error("Cannot prove memory writer stopped");
      await this.check();
      if(fingerprint(await lstat(this.lockFile,{bigint:true}))!==saved.fingerprint)throw Error("Memory lease changed");
      await unlink(this.lockFile);return;
    }
    throw Error("Memory writer is still running; lock not removed");
  }
  private async commit(snapshot:Snapshot,old:string|null,signal?:AbortSignal):Promise<void>{
    const body=encodeSnapshot(snapshot),temp=path.join(this.directory,".memory-"+randomUUID()+".tmp");
    abort(signal);await this.check();
    const h=await open(temp,"wx",0o600);
    try{
      try{await h.writeFile(body,"utf8");await h.sync();}finally{await h.close();}
      await this.check();abort(signal);
      const latest=await this.current();
      if(latest.fingerprint!==old)throw Error("Memory snapshot changed; retry from latest revision");
      if(old===null){
        // Publish without overwriting a file created since the preceding check.
        await link(temp,this.file);await unlink(temp);
      }else await rename(temp,this.file);
      await syncDirectory(this.directory);
      await this.check();
    }finally{
      // Never unlink into a replaced directory.
      await this.check();
      await unlink(temp).catch(e=>{if(!missing(e))throw e;});
    }
  }
  private async mutate<T>(change:(snapshot:Snapshot)=>T,signal?:AbortSignal):Promise<T>{
    const lease=await this.acquire(signal);
    try{
      const {snapshot,fingerprint:old}=await this.current();
      abort(signal);
      if(snapshot.revision===Number.MAX_SAFE_INTEGER)throw Error("Memory revision exhausted");
      snapshot.revision++;
      const result=change(snapshot);
      await this.commit(snapshot,old,signal);
      return result;
    }finally{await this.release(lease);}
  }
  async add(input:MemoryInput,origin:Origin={type:"user"},signal?:AbortSignal):Promise<Entry>{
    const entry=newEntry(input,origin);
    return this.mutate(snapshot=>{
      if(snapshot.entries.length>=MEMORY_LIMITS.entries)throw Error("Memory entry limit reached; remove obsolete entries");
      snapshot.entries.push(entry);return entry;
    },signal);
  }
  async get(id:string):Promise<Entry>{
    validId(id);const entry=(await this.snapshot()).entries.find(e=>e.id===id);
    if(!entry)throw Error("Memory entry not found");return entry;
  }
  async edit(id:string,expected:number,input:MemoryInput,signal?:AbortSignal):Promise<Entry>{
    validId(id);integer(expected,1,Number.MAX_SAFE_INTEGER,"expected revision");const fields=validateInput(input);
    return this.mutate(snapshot=>{
      const i=snapshot.entries.findIndex(e=>e.id===id),old=snapshot.entries[i];
      if(!old||old.revision!==expected)throw Error("Memory entry missing or changed; show latest revision before editing");
      // Edited captured text becomes user-authored. Never falsely attribute edited text.
      const origin=old.text===fields.text?old.origin:{type:"user" as const};
      const entry:Entry={...old,...fields,origin,revision:old.revision+1,updated:new Date(Math.max(Date.now(),Date.parse(old.updated))).toISOString()};
      snapshot.entries[i]=entry;return entry;
    },signal);
  }
  async remove(id:string,expected:number,signal?:AbortSignal):Promise<Entry>{
    validId(id);integer(expected,1,Number.MAX_SAFE_INTEGER,"expected revision");
    return this.mutate(snapshot=>{
      const i=snapshot.entries.findIndex(e=>e.id===id),entry=snapshot.entries[i];
      if(!entry||entry.revision!==expected)throw Error("Memory entry missing or changed; show latest revision before removing");
      snapshot.entries.splice(i,1);return entry;
    },signal);
  }
  async orphanedTempFiles():Promise<string[]>{
    await this.check();
    const names:string[]=[],dir=await opendir(this.directory);let scanned=0;
    for await(const entry of dir){
      if(++scanned>1000||names.length>=100)break;
      if(entry.isFile()&&/^\.memory-[a-f\d-]{36}\.tmp$/u.test(entry.name))names.push(entry.name);
    }
    await this.check();return names.sort();
  }
}
