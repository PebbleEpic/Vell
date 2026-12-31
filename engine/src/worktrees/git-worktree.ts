import {spawn} from "node:child_process";
import {constants} from "node:fs";
import {access,realpath,readdir} from "node:fs/promises";
import path from "node:path";
import {safeTerminal} from "../core/limits.js";
import {minimalEnvironment} from "../tools/process.js";
import {Workspace,validRelative} from "../tools/workspace.js";
import {OID,contains,dirIdentity,readBounded,sha256,statIf,validBranch,type WorktreeRecord,type WorktreeStore} from "./persistence.js";

export const MAX_PATCH_BYTES=27*1024;
export const MAX_CHANGES=64;
const MAX_TREE_BYTES=512*1024*1024;
const MAX_TREE_ENTRIES=20_000;
const MAX_ENTRY_BYTES=32*1024*1024;
const MAX_BLOB_REVIEW=128*1024;
const gitNull=process.platform==="win32"?"NUL":"/dev/null";
const plain=/^[^\x00-\x1f\x7f-\x9f\p{Cf}\p{Zl}\p{Zp}\ufffd]+$/u;
const knownCredential=/-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----|\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{24,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{35})\b/u;
const unsafeReview=/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\p{Cf}\p{Zl}\p{Zp}\ufffd]/u;
export interface Head {commit:string;branch:string|null}
export interface TreeChange {path:string;kind:"A"|"D"|"M";before:string;after:string;oldMode:string;newMode:string}
export interface Review {base:string;head:string;changes:TreeChange[];commitText:string;patch:string;fingerprint:string}
export interface Candidate {workspace:Workspace;admin:string;identity:string;adminName:string;adminIdentity:string}
interface GitResult {code:number;text:string}

