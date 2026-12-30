import {constants as fsFlags} from "node:fs";
import {access,lstat,link,mkdir,open,opendir,realpath,rename,unlink} from "node:fs/promises";
import {createHash,randomBytes,randomUUID} from "node:crypto";
import os from "node:os";
import path from "node:path";
import {byteLength,asObject} from "../core/limits.js";
import type {ExternalProvider} from "./types.js";

export type {ExternalProvider} from "./types.js";
export type ExecutableConfig={provider:ExternalProvider;executable:string;configuredAt:string};
export type TranscriptKind="stdout"|"stderr"|"user"|"assistant"|"event";
export type TranscriptEntry={kind:TranscriptKind;text:string;at:string};
export type RunStatus="running"|"completed"|"failed"|"cancelled"|"interrupted";
export type RunRecord={
  version:1;id:string;workspace:string;provider:ExternalProvider;status:RunStatus;
  createdAt:string;updatedAt:string;finishedAt?:string;exitCode?:number|null;
  transcript:TranscriptEntry[];transcriptTruncated:boolean;droppedBytes:number;
};
export const EXTERNAL_STORE_LIMITS=Object.freeze({
  configBytes:32*1024,recordBytes:2*1024*1024,transcriptBytes:256*1024,
  entryBytes:16*1024,entries:512,list:200,scan:1000,maxPendingWrites:128
});
const providers=new Set<string>(["codex","claude","opencode"]);
const kinds=new Set<string>(["stdout","stderr","user","assistant","event"]);
const statuses=new Set<string>(["running","completed","failed","cancelled","interrupted"]);
const idPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const unsafePath=/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\ud800-\udfff]/u;
const iso=()=>new Date().toISOString();
function validTimestamp(s:unknown):s is string{
  return typeof s==="string"&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s;
}
function providerName(value:unknown):ExternalProvider{
  if(typeof value!=="string"||!providers.has(value))throw Error("Unsupported external provider");
  return value as ExternalProvider;
}
function absoluteName(value:unknown):string{
  if(typeof value!=="string"||byteLength(value)>4096||unsafePath.test(value)||!path.isAbsolute(value))throw Error("An explicit safe absolute executable/state path is required");
  return value;
}
function inside(parent:string,child:string):boolean{
  const relation=path.relative(parent,child);return relation===""||(!path.isAbsolute(relation)&&relation!==".."&&!relation.startsWith(".."+path.sep));
}
async function resolvedDestination(value:string):Promise<string>{
  // Canonicalize the nearest existing ancestor before mkdir so a user-supplied
  // path through a symlink cannot cause automatic state creation in a repo.
  const pieces:string[]=[];let current=path.resolve(value);
  while(true){
    try{return path.join(await realpath(current),...pieces);}
    catch(e){
      if((e as NodeJS.ErrnoException).code!=="ENOENT")throw e;
      const parent=path.dirname(current);if(parent===current)throw e;
      pieces.unshift(path.basename(current));current=parent;
    }
  }
}
function privateMode(mode:bigint,uid:bigint):boolean{
  if(process.platform==="win32")return true;
  return (mode&0o077n)===0n&&(!process.getuid||uid===BigInt(process.getuid()));
}
type Identity={dev:bigint;ino:bigint;size:bigint;mtimeNs:bigint;ctimeNs:bigint};
const same=(a:Identity,b:Identity)=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
type Snapshot={data:unknown;identity:Identity};
class PrivateDirectory{
  private constructor(readonly directory:string,private readonly identity:{dev:bigint;ino:bigint}){}
  static async open(directory:string):Promise<PrivateDirectory>{
    await mkdir(directory,{recursive:true,mode:0o700});
    const st=await lstat(directory,{bigint:true});
    if(!st.isDirectory()||st.isSymbolicLink()||!privateMode(st.mode,st.uid))throw Error("External state directory must be a private, regular directory owned by the current user");
    const canonical=await realpath(directory),resolved=await lstat(canonical,{bigint:true});
    if(!resolved.isDirectory()||resolved.dev!==st.dev||resolved.ino!==st.ino)throw Error("External state directory changed");
    return new PrivateDirectory(canonical,{dev:st.dev,ino:st.ino});
  }
  async check(){
    const st=await lstat(this.directory,{bigint:true});
    if(!st.isDirectory()||st.isSymbolicLink()||st.dev!==this.identity.dev||st.ino!==this.identity.ino||!privateMode(st.mode,st.uid)||await realpath(this.directory)!==this.directory)throw Error("External state directory changed or is not private");
  }
  file(name:string):string{
    if(!/^[a-z0-9-]+\.json$/u.test(name))throw Error("Invalid external state filename");
    return path.join(this.directory,name);
  }
  private async fingerprint(file:string,limit:number):Promise<Identity|null>{
    try{
      const st=await lstat(file,{bigint:true});
      if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1n||st.size>BigInt(limit)||!privateMode(st.mode,st.uid))throw Error("Invalid, oversized, or non-private external state file");
      return {dev:st.dev,ino:st.ino,size:st.size,mtimeNs:st.mtimeNs,ctimeNs:st.ctimeNs};
    }catch(e){if((e as NodeJS.ErrnoException).code==="ENOENT")return null;throw e;}
  }
  async read(name:string,limit:number):Promise<Snapshot|null>{
    const file=this.file(name);await this.check();
    const before=await this.fingerprint(file,limit);if(!before)return null;
    const fh=await open(file,fsFlags.O_RDONLY|(fsFlags.O_NOFOLLOW??0));
    try{
      const st=await fh.stat({bigint:true});
      if(!st.isFile()||st.nlink!==1n||!privateMode(st.mode,st.uid)||!same(before,st))throw Error("External state file changed during open");
      const bytes=Buffer.alloc(Number(st.size)+1);let used=0;
      while(used<bytes.length){const r=await fh.read(bytes,used,bytes.length-used,used);if(!r.bytesRead)break;used+=r.bytesRead;}
      const fin=await fh.stat({bigint:true});await this.check();const named=await this.fingerprint(file,limit);
      if(!same(st,fin)||!named||!same(fin,named)||BigInt(used)!==st.size)throw Error("External state file changed during read");
      let data:unknown;try{data=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes.subarray(0,used)));}catch{throw Error("Invalid external state JSON");}
      return {data,identity:named};
    }finally{await fh.close();}
  }
  async write(name:string,data:unknown,limit:number,expected:Identity|null):Promise<void>{
    const body=JSON.stringify(data,null,2)+"\n";
    if(byteLength(body)>limit)throw Error("External state exceeds storage limit");
    await this.check();
    const file=this.file(name),temp=path.join(this.directory,".tmp-"+randomBytes(12).toString("hex"));
    try{
      const fh=await open(temp,"wx",0o600);
      try{await fh.writeFile(body,"utf8");await fh.sync();}finally{await fh.close();}
      await this.check();const current=await this.fingerprint(file,limit);
      if((expected===null)!==(current===null)||(expected!==null&&current!==null&&!same(expected,current)))throw Error("External state changed during update");
      if(expected===null)await link(temp,file);else await rename(temp,file);
    }finally{await unlink(temp).catch(()=>{});}
  }
}
type Queue={tail:Promise<void>;pending:number};
const queues=new Map<string,Queue>();
async function locked<T>(key:string,work:()=>Promise<T>):Promise<T>{
  let queue=queues.get(key);
  if(!queue){queue={tail:Promise.resolve(),pending:0};queues.set(key,queue);}
  if(queue.pending>=EXTERNAL_STORE_LIMITS.maxPendingWrites)throw Error("External state update queue is full");
  queue.pending++;
  const predecessor=queue.tail;let release!:()=>void;
  queue.tail=new Promise<void>(resolve=>{release=resolve;});
  await predecessor;
  try{return await work();}finally{release();queue.pending--;if(queue.pending===0)queues.delete(key);}
}
const activeRuns=new Set<string>();
const CONFIG_FILE="executables.json";
const TRUST_FILE="launch-trust.json";
export type LaunchBinding={app:string;executable:string;identity:string;workspaceIdentity:string;kind:"managed"|"standalone"};
type LaunchTrustFile={version:1;preferred?:ExternalProvider;grants:LaunchBinding[]};
const appIds=new Set(["codex","claude","opencode","antigravity","gemini","pi","copilot"]);
function safeBinding(v:unknown):LaunchBinding{
 const o=asObject(v);
 if(Object.keys(o).length!==5||typeof o.app!=="string"||!appIds.has(o.app)||!["managed","standalone"].includes(String(o.kind))||typeof o.identity!=="string"||o.identity.length>512||!o.identity||unsafePath.test(o.identity)||typeof o.workspaceIdentity!=="string"||!o.workspaceIdentity||o.workspaceIdentity.length>256||unsafePath.test(o.workspaceIdentity))throw Error("Invalid external launch trust");
 if(o.kind==="managed")providerName(o.app);
 return {app:o.app,kind:o.kind as LaunchBinding["kind"],executable:absoluteName(o.executable),identity:o.identity,workspaceIdentity:o.workspaceIdentity};
}
function trustFile(raw:unknown):LaunchTrustFile{
 const o=asObject(raw);
 if(o.version!==1||Object.keys(o).some(k=>!["version","preferred","grants"].includes(k))||!Array.isArray(o.grants)||o.grants.length>14)throw Error("Invalid external launch trust file");
 const grants=o.grants.map(safeBinding);if(new Set(grants.map(g=>g.kind+":"+g.app)).size!==grants.length)throw Error("Duplicate external launch trust");
 return {version:1,grants,...(o.preferred!==undefined?{preferred:providerName(o.preferred)}:{})};
}
export function matchesLaunchBinding(a:LaunchBinding,b:LaunchBinding):boolean{return a.app===b.app&&a.kind===b.kind&&a.executable===b.executable&&a.identity===b.identity&&a.workspaceIdentity===b.workspaceIdentity;}

