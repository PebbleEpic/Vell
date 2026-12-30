/**
 * Private, local preferences for native models. The identity is deliberately
 * smaller than Config: no credential, authenticated metadata, endpoint URL,
 * or connection entitlement can enter this store.
 */
import { constants as fsFlags } from "node:fs";
import { mkdir,realpath,lstat,open,rename,link,unlink } from "node:fs/promises";
import {createHash,randomBytes} from "node:crypto";
import path from "node:path";
import os from "node:os";
import {setTimeout as delay} from "node:timers/promises";
import {endpoint,PROVIDER_NAMES,type ProviderName} from "./config.js";

export type ModelIdentity={provider:ProviderName;endpointIdentity:string;model:string};
export type ModelPreferenceSnapshot={favorites:ModelIdentity[];recent:ModelIdentity[];projectDefault:ModelIdentity|null};
type State={version:1;favorites:ModelIdentity[];recent:ModelIdentity[];projects:Record<string,ModelIdentity>};
export const MODEL_PREFERENCE_LIMITS=Object.freeze({favorites:50,recent:24,projects:128,bytes:256*1024});
const stateName="model-preferences.v1.json",lockName="model-preferences.v1.lock",recoveryName="model-preferences.v1.recovery.lock";
const digest=(value:string)=>createHash("sha256").update(value,"utf8").digest("hex");
const hashPattern=/^[a-f0-9]{64}$/u;
const providerSet=new Set<string>(PROVIDER_NAMES);
const control=/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\ud800-\udfff]/u;
function validModel(id:unknown):id is string{
  // Exact model ID, not display name or resolved credential. Prevent common
  // accidental credential-like input without consulting credential sources.
  return typeof id==="string"&&id.length>0&&id.length<=512&&Buffer.byteLength(id,"utf8")<=1536&&
    id.trim()===id&&!control.test(id)&&!/^bearer\s+/iu.test(id)&&
    !/^(?:sk-(?:proj-|or-v1-)?[A-Za-z0-9_-]{24,}|gsk_[A-Za-z0-9_-]{24,}|AIza[A-Za-z0-9_-]{24,}|ghp_[A-Za-z0-9_-]{24,})$/u.test(id);
}
function knownProvider(value:unknown):value is ProviderName{return typeof value==="string"&&providerSet.has(value);}
function object(value:unknown):Record<string,unknown>{
  if(!value||typeof value!=="object"||Array.isArray(value))throw Error("Invalid model preference state");
  return value as Record<string,unknown>;
}
function exactFields(value:Record<string,unknown>,keys:readonly string[]):void{
  if(Object.keys(value).length!==keys.length||keys.some(k=>!Object.hasOwn(value,k)))throw Error("Invalid model preference state");
}
function decodedIdentity(value:unknown):ModelIdentity{
  const v=object(value);
  exactFields(v,["provider","endpointIdentity","model"]);
  if(!knownProvider(v.provider)||typeof v.endpointIdentity!=="string"||!hashPattern.test(v.endpointIdentity)||!validModel(v.model))
    throw Error("Invalid native model preference identity");
  return {provider:v.provider,endpointIdentity:v.endpointIdentity,model:v.model};
}
export function modelIdentity(provider:string,endpointValue:string|URL,model:string):ModelIdentity{
  if(!knownProvider(provider)||!validModel(model))throw Error("Enter an exact native model ID, not a credential");
  // Use the same endpoint validation/normalization as actual provider config.
  // Persist only its one-way identity; the URL may contain private host/path.
  const href=endpoint(typeof endpointValue==="string"?endpointValue:endpointValue.href).href;
  return {provider,endpointIdentity:digest(href),model};
}
export function sameModel(a:ModelIdentity|null|undefined,b:ModelIdentity|null|undefined):boolean{
  return !!a&&!!b&&a.provider===b.provider&&a.endpointIdentity===b.endpointIdentity&&a.model===b.model;
}
export function preferenceKey(ref:ModelIdentity):string{
  return JSON.stringify([ref.provider,ref.endpointIdentity,ref.model]);
}
const copy=(ref:ModelIdentity):ModelIdentity=>({...ref});
function blank():State{return {version:1,favorites:[],recent:[],projects:{}};}
function decodeList(value:unknown,max:number):ModelIdentity[]{
  if(!Array.isArray(value)||value.length>max)throw Error("Invalid model preference list");
  const result=value.map(decodedIdentity);
  if(new Set(result.map(preferenceKey)).size!==result.length)throw Error("Duplicate model preference identity");
  return result;
}
function decode(raw:unknown):State{
  const s=object(raw);
  exactFields(s,["version","favorites","recent","projects"]);
  if(s.version!==1)throw Error("Unsupported model preference version");
  const projects=object(s.projects);
  if(Object.keys(projects).length>MODEL_PREFERENCE_LIMITS.projects)throw Error("Too many project model defaults");
  const validated:Record<string,ModelIdentity>={};
  for(const [key,value] of Object.entries(projects)){
    if(!hashPattern.test(key))throw Error("Invalid project model default identity");
    validated[key]=decodedIdentity(value);
  }
  return {version:1,favorites:decodeList(s.favorites,MODEL_PREFERENCE_LIMITS.favorites),
    recent:decodeList(s.recent,MODEL_PREFERENCE_LIMITS.recent),projects:validated};
}
type Fingerprint={dev:bigint;ino:bigint;size:bigint;mtimeNs:bigint;ctimeNs:bigint};
const matches=(a:Fingerprint,b:Fingerprint)=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
const missing=(e:unknown)=>(e as NodeJS.ErrnoException)?.code==="ENOENT";
function own(on:{uid:bigint;mode:bigint},directory=false):boolean{
  if(process.platform==="win32")return true; // POSIX permission bits do not establish Windows ACLs.
  const uid=process.getuid?.();
  return (uid===undefined||on.uid===BigInt(uid))&&(on.mode&(directory?0o022n:0o077n))===0n;
}
type RecordRead={bytes:Buffer;file:Fingerprint};
const LOCK_MAX=1024,LOCK_WAIT=1600,LOCK_STALE=30_000;
type LockRecord={version:1;pid:number;created:number;nonce:string};
function decodeLock(value:unknown):LockRecord{
  const x=object(value);exactFields(x,["version","pid","created","nonce"]);
  if(x.version!==1||typeof x.pid!=="number"||!Number.isSafeInteger(x.pid)||x.pid<1||x.pid>0x7fffffff||
    typeof x.created!=="number"||!Number.isSafeInteger(x.created)||x.created<1||
    typeof x.nonce!=="string"||!/^[a-f0-9]{32}$/u.test(x.nonce))throw Error("Invalid model preference lock");
  return {version:1,pid:x.pid,created:x.created,nonce:x.nonce};
}
function processMissing(pid:number):boolean{
  // Signal zero only queries existence; never terminate or mutate a process.
  try{process.kill(pid,0);return false;}
  catch(e){return (e as NodeJS.ErrnoException).code==="ESRCH";}
}