function oid(s:string):string{
  const v=s.trim();
  if(!OID.test(v))throw Error("Git returned an invalid commit or object ID");
  return v;
}
function safeCheckoutPath(p:string):boolean{
  if(!plain.test(p)||p.length>1024||/[\\<>:"|?*]/u.test(p)||p.normalize("NFC")!==p)return false;
  return p.split("/").every(s=>s&&s!=="."&&s!==".."&&!s.endsWith(".")&&!s.endsWith(" ")&&
    !/^\.git$/iu.test(s)&&!/^git~[1-9]$/iu.test(s)&&!/^\.git~[1-9]$/iu.test(s)&&!/^\s+$/u.test(s)&&
    !/^(?:aux|con|nul|prn|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(s));
}
function safeChangePath(p:string):boolean{
  return safeCheckoutPath(p)&&validRelative(p)&&!p.split("/").some(s=>/^(?:auth(?:entication)?[-_.]?(?:credentials?|tokens?)|credentials?|passwords?|secrets?|tokens?|keystore|config\.local)(?:[._-]|$)/iu.test(s));
}
function abort(signal?:AbortSignal){if(signal?.aborted)throw Error("Workbench operation cancelled");}
async function optionalRegular(file:string,max=16*1024*1024){
  const st=await statIf(file);
  if(st&&(!st.isFile()||st.isSymbolicLink()||st.nlink!==1n||st.size>BigInt(max)))throw Error("Unsafe Git metadata: "+path.basename(file));
  return st;
}
async function installedGit(root:string):Promise<string>{
  for(const d of (process.env.PATH??"").split(path.delimiter)){
    if(!path.isAbsolute(d))continue;
    try{
      const candidate=await realpath(path.join(d,process.platform==="win32"?"git.exe":"git"));
      if(contains(root,candidate))continue;
      const st=await statIf(candidate);
      if(!st?.isFile())continue;
      await access(candidate,constants.X_OK);return candidate;
    }catch{/* try next trusted installed executable */}
  }
  throw Error("Git is unavailable in an absolute, non-project PATH directory");
}
const environment=()=>({...minimalEnvironment(),LC_ALL:"C",GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:gitNull,GIT_CONFIG_SYSTEM:gitNull,GIT_ATTR_NOSYSTEM:"1",GIT_OPTIONAL_LOCKS:"0",GIT_NO_REPLACE_OBJECTS:"1",GIT_TERMINAL_PROMPT:"0",GIT_PROTOCOL_FROM_USER:"0"});
/**
 * Existing git.ts supports only standalone metadata. This deliberately narrow
 * adapter never exposes arbitrary argv: all calls are fixed lifecycle operations
 * below, with explicit git-dir/work-tree and a clean environment. In particular
 * no project hooks, credential helpers, filters, network or shell are run.
 */
async function execute(exe:string,args:string[],cwd:string,signal?:AbortSignal,limit=256*1024):Promise<GitResult>{
  abort(signal);
  if(args.length>64||args.some(a=>a.includes("\0")||Buffer.byteLength(a)>16*1024))throw Error("Invalid workbench Git arguments");
  return new Promise((resolve,reject)=>{
    const windows=process.platform==="win32",child=spawn(exe,args,{cwd,env:environment(),stdio:["ignore","pipe","pipe"],shell:false,windowsHide:true,detached:!windows});
    const output:Buffer[]=[],errors:Buffer[]=[];
    let problem:string|undefined,bytes=0,done=false,cleanup:ReturnType<typeof setTimeout>|undefined;
    const finish=(code:number|null,error?:unknown)=>{
      if(done)return;
      done=true;clearTimeout(timer);if(cleanup)clearTimeout(cleanup);signal?.removeEventListener("abort",cancel);
      if(problem||error){reject(Error(problem??"Git could not start"));return;}
      try{
        const decoder=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true});
        const text=decoder.decode(Buffer.concat(output));
        if(code!==0&&code!==1)throw Error("Git failed (exit "+code+"): "+safeTerminal(Buffer.concat(errors).toString("utf8")).trim().slice(0,600));
        resolve({code:code??-1,text});
      }catch(e){reject(e);}
    };
    const stop=(message:string)=>{
      if(done||problem)return;
      problem=message;
      try{
        if(!windows&&child.pid)process.kill(-child.pid,"SIGKILL");
        else child.kill("SIGKILL");
      }catch{/* completion still supervised */}
      cleanup=setTimeout(()=>finish(null),2500);
      child.stdout.destroy();child.stderr.destroy();
    };
    const cancel=()=>stop("Git cancelled; inspect the retained workbench with recover");
    const timer=setTimeout(()=>stop("Git timed out; inspect the retained workbench with recover"),30_000);
    const consume=(target:Buffer[],chunk:Buffer)=>{
      if(done||problem)return;
      bytes+=chunk.length;
      if(bytes>limit){stop("Git output exceeds the bounded workbench limit");return;}
      target.push(chunk);
    };
    child.stdout.on("data",v=>consume(output,v));child.stderr.on("data",v=>consume(errors,v));
    child.once("error",e=>finish(null,e));child.once("close",code=>finish(code));
    signal?.addEventListener("abort",cancel,{once:true});
    if(signal?.aborted)cancel();
  });
}
const fixedOptions=[
 "core.hooksPath="+gitNull,"core.fsmonitor=false","core.untrackedCache=false","core.preloadIndex=false",
 "core.splitIndex=false","core.attributesFile="+gitNull,"core.excludesFile="+gitNull,"core.quotePath=false",
 "core.protectNTFS=true","core.protectHFS=true","core.autocrlf=false","core.safecrlf=false","core.symlinks=false",
 "gc.auto=0","maintenance.auto=false","submodule.recurse=false","protocol.allow=never","fetch.recurseSubmodules=false",
 "commit.gpgSign=false","log.showSignature=false","color.ui=false","diff.renames=false","status.renames=false",
 "merge.autostash=false","merge.verifySignatures=false",
];
const permittedCore=new Set(["repositoryformatversion","filemode","bare","logallrefupdates","ignorecase","autocrlf","eol","safecrlf","symlinks","precomposeunicode","protectntfs","protecthfs","longpaths","abbrev","quotepath","editor","pager"]);
function allowedConfig(key:string,value:string):boolean{
  if(key.startsWith("core.")&&permittedCore.has(key.slice(5)))return key!=="core.bare"||value==="false";
  if(key==="extensions.objectformat")return value==="sha1"||value==="sha256";
  // Passive identity and remote metadata only; no network commands exist here.
  return /^(?:user\.(?:name|email|signingkey)|remote\.[a-z0-9._/-]+\.(?:url|pushurl|fetch|tagopt)|branch\.[a-z0-9._/-]+\.(?:remote|merge)|init\.defaultbranch|commit\.gpgsign)$/u.test(key);
}
function parseTree(text:string):{files:number;bytes:number}{
  let files=0,bytes=0;
  const seen=new Set<string>(),prefixes=new Map<string,string>();
  for(const item of text.split("\0").filter(Boolean)){
    const m=/^(100644|100755) blob ([0-9a-f]{40}|[0-9a-f]{64}) +([0-9]+)\t([\s\S]+)$/u.exec(item);
    if(!m||!safeCheckoutPath(m[4]!))throw Error("Checkout contains a symlink, submodule or unsupported path");
    const name=m[4]!.toLowerCase(),size=Number(m[3]);
    if(seen.has(name))throw Error("Checkout contains ambiguous case-colliding paths");
    seen.add(name);
    const parts=m[4]!.split("/");
    for(let i=1;i<=parts.length;i++){
      const prefix=parts.slice(0,i).join("/"),folded=prefix.toLowerCase(),prior=prefixes.get(folded);
      if(prior!==undefined&&prior!==prefix)throw Error("Checkout contains case-colliding directory paths");
      prefixes.set(folded,prefix);
    }
    if(!Number.isSafeInteger(size)||size>MAX_ENTRY_BYTES||++files>MAX_TREE_ENTRIES||(bytes+=size)>MAX_TREE_BYTES)throw Error("Repository exceeds workbench checkout bounds (20,000 files, 512 MiB, 32 MiB/file)");
  }
  return {files,bytes};
}
function parseRaw(text:string):TreeChange[]{
  const items=text.split("\0");
  if(items.at(-1)!=="")throw Error("Invalid Git diff framing");
  items.pop();
  if(items.length%2!==0||items.length/2>MAX_CHANGES)throw Error("Change set exceeds complete workbench review bounds");
  const changes:TreeChange[]=[],seen=new Set<string>();
  for(let i=0;i<items.length;i+=2){
    const dir=items[i]!,name=items[i+1]!;
    const m=/^:(000000|100644|100755) (000000|100644|100755) ([0-9a-f]{40}|[0-9a-f]{64}) ([0-9a-f]{40}|[0-9a-f]{64}) ([ADM])$/u.exec(dir);
    if(!m||!safeChangePath(name)||seen.has(name.toLowerCase()))throw Error("Change set contains unsupported, linked, sensitive, or ambiguous paths");
    seen.add(name.toLowerCase());
    const [oldMode,newMode,before,after,kind]=m.slice(1) as [string,string,string,string,"A"|"D"|"M"];
    if((kind==="A")!==(oldMode==="000000")||(kind==="D")!==(newMode==="000000")||
      (oldMode!=="000000"&&newMode!=="000000"&&oldMode!==newMode)||(oldMode==="000000"&&newMode!=="100644"))throw Error("Mode-changing, executable additions and non-regular files cannot be promoted");
    if((oldMode==="000000")!==/^0+$/u.test(before)||(newMode==="000000")!==/^0+$/u.test(after))throw Error("Inconsistent Git object metadata");
    changes.push({path:name,kind,before,after,oldMode,newMode});
  }
  return changes;
}
function parseNumstat(text:string,expected:TreeChange[]):void{
  const rows=text.split("\0").filter(Boolean),paths=new Set<string>();
  if(rows.length!==expected.length)throw Error("Incomplete Git textual diff statistics");
  for(const row of rows){
    const m=/^[0-9]+\t[0-9]+\t([\s\S]+)$/u.exec(row);
    if(!m||paths.has(m[1]!))throw Error("Binary or invalid change cannot be promoted");
    paths.add(m[1]!);
  }
  if(expected.some(c=>!paths.has(c.path)))throw Error("Diff metadata disagrees on changed paths");
}

export class WorktreeGit {
 private constructor(readonly workspace:Workspace,readonly directory:string,readonly rootIdentity:string,readonly gitIdentity:string,private readonly exe:string,private readonly configHash:string){}
 static async open(workspace:Workspace,signal?:AbortSignal):Promise<WorktreeGit>{
   abort(signal);await workspace.verifyRoot();
   const directory=path.join(workspace.root,".git"),rootIdentity=await dirIdentity(workspace.root),gitIdentity=await dirIdentity(directory).catch(()=>{throw Error("Select a standalone Git checkout, not a linked worktree or a bare repository");});
   const file=path.join(directory,"config"),configHash=sha256(await readBounded(file,512*1024));
   const exe=await installedGit(workspace.root),repo=new WorktreeGit(workspace,directory,rootIdentity,gitIdentity,exe,configHash);
   await repo.verify();
   const cfg=await execute(exe,["--no-pager","config","--file",file,"--no-includes","--null","--list"],workspace.root,signal,512*1024);
   if(cfg.code!==0)throw Error("Cannot inspect Git configuration");
   for(const item of cfg.text.split("\0").filter(Boolean)){
     const i=item.indexOf("\n"),key=(i<0?item:item.slice(0,i)).toLowerCase(),value=i<0?"":item.slice(i+1);
     if(!allowedConfig(key,value))throw Error("Unsupported Git configuration for isolated checkout: "+safeTerminal(key));
   }
   const top=(await repo.original(["rev-parse","--show-toplevel"],signal)).trim();
   if(path.resolve(top)!==workspace.root)throw Error("Select the root of the original Git project");
   return repo;
 }
 async verify(){
   await this.workspace.verifyRoot();
   if(await dirIdentity(this.workspace.root)!==this.rootIdentity||await dirIdentity(this.directory)!==this.gitIdentity)throw Error("Original repository identity changed");
   if(sha256(await readBounded(path.join(this.directory,"config"),512*1024))!==this.configHash)throw Error("Git configuration changed; restart and review");
   for(const p of ["config.worktree","commondir","objects/info/alternates","objects/info/http-alternates","shallow","info/grafts","info/sparse-checkout"]){
     if(await statIf(path.join(this.directory,p)))throw Error("External, shallow, sparse or shared Git metadata is unsupported");
   }
   for(const p of ["objects","objects/info","objects/pack","refs","refs/heads","logs","logs/refs","logs/refs/heads","info","worktrees"]){
     const dir=path.join(this.directory,p);
     if(await statIf(dir))await dirIdentity(dir);
   }
   for(const p of ["HEAD","index","packed-refs","info/exclude","info/attributes"])await optionalRegular(path.join(this.directory,p));
 }
 private async run(argv:string[],cwd:string,admin:string,signal?:AbortSignal,limit?:number,allowOne=false):Promise<string>{
   abort(signal);await this.verify();
   const result=await execute(this.exe,["--no-pager","--literal-pathspecs","--git-dir="+admin,"--work-tree="+cwd,...fixedOptions.flatMap(o=>["-c",o]),...argv],cwd,signal,limit);
   if(result.code!==0&&!allowOne)throw Error("Git "+argv[0]+" refused the operation");
   return result.code===1?"":result.text;
 }
 private original(argv:string[],signal?:AbortSignal,limit?:number,allowOne=false):Promise<string>{return this.run(argv,this.workspace.root,this.directory,signal,limit,allowOne);}
 private async inCandidate(candidate:Candidate,argv:string[],signal?:AbortSignal,limit?:number,allowOne=false):Promise<string>{
   await candidate.workspace.verifyRoot();
   if(await dirIdentity(candidate.workspace.root)!==candidate.identity||await dirIdentity(candidate.admin)!==candidate.adminIdentity)throw Error("Worktree identity changed");
   return this.run(argv,candidate.workspace.root,candidate.admin,signal,limit,allowOne);
 }
 private async branchSafe(branch:string){
   if(!validBranch(branch))throw Error("Unsupported or detached original branch");
   for(const prefix of [this.directory,path.join(this.directory,"logs")]){
     let cursor=prefix;
     for(const part of branch.split("/").slice(0,-1)){
       cursor=path.join(cursor,part);
       if(await statIf(cursor))await dirIdentity(cursor);
     }
     await optionalRegular(path.join(prefix,branch));
     if(await statIf(path.join(prefix,branch+".lock")))throw Error("Original branch metadata is locked by another Git operation");
   }
 }
 async head(candidate?:Candidate,signal?:AbortSignal):Promise<Head>{
   const read=(a:string[],one=false)=>candidate?this.inCandidate(candidate,a,signal,4096,one):this.original(a,signal,4096,one);
   const commit=oid(await read(["rev-parse","--verify","HEAD^{commit}"]));
   const branch=(await read(["symbolic-ref","-q","HEAD"],true)).trim()||null;
   if(branch)await this.branchSafe(branch);
   return {commit,branch};
 }
 async checkOperation(admin=this.directory){
   for(const p of ["MERGE_HEAD","CHERRY_PICK_HEAD","REVERT_HEAD","rebase-merge","rebase-apply","sequencer","index.lock","HEAD.lock","BISECT_START","AUTO_MERGE"]){
     if(await statIf(path.join(admin,p)))throw Error("An existing Git operation must be resolved first");
   }
 }
 async status(candidate?:Candidate,includeIgnored=false,signal?:AbortSignal):Promise<string>{
   const read=(a:string[],limit:number)=>candidate?this.inCandidate(candidate,a,signal,limit):this.original(a,signal,limit);
   const flags=await read(["ls-files","-v","-z"],2*1024*1024);
   if(flags.split("\0").filter(Boolean).some(s=>!s.startsWith("H ")))throw Error("Unsupported index entries (assume-unchanged, sparse checkout or unmerged files)");
   return read(["status","--porcelain=v1","-z","--untracked-files=all","--ignore-submodules=none",...(includeIgnored?["--ignored=matching"]:[])],256*1024);
 }
 async clean(candidate?:Candidate,includeIgnored=false,signal?:AbortSignal){
   await this.checkOperation(candidate?.admin??this.directory);
   if(await this.status(candidate,includeIgnored,signal))throw Error(candidate?"Worktree has local, staged, untracked or ignored changes; preserve them before continuing":"Original checkout is dirty; retain your changes before continuing");
 }
 async inventory(commit:string,signal?:AbortSignal){
   if(!OID.test(commit))throw Error("Invalid checkout commit");
   return parseTree(await this.original(["ls-tree","-rlz","--full-tree",commit],signal,4*1024*1024));
 }
 async findRegistration(target:string,signal?:AbortSignal):Promise<boolean>{
   const rows=await this.original(["worktree","list","--porcelain","-z"],signal,256*1024);
   const matches=rows.split("\0").filter(s=>s.startsWith("worktree ")&&path.resolve(s.slice(9))===target);
   if(matches.length>1)throw Error("Ambiguous Git worktree registration");
   return matches.length===1;
 }
 async add(target:string,commit:string,signal?:AbortSignal){
   if(!OID.test(commit)||await statIf(target)||await this.findRegistration(target,signal))throw Error("Worktree destination already exists");
   await this.original(["worktree","add","--detach","--",target,commit],signal);
 }
 async candidate(store:WorktreeStore,r:WorktreeRecord,signal?:AbortSignal):Promise<Candidate>{
   await store.verify();await this.verify();
   if(r.gitIdentity!==this.gitIdentity||r.rootIdentity!==this.rootIdentity)throw Error("Workbench belongs to another repository identity");
   const target=store.candidate(r.id),identity=await dirIdentity(target);
   if(r.candidateIdentity&&identity!==r.candidateIdentity)throw Error("Workbench checkout was replaced");
   if(!await this.findRegistration(target,signal))throw Error("Git worktree registration is missing");
   const pointer=await readBounded(path.join(target,".git"),4096),m=/^gitdir: (.+)\r?\n$/u.exec(pointer);
   if(!m)throw Error("Invalid worktree administrative pointer");
   const admin=path.resolve(m[1]!.replace(/\r$/u,"")),adminName=path.basename(admin);
   if(path.dirname(admin)!==path.join(this.directory,"worktrees")||!/^tree(?:[0-9]{1,8})?$/u.test(adminName))throw Error("Worktree administrative path is not owned");
   const adminIdentity=await dirIdentity(admin);
   if(r.adminName!==undefined&&(r.adminName!==adminName||r.adminIdentity!==adminIdentity))throw Error("Workbench administrative identity changed");
   const back=await readBounded(path.join(admin,"gitdir"),4096),common=(await readBounded(path.join(admin,"commondir"),4096)).trim();
   if(path.resolve(back.trim())!==path.join(target,".git")||path.resolve(admin,common)!==this.directory)throw Error("Worktree ownership linkage does not match");
   for(const f of ["config.worktree","locked"])if(await statIf(path.join(admin,f)))throw Error("Worktree uses unsupported per-worktree config or lock");
   for(const f of ["HEAD","index","ORIG_HEAD","logs/HEAD"])await optionalRegular(path.join(admin,f));
   if(await statIf(path.join(admin,"logs")))await dirIdentity(path.join(admin,"logs"));
   const workspace=await Workspace.create(target);
   return {workspace,admin,identity,adminName,adminIdentity};
 }
 async review(r:WorktreeRecord,candidate:Candidate,signal?:AbortSignal):Promise<Review>{
   await this.clean(candidate,false,signal);
   const current=await this.head(candidate,signal);
   if(current.branch)throw Error("Workbench must remain on its detached task branch");
   if(current.commit===r.base)throw Error("No committed changes; commit your work inside the isolated checkout first");
   // One commit prevents invisible intermediate history from being
   // fast-forwarded (e.g. a credential added and removed before final diff).
   // The user may consolidate larger work manually, then request review.
   const row=(await this.original(["rev-list","--parents","--max-count=2",r.base+".."+current.commit],signal,4096)).trim();
   if(row!==current.commit+" "+r.base)throw Error("Promotion requires one detached commit directly on the approved baseline");
   await this.inventory(current.commit,signal);
   const commitText=await this.original(["cat-file","commit",current.commit],signal,8192);
   if(!commitText||unsafeReview.test(commitText)||knownCredential.test(commitText)||commitText.includes("\r"))throw Error("Commit metadata contains unsafe review content");
   const changes=parseRaw(await this.original(["diff","--raw","-z","--abbrev=64","--no-renames","--no-ext-diff","--no-textconv",r.base,current.commit,"--"],signal,64*1024));
   if(!changes.length)throw Error("No final tree changes to promote");
   parseNumstat(await this.original(["diff","--numstat","-z","--no-renames","--no-ext-diff","--no-textconv",r.base,current.commit,"--"],signal,32*1024),changes);
   // Attributes that transform blob bytes can make a textual Git diff
   // misleading about what a checkout actually writes. Inspect both indexes.
   const filenames=changes.map(c=>c.path);
   const attrs=[ "check-attr", "--cached", "-z", "working-tree-encoding", "filter", "ident", "--", ...filenames ];
   for(let i=0;i<filenames.length;i+=16){
     const subset=attrs.slice(0,7).concat(filenames.slice(i,i+16));
     for(const raw of [await this.original(subset,signal,64*1024),await this.inCandidate(candidate,subset,signal,64*1024)]){
       const fields=raw.split("\0");if(fields.pop()!=="")throw Error("Malformed Git attribute output");
       if(fields.length!==filenames.slice(i,i+16).length*9)throw Error("Incomplete Git attribute output");
       for(let j=0;j<fields.length;j+=3){
         if(!filenames.slice(i,i+16).includes(fields[j]!)||!["working-tree-encoding","filter","ident"].includes(fields[j+1]!)||!["unspecified","unset"].includes(fields[j+2]!))throw Error("Checkout-transformed files cannot be promoted");
       }
     }
   }
   const inspected=new Set<string>();
   for(const change of changes){
     for(const blob of [change.before,change.after]){
       if(/^0+$/u.test(blob)||inspected.has(blob))continue;
       inspected.add(blob);
       const text=await this.original(["cat-file","blob",blob],signal,MAX_BLOB_REVIEW);
       if(unsafeReview.test(text)||knownCredential.test(text))throw Error("Binary, credential-like or unsafe terminal content cannot be promoted");
     }
   }
   const patch=await this.original(["diff","--patch","--full-index","--no-renames","--no-ext-diff","--no-textconv","--no-color",r.base,current.commit,"--"],signal,MAX_PATCH_BYTES);
   if(!patch||unsafeReview.test(patch)||patch.includes("\r")||/^(?:Binary files |GIT binary patch)/mu.test(patch))throw Error("Diff contains binary or unsafe review content");
   return {base:r.base,head:current.commit,changes,commitText,patch,fingerprint:sha256(JSON.stringify([r.base,current.commit,changes,commitText,patch]))};
 }
 async destinationPath(change:TreeChange){
   let cursor=this.workspace.root,missing=false;
   const parts=change.path.split("/");
   for(let i=0;i<parts.length;i++){
     cursor=path.join(cursor,parts[i]!);
     if(missing)continue;
     const st=await statIf(cursor);
     if(!st){missing=true;continue;}
     if(st.isSymbolicLink()||await realpath(cursor)!==cursor)throw Error("Promotion destination traverses a link or ambiguous path");
     if(i<parts.length-1){
       if(!st.isDirectory())throw Error("Promotion destination parent is not a directory");
     }else{
       if(change.kind==="A")throw Error("Promotion would overwrite an existing untracked or ignored path");
       if(!st.isFile()||st.nlink!==1n)throw Error("Promotion destination is not a single-linked file");
     }
   }
   if(change.kind!=="A"&&missing)throw Error("Promotion destination differs from the recorded baseline");
 }
 async unchangedOriginal(r:WorktreeRecord,signal?:AbortSignal){
   if(r.rootIdentity!==this.rootIdentity||r.gitIdentity!==this.gitIdentity)throw Error("Original project identity changed");
   await this.clean(undefined,false,signal);
   const current=await this.head(undefined,signal);
   if(current.commit!==r.base||current.branch!==r.branch)throw Error("Original branch or HEAD changed since creation; start a fresh workbench");
 }
 async promote(r:WorktreeRecord,review:Review,signal?:AbortSignal){
   if(review.base!==r.base||!OID.test(review.head))throw Error("Invalid promotion evidence");
   await this.unchangedOriginal(r,signal);
   for(const change of review.changes)await this.destinationPath(change);
   await this.original(["merge","--ff-only","--no-edit","--no-stat","--no-overwrite-ignore","--",review.head],signal);
   const after=await this.head(undefined,signal);
   if(after.commit!==review.head||after.branch!==r.branch)throw Error("Promotion outcome is uncertain; use recover and inspect original Git status");
   await this.clean(undefined,false,signal);
 }
 async remove(candidate:Candidate,signal?:AbortSignal){
   await this.clean(candidate,true,signal);
   await this.original(["worktree","remove","--",candidate.workspace.root],signal);
 }
}
