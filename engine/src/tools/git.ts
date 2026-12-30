import {spawn} from "node:child_process";
import {lstat,realpath,readFile,mkdtemp,rm,access,open} from "node:fs/promises";
import {constants as fsFlags} from "node:fs";
import path from "node:path";
import os from "node:os";
import {createHash} from "node:crypto";
import type {Approve,ToolCall,ToolSchema} from "../core/types.js";
import type {ToolResult} from "./registry.js";
import {LIMITS,asObject,byteLength,safeTerminal} from "../core/limits.js";
import {Workspace,validRelative} from "./workspace.js";
import {minimalEnvironment} from "./process.js";

const scalar=(description:string)=>({type:"string",description});
const schema=(name:string,description:string,properties:Record<string,unknown>,required:string[]):ToolSchema=>({name,description,parameters:{type:"object",properties,required,additionalProperties:false}});
export const gitSchemas:ToolSchema[]=[
  schema("git_status","Show Git branch and bounded status of safe project paths.",{},[]),
  schema("git_branches","List local branches with commit IDs and current branch.",{},[]),
  schema("git_history","List bounded local commit history, newest first.",{limit:{type:"integer",minimum:1,maximum:60},path:scalar("Optional safe workspace-relative file")},[]),
  schema("git_show","Inspect one local commit's metadata and optionally a safe file's patch.",{commit:scalar("HEAD or a hexadecimal commit ID"),path:scalar("Optional safe workspace-relative file")},["commit"]),
  schema("git_blame","Show committed line origins and text for a safe file, max 40 lines.",{path:scalar("Workspace-relative file"),start:{type:"integer",minimum:1},end:{type:"integer",minimum:1}},["path"]),
  schema("git_diff","Show bounded staged or unstaged Git diff for safe project paths with approval.",{staged:{type:"boolean"},path:scalar("Optional workspace-relative file")},["staged"]),
  schema("git_stage","Stage exactly one approved regular file or tracked deletion; never stage a directory or all files.",{path:scalar("Exact workspace-relative file")},["path"]),
  schema("git_unstage","Unstage exactly one approved path without modifying its working copy.",{path:scalar("Exact workspace-relative file")},["path"]),
  schema("git_branch_create","Create an approved local branch at HEAD without switching or modifying files.",{name:scalar("Safe local branch name")},["name"]),
  schema("git_branch_switch","Switch to an existing local branch only with approval and clean, safe worktree.",{name:scalar("Exact local branch name")},["name"]),
  schema("git_commit","Commit the reviewed existing index using a user-approved message; never stage or publish automatically.",{message:scalar("Explicit local commit message")},["message"]),
  schema("git_remotes","List remote names and sanitized transport/host; credentials and repository paths are omitted.",{},[]),
];
export const gitReadTools=gitSchemas.map(s=>s.name).filter(n=>!["git_stage","git_unstage","git_branch_create","git_branch_switch","git_commit"].includes(n));
export type GitEntry={path:string;originalPath?:string;index:string;worktree:string;kind:"ordinary"|"rename"|"untracked"|"conflict"};
export type GitStatus={repository:boolean;branch:string|null;detached:boolean;unborn:boolean;ahead:number|null;behind:number|null;entries:GitEntry[];hidden:number};
const emptyStatus=():GitStatus=>({repository:false,branch:null,detached:false,unborn:false,ahead:null,behind:null,entries:[],hidden:0});
const sha=(s:string|Buffer)=>createHash("sha256").update(s).digest("hex");
const gitNull=process.platform==="win32"?"NUL":"/dev/null";
const controls=/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ufffd]/u;
const validBranch=(s:string)=>s.length<=160&&/^[A-Za-z0-9][A-Za-z0-9._/-]*$/u.test(s)&&!s.includes("..")&&!s.includes("//")&&!s.endsWith("/")&&!s.endsWith(".")&&!s.split("/").some(p=>p.startsWith(".")||p.endsWith(".lock"));
const safePath=(s:string)=>validRelative(s)&&!controls.test(s);
function stringArg(a:Record<string,unknown>,key:string,max=1024):string{
  const v=a[key];if(typeof v!=="string"||!v||byteLength(v)>max||controls.test(v))throw Error("Invalid "+key);return v;
}
function pathArg(a:Record<string,unknown>,key="path"):string{
  const p=stringArg(a,key);if(!safePath(p))throw Error("Unsafe Git project path");return p;
}
function intArg(a:Record<string,unknown>,key:string,def:number,max:number):number{
  const v=a[key]??def;if(typeof v!=="number"||!Number.isSafeInteger(v)||v<1||v>max)throw Error("Invalid "+key);return v;
}
async function statOptional(file:string){try{return await lstat(file);}catch(e){if((e as NodeJS.ErrnoException).code==="ENOENT")return null;throw e;}}
async function regular(file:string,max=16*1024*1024):Promise<boolean>{
  const st=await statOptional(file);if(!st)return false;
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>max)throw Error("Unsafe Git metadata file");
  return true;
}

