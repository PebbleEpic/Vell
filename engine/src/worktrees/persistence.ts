import {constants} from "node:fs";
import {createHash,randomUUID} from "node:crypto";
import {lstat,realpath,mkdir,open,rename,unlink,rmdir,readdir} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import type {Workspace} from "../tools/workspace.js";

export const ID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
export const OID=/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
export const PHASES=["creating","ready","cancelled","promoting","promoted","removing","removed","interrupted"] as const;
export type Phase=typeof PHASES[number];
export interface WorktreeRecord {
  version:1;
  id:string;
  root:string;
  rootIdentity:string;
  gitIdentity:string;
  base:string;
  branch:string;
  objective:string;
  createdAt:string;
  updatedAt:string;
  phase:Phase;
  candidateIdentity?:string;
  adminName?:string;
  adminIdentity?:string;
  pendingHead?:string;
  promotedHead?:string;
}
export const MAX_RECORD=16384;
const LOCK=".lease";
const leasePattern=/^owner-([1-9][0-9]{0,9})-([0-9a-f-]{36})$/u;
export const sha256=(data:string|Uint8Array)=>createHash("sha256").update(data).digest("hex");
export const isMissing=(e:unknown)=>(e as NodeJS.ErrnoException).code==="ENOENT";
export function contains(parent:string,child:string):boolean {
  const rel=path.relative(parent,child);
  return rel===""||(!path.isAbsolute(rel)&&rel!==".."&&!rel.startsWith(".."+path.sep));
}
export async function statIf(file:string){
  try{return await lstat(file,{bigint:true});}catch(e){if(isMissing(e))return null;throw e;}
}
export async function dirIdentity(file:string,privateDir=false):Promise<string>{
  const st=await lstat(file,{bigint:true});
  if(!st.isDirectory()||st.isSymbolicLink()||await realpath(file)!==file)throw Error("Unsafe directory: "+file);
  if(privateDir&&process.platform!=="win32"&&((st.mode&0o077n)!==0n||(process.getuid&&st.uid!==BigInt(process.getuid()))))throw Error("Workbench storage must be private and user-owned");
  return st.dev+":"+st.ino;
}
/** Read only regular, single-linked, unchanged bounded files without following symlinks. */
export async function readBounded(file:string,max:number,privateFile=false):Promise<string>{
  const before=await lstat(file,{bigint:true});
  const fingerprint=(s:typeof before)=>[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(":");
  if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1n||before.size>BigInt(max))throw Error("Invalid bounded file");
  if(privateFile&&process.platform!=="win32"&&((before.mode&0o077n)!==0n||(process.getuid&&before.uid!==BigInt(process.getuid()))))throw Error("Workbench record is not private");
  const handle=await open(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
  try{
    if(fingerprint(await handle.stat({bigint:true}))!==fingerprint(before))throw Error("File changed before open");
    const bytes=Buffer.alloc(Number(before.size)+1);
    let used=0;
    while(used<bytes.length){
      const part=await handle.read(bytes,used,bytes.length-used,used);
      if(!part.bytesRead)break;
      used+=part.bytesRead;
    }
    if(BigInt(used)!==before.size||fingerprint(await handle.stat({bigint:true}))!==fingerprint(before)||fingerprint(await lstat(file,{bigint:true}))!==fingerprint(before))throw Error("File changed during read");
    return new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,used));
  }finally{await handle.close();}
}
async function writeExclusive(file:string,value:string){
  if(Buffer.byteLength(value)>MAX_RECORD)throw Error("Record exceeds storage bounds");
  const f=await open(file,"wx",0o600);
  try{await f.writeFile(value,"utf8");await f.sync();}finally{await f.close();}
}
const cleanText=(value:unknown,max:number):value is string=>typeof value==="string"&&value.length<=max&&!/[\x00-\x1f\x7f-\x9f\p{Cf}\p{Zl}\p{Zp}]/u.test(value);
export function validBranch(value:string):boolean{
  return value.startsWith("refs/heads/")&&value.length<=220&&value.slice(11).split("/").every(s=>/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(s)&&!s.endsWith(".")&&!s.endsWith(".lock")&&!s.includes(".."));
}
const validIdentity=(v:unknown):v is string=>typeof v==="string"&&/^\d+:\d+$/u.test(v);
function decode(json:string,root:string,id:string):WorktreeRecord{
  const r=JSON.parse(json) as WorktreeRecord;
  if(!r||r.version!==1||r.id!==id||r.root!==root||!validIdentity(r.rootIdentity)||!validIdentity(r.gitIdentity)||!OID.test(r.base)||!validBranch(r.branch)||
    !cleanText(r.objective,512)||!PHASES.includes(r.phase)||!cleanText(r.createdAt,32)||!Number.isFinite(Date.parse(r.createdAt))||!cleanText(r.updatedAt,32)||!Number.isFinite(Date.parse(r.updatedAt)))throw Error("Invalid worktree ownership record");
  if(r.candidateIdentity!==undefined&&!validIdentity(r.candidateIdentity)||r.adminIdentity!==undefined&&!validIdentity(r.adminIdentity)||
    r.adminName!==undefined&&!/^tree(?:[0-9]{1,8})?$/u.test(r.adminName)||
    r.pendingHead!==undefined&&!OID.test(r.pendingHead)||r.promotedHead!==undefined&&!OID.test(r.promotedHead))throw Error("Invalid worktree recovery metadata");
  if((r.candidateIdentity!==undefined)!==(r.adminName!==undefined)||(r.adminName!==undefined)!==(r.adminIdentity!==undefined))throw Error("Incomplete worktree identity");
  if(["ready","cancelled","promoting","promoted","removing"].includes(r.phase)&&!r.candidateIdentity)throw Error("Missing worktree identity");
  if(r.phase==="promoting"&&!r.pendingHead||r.phase==="promoted"&&!r.promotedHead)throw Error("Missing promotion identity");
  return r;
}
export function validateObjective(value:string):string{
  const t=value.trim();
  if(!cleanText(t,512))throw Error("Objective must be a short, plain-text label");
  return t;
}
export function workbenchLocation(workspace:Workspace,baseDir?:string):string{
  return path.join(path.resolve(baseDir??path.join(os.homedir(),".vell","worktrees")),sha256(workspace.root).slice(0,32));
}
export interface StaleLease{pid:number;token:string}
function processGone(pid:number):boolean{
  try{process.kill(pid,0);return false;}catch(e){return (e as NodeJS.ErrnoException).code==="ESRCH";}
}
function leaseName(lease:StaleLease):string{return "owner-"+lease.pid+"-"+lease.token;}

