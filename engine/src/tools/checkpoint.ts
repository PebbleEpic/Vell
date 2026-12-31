import {constants as fsFlags} from "node:fs";
import {lstat,open,realpath,rename,link,unlink} from "node:fs/promises";
import {createHash,randomUUID} from "node:crypto";
import path from "node:path";
import {byteLength} from "../core/limits.js";
import type {Approve} from "../core/types.js";
import {Workspace,validRelative} from "./workspace.js";

type Status="pending"|"applied"|"undone"|"superseded"|"uncertain"|"aborted";
type Entry={id:string;path:string;before:string;after:string;at:string;status:Status};
export type CheckpointRow={id:string;path:string;status:Status;at:string};
type RecordFile={version:1;workspace:string;entries:Entry[]};
const MAX_ENTRIES=24,MAX_RECORD_BYTES=2*1024*1024,MAX_PREVIEW_BYTES=32*1024;
const hash=(v:string|Buffer)=>createHash("sha256").update(v).digest("hex");
const records=new WeakMap<Workspace,Map<string,CheckpointJournal>>();
const busy=new Set<string>();
const validStatus=new Set<Status>(["pending","applied","undone","superseded","uncertain","aborted"]);
const safeText=(s:string)=>!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(s)&&!/\r(?!\n)/u.test(s)&&!s.startsWith("\ufeff");
const eligible=(p:string,before:string|null,after:string)=>before!==null&&before!==after&&validRelative(p)&&safeText(before)&&safeText(after)&&byteLength(before)+byteLength(after)<=MAX_PREVIEW_BYTES;
type DiskSnapshot={value:RecordFile;digest:string|null;identity?:{dev:bigint;ino:bigint;size:bigint;mtimeNs:bigint;ctimeNs:bigint}};
const same=(a:DiskSnapshot["identity"],b:DiskSnapshot["identity"])=>!!a&&!!b&&a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
export class CheckpointJournal{
  get persistent():boolean{return this.directory!==undefined;}
  private memory:RecordFile;
  private readonly key:string;
  private directoryIdentity?:{dev:bigint;ino:bigint};
  constructor(private readonly workspace:Workspace,private readonly directory?:string){
    this.memory={version:1,workspace:workspace.root,entries:[]};this.key=directory?path.join(directory,".checkpoints-v1"):workspace.root+"\0memory";
  }
  private async checkDirectory(){
    if(!this.directory)return;
    const st=await lstat(this.directory,{bigint:true});
    if(!st.isDirectory()||st.isSymbolicLink()||await realpath(this.directory)!==this.directory||(process.platform!=="win32"&&((st.mode&0o077n)!==0n||(process.getuid&&st.uid!==BigInt(process.getuid())))))throw Error("Checkpoint storage directory changed or not private");
    if(this.directoryIdentity&&(st.dev!==this.directoryIdentity.dev||st.ino!==this.directoryIdentity.ino))throw Error("Checkpoint storage directory changed");
    this.directoryIdentity={dev:st.dev,ino:st.ino};
  }
  private validate(raw:unknown):RecordFile{
    const r=raw as RecordFile;
    if(!r||r.version!==1||r.workspace!==this.workspace.root||!Array.isArray(r.entries)||r.entries.length>MAX_ENTRIES)throw Error("Invalid checkpoint store");
    const ids=new Set<string>();
    for(const e of r.entries){
      if(!e||typeof e.id!=="string"||!/^[a-f0-9-]{36}$/u.test(e.id)||ids.has(e.id)||typeof e.path!=="string"||typeof e.before!=="string"||typeof e.after!=="string"||typeof e.at!=="string"||!validStatus.has(e.status)||!eligible(e.path,e.before,e.after))throw Error("Invalid checkpoint entry");
      ids.add(e.id);
    }
    return r;
  }
  private async load():Promise<DiskSnapshot>{
    if(!this.directory)return {value:structuredClone(this.memory),digest:null};
    await this.checkDirectory();
    let stat;
    try{stat=await lstat(this.key,{bigint:true});}catch(e){if((e as NodeJS.ErrnoException).code==="ENOENT")return {value:{version:1,workspace:this.workspace.root,entries:[]},digest:null};throw e;}
    if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1n||stat.size>BigInt(MAX_RECORD_BYTES)||(process.platform!=="win32"&&((stat.mode&0o077n)!==0n||(process.getuid&&stat.uid!==BigInt(process.getuid())))))throw Error("Invalid checkpoint storage file");
    const fh=await open(this.key,fsFlags.O_RDONLY|(fsFlags.O_NOFOLLOW??0));
    try{
      const first=await fh.stat({bigint:true});if(!same(first,stat))throw Error("Checkpoint file changed");
      const b=Buffer.alloc(Number(first.size)+1);let used=0;
      while(used<b.length){const r=await fh.read(b,used,b.length-used,used);if(!r.bytesRead)break;used+=r.bytesRead;}
      const final=await fh.stat({bigint:true});await this.checkDirectory();const named=await lstat(this.key,{bigint:true});
      if(first.size!==BigInt(used)||!same(first,final)||!same(final,named)||named.nlink!==1n)throw Error("Checkpoint file changed");
      const bytes=b.subarray(0,used);return {value:this.validate(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes))),digest:hash(bytes),identity:final};
    }finally{await fh.close();}
  }
  private async save(record:RecordFile,expected:DiskSnapshot):Promise<void>{
    if(!this.directory){this.memory=structuredClone(record);return;}
    const data=JSON.stringify(record);if(byteLength(data)>MAX_RECORD_BYTES)throw Error("Checkpoint store too large");
    await this.checkDirectory();const temp=path.join(this.directory,".checkpoint-"+randomUUID()+".tmp");
    try{
      const f=await open(temp,"wx",0o600);
      try{await f.writeFile(data,"utf8");await f.sync();}finally{await f.close();}
      const now=await this.load();
      if(now.digest!==expected.digest||((expected.identity||now.identity)&&!same(expected.identity,now.identity)))throw Error("Checkpoint storage changed; no overwrite");
      if(now.digest===null)await link(temp,this.key);else await rename(temp,this.key);
    }finally{await unlink(temp).catch(()=>{});}
  }
  private async exclusive<T>(work:()=>Promise<T>):Promise<T>{
    if(busy.has(this.key))throw Error("Checkpoint operation already in progress");
    busy.add(this.key);try{return await work();}finally{busy.delete(this.key);}
  }
  async list():Promise<CheckpointRow[]>{
    const r=await this.load();return r.value.entries.map(({id,path,status,at})=>({id,path,status,at})).reverse();
  }
  /** A pending journal is durable before any eligible replacement. No automatic
   * recovery replay; unknown outcomes remain visible as pending/uncertain. */
  async mutate(file:string,before:string|null,after:string,action:()=>Promise<void>):Promise<boolean>{
    if(!eligible(file,before,after)){await action();return false;}
    return await this.exclusive(async()=>{
      const prior=await this.load();const entries=prior.value.entries;
      if(entries.some(e=>(e.status==="pending"||e.status==="uncertain")&&e.path===file))throw Error("An earlier checkpoint has an uncertain outcome for this file; inspect before editing");
      if(await this.workspace.read(file)!==before)throw Error("File changed before checkpoint preparation");
      // Preserve ambiguous records; evict only the oldest resolved records.
      const next=entries.map(e=>e.status==="undone"?{...e,status:"superseded" as const}:e);
      while(next.length>=MAX_ENTRIES){const i=next.findIndex(e=>e.status!=="pending"&&e.status!=="uncertain");if(i<0)throw Error("Too many unresolved checkpoints");next.splice(i,1);}
      const checkpoint:Entry={id:randomUUID(),path:file,before:before!,after,at:new Date().toISOString(),status:"pending"};
      next.push(checkpoint);
      await this.save({...prior.value,entries:next},prior);
      let error:unknown;
      try{await action();}catch(e){error=e;}
      let state:Status="uncertain";
      try{const actual=await this.workspace.read(file);state=actual===after?"applied":actual===before?"aborted":"uncertain";}catch{/* do not infer success */}
      const current=await this.load();
      const entry=current.value.entries.find(e=>e.id===checkpoint.id);
      if(!entry||entry.status!=="pending")throw Error("File effect may have occurred; checkpoint state changed");
      entry.status=state;
      await this.save(current.value,current);
      if(error)throw error;
      if(state!=="applied")throw Error("Could not verify checkpointed write");
      return true;
    });
  }
  /** Resolve crash-marker ambiguity without modifying the project file.
   * Explicitly abandoning a record is also metadata-only. */
  async resolve(id:string,approve:Approve,forget=false):Promise<string>{
    return await this.exclusive(async()=>{
      const snapshot=await this.load(),e=snapshot.value.entries.find(x=>x.id===id&&(x.status==="pending"||x.status==="uncertain"));
      if(!e)throw Error("No matching unresolved checkpoint");
      let next:Status="superseded";
      if(!forget){
        const current=await this.workspace.read(e.path);
        if(current===e.before)next="undone";
        else if(current===e.after)next="applied";
        else throw Error("Current contents match neither snapshot; inspect the file or explicitly forget this checkpoint");
      }
      if(!await approve({title:forget?"Forget unresolved checkpoint":"Reconcile checkpoint",detail:e.path+"\nRecord becomes "+next+". No project file is modified.",risk:"write"}))return "Checkpoint unchanged.";
      const latest=await this.load(),entry=latest.value.entries.find(x=>x.id===id&&x.status===e.status);
      if(!entry||latest.digest!==snapshot.digest||((latest.identity||snapshot.identity)&&!same(latest.identity,snapshot.identity)))throw Error("Checkpoint changed during review");
      if(!forget&&await this.workspace.read(e.path)!==(next==="undone"?e.before:e.after))throw Error("File changed during review");
      entry.status=next;await this.save(latest.value,latest);return "Checkpoint "+next+" · project files unchanged.";
    });
  }
  /** Restore the most recent applicable record only after exact review. No file
   * deletion, command rollback, multi-file atomicity, or best-effort merge. */
  async restore(direction:"undo"|"redo",approve:Approve,id?:string):Promise<string>{
    return await this.exclusive(async()=>{
      const snapshot=await this.load(),entries=snapshot.value.entries;
      const wanted=direction==="undo"?"applied":"undone";
      const e=id?entries.find(x=>x.id===id&&x.status===wanted):direction==="undo"?[...entries].reverse().find(x=>x.status===wanted):entries.find(x=>x.status===wanted);
      if(!e)return "No eligible "+direction+" checkpoint.";
      const from=direction==="undo"?e.after:e.before,to=direction==="undo"?e.before:e.after;
      if(await this.workspace.read(e.path)!==from)throw Error("File changed since checkpoint; restoration refused to preserve your changes");
      // Preview complete before and after. Never display a truncated approval.
      const title=direction==="undo"?"Undo file edit":"Redo file edit";
      if(!await approve({title,detail:e.path+"\n--- before ---\n"+from+"\n--- after ---\n"+to,risk:"write",change:{path:e.path,kind:"replace",before:from,after:to}}))return "Restoration denied.";
      const latest=await this.load();
      if(latest.digest!==snapshot.digest||((latest.identity||snapshot.identity)&&!same(latest.identity,snapshot.identity)))throw Error("Checkpoint changed while waiting for approval");
      const target=latest.value.entries.find(x=>x.id===e.id&&x.status===wanted);if(!target)throw Error("Checkpoint changed while waiting for approval");
      // Write pending state first: a process interruption is not replayed.
      target.status="pending";await this.save(latest.value,latest);
      let error:unknown;
      try{await this.workspace.atomicWrite(e.path,from,to);}catch(err){error=err;}
      let status:Status="uncertain";
      try{const actual=await this.workspace.read(e.path);status=actual===to?(direction==="undo"?"undone":"applied"):actual===from?wanted:"uncertain";}catch{}
      const after=await this.load();const found=after.value.entries.find(x=>x.id===e.id);
      if(!found||found.status!=="pending")throw Error("File effect may have occurred; checkpoint state changed");
      found.status=status;await this.save(after.value,after);
      if(error)throw error;
      if(status!==(direction==="undo"?"undone":"applied"))throw Error("Restoration could not be verified");
      return (direction==="undo"?"Restored previous contents of ":"Reapplied edit to ")+e.path+".";
    });
  }
}
export async function checkpointHistory(workspace:Workspace,stateDirectory?:string):Promise<CheckpointJournal>{
  const key=stateDirectory??"";let map=records.get(workspace);if(!map){map=new Map();records.set(workspace,map);}
  let result=map.get(key);if(!result){result=new CheckpointJournal(workspace,stateDirectory);map.set(key,result);}return result;
}
