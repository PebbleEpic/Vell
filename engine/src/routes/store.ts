import {mkdir,lstat,realpath,open,rename,link,unlink} from "node:fs/promises";
import {constants} from "node:fs";
import {createHash,randomBytes} from "node:crypto";
import os from "node:os";
import path from "node:path";
import {decodeRouteSet,parseRouteJson,ROUTE_CONFIG_BYTES,type RouteSet} from "./profiles.js";

const fileName="routes.v1.json";
const lockName=".routes.lock";
const digest=(value:string|Buffer)=>createHash("sha256").update(value).digest("hex");
const absent=(error:unknown)=>(error as NodeJS.ErrnoException)?.code==="ENOENT";
const exists=(error:unknown)=>(error as NodeJS.ErrnoException)?.code==="EEXIST";
type Fingerprint={dev:bigint;ino:bigint;size:bigint;mtimeNs:bigint;ctimeNs:bigint};
type Identity={dev:bigint;ino:bigint};
function same(a:Identity,b:Identity):boolean{return a.dev===b.dev&&a.ino===b.ino;}
function unchanged(a:Fingerprint,b:Fingerprint):boolean{return same(a,b)&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;}
function own(s:{uid:bigint;mode:bigint},directory=false):boolean{
 if(process.platform==="win32")return true; // POSIX bits cannot establish Windows ACL ownership.
 const uid=process.getuid?.();
 return (uid===undefined||s.uid===BigInt(uid))&&(s.mode&(directory?0o022n:0o077n))===0n;
}
function contained(root:string,child:string):boolean{
 const rel=path.relative(root,child);
 return rel===""||(!path.isAbsolute(rel)&&rel!==".."&&!rel.startsWith(".."+path.sep));
}
export type RouteSnapshot={set:RouteSet;revision:string|null};
type Internal={snapshot:RouteSnapshot;fingerprint:Fingerprint|null};

/** Private, canonical-workspace keyed state. The lock serializes cooperating
 * Vell writers. It is not a security boundary against a local OS user that
 * can manipulate the same files. Stale locks fail shut; no unsafe auto-break. */
