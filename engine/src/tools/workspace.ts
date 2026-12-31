import { constants as fsFlags, type BigIntStats } from "node:fs";
import { lstat, realpath, open, opendir, rename, link, unlink, mkdir } from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { LIMITS, byteLength } from "../core/limits.js";
const denied = new Set(["node_modules","target","vendor","dist","build","credentials","credentials.json","secrets","secrets.json","id_rsa","id_ed25519","desktop.ini"]);
export function validRelative(p:string, directory=false): boolean {
  if(p==="."&&directory)return true;
  if(!p||p.length>1024||p.includes("\\")||p.startsWith("/")||/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\p{Cf}\p{Zl}\p{Zp}\ud800-\udfff<>:"|?*]/u.test(p))return false;
  return p.split("/").every(s=>{
    const low=s.toLowerCase(),base=low.split(".")[0]??"";
    return !!s&&!s.startsWith(".")&&!s.endsWith(".")&&!s.endsWith(" ")&&!denied.has(low)&&
      !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/u.test(base)&&
      !/\.(pem|key|p12|pfx|kdbx)$/u.test(low);
  });
}
type Mode="read"|"directory"|"write"|"mkdir";
type Checked={absolute:string;exists:boolean};
function abort(signal?:AbortSignal){if(signal?.aborted)throw Error("Workspace operation cancelled");}
const fingerprint=(st:BigIntStats)=>[st.dev,st.ino,st.mode,st.nlink,st.size,st.mtimeNs,st.ctimeNs].join(":");
const directoryIdentity=(st:BigIntStats)=>[st.dev,st.ino].join(":");
export class Workspace {
  private constructor(readonly root:string,private readonly rootIdentity:string) {}
  static async create(root:string):Promise<Workspace>{
    const resolved=await realpath(root),st=await lstat(resolved,{bigint:true});
    if(!st.isDirectory()||st.isSymbolicLink())throw Error("Workspace must be a directory");
    return new Workspace(resolved,directoryIdentity(st));
  }
  /** Reject replacement of the originally selected root, including "." and
   * missing-leaf operations. This is a guard, not an OS-level raceproof sandbox. */
  async verifyRoot():Promise<void>{
    const st=await lstat(this.root,{bigint:true});
    if(!st.isDirectory()||st.isSymbolicLink()||directoryIdentity(st)!==this.rootIdentity||await realpath(this.root)!==this.root)
      throw Error("Selected workspace root changed; select the project again");
  }
  async checked(relative:string,mode:Mode):Promise<Checked>{
    if(!validRelative(relative,mode==="directory"))throw Error("Unsafe project-relative path");
    await this.verifyRoot();
    if(relative===".")return {absolute:this.root,exists:true};
    const parts=relative.split("/"); let current=this.root;
    for(let i=0;i<parts.length;i++){
      current=path.join(current,parts[i]!);
      const last=i===parts.length-1;
      let st;
      try{st=await lstat(current);}catch(e){
        if(last&&(mode==="write"||mode==="mkdir")&&(e as NodeJS.ErrnoException).code==="ENOENT"){
          await this.verifyRoot();return {absolute:current,exists:false};
        }
        throw Error("Missing or inaccessible project path");
      }
      if(st.isSymbolicLink())throw Error("Symbolic links are not permitted");
      if(!last||mode==="directory"){if(!st.isDirectory())throw Error("Expected directory");}
      else if(mode==="mkdir"){throw Error("Directory target already exists");}
      else if(!st.isFile()||st.nlink>1)throw Error("Expected unlinked regular file");
      // Reject Windows junctions/reparse targets and other resolved escapes in addition to lstat.
      const canonical=await realpath(current);
      const relation=path.relative(this.root,canonical);
      if(relation===".."||relation.startsWith(".."+path.sep)||path.isAbsolute(relation))throw Error("Path resolves outside workspace");
    }
    return {absolute:current,exists:true};
  }
  async read(relative:string,max=LIMITS.fileBytes,signal?:AbortSignal):Promise<string>{
    abort(signal);if(!Number.isSafeInteger(max)||max<0||max>LIMITS.fileBytes)throw Error("Invalid file read limit");
    const {absolute}=await this.checked(relative,"read"),named=await lstat(absolute,{bigint:true});
    const fh=await open(absolute,fsFlags.O_RDONLY | (fsFlags.O_NOFOLLOW??0));
    try{
      const st=await fh.stat({bigint:true});
      if(!st.isFile()||st.nlink!==1n||st.size>BigInt(max)||fingerprint(st)!==fingerprint(named))throw Error("File is not a bounded unchanged regular file");
      const buf=Buffer.alloc(Number(st.size)+1);let used=0;
      while(used<buf.length){abort(signal);const r=await fh.read(buf,used,buf.length-used,used);if(!r.bytesRead)break;used+=r.bytesRead;}
      if(used>max)throw Error("File grew beyond limit");
      const final=await fh.stat({bigint:true}),verify=await this.checked(relative,"read"),latest=await lstat(verify.absolute,{bigint:true});
      if(BigInt(used)!==st.size||fingerprint(st)!==fingerprint(final)||fingerprint(final)!==fingerprint(latest)||verify.absolute!==absolute)throw Error("File changed during read");
      const text=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(buf.subarray(0,used));
      if(text.includes("\0"))throw Error("Binary file rejected");
      abort(signal);return text;
    }finally{await fh.close();}
  }
  private async scanDirectory(relative:string,limit:number,walkBudget:number,signal?:AbortSignal):Promise<{files:string[];truncated:boolean;visited:number}>{
    abort(signal);
    const {absolute}=await this.checked(relative,"directory"),before=await lstat(absolute,{bigint:true}),files:string[]=[];
    let visited=0,truncated=false;
    // Bounded parallel stat checks amortize filesystem latency. Preserve the
    // enumeration order when deciding which entries fit; sorting is still
    // presentation-only. Never trust a Dirent without checking actual type.
    const pending:{name:string;directory:boolean}[]=[];
    const flush=async()=>{
      if(!pending.length)return;
      const batch=pending.splice(0,pending.length);
      const checked=await Promise.all(batch.map(async entry=>{
        try{
          const st=await lstat(path.join(absolute,entry.name));
          if(st.isSymbolicLink()||entry.directory&&!st.isDirectory()||!entry.directory&&(!st.isFile()||st.nlink!==1))return {kind:"skip" as const};
          return {kind:"safe" as const,name:entry.name+(entry.directory?"/":"")};
        }catch{return {kind:"missing" as const};}
      }));
      abort(signal);
      for(const entry of checked){
        if(entry.kind==="missing"){truncated=true;continue;}
        if(entry.kind==="skip")continue;
        if(files.length>=limit){truncated=true;continue;}
        files.push(entry.name);
      }
    };
    const dir=await opendir(absolute);
    for await(const d of dir){
      abort(signal);
      if(visited>=walkBudget||files.length>=limit){truncated=true;break;}visited++;
      const p=relative==="."?d.name:relative+"/"+d.name;
      if(!validRelative(p)||d.isSymbolicLink()||!(d.isFile()||d.isDirectory()))continue;
      pending.push({name:d.name,directory:d.isDirectory()});
      if(pending.length>=Math.min(16,limit-files.length))await flush();
    }
    await flush();
    const verify=await this.checked(relative,"directory"),after=await lstat(verify.absolute,{bigint:true});
    if(directoryIdentity(before)!==directoryIdentity(after)||verify.absolute!==absolute)throw Error("Directory changed during listing");
    abort(signal);files.sort();return {files,truncated,visited};
  }
  async list(relative:string,limit=250,signal?:AbortSignal):Promise<{files:string[];truncated:boolean}>{
    if(!Number.isSafeInteger(limit)||limit<1||limit>LIMITS.walkEntries)throw Error("Invalid directory list limit");
    const {files,truncated}=await this.scanDirectory(relative,limit,LIMITS.walkEntries,signal);return {files,truncated};
  }
  async atomicWrite(relative:string,expected:string|null,next:string):Promise<void>{
    if(byteLength(next)>LIMITS.fileBytes||/\x00/u.test(next)||((expected?.startsWith("\ufeff")??false)&&!next.startsWith("\ufeff")))throw Error("Invalid or oversized text file");
    const target=await this.checked(relative,"write");
    if(target.exists!==(expected!==null))throw Error("File changed while waiting for approval");
    const original=target.exists?await lstat(target.absolute,{bigint:true}):null;
    if(target.exists&&await this.read(relative)!==expected)throw Error("File changed while waiting for approval");
    const dir=path.dirname(target.absolute),parent=await lstat(dir,{bigint:true}),temp=path.join(dir,".vell-"+randomBytes(12).toString("hex")+".tmp");
    if(!parent.isDirectory()||parent.isSymbolicLink())throw Error("File parent changed while waiting for approval");
    const permissions=original?Number(original.mode&0o777n):0o600;
    const current=await this.checked(relative,"write");
    if(directoryIdentity(await lstat(dir,{bigint:true}))!==directoryIdentity(parent)||current.exists!==target.exists)throw Error("File parent changed while waiting for approval");
    try{
      const f=await open(temp,"wx",permissions);
      try{await f.writeFile(next,"utf8");await f.sync();}finally{await f.close();}
      const verify=await this.checked(relative,"write");
      if(verify.exists!==(expected!==null)||verify.absolute!==target.absolute||directoryIdentity(await lstat(dir,{bigint:true}))!==directoryIdentity(parent)||(verify.exists&&(!original||fingerprint(await lstat(verify.absolute,{bigint:true}))!==fingerprint(original)||await this.read(relative)!==expected)))throw Error("File changed while writing");
      if(expected===null)await link(temp,target.absolute);
      else await rename(temp,target.absolute);
    }finally{await unlink(temp).catch(()=>{});}
  }
  async makeDirectory(relative:string):Promise<void>{
    const {absolute}=await this.checked(relative,"mkdir");await this.verifyRoot();await mkdir(absolute,{mode:0o700});
  }
  async collect(relative:string,signal?:AbortSignal):Promise<{files:{path:string;text:string}[];truncated:boolean}>{
    abort(signal);await this.checked(relative,"directory");
    const queue=[relative],files:{path:string;text:string}[]=[];let bytes=0,visited=0,truncated=false;
    for(let i=0;i<queue.length;i++){
      abort(signal);
      if(visited>=LIMITS.walkEntries||files.length>=LIMITS.searchFiles||bytes>=LIMITS.searchBytes){truncated=true;break;}
      const dir=queue[i]!;
      try{
        // Account for all entries, including filtered/denied names, across
        // the complete walk, not just returned files from each directory.
        const listing=await this.scanDirectory(dir,1000,LIMITS.walkEntries-visited,signal);
        visited+=listing.visited;truncated||=listing.truncated;
        for(const item of listing.files){
          abort(signal);
          if(files.length>=LIMITS.searchFiles||bytes>=LIMITS.searchBytes)return {files,truncated:true};
          const p=(dir==="."?"":dir+"/")+item.replace(/\/$/,"");
          if(item.endsWith("/")){if(p.split("/").length<16&&queue.length<LIMITS.walkEntries)queue.push(p);else truncated=true;continue;}
          try{
            const text=await this.read(p,Math.min(LIMITS.fileBytes,LIMITS.searchBytes-bytes),signal),len=byteLength(text);
            if(bytes+len>LIMITS.searchBytes){truncated=true;continue;}files.push({path:p,text});bytes+=len;
          }catch{abort(signal);truncated=true;/* inaccessible, binary or oversized */}
        }
      }catch(e){abort(signal);if(dir===relative)throw e;truncated=true;}
    }
    abort(signal);await this.verifyRoot();return {files,truncated};
  }
}
export function replaceUnique(text:string,old:string,next:string):string{
  if(!old)throw Error("Empty old text");
  const at=text.indexOf(old);if(at<0||text.indexOf(old,at+1)>=0)throw Error("Expected exactly one match");
  return text.slice(0,at)+next+text.slice(at+old.length);
}