type ConfigFile={version:1;executables:ExecutableConfig[]};
function configFile(raw:unknown):ConfigFile{
  const o=asObject(raw);
  if(o.version!==1||!Array.isArray(o.executables)||o.executables.length>providers.size||Object.keys(o).length!==2)throw Error("Invalid external executable configuration");
  const seen=new Set<string>();
  const executables=o.executables.map(v=>{
    const s=asObject(v);
    if(Object.keys(s).length!==3)throw Error("Invalid executable entry");
    const provider=providerName(s.provider),executable=absoluteName(s.executable);
    if(seen.has(provider)||!validTimestamp(s.configuredAt))throw Error("Invalid or duplicate executable entry");
    seen.add(provider);return {provider,executable,configuredAt:s.configuredAt};
  });
  return {version:1,executables};
}
async function verifyExecutable(executable:string,resolveOnce:boolean):Promise<string>{
  const provided=absoluteName(executable),canonical=await realpath(provided);
  // Resolve at explicit add time. If the configured path itself is later
  // replaced by a symlink, reject it instead of following a new target.
  if(!resolveOnce&&canonical!==provided)throw Error("Configured executable no longer points to its trusted canonical path");
  const st=await lstat(canonical,{bigint:true});
  if(!st.isFile()||st.isSymbolicLink())throw Error("External executable must be a regular file");
  if(process.platform==="win32"&&path.extname(canonical).toLowerCase()!==".exe")throw Error("Windows external executable must be .exe; shell wrappers are not allowed");
  await access(canonical,fsFlags.X_OK);
  const after=await lstat(canonical,{bigint:true});if(!after.isFile()||!same(st,after)||await realpath(canonical)!==canonical)throw Error("External executable changed during verification");
  return canonical;
}
function runFilename(id:string):string{
  if(!idPattern.test(id))throw Error("Invalid external run ID");return "run-"+id+".json";
}
const validExit=(value:unknown):value is number|null=>value===null||(typeof value==="number"&&Number.isSafeInteger(value)&&value>=0&&value<=0xffffffff);
function runRecord(raw:unknown,id:string,workspace:string):RunRecord{
  const o=asObject(raw);
  const allowed=new Set(["version","id","workspace","provider","status","createdAt","updatedAt","finishedAt","exitCode","transcript","transcriptTruncated","droppedBytes"]);
  if(Object.keys(o).some(k=>!allowed.has(k))||o.version!==1||o.id!==id||o.workspace!==workspace||typeof o.status!=="string"||!statuses.has(o.status)||!validTimestamp(o.createdAt)||!validTimestamp(o.updatedAt)||typeof o.transcriptTruncated!=="boolean"||typeof o.droppedBytes!=="number"||!Number.isSafeInteger(o.droppedBytes)||o.droppedBytes<0||!Array.isArray(o.transcript)||o.transcript.length>EXTERNAL_STORE_LIMITS.entries)throw Error("Invalid or foreign external run record");
  if(o.finishedAt!==undefined&&!validTimestamp(o.finishedAt))throw Error("Invalid external run finish timestamp");
  if(o.exitCode!==undefined&&!validExit(o.exitCode))throw Error("Invalid external run exit code");
  if(o.status==="running"&&(o.finishedAt!==undefined||o.exitCode!==undefined))throw Error("Running external record has terminal metadata");
  if(["completed","failed","cancelled"].includes(o.status)&&o.finishedAt===undefined)throw Error("Finished external record missing timestamp");
  if(o.status==="completed"&&o.exitCode!==0)throw Error("Completed external record has nonzero or missing exit code");
  let bytes=0;
  const transcript=o.transcript.map(v=>{
    const e=asObject(v);
    if(Object.keys(e).length!==3||typeof e.kind!=="string"||!kinds.has(e.kind)||typeof e.text!=="string"||!validTimestamp(e.at)||/[\ud800-\udfff]/u.test(e.text))throw Error("Invalid external transcript entry");
    const length=byteLength(e.text);bytes+=length;
    if(length>EXTERNAL_STORE_LIMITS.entryBytes||bytes>EXTERNAL_STORE_LIMITS.transcriptBytes)throw Error("External transcript exceeds limits");
    return {kind:e.kind as TranscriptKind,text:e.text,at:e.at};
  });
  if(o.droppedBytes>0&&!o.transcriptTruncated)throw Error("External transcript truncation metadata inconsistent");
  return {version:1,id,workspace,provider:providerName(o.provider),status:o.status as RunStatus,createdAt:o.createdAt,updatedAt:o.updatedAt,transcript,transcriptTruncated:o.transcriptTruncated,droppedBytes:o.droppedBytes,
    ...(o.finishedAt!==undefined?{finishedAt:o.finishedAt as string}:{}),...(o.exitCode!==undefined?{exitCode:o.exitCode as number|null}:{})};
}
function truncUtf8(text:string,limit:number):string{
  if(limit<=0)return "";
  let end=0,bytes=0;
  for(const ch of text){const next=byteLength(ch);if(bytes+next>limit)break;bytes+=next;end+=ch.length;}
  return text.slice(0,end);
}
/** Global executable trust and workspace-scoped, bounded local run records. It
 * never executes a file, parses project configs, or reads an auth cache. */