export class RouteStore{
 private constructor(private readonly directory:string,private readonly directoryIdentity:Identity){}
 static async open(workspaceRoot:string,base=process.env.VELL_STATE_DIR??path.join(os.homedir(),".vell","state")):Promise<RouteStore>{
  const workspace=await realpath(workspaceRoot),resolved=path.resolve(base);
  if(contained(workspace,resolved))throw Error("Route state must be outside the project");
  await mkdir(resolved,{recursive:true,mode:0o700});
  const baseInfo=await lstat(resolved,{bigint:true});
  if(!baseInfo.isDirectory()||baseInfo.isSymbolicLink()||!own(baseInfo,true))throw Error("Route state root must be private and not a symlink");
  const canonical=await realpath(resolved);
  if(contained(workspace,canonical))throw Error("Route state must be outside the project");
  const directory=path.join(canonical,"route-"+digest(workspace));
  await mkdir(directory,{mode:0o700}).catch(e=>{if(!exists(e))throw e;});
  const st=await lstat(directory,{bigint:true});
  if(!st.isDirectory()||st.isSymbolicLink()||!own(st,true)||await realpath(directory)!==directory)
    throw Error("Unsafe route state directory");
  return new RouteStore(directory,st);
 }
 private file(name:string):string{return path.join(this.directory,name);}
 private async checkDirectory(){
   const s=await lstat(this.directory,{bigint:true});
   if(!s.isDirectory()||s.isSymbolicLink()||!own(s,true)||!same(s,this.directoryIdentity)||await realpath(this.directory)!==this.directory)
    throw Error("Route state directory changed");
 }
 private async fingerprint(name:string,max=ROUTE_CONFIG_BYTES):Promise<Fingerprint|null>{
  try{
   const s=await lstat(this.file(name),{bigint:true});
   if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1n||!own(s)||s.size>BigInt(max))throw Error("Unsafe or oversized route state file");
   return s;
  }catch(error){if(absent(error))return null;throw error;}
 }
 private async readInternal():Promise<Internal>{
  await this.checkDirectory();
  const before=await this.fingerprint(fileName);
  if(!before)return {snapshot:{set:{version:1,profiles:[]},revision:null},fingerprint:null};
  const handle=await open(this.file(fileName),constants.O_RDONLY|(constants.O_NOFOLLOW??0));
  try{
   const stat=await handle.stat({bigint:true});
   if(!stat.isFile()||stat.nlink!==1n||!own(stat)||!unchanged(before,stat))throw Error("Route state changed before read");
   const bytes=Buffer.alloc(Number(stat.size)+1);
   let used=0;
   while(used<bytes.length){const read=await handle.read(bytes,used,bytes.length-used,used);if(!read.bytesRead)break;used+=read.bytesRead;}
   const after=await handle.stat({bigint:true});
   await this.checkDirectory();
   const named=await this.fingerprint(fileName);
   if(BigInt(used)!==stat.size||!named||!unchanged(stat,after)||!unchanged(after,named))throw Error("Route state changed during read");
   const blob=bytes.subarray(0,used);
   const set=decodeRouteSet(parseRouteJson(new TextDecoder("utf-8",{fatal:true}).decode(blob)));
   return {snapshot:{set,revision:digest(blob)},fingerprint:named};
  }finally{await handle.close();}
 }
 async read():Promise<RouteSnapshot>{return (await this.readInternal()).snapshot;}
 /** Whole-set replacement with an explicit prior revision. The snapshot is
  * immutable to the caller; stale concurrent edits cannot clobber newer ones. */
 async replace(next:RouteSet,expectedRevision:string|null):Promise<RouteSnapshot>{
  const set=decodeRouteSet(next);
  const bytes=Buffer.from(JSON.stringify(set,null,2)+"\n");
  if(bytes.length>ROUTE_CONFIG_BYTES)throw Error("Route state exceeds maximum size");
  await this.checkDirectory();
  let lock:Awaited<ReturnType<typeof open>>;
  try{lock=await open(this.file(lockName),"wx",0o600);}
  catch(error){if(exists(error))throw Error("Route state is locked by another writer; retry when it finishes");throw error;}
  const lockId=await lock.stat({bigint:true});
  const temp=".routes.tmp-"+randomBytes(12).toString("hex");
  try{
   await lock.writeFile(JSON.stringify({pid:process.pid,created:Date.now()}));
   await lock.sync();
   const current=await this.readInternal();
   if(current.snapshot.revision!==expectedRevision)throw Error("Route configuration changed during review; reopen before replacing it");
   const out=await open(this.file(temp),"wx",0o600);
   try{await out.writeFile(bytes);await out.sync();}finally{await out.close();}
   await this.checkDirectory();
   const named=await this.fingerprint(fileName);
   const lockNamed=await this.fingerprint(lockName,1024);
   if(!lockNamed||!same(lockId,lockNamed)||((named===null)!==(current.fingerprint===null))||
      (named&&current.fingerprint&&!unchanged(named,current.fingerprint)))throw Error("Route state changed during replacement");
   if(named)await rename(this.file(temp),this.file(fileName));
   else await link(this.file(temp),this.file(fileName));
   // Flush directory metadata where supported. Windows may reject directory
   // handles or fsync; the file itself was flushed and replacement atomic.
   if(process.platform!=="win32"){
    const dir=await open(this.directory,constants.O_RDONLY);
    try{await dir.sync();}catch(e){if(!["EINVAL","ENOTSUP","EBADF"].includes((e as NodeJS.ErrnoException).code??""))throw e;}finally{await dir.close();}
   }
   return {set,revision:digest(bytes)};
  }finally{
   await lock.close();
   await this.checkDirectory();
   await unlink(this.file(temp)).catch(e=>{if(!absent(e))throw e;});
   const lockNamed=await this.fingerprint(lockName,1024);
   if(lockNamed&&same(lockNamed,lockId))await unlink(this.file(lockName));
  }
 }
}