class PreferenceStore{
  private constructor(readonly directory:string,private readonly dirId:{dev:bigint;ino:bigint}){}
  static async open(base:string):Promise<PreferenceStore>{
    const resolved=path.resolve(base);
    await mkdir(resolved,{recursive:true,mode:0o700});
    const stat=await lstat(resolved,{bigint:true});
    if(!stat.isDirectory()||stat.isSymbolicLink()||!own(stat,true))throw Error("Model preference directory must be private and not a symlink");
    const canonical=await realpath(resolved),again=await lstat(canonical,{bigint:true});
    if(!again.isDirectory()||again.dev!==stat.dev||again.ino!==stat.ino||!own(again,true))throw Error("Model preference directory changed");
    return new PreferenceStore(canonical,{dev:again.dev,ino:again.ino});
  }
  private async checkDirectory():Promise<void>{
    const stat=await lstat(this.directory,{bigint:true});
    if(!stat.isDirectory()||stat.isSymbolicLink()||stat.dev!==this.dirId.dev||stat.ino!==this.dirId.ino||
       !own(stat,true)||await realpath(this.directory)!==this.directory)throw Error("Model preference directory changed");
  }
  private file(name:string):string{return path.join(this.directory,name);}
  private async fingerprint(name:string,max:number):Promise<Fingerprint|null>{
    try{
      const info=await lstat(this.file(name),{bigint:true});
      if(!info.isFile()||info.isSymbolicLink()||info.nlink!==1n||info.size>BigInt(max)||!own(info))
        throw Error("Unsafe or oversized model preference file");
      return {dev:info.dev,ino:info.ino,size:info.size,mtimeNs:info.mtimeNs,ctimeNs:info.ctimeNs};
    }catch(e){if(missing(e))return null;throw e;}
  }
  private async read(name:string,max:number):Promise<RecordRead|null>{
    await this.checkDirectory();
    const before=await this.fingerprint(name,max);if(!before)return null;
    const fh=await open(this.file(name),fsFlags.O_RDONLY|(fsFlags.O_NOFOLLOW??0));
    try{
      const stat=await fh.stat({bigint:true});
      if(!matches(before,stat)||!stat.isFile()||stat.nlink!==1n||!own(stat))throw Error("Model preference file changed while opening");
      const buf=Buffer.alloc(max+1);
      let length=0;
      while(length<buf.length){
        const result=await fh.read(buf,length,buf.length-length,length);
        if(!result.bytesRead)break;
        length+=result.bytesRead;
      }
      if(length>max||BigInt(length)!==before.size)throw Error("Model preference file changed size");
      const after=await fh.stat({bigint:true}),onDisk=await this.fingerprint(name,max);
      if(!onDisk||!matches(before,after)||!matches(before,onDisk))throw Error("Model preference file changed while reading");
      return {bytes:buf.subarray(0,length),file:before};
    }finally{await fh.close();}
  }
  private parse(bytes:Buffer):unknown{
    try{return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));}
    catch{throw Error("Corrupt model preference file");}
  }
  async load(locked=false):Promise<{state:State;file:Fingerprint|null}>{
    // A reader opening while another cooperating process atomically publishes
    // can legitimately see a replaced inode (or the initial temporary hard
    // link). Retry bounded observations only, never decode a changed file.
    for(let attempt=0;attempt<8;attempt++){
      try{
        const read=await this.read(stateName,MODEL_PREFERENCE_LIMITS.bytes);
        return read?{state:decode(this.parse(read.bytes)),file:read.file}:{state:blank(),file:null};
      }catch(e){
        const transient=missing(e)||(e instanceof Error&&(/file changed (?:while|size)/i.test(e.message)||e.message==="Unsafe or oversized model preference file"));
        if(locked||!transient||attempt===7)throw e;
        await delay(12);
      }
    }
    throw Error("Could not read stable model preferences");
  }
  private async createTemp(body:Buffer):Promise<string>{
    await this.checkDirectory();
    const name=".model-preferences-"+randomBytes(16).toString("hex")+".tmp";
    const fh=await open(this.file(name),"wx",0o600);
    try{
      try{await fh.writeFile(body);await fh.sync();}finally{await fh.close();}
      return name;
    }catch(e){await unlink(this.file(name)).catch(()=>{});throw e;}
  }
  private async recoverOrphan(stale:RecordRead):Promise<void>{
    await this.checkDirectory();
    // Serialize stale-lock removal as well as normal writes. Otherwise two
    // contenders can both check an orphan just before one unlinks it and the
    // next accidentally removes a newly published live writer's lock.
    let guard;
    try{guard=await open(this.file(recoveryName),"wx",0o600);}
    catch(e){if((e as NodeJS.ErrnoException).code==="EEXIST")return;throw e;}
    const guardStat=await guard.stat({bigint:true});
    try{
      const current=await this.read(lockName,LOCK_MAX);
      if(!current||!matches(current.file,stale.file))return;
      const value=decodeLock(this.parse(current.bytes));
      if(Date.now()-value.created<=LOCK_STALE||!processMissing(value.pid))return;
      const latest=await this.fingerprint(lockName,LOCK_MAX);
      if(latest&&matches(latest,current.file))await unlink(this.file(lockName));
    }finally{
      await guard.close();
      await this.checkDirectory();
      const current=await lstat(this.file(recoveryName),{bigint:true}).catch(()=>null);
      if(current&&current.isFile()&&current.dev===guardStat.dev&&current.ino===guardStat.ino)await unlink(this.file(recoveryName));
    }
  }
  private async acquire():Promise<LockRecord>{
    const lock:LockRecord={version:1,pid:process.pid,created:Date.now(),nonce:randomBytes(16).toString("hex")};
    const tmp=await this.createTemp(Buffer.from(JSON.stringify(lock),"utf8"));
    const deadline=performance.now()+LOCK_WAIT;
    try{
      do{
        await this.checkDirectory();
        try{
          // Publish the complete lock record atomically; other readers cannot
          // observe a half-written pid/nonce. Lock belongs only to this state dir.
          await link(this.file(tmp),this.file(lockName));
          try{await unlink(this.file(tmp));}
          catch(e){
            // A Windows scanner/open-handle failure can interfere with temp
            // removal. Withdraw only the exact lock inode we just linked.
            const a=await lstat(this.file(tmp),{bigint:true}).catch(()=>null);
            const b=await lstat(this.file(lockName),{bigint:true}).catch(()=>null);
            if(a&&b&&a.dev===b.dev&&a.ino===b.ino)await unlink(this.file(lockName)).catch(()=>{});
            throw e;
          }
          return lock;
        }catch(e){if((e as NodeJS.ErrnoException).code!=="EEXIST")throw e;}
        // Recover a fully published orphaned lock only after checking exact
        // identity, age, and confirmed process nonexistence. Never delete
        // malformed, live, or unknown-owner locks; fail with clear guidance.
        try{
          const existing=await this.read(lockName,LOCK_MAX);
          if(existing){
            const value=decodeLock(this.parse(existing.bytes));
            if(Date.now()-value.created>LOCK_STALE&&processMissing(value.pid))await this.recoverOrphan(existing);
          }
        }catch{/* Another writer may be publishing. Retry only within budget. */}
        await delay(20);
      }while(performance.now()<deadline);
      throw Error("Model preferences are locked. Retry, or close Vell instances and inspect the private model-preferences.v1.lock file");
    }finally{await unlink(this.file(tmp)).catch(()=>{});}
  }
  private async release(lock:LockRecord):Promise<void>{
    const existing=await this.read(lockName,LOCK_MAX);
    if(!existing)throw Error("Model preference lock disappeared");
    const value=decodeLock(this.parse(existing.bytes));
    if(value.nonce!==lock.nonce||value.pid!==lock.pid)throw Error("Model preference lock owner changed");
    const current=await this.fingerprint(lockName,LOCK_MAX);
    if(!current||!matches(current,existing.file))throw Error("Model preference lock changed");
    await unlink(this.file(lockName));
  }
  private async write(state:State,previous:Fingerprint|null):Promise<void>{
    const body=Buffer.from(JSON.stringify(state,null,2)+"\n","utf8");
    if(body.length>MODEL_PREFERENCE_LIMITS.bytes)throw Error("Model preference state exceeds storage limit");
    // Decode our explicit serialization as a final integrity check, avoiding
    // wholesale Config objects, arbitrary model catalog, or unknown fields.
    decode(this.parse(body));
    const tmp=await this.createTemp(body);
    try{
      await this.checkDirectory();
      const current=await this.fingerprint(stateName,MODEL_PREFERENCE_LIMITS.bytes);
      if(previous===null?current!==null:!current||!matches(previous,current))throw Error("Model preferences changed before save");
      if(previous===null)await link(this.file(tmp),this.file(stateName));
      else await rename(this.file(tmp),this.file(stateName));
    }finally{await unlink(this.file(tmp)).catch(()=>{});}
  }
  async mutate<T>(fn:(state:State)=>T):Promise<{state:State;result:T}>{
    const lock=await this.acquire();
    try{
      // Reload under the lock, never overwrite another CLI's stale snapshot.
      const current=await this.load(true);
      const before=JSON.stringify(current.state),result=fn(current.state);
      if(JSON.stringify(current.state)!==before)await this.write(current.state,current.file);
      return {state:current.state,result};
    }finally{await this.release(lock);}
  }
}