/**
 * Registry per canonical workspace, outside the checkout. Atomic, fully
 * populated lease directory serializes Vell mutations across processes.
 * The unique marker name prevents stale-release code from deleting another
 * process's lease. This is not a lock against users or external Git clients.
 */
export class WorktreeStore {
  private constructor(readonly workspace:Workspace,readonly root:string,private readonly identity:string){}
  static async open(workspace:Workspace,baseDir?:string,create=false):Promise<WorktreeStore|null>{
    await workspace.verifyRoot();
    const base=path.resolve(baseDir??path.join(os.homedir(),".vell","worktrees"));
    if(contains(workspace.root,base)||contains(base,workspace.root))throw Error("Workbench storage and project must not overlap");
    let ancestor=base;
    for(;;){
      if(await statIf(ancestor))break;
      const parent=path.dirname(ancestor);
      if(parent===ancestor)throw Error("Invalid workbench location");
      ancestor=parent;
    }
    if(await realpath(ancestor)!==ancestor)throw Error("Workbench storage must not traverse a symbolic link");
    const root=workbenchLocation(workspace,baseDir);
    if(!create&&(!await statIf(base)||!await statIf(root)))return null;
    if(create){
      await mkdir(base,{recursive:true,mode:0o700});
      await dirIdentity(base,true);
      await mkdir(root,{mode:0o700}).catch(e=>{if(e.code!=="EEXIST")throw e;});
    }
    await dirIdentity(base,true);
    return new WorktreeStore(workspace,root,await dirIdentity(root,true));
  }
  async verify(){
    await this.workspace.verifyRoot();
    await dirIdentity(path.dirname(this.root),true);
    if(await dirIdentity(this.root,true)!==this.identity)throw Error("Workbench registry directory changed");
  }
  directory(id:string):string{
    if(!ID.test(id))throw Error("Invalid worktree ID");
    return path.join(this.root,id);
  }
  candidate(id:string):string{return path.join(this.directory(id),"tree");}
  async newRecord(r:WorktreeRecord){
    await this.verify();
    const directory=this.directory(r.id);
    await mkdir(directory,{mode:0o700});
    // The ownership record is established before checkout. A crash here
    // leaves an incomplete directory which is never automatically deleted.
    await writeExclusive(path.join(directory,"record.json"),JSON.stringify(r));
  }
  async read(id:string):Promise<WorktreeRecord>{
    await this.verify();
    const d=this.directory(id);
    await dirIdentity(d,true);
    return decode(await readBounded(path.join(d,"record.json"),MAX_RECORD,true),this.workspace.root,id);
  }
  async save(record:WorktreeRecord){
    await this.verify();
    const d=this.directory(record.id);
    await dirIdentity(d,true);
    await this.read(record.id);
    const next={...record,updatedAt:new Date().toISOString()};
    const content=JSON.stringify(next);
    decode(content,this.workspace.root,record.id);
    const temp=path.join(d,".record-"+randomUUID());
    await writeExclusive(temp,content);
    try{await rename(temp,path.join(d,"record.json"));}finally{await unlink(temp).catch(e=>{if(!isMissing(e))throw e;});}
    Object.assign(record,next);
  }
  async list():Promise<{id:string;record?:WorktreeRecord;error?:string}[]>{
    await this.verify();
    const entries=await readdir(this.root,{withFileTypes:true});
    if(entries.length>512)throw Error("Workbench registry exceeds the 512-entry inventory limit");
    const result:{id:string;record?:WorktreeRecord;error?:string}[]=[];
    for(const e of entries.filter(e=>ID.test(e.name)).sort((a,b)=>a.name.localeCompare(b.name))){
      try{result.push({id:e.name,record:await this.read(e.name)});}catch{result.push({id:e.name,error:"Ownership record missing or invalid; no automatic deletion"});}
    }
    return result;
  }
  async lease<T>(fn:()=>Promise<T>):Promise<T>{
    await this.verify();
    const owner={pid:process.pid,token:randomUUID()},name=leaseName(owner);
    const temp=path.join(this.root,".lease-new-"+owner.token),lock=path.join(this.root,LOCK);
    await mkdir(temp,{mode:0o700});
    try{
      await writeExclusive(path.join(temp,name),"Vell workbench lease\n");
      try{await rename(temp,lock);}catch(e){
        if(await statIf(lock))throw Error("Workbench operation already in progress; use recover after an interrupted process exits");
        throw e;
      }
    }finally{
      await unlink(path.join(temp,name)).catch(e=>{if(!isMissing(e))throw e;});
      await rmdir(temp).catch(e=>{if(!isMissing(e))throw e;});
    }
    try{return await fn();}
    finally{
      await this.verify();
      const marker=path.join(lock,name);
      if(await statIf(marker)){
        await dirIdentity(lock,true);
        await readBounded(marker,256,true);
        await unlink(marker);
        // A contender may have installed a new, nonempty lock directory.
        await rmdir(lock).catch(e=>{if(!["ENOENT","ENOTEMPTY","EEXIST"].includes(e.code))throw e;});
      }
    }
  }
  async staleLease():Promise<StaleLease|null>{
    await this.verify();
    const lock=path.join(this.root,LOCK);
    if(!await statIf(lock))return null;
    await dirIdentity(lock,true);
    const names=await readdir(lock);
    if(names.length!==1)throw Error("Invalid workbench lease; close all Vell processes and inspect registry manually");
    const m=leasePattern.exec(names[0]!);
    if(!m||!ID.test(m[2]!))throw Error("Invalid workbench lease");
    const pid=Number(m[1]);
    if(!processGone(pid))throw Error("Workbench lease owner is still running or cannot be verified as exited");
    if(await readBounded(path.join(lock,names[0]!),256,true)!=="Vell workbench lease\n")throw Error("Invalid workbench lease marker");
    return {pid,token:m[2]!};
  }
  async releaseStale(expected:StaleLease){
    const stale=await this.staleLease();
    if(!stale||stale.pid!==expected.pid||stale.token!==expected.token)throw Error("Workbench lease changed; retry recovery");
    const lock=path.join(this.root,LOCK);
    await unlink(path.join(lock,leaseName(stale)));
    await rmdir(lock).catch(e=>{if(!["ENOENT","ENOTEMPTY","EEXIST"].includes(e.code))throw e;});
  }
}