export class ExternalStore{
  private constructor(readonly workspace:string,readonly directory:string,private readonly configs:PrivateDirectory,private readonly runs:PrivateDirectory){}
  static async open(workspace:string,base=process.env.VELL_EXTERNAL_STATE_DIR??path.join(os.homedir(),".vell","external")):Promise<ExternalStore>{
    const canonicalWorkspace=await realpath(absoluteName(workspace));
    if(!(await lstat(canonicalWorkspace)).isDirectory())throw Error("External workspace must be a directory");
    const requested=absoluteName(base),resolved=await resolvedDestination(requested);
    // Check both lexical and canonical candidate paths before creating state.
    if(inside(canonicalWorkspace,path.resolve(requested))||inside(canonicalWorkspace,resolved))throw Error("External state must be outside the active workspace");
    const existing=await lstat(requested).catch(e=>{if((e as NodeJS.ErrnoException).code==="ENOENT")return null;throw e;});
    if(existing?.isSymbolicLink())throw Error("External state directory may not be a symlink");
    const configs=await PrivateDirectory.open(resolved);
    if(inside(canonicalWorkspace,configs.directory))throw Error("External state must be outside the active workspace");
    const key=createHash("sha256").update(canonicalWorkspace).digest("hex").slice(0,32);
    const runs=await PrivateDirectory.open(path.join(configs.directory,"runs-"+key));
    return new ExternalStore(canonicalWorkspace,configs.directory,configs,runs);
  }
  private async configSnapshot():Promise<{config:ConfigFile;expected:Identity|null}>{
    const snap=await this.configs.read(CONFIG_FILE,EXTERNAL_STORE_LIMITS.configBytes);
    return {config:snap?configFile(snap.data):{version:1,executables:[]},expected:snap?.identity??null};
  }
  async listExecutables():Promise<ExecutableConfig[]>{
    return locked(this.configs.file(CONFIG_FILE),async()=>(await this.configSnapshot()).config.executables);
  }
  async getExecutable(provider:ExternalProvider):Promise<ExecutableConfig|undefined>{
    const name=providerName(provider);
    return locked(this.configs.file(CONFIG_FILE),async()=>{
      const item=(await this.configSnapshot()).config.executables.find(e=>e.provider===name);
      if(!item)return undefined;
      return {...item,executable:await verifyExecutable(item.executable,false)};
    });
  }
  async setExecutable(provider:ExternalProvider,executable:string):Promise<ExecutableConfig>{
    const name=providerName(provider),canonical=await verifyExecutable(executable,true);
    return locked(this.configs.file(CONFIG_FILE),async()=>{
      const {config,expected}=await this.configSnapshot();
      const entry:ExecutableConfig={provider:name,executable:canonical,configuredAt:iso()};
      // Recheck path under the same lock immediately before publication.
      await verifyExecutable(canonical,false);
      config.executables=config.executables.filter(e=>e.provider!==name);config.executables.push(entry);
      config.executables.sort((a,b)=>a.provider.localeCompare(b.provider));
      await this.configs.write(CONFIG_FILE,config,EXTERNAL_STORE_LIMITS.configBytes,expected);return entry;
    });
  }
  async removeExecutable(provider:ExternalProvider):Promise<boolean>{
    const name=providerName(provider);
    return locked(this.configs.file(CONFIG_FILE),async()=>{
      const {config,expected}=await this.configSnapshot(),entries=config.executables.filter(e=>e.provider!==name);
      if(entries.length===config.executables.length)return false;
      await this.configs.write(CONFIG_FILE,{version:1,executables:entries},EXTERNAL_STORE_LIMITS.configBytes,expected);return true;
    });
  }
  async managedBinding(provider:ExternalProvider,expected:string):Promise<LaunchBinding>{
    const config=await this.getExecutable(provider);
    if(!config||config.executable!==expected)throw Error("Configured executable changed; reconnect and review");
    const [st,dir]=await Promise.all([lstat(config.executable,{bigint:true}),lstat(this.workspace,{bigint:true})]);
    if(!st.isFile()||st.isSymbolicLink()||!dir.isDirectory()||dir.isSymbolicLink())throw Error("Executable or workspace changed; reconnect");
    return safeBinding({app:provider,kind:"managed",executable:config.executable,identity:[st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs,st.mode,config.configuredAt].join(":"),workspaceIdentity:[dir.dev,dir.ino].join(":")});
  }
  private async trustSnapshot():Promise<{data:LaunchTrustFile;expected:Identity|null}>{
    const snap=await this.runs.read(TRUST_FILE,EXTERNAL_STORE_LIMITS.configBytes);
    return {data:snap?trustFile(snap.data):{version:1,grants:[]},expected:snap?.identity??null};
  }
  async launchTrusted(binding:LaunchBinding):Promise<boolean>{
    const wanted=safeBinding(binding);
    return locked(this.runs.file(TRUST_FILE),async()=>(await this.trustSnapshot()).data.grants.some(g=>matchesLaunchBinding(g,wanted)));
  }
  async grantLaunch(binding:LaunchBinding):Promise<void>{
    const wanted=safeBinding(binding);
    await locked(this.runs.file(TRUST_FILE),async()=>{
      const {data,expected}=await this.trustSnapshot();
      data.grants=data.grants.filter(g=>g.app!==wanted.app||g.kind!==wanted.kind);data.grants.push(wanted);
      if(wanted.kind==="managed")data.preferred=providerName(wanted.app);
      await this.runs.write(TRUST_FILE,data,EXTERNAL_STORE_LIMITS.configBytes,expected);
    });
  }
  async preferLaunch(binding:LaunchBinding):Promise<void>{
    const wanted=safeBinding(binding);if(wanted.kind!=="managed")return;
    await locked(this.runs.file(TRUST_FILE),async()=>{
      const {data,expected}=await this.trustSnapshot();
      if(data.preferred===wanted.app||!data.grants.some(g=>matchesLaunchBinding(g,wanted)))return;
      data.preferred=providerName(wanted.app);await this.runs.write(TRUST_FILE,data,EXTERNAL_STORE_LIMITS.configBytes,expected);
    });
  }
  async preferredManaged():Promise<LaunchBinding|undefined>{
    const entry=await locked(this.runs.file(TRUST_FILE),async()=>{
      const {data}=await this.trustSnapshot();return data.grants.find(g=>g.kind==="managed"&&g.app===data.preferred);
    });
    if(!entry)return undefined;
    try{return matchesLaunchBinding(entry,await this.managedBinding(providerName(entry.app),entry.executable))?entry:undefined;}catch{return undefined;}
  }
  async clearPreferredManaged():Promise<void>{
    await locked(this.runs.file(TRUST_FILE),async()=>{
      const {data,expected}=await this.trustSnapshot();if(!data.preferred)return;delete data.preferred;await this.runs.write(TRUST_FILE,data,EXTERNAL_STORE_LIMITS.configBytes,expected);
    });
  }
  async revokeLaunch(app?:string):Promise<void>{
    if(app!==undefined&&!appIds.has(app))throw Error("Unknown installed app");
    await locked(this.runs.file(TRUST_FILE),async()=>{
      const {data,expected}=await this.trustSnapshot();data.grants=app?data.grants.filter(g=>g.app!==app):[];
      if(!app||data.preferred===app)delete data.preferred;
      if(expected||data.grants.length)await this.runs.write(TRUST_FILE,data,EXTERNAL_STORE_LIMITS.configBytes,expected);
    });
  }
  async startRun(provider:ExternalProvider):Promise<RunRecord>{
    const id=randomUUID(),name=runFilename(id),key=this.runs.file(name),at=iso();
    const record:RunRecord={version:1,id,workspace:this.workspace,provider:providerName(provider),status:"running",createdAt:at,updatedAt:at,transcript:[],transcriptTruncated:false,droppedBytes:0};
    await locked(key,async()=>{await this.runs.write(name,record,EXTERNAL_STORE_LIMITS.recordBytes,null);activeRuns.add(key);});
    return record;
  }
  private async rawRun(id:string):Promise<{record:RunRecord;expected:Identity}>{
    const snap=await this.runs.read(runFilename(id),EXTERNAL_STORE_LIMITS.recordBytes);
    if(!snap)throw Error("External run not found in this workspace");
    return {record:runRecord(snap.data,id,this.workspace),expected:snap.identity};
  }
  private async updateRun(id:string,update:(record:RunRecord)=>void):Promise<RunRecord>{
    const name=runFilename(id),key=this.runs.file(name);
    return locked(key,async()=>{
      const {record,expected}=await this.rawRun(id);
      if(!activeRuns.has(key)||record.status!=="running")throw Error("External run is not active in this process; cannot resume or modify it");
      update(record);record.updatedAt=iso();
      await this.runs.write(name,record,EXTERNAL_STORE_LIMITS.recordBytes,expected);
      if(record.status!=="running")activeRuns.delete(key);
      return record;
    });
  }
  async appendRun(id:string,input:{kind:TranscriptKind;text:string}):Promise<RunRecord>{
    if(!input||Object.keys(input).length!==2||!Object.hasOwn(input,"kind")||!Object.hasOwn(input,"text")||!kinds.has(input.kind)||typeof input.text!=="string"||/[\ud800-\udfff]/u.test(input.text))throw Error("Invalid external transcript input");
    return this.updateRun(id,record=>{
      const available=EXTERNAL_STORE_LIMITS.transcriptBytes-record.transcript.reduce((n,e)=>n+byteLength(e.text),0);
      const text=record.transcript.length>=EXTERNAL_STORE_LIMITS.entries?"":truncUtf8(input.text,Math.min(EXTERNAL_STORE_LIMITS.entryBytes,available));
      if(text)record.transcript.push({kind:input.kind,text,at:iso()});
      const dropped=byteLength(input.text)-byteLength(text);
      if(dropped>0){record.transcriptTruncated=true;record.droppedBytes=Math.min(Number.MAX_SAFE_INTEGER,record.droppedBytes+dropped);}
    });
  }
  async finishRun(id:string,status:"completed"|"failed"|"cancelled",exitCode?:number|null):Promise<RunRecord>{
    if(!["completed","failed","cancelled"].includes(status)||(exitCode!==undefined&&!validExit(exitCode))||(status==="completed"&&exitCode!==0))throw Error("Invalid terminal external run status/exit code");
    return this.updateRun(id,record=>{
      record.status=status;record.finishedAt=iso();
      if(exitCode!==undefined)record.exitCode=exitCode;
    });
  }
  async loadRun(id:string):Promise<RunRecord>{
    const key=this.runs.file(runFilename(id));
    return locked(key,async()=>{
      const {record}=await this.rawRun(id);
      // A stale running record is historical only. Never launch, append to,
      // or resume it implicitly. Other processes are not tracked by this lock.
      if(record.status==="running"&&!activeRuns.has(key))return {...record,status:"interrupted"};
      return record;
    });
  }
  async listRuns(limit=30):Promise<RunRecord[]>{
    if(!Number.isSafeInteger(limit)||limit<1||limit>EXTERNAL_STORE_LIMITS.list)throw Error("External run list limit must be 1–200");
    await this.runs.check();const result:RunRecord[]=[];let seen=0;
    const dir=await opendir(this.runs.directory);
    for await(const entry of dir){
      if(++seen>EXTERNAL_STORE_LIMITS.scan||result.length>=EXTERNAL_STORE_LIMITS.list)break;
      if(!entry.isFile()||!entry.name.startsWith("run-")||!entry.name.endsWith(".json"))continue;
      try{result.push(await this.loadRun(entry.name.slice(4,-5)));}catch{/* ignore other, damaged or untrusted records */}
    }
    return result.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)||a.id.localeCompare(b.id)).slice(0,limit);
  }
}