export class ModelPreferences{
  private constructor(private readonly project:string,private state:State,private readonly store:PreferenceStore|null){}
  /** Workspace should be the canonical Workspace.root; only its hash is saved.
   * No-save skips even opening the preference directory. */
  static async open(workspace:string,save=true,base=process.env.VELL_STATE_DIR??path.join(os.homedir(),".vell","state")):Promise<ModelPreferences>{
    if(typeof workspace!=="string"||!path.isAbsolute(workspace))throw Error("Model preferences require an absolute workspace");
    const project=digest(path.resolve(workspace));
    if(!save)return new ModelPreferences(project,blank(),null);
    const store=await PreferenceStore.open(base);
    const {state}=await store.load();
    return new ModelPreferences(project,state,store);
  }
  get persistent():boolean{return this.store!==null;}
  snapshot():ModelPreferenceSnapshot{
    return {favorites:this.state.favorites.map(copy),recent:this.state.recent.map(copy),projectDefault:this.getDefault()};
  }
  isFavorite(ref:ModelIdentity):boolean{return this.state.favorites.some(model=>sameModel(model,ref));}
  getDefault():ModelIdentity|null{
    const entry=this.state.projects[this.project];return entry?copy(entry):null;
  }
  async refresh():Promise<ModelPreferenceSnapshot>{
    if(this.store)this.state=(await this.store.load()).state;
    return this.snapshot();
  }
  private async mutate<T>(fn:(state:State)=>T):Promise<T>{
    if(!this.store)return fn(this.state);
    const changed=await this.store.mutate(fn);
    this.state=changed.state;return changed.result;
  }
  async toggleFavorite(ref:ModelIdentity):Promise<boolean>{
    const value=decodedIdentity(ref);
    return this.mutate(state=>{
      const index=state.favorites.findIndex(x=>sameModel(x,value));
      if(index>=0){state.favorites.splice(index,1);return false;}
      if(state.favorites.length>=MODEL_PREFERENCE_LIMITS.favorites)throw Error("Model favorites limit reached; remove a favorite first");
      state.favorites.unshift(value);return true;
    });
  }
  /** Recency records explicit model use/selection. It does not imply successful
   * account authorization or select an automatic fallback. */
  async markRecent(ref:ModelIdentity):Promise<void>{
    const value=decodedIdentity(ref);
    await this.mutate(state=>{state.recent=[value,...state.recent.filter(x=>!sameModel(x,value))].slice(0,MODEL_PREFERENCE_LIMITS.recent);});
  }
  async setDefault(ref:ModelIdentity|null):Promise<void>{
    const value=ref===null?null:decodedIdentity(ref);
    await this.mutate(state=>{
      if(value===null){delete state.projects[this.project];return;}
      if(!Object.hasOwn(state.projects,this.project)&&Object.keys(state.projects).length>=MODEL_PREFERENCE_LIMITS.projects)
        throw Error("Project default limit reached; clear an existing project default first");
      state.projects[this.project]=value;
    });
  }
}