async function gitExecutable(root:string):Promise<string>{
  const names=process.platform==="win32"?["git.exe"]:["git"];
  for(const dir of (process.env.PATH??"").split(path.delimiter)){
    if(!path.isAbsolute(dir))continue;
    for(const name of names)try{
      const exe=await realpath(path.join(dir,name)),relation=path.relative(root,exe);
      if(relation===""||(!relation.startsWith(".."+path.sep)&&relation!==".."&&!path.isAbsolute(relation)))continue;
      if(!(await lstat(exe)).isFile())continue;
      await access(exe,fsFlags.X_OK);return exe;
    }catch{/* try next installed path */}
  }
  throw Error("Git is unavailable; install Git in a non-project absolute PATH directory");
}
/** Git uses a separate restricted environment. No inherited GIT_*, credentials,
 * global/system config, interactive authentication, pager, or arbitrary shell. */
async function executeGit(executable:string,argv:string[],cwd:string,signal?:AbortSignal,limit=LIMITS.toolOutputBytes):Promise<{status:number;stdout:string;stderr:string}>{
  if(signal?.aborted)throw Error("Git cancelled");
  if(argv.length>256||argv.some(a=>a.includes("\0")||byteLength(a)>128*1024))throw Error("Invalid Git argv");
  const env={...minimalEnvironment(),LC_ALL:"C",GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:gitNull,GIT_CONFIG_SYSTEM:gitNull,
    GIT_ATTR_NOSYSTEM:"1",GIT_OPTIONAL_LOCKS:"0",GIT_NO_REPLACE_OBJECTS:"1",GIT_TERMINAL_PROMPT:"0",GIT_PROTOCOL_FROM_USER:"0"};
  return await new Promise((resolve,reject)=>{
    const windows=process.platform==="win32",child=spawn(executable,argv,{cwd,env,stdio:["ignore","pipe","pipe"],shell:false,windowsHide:true,detached:!windows});
    const out:Buffer[]=[],err:Buffer[]=[];let done=false,bytes=0;
    const kill=()=>{try{if(!windows&&child.pid)process.kill(-child.pid,"SIGKILL");else child.kill("SIGKILL");}catch{/* already exited */}};
    const finish=(problem?:string,status?:number)=>{
      if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener("abort",cancel);
      if(problem){kill();child.stdout.destroy();child.stderr.destroy();reject(Error(problem));return;}
      resolve({status:status??-1,stdout:Buffer.concat(out).toString("utf8"),stderr:Buffer.concat(err).toString("utf8")});
    };
    const cancel=()=>finish("Git cancelled");
    const timer=setTimeout(()=>finish("Git timed out"),15_000);
    const collect=(target:Buffer[],b:Buffer)=>{bytes+=b.length;if(bytes>limit){finish("Git output limit reached; request a smaller scope");return;}if(!done)target.push(b);};
    child.stdout.on("data",b=>collect(out,b));child.stderr.on("data",b=>collect(err,b));
    child.on("error",()=>finish("Git is unavailable"));child.on("close",code=>finish(undefined,code??-1));signal?.addEventListener("abort",cancel,{once:true});
    if(signal?.aborted)cancel();
  });
}
class GitRepo {
  private constructor(readonly workspace:Workspace,readonly directory:string,readonly config:Map<string,string[]>,private readonly hooks:string,private readonly repoIdentity:string,private readonly configHash:string,private readonly executable:string){}
  static async open(workspace:Workspace,signal?:AbortSignal):Promise<GitRepo|null>{
    await workspace.verifyRoot();
    const directory=path.join(workspace.root,".git"),st=await statOptional(directory);if(!st)return null;
    if(!st.isDirectory()||st.isSymbolicLink()||await realpath(directory)!==directory)throw Error("Only a standalone repository rooted at this workspace is supported");
    for(const p of ["config.worktree","commondir","objects/info/alternates","objects/info/http-alternates"]){
      // Alternate object stores/configuration could cross the selected workspace.
      if(await statOptional(path.join(directory,p)))throw Error("Unsupported external/shared Git metadata");
    }
    for(const p of ["HEAD","index","config","packed-refs","info/exclude","info/attributes"])await regular(path.join(directory,p));
    if(!await regular(path.join(directory,"config"),512*1024))throw Error("Missing Git repository configuration");
    const configHash=sha(await readFile(path.join(directory,"config")));
    const executable=await gitExecutable(workspace.root);
    const hooks=await mkdtemp(path.join(os.tmpdir(),"vell-git-hooks-"));
    try{
      const cfg=await executeGit(executable,["--no-pager","config","--file",path.join(directory,"config"),"--no-includes","--null","--list"],workspace.root,signal,512*1024);
      if(cfg.status!==0)throw Error("Cannot safely read Git repository configuration");
      const config=new Map<string,string[]>();
      for(const item of cfg.stdout.split("\0").filter(Boolean)){
        const i=item.indexOf("\n"),originalKey=i<0?item:item.slice(0,i),key=originalKey.toLowerCase(),value=i<0?"":item.slice(i+1);
        // Includes, worktree or object extensions and filters can run code or
        // cross workspace boundaries. Do not execute against such configuration.
        if(key.startsWith("include.")||key.startsWith("includeif.")||key.startsWith("filter.")||key==="core.worktree"||key==="extensions.worktreeconfig"||key==="extensions.partialclone"||key.endsWith(".promisor")||key==="core.alternaterefscommand"||key==="core.sparsecheckout"||key==="index.sparse")throw Error("Repository uses unsupported Git configuration (include, filter, or shared/promisor object store)");
        const old=config.get(originalKey)??[];old.push(value);config.set(originalKey,old);
      }
      const repo=new GitRepo(workspace,directory,config,hooks,st.dev+":"+st.ino,configHash,executable);
      const top=(await repo.run(["rev-parse","--show-toplevel"],signal)).trim();
      if(path.resolve(top)!==workspace.root)throw Error("Git repository is not rooted at the selected workspace");
      return repo;
    }catch(e){await rm(hooks,{recursive:true,force:true});throw e;}
  }
  async close(){await rm(this.hooks,{recursive:true,force:true});}
  async checkIdentity(){
    await this.workspace.verifyRoot();
    const dir=await lstat(this.directory);
    if(!dir.isDirectory()||dir.isSymbolicLink()||dir.dev+":"+dir.ino!==this.repoIdentity||await realpath(this.directory)!==this.directory)throw Error("Git repository changed during operation");
    const config=path.join(this.directory,"config");
    if(!await regular(config,512*1024)||sha(await readFile(config))!==this.configHash)throw Error("Git configuration changed during operation; inspect again");
    for(const p of ["config.worktree","commondir","objects/info/alternates","objects/info/http-alternates"])
      if(await statOptional(path.join(this.directory,p)))throw Error("Unsupported external/shared Git metadata");
    for(const p of ["HEAD","index","packed-refs","info/exclude","info/attributes"])await regular(path.join(this.directory,p));
    for(const p of ["objects","objects/info","refs","refs/heads","logs","logs/refs","logs/refs/heads","info"]){
      const st=await statOptional(path.join(this.directory,p));if(st&&(!st.isDirectory()||st.isSymbolicLink()))throw Error("Unsafe Git metadata directory");
    }
  }
  async run(args:string[],signal?:AbortSignal,limit=LIMITS.toolOutputBytes,allowed=[0]):Promise<string>{
    await this.checkIdentity();
    const allowedConfig=["core.hooksPath="+this.hooks,"core.fsmonitor=false","core.untrackedCache=false","core.preloadIndex=false","core.splitIndex=false","core.attributesFile="+gitNull,"core.excludesFile="+gitNull,"core.quotePath=false","core.protectNTFS=true","core.protectHFS=true","gc.auto=0","maintenance.auto=false","submodule.recurse=false","protocol.allow=never","fetch.recurseSubmodules=false","commit.gpgSign=false","log.showSignature=false","color.ui=false","diff.renames=false","status.renames=false"];
    const argv=["--no-pager","--literal-pathspecs","--git-dir="+this.directory,"--work-tree="+this.workspace.root,...allowedConfig.flatMap(c=>["-c",c]),...args];
    const result=await executeGit(this.executable,argv,this.workspace.root,signal,limit);
    if(!allowed.includes(result.status))throw Error("Git "+args[0]+" failed (exit "+result.status+"): "+safeTerminal(result.stderr).trim().slice(0,600));
    return result.stdout;
  }
  async status(signal?:AbortSignal):Promise<GitStatus>{return parseStatus(await this.run(["status","--porcelain=v2","-z","--branch","--untracked-files=all","--ignore-submodules=all"],signal,256*1024));}
  async cleanOperation(){
    for(const p of ["MERGE_HEAD","CHERRY_PICK_HEAD","REVERT_HEAD","rebase-merge","rebase-apply","sequencer","index.lock","HEAD.lock"])
      if(await statOptional(path.join(this.directory,p)))throw Error("Finish the existing Git operation before modifying this repository");
  }
  async indexFingerprint():Promise<string>{
    const p=path.join(this.directory,"index");if(!await regular(p))return "absent";
    return sha(await readFile(p));
  }
  async ref(name:string,signal?:AbortSignal):Promise<string>{
    const ref=await this.run(["rev-parse","--verify","--end-of-options",name+"^{commit}"],signal);
    if(!/^[a-f0-9]{40,64}\s*$/u.test(ref))throw Error("Invalid commit identifier");
    return ref.trim();
  }
}
function parseStatus(raw:string):GitStatus{
  const s=emptyStatus();s.repository=true;
  const pieces=raw.split("\0");
  for(let i=0;i<pieces.length;i++){
    const p=pieces[i]!;if(!p)continue;
    if(p.startsWith("# branch.head ")){const head=p.slice(14);s.detached=head==="(detached)";s.branch=s.detached?null:safeTerminal(head);continue;}
    if(p.startsWith("# branch.oid ")){s.unborn=p.slice(13)==="(initial)";continue;}
    if(p.startsWith("# branch.ab ")){const m=/^# branch\.ab \+(\d+) -(\d+)$/u.exec(p);if(m){s.ahead=Number(m[1]);s.behind=Number(m[2]);}continue;}
    if(p.startsWith("# "))continue;
    let e:GitEntry|undefined;
    if(p.startsWith("? "))e={path:p.slice(2),index:"?",worktree:"?",kind:"untracked"};
    else if(p.startsWith("1 ")){const m=/^1 (..) \S+ \S+ \S+ \S+ \S+ \S+ ([\s\S]+)$/u.exec(p);if(m)e={path:m[2]!,index:m[1]![0]!,worktree:m[1]![1]!,kind:"ordinary"};}
    else if(p.startsWith("2 ")){const m=/^2 (..) \S+ \S+ \S+ \S+ \S+ \S+ \S+ ([\s\S]+)$/u.exec(p),old=pieces[++i];if(m&&old)e={path:m[2]!,originalPath:old,index:m[1]![0]!,worktree:m[1]![1]!,kind:"rename"};}
    else if(p.startsWith("u ")){const m=/^u (..) \S+ \S+ \S+ \S+ \S+ \S+ \S+ \S+ ([\s\S]+)$/u.exec(p);if(m)e={path:m[2]!,index:m[1]![0]!,worktree:m[1]![1]!,kind:"conflict"};}
    if(!e||!safePath(e.path)||(e.originalPath!==undefined&&!safePath(e.originalPath))||s.entries.length>=120){s.hidden++;continue;}
    s.entries.push(e);
  }
  return s;
}
/** UI-only metadata; this does not send repository contents to a model. */
export async function readGitStatus(workspace:Workspace,signal?:AbortSignal):Promise<GitStatus>{
  const repo=await GitRepo.open(workspace,signal);if(!repo)return emptyStatus();
  try{return await repo.status(signal);}finally{await repo.close();}
}
async function fileFingerprint(workspace:Workspace,p:string):Promise<string>{
  const c=await workspace.checked(p,"write");
  if(!c.exists)return "absent";
  const fh=await open(c.absolute,fsFlags.O_RDONLY|(fsFlags.O_NOFOLLOW??0));
  try{
    const st=await fh.stat();if(!st.isFile()||st.nlink!==1||st.size>LIMITS.fileBytes)throw Error("Git file exceeds the bounded verification limit");
    const bytes=Buffer.alloc(st.size+1);let used=0;
    while(used<bytes.length){const r=await fh.read(bytes,used,bytes.length-used,used);if(!r.bytesRead)break;used+=r.bytesRead;}
    const after=await fh.stat(),verify=await workspace.checked(p,"read"),named=await lstat(verify.absolute);
    if(used!==st.size||after.size!==st.size||after.ino!==st.ino||after.mtimeMs!==st.mtimeMs||named.dev!==st.dev||named.ino!==st.ino||named.mtimeMs!==st.mtimeMs)throw Error("File changed during Git inspection");
    return sha(bytes.subarray(0,used));
  }finally{await fh.close();}
}
function printable(s:string):string{return safeTerminal(s).replace(/\r/gu,"");}
function result(content:string):ToolResult{
  if(byteLength(content)>LIMITS.toolOutputBytes)return {status:"error",content:"Git output exceeded the display limit; request a smaller scope"};
  return {status:"ok",content};
}
function validateCall(call:ToolCall):Record<string,unknown>{
  const def=gitSchemas.find(d=>d.name===call.name);if(!def)throw Error("Unknown Git tool");
  if(byteLength(call.arguments)>LIMITS.promptBytes)throw Error("Git arguments too large");
  const a=asObject(JSON.parse(call.arguments)),props=asObject(def.parameters.properties);
  if(Object.keys(a).some(k=>!Object.hasOwn(props,k))||(def.parameters.required as string[]).some(k=>!Object.hasOwn(a,k)))throw Error("Invalid Git tool arguments");
  return a;
}
const statusText=(s:GitStatus)=>JSON.stringify(s);
function remoteSummary(c:Map<string,string[]>):unknown[]{
  const rows:unknown[]=[];
  for(const [key,urls] of c){
    const m=/^remote\.([a-z0-9_-]{1,128})\.(url|pushurl)$/iu.exec(key);if(!m)continue;
    for(const v of urls.slice(0,5)){
      let transport="local/other",host:string|undefined;
      try{const u=new URL(v);if(["http:","https:","ssh:","git:"].includes(u.protocol)){transport=u.protocol.slice(0,-1);host=u.hostname;}}catch{
        const ssh=/^[^@:\s]+@([a-z0-9.-]+):/iu.exec(v);if(ssh){transport="ssh";host=ssh[1];}
      }
      rows.push({name:m[1],direction:m[2]==="pushurl"?"push":"fetch",transport,...(host?{host}:{})});
      if(rows.length>=60)return rows;
    }
  }
  return rows;
}
export async function invokeGit(workspace:Workspace,call:ToolCall,approve:Approve,redact:(s:string)=>string,signal?:AbortSignal,onPhase:(phase:"awaiting_approval"|"running",detail:string)=>void=()=>{}):Promise<ToolResult>{
  let repo:GitRepo|null=null,mutationStarted=false;
  try{
    const a=validateCall(call);
    if(signal?.aborted)return {status:"cancelled",content:"Git cancelled before execution"};
    repo=await GitRepo.open(workspace,signal);
    if(!repo){if(call.name==="git_status")return result(statusText(emptyStatus()));throw Error("No standalone Git repository rooted at this workspace");}
    const permit=async(title:string,detail:string,risk:"read"|"write")=>{
      onPhase("awaiting_approval",title);
      const yes=await approve({title,detail,risk},signal);
      if(signal?.aborted)throw Error("Git cancelled before execution");
      if(!yes)return false;onPhase("running",title);return true;
    };
    const denied=():ToolResult=>({status:"denied",content:"Git action denied. Do not retry or bypass."});
    const read=async(title:string,detail:string)=>permit(title,detail+"\nA bounded local result will be visible to the configured model.", "read");
    const output=(s:string)=>result(redact(printable(s)));
    const writeNames=["git_stage","git_unstage","git_branch_create","git_branch_switch","git_commit"];
    if(writeNames.includes(call.name))await repo.cleanOperation();
    switch(call.name){
      case "git_status":if(!await read("Git status","Inspect branch and changed project paths."))return denied();return output(statusText(await repo.status(signal)));
      case "git_branches":if(!await read("Git branches","List local branches and their commit IDs."))return denied();return output(await repo.run(["for-each-ref","--count=100","--format=%(HEAD) %(objectname) %(refname:short)","refs/heads"],signal));
      case "git_remotes":if(!await read("Git remotes","Inspect sanitized remote names and hosts. No network operation."))return denied();return output(JSON.stringify(remoteSummary(repo.config)));
      case "git_history":{
        const n=intArg(a,"limit",20,60),p=a.path===undefined?undefined:pathArg(a);
        if(p)await workspace.checked(p,"write");
        if(!await read("Git history","Last "+n+" local commits"+(p?" touching "+p:"")+"."))return denied();
        const state=await repo.status(signal);if(state.unborn)return output("No commits yet.");
        return output(await repo.run(["log","--no-show-signature","--no-decorate","--format=%h %as %s","-n",String(n),"HEAD","--",...(p?[p]:[])],signal));
      }
      case "git_show":{
        const hash=stringArg(a,"commit",64),p=a.path===undefined?undefined:pathArg(a);
        if(hash!=="HEAD"&&!/^[a-f0-9A-F]{7,64}$/u.test(hash))throw Error("Use HEAD or a hexadecimal commit ID");
        if(p)await workspace.checked(p,"write");
        if(!await read("Git commit details",hash+(p?" · patch for "+p:" · metadata only")))return denied();
        const id=await repo.ref(hash,signal);
        const metadata=await repo.run(["show","--quiet","--no-show-signature","--format=commit %H%nDate: %aI%nAuthor: %an%n%n%B",id,"--"],signal);
        const diff=p?await repo.run(["show","--format=","--no-show-signature","--no-ext-diff","--no-textconv","--no-renames","--no-color",id,"--",p],signal):"";
        return output(metadata+diff);
      }
      case "git_blame":{
        const p=pathArg(a),start=intArg(a,"start",1,1_000_000),end=intArg(a,"end",start+39,1_000_000);
        if(end<start||end-start>=40)throw Error("Git blame is limited to 40 lines");
        await workspace.checked(p,"read");
        if(!await read("Git blame",p+" · committed lines "+start+"–"+end))return denied();
        return output(await repo.run(["blame","--no-textconv","--date=short","-L",start+","+end,"HEAD","--",p],signal));
      }
      case "git_diff":{
        if(typeof a.staged!=="boolean")throw Error("staged must be boolean");
        const p=a.path===undefined?undefined:pathArg(a);
        if(p)await workspace.checked(p,"write");
        if(!await read("Git diff",(a.staged?"Staged":"Unstaged")+" changes"+(p?" in "+p:" for safe visible paths")+"."))return denied();
        const s=await repo.status(signal),paths=p?[p]:s.entries.filter(e=>e.kind!=="untracked"&&(a.staged?e.index!==".":e.worktree!==".")).flatMap(e=>[e.path,...(e.originalPath?[e.originalPath]:[])]);
        if(!paths.length)return output("No "+(a.staged?"staged":"unstaged")+" tracked changes."+(s.hidden?" Unsafe or hidden status entries omitted.":""));
        const unique=[...new Set(paths)].slice(0,80);
        for(const item of unique)await workspace.checked(item,"write");
        const diff=await repo.run(["diff","--no-ext-diff","--no-textconv","--no-renames","--no-color","--ignore-submodules=all",...(a.staged?["--cached"]:[]),"--",...unique],signal);
        return output(diff+((s.hidden||paths.length>80)?"\n[Additional paths omitted by scope/size guards.]":""));
      }
      case "git_stage":case "git_unstage":{
        const p=pathArg(a),stage=call.name==="git_stage";
        const fingerprint=await fileFingerprint(workspace,p),index=await repo.indexFingerprint(),state=await repo.status(signal);
        const entry=state.entries.find(e=>e.path===p);
        if(!entry||entry.kind==="conflict"||entry.kind==="rename"||(stage?entry.worktree==="." :entry.index==="."||entry.kind==="untracked"))throw Error("Path is not an eligible changed file for this Git action");
        if(fingerprint==="absent"&&entry.kind==="untracked")throw Error("Path was removed before staging");
        if(!await permit(stage?"Stage file":"Unstage file",p+"\n"+entry.index+entry.worktree+" · "+(stage?"Update only this path's index entry. Git normalization may apply.":"Restore this path's index entry from HEAD; working copy unchanged.")+"\nNo commit or remote operation.","write"))return denied();
        if(await repo.indexFingerprint()!==index||await fileFingerprint(workspace,p)!==fingerprint||statusText(await repo.status(signal))!==statusText(state))throw Error("Git state changed while awaiting approval; inspect again");
        await repo.cleanOperation();
        mutationStarted=true;if(stage)await repo.run(["add","--",p],signal);
        else if(state.unborn)await repo.run(["rm","--cached","--",p],signal);
        else await repo.run(["restore","--staged","--source=HEAD","--",p],signal);
        const observed=await repo.status(signal);
        if(await fileFingerprint(workspace,p)!==fingerprint)throw Error("Working copy changed during Git operation; inspect current status");
        return output((stage?"Staged ":"Unstaged ")+p+"\n"+statusText(observed));
      }
      case "git_branch_create":{
        const name=stringArg(a,"name",160);if(!validBranch(name))throw Error("Invalid local branch name");
        const head=await repo.ref("HEAD",signal);
        if(!await permit("Create local branch",name+" at "+head+"\nNo switch or worktree change.","write"))return denied();
        if(await repo.ref("HEAD",signal)!==head)throw Error("HEAD changed while awaiting approval");
        await repo.cleanOperation();
        mutationStarted=true;await repo.run(["branch","--no-track",name,head],signal);
        const observed=await repo.ref("refs/heads/"+name,signal);if(observed!==head)throw Error("Branch changed during creation");
        return output("Created branch "+name+" at "+observed.slice(0,12));
      }
      case "git_branch_switch":{
        const name=stringArg(a,"name",160);if(!validBranch(name))throw Error("Invalid local branch name");
        const state=await repo.status(signal);if(state.entries.length||state.hidden||state.unborn)throw Error("Branch switching requires a completely clean worktree, including untracked and hidden changed paths");
        const head=await repo.ref("HEAD",signal),target=await repo.ref("refs/heads/"+name,signal);
        const raw=await repo.run(["diff","--name-status","-z","--no-renames","--no-ext-diff","--no-textconv",head,target,"--"],signal,128*1024);
        const parts=raw.split("\0").filter(Boolean);if(parts.length%2||parts.length>240)throw Error("Target branch changes too many paths");
        for(let i=0;i<parts.length;i+=2){const status=parts[i]!,item=parts[i+1]!;if(!/^[AMD]$/u.test(status)||!safePath(item))throw Error("Target branch changes an unsupported/unsafe path");}
        for(const tree of new Set([head,target])){
          const rawTree=await repo.run(["ls-tree","-r","-z",tree],signal,256*1024);
          for(const line of rawTree.split("\0").filter(Boolean))if(!/^100(?:644|755) blob /u.test(line))throw Error("Source or target tree contains symlinks/submodules/unsupported file modes");
        }
        const flags=await repo.run(["ls-files","-v","-z"],signal,256*1024);
        if(flags.split("\0").filter(Boolean).some(line=>!line.startsWith("H ")))throw Error("Branch switching cannot verify skipped or assume-unchanged index paths");
        const index=await repo.indexFingerprint();
        if(!await permit("Switch local branch",name+" at "+target+"\n"+(parts.length/2)+" changed paths. Clean worktree required; no forced overwrite, ignored-file overwrite or remote operation.","write"))return denied();
        if(await repo.ref("HEAD",signal)!==head||await repo.ref("refs/heads/"+name,signal)!==target||await repo.indexFingerprint()!==index||statusText(await repo.status(signal))!==statusText(state))throw Error("Git state changed while awaiting approval; inspect again");
        await repo.cleanOperation();
        mutationStarted=true;await repo.run(["switch","--no-guess","--no-overwrite-ignore",name],signal);
        const observed=await repo.status(signal);
        if(observed.branch!==name||await repo.ref("HEAD",signal)!==target)throw Error("Branch changed concurrently; inspect Git status");
        return output("Switched to "+name+"\n"+statusText(observed));
      }
      case "git_commit":{
        const message=stringArg(a,"message",1024),state=await repo.status(signal);
        if(state.hidden||state.entries.some(e=>e.kind==="conflict"))throw Error("Inspect hidden/unsafe or conflicting status before committing");
        const staged=state.entries.filter(e=>e.index!=="."&&e.kind!=="untracked");
        if(!staged.length)throw Error("No staged files to commit");
        const index=await repo.indexFingerprint(),head=state.unborn?"unborn":await repo.ref("HEAD",signal);
        const preview=await repo.run(["diff","--cached","--no-ext-diff","--no-textconv","--no-renames","--no-color","--ignore-submodules=all","--",...staged.map(e=>e.path)],signal,16*1024);
        if(!await permit("Create local commit",printable(message)+"\nStaged paths ("+staged.length+"):\n"+staged.map(e=>e.index+" "+e.path).join("\n")+"\n"+printable(preview)+"\nCommits only the current index. No auto-stage, hook execution or push.","write"))return denied();
        if(await repo.indexFingerprint()!==index||statusText(await repo.status(signal))!==statusText(state)||(!state.unborn&&await repo.ref("HEAD",signal)!==head))throw Error("Git state changed while awaiting approval; inspect again");
        await repo.cleanOperation();
        mutationStarted=true;await repo.run(["commit","--no-verify","--no-gpg-sign","-m",message],signal);
        const observed=await repo.ref("HEAD",signal);if(observed===head)throw Error("Commit was not created");
        return output("Created local commit "+observed.slice(0,12)+"\n"+statusText(await repo.status(signal)));
      }
      default:throw Error("Unsupported Git command");
    }
  }catch(e){
    return {status:signal?.aborted?"cancelled":"error",content:redact(printable(e instanceof Error?e.message:"Git operation failed")+(mutationStarted?" · A Git mutation was started; inspect actual status before retrying.":"")).slice(0,2000)};
  }finally{await repo?.close().catch(()=>{});}
}
