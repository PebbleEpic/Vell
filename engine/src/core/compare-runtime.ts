import {constants as flags} from "node:fs";
import {mkdir,lstat,realpath,open,opendir} from "node:fs/promises";
import {createHash,randomUUID} from "node:crypto";
import path from "node:path";
import os from "node:os";
import {Agent,type TurnResult} from "./agent.js";
import {turnBudget} from "./budgets.js";
import {byteLength,safeTerminal,LIMITS} from "./limits.js";
import {freshSession,endpointIdentity} from "./session.js";
import type {Approve,Provider,Emit,ToolCall,ToolSchema} from "./types.js";
import {Workspace,validRelative} from "../tools/workspace.js";
import {Registry,type ToolResult} from "../tools/registry.js";
import {verifyProject,type VerificationReport} from "./verification.js";

const MAX_FILES=80,MAX_BYTES=1024*1024,MAX_FILE=64*1024,MAX_WALK=1000,MAX_REPORT=512*1024;
const allowedTools=new Set(["list_files","read_file","search_text","search_repository","get_plan","update_plan","write_file","edit_file","apply_patch","make_directory"]);
const sha=(s:string)=>createHash("sha256").update(s).digest("hex");
const idPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
const safeName=(p:string)=>validRelative(p)&&!p.split("/").some(s=>/^(?:auth(?:entication)?[-_.]?(?:token|credentials?)|credentials?|secrets?|passwords?|tokens?|keystore|config\.local|\.env)(?:[._-]|$)/iu.test(s))&&!/\.(?:pfx|pem|key|p12|kdbx|crt|cer|db|sqlite|log)$/iu.test(p);
const sourceFile=(p:string)=>/\.(?:[cm]?[jt]sx?|jsonc?|mdx?|txt|rst|toml|ya?ml|css|scss|sass|html?|svg|xml|py|pyi|rs|go|c|cpp|cxx|h|hpp|cs|java|kt|kts|sh|fish|ps1|sql|svelte|vue|swift|lua|rb|php|tsx|gradle|lock)$/iu.test(p)||/(?:^|\/)(?:Makefile|Dockerfile|LICENSE|COPYING|README|CHANGELOG|Gemfile|go\.mod|go\.sum|Cargo\.lock|CMakeLists\.txt)$/iu.test(p);
function looksSecret(s:string){
 return /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----|\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{24,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{35})\b|(?:^|\n)\s*(?:[A-Z_]*(?:API_KEY|ACCESS_TOKEN|PASSWORD|PRIVATE_KEY|CLIENT_SECRET|AUTH_TOKEN))\s*[:=]\s*["']?[A-Za-z0-9_+./=-]{12,}/u.test(s);
}
function inside(root:string,p:string){const rel=path.relative(root,p);return rel===""||(!path.isAbsolute(rel)&&rel!==".."&&!rel.startsWith(".."+path.sep));}
function fit(s:string,n:number){const b=Buffer.from(s);if(b.length<=n)return s;let i=Math.max(0,n-40);while(i>0&&(b[i]!&0xc0)===0x80)i--;return b.subarray(0,i).toString("utf8")+"\n[Preview truncated]";}
const noRedact=(s:string)=>s;
type Meta={path:string;size:number;identity:string};
export type ManifestFile={path:string;bytes:number;sha256:string};
type Snapshot=Map<string,{text:string;meta:ManifestFile}>;
export type CompareChange={path:string;kind:"added"|"modified"|"removed";before:string|null;after:string|null;preview?:string};
export type CompareCandidate={id:"A"|"B";status:"completed"|"failed"|"cancelled";directory:string;turn?:TurnResult;summary:string;changes:CompareChange[];evidenceComplete:boolean;verification?:VerificationReport;reason?:string};
export type CompareReport={version:1;verificationRequested:boolean;id:string;objective:string;workspace:string;provider:string;model:string;createdAt:string;finishedAt:string;directory:string;baseline:ManifestFile[];candidates:CompareCandidate[];originalUnchanged:boolean|null;status:"needs_review"|"incomplete"|"cancelled"};
export type CompareOptions={workspace:Workspace;objective:string;provider:Provider;providerFactory?:(candidate:"A"|"B")=>Provider;approve:Approve;emit?:Emit;onProgress?:(message:string)=>void;signal?:AbortSignal;redact?:(s:string)=>string;baseDir?:string;verify?:boolean};

function cancelled(signal?:AbortSignal){if(signal?.aborted)throw Error("Comparison cancelled");}
async function scan(workspace:Workspace,signal?:AbortSignal,onlySource=true):Promise<Meta[]>{
 const todo=["."],out:Meta[]= [];let entries=0,bytes=0;
 while(todo.length){
  cancelled(signal);const d=todo.shift()!;
  const checked=await workspace.checked(d,"directory"),dir=await opendir(checked.absolute),names:string[]=[];
  for await(const entry of dir){if(++entries>MAX_WALK)throw Error("Comparison tree exceeds bounded walk; choose a smaller project");names.push(entry.name);}
  names.sort();
  for(const name of names){
   const p=(d==="."?"":d+"/")+name;if(!safeName(p))continue;
   const st=await lstat(path.join(checked.absolute,name),{bigint:true});
   if(st.isSymbolicLink())continue;
   if(st.isDirectory()){await workspace.checked(p,"directory");todo.push(p);continue;}
   if(!st.isFile()||st.nlink!==1n||(onlySource&&!sourceFile(p)))continue;
   await workspace.checked(p,"read");
   if(st.size>BigInt(MAX_FILE)||out.length>=MAX_FILES||bytes+Number(st.size)>MAX_BYTES)throw Error("Comparison input exceeds 80 files, 1 MiB total, or 64 KiB/file. Choose a smaller project.");
   const identity=[st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs].join(":");bytes+=Number(st.size);out.push({path:p,size:Number(st.size),identity});
  }
 }
 return out.sort((a,b)=>a.path.localeCompare(b.path));
}
async function obtain(workspace:Workspace,meta:Meta[],signal?:AbortSignal,onlySource=true):Promise<Snapshot>{
 const result:Snapshot=new Map();
 for(const m of meta){
  cancelled(signal);const {absolute}=await workspace.checked(m.path,"read"),text=await workspace.read(m.path,MAX_FILE);
  const st=await lstat(absolute,{bigint:true});
  if([st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs].join(":")!==m.identity||byteLength(text)!==m.size)throw Error("File changed during comparison snapshot: "+m.path);
  if(looksSecret(text))throw Error("Potential secret or credential in selected text. Comparison refused; exclude the file or choose a smaller workspace.");
  result.set(m.path,{text,meta:{path:m.path,bytes:m.size,sha256:sha(text)}});
 }
 if(JSON.stringify(await scan(workspace,signal,onlySource))!==JSON.stringify(meta))throw Error("Workspace changed during snapshot; review again");
 return result;
}
async function privateRoot(workspace:Workspace,baseDir?:string,create=true):Promise<string>{
 const base=path.resolve(baseDir??path.join(os.homedir(),".vell","comparisons"));
 if(inside(workspace.root,base))throw Error("Comparison storage must be outside the original project");
 // Check the canonical nearest existing ancestor before creating anything.
 let ancestor=base;for(;;){try{await lstat(ancestor);break;}catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT")throw e;const parent=path.dirname(ancestor);if(parent===ancestor)throw e;ancestor=parent;}}
 const realAncestor=await realpath(ancestor),prospective=path.resolve(realAncestor,path.relative(ancestor,base));
 if(inside(workspace.root,prospective))throw Error("Comparison storage resolves into original project");
 const project=path.join(base,sha(workspace.root).slice(0,24));
 try{const existing=await lstat(base);if(!existing.isDirectory()||existing.isSymbolicLink())throw Error("Unsafe comparison storage directory");}catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT")throw e;}
 if(create){await mkdir(base,{recursive:true,mode:0o700});await mkdir(project,{mode:0o700}).catch(e=>{if(e.code!=="EEXIST")throw e;});}
 for(const d of [base,project]){
  const st=await lstat(d);if(!st.isDirectory()||st.isSymbolicLink()||await realpath(d)!==path.resolve(prospective,path.relative(base,d)))throw Error("Unsafe comparison storage directory");
  if(process.platform!=="win32"&&((st.mode&0o077)!==0||(typeof process.getuid==="function"&&st.uid!==process.getuid())))throw Error("Comparison storage must be private and owned by the current user");
 }
 return await realpath(project);
}
async function exclusiveJson(file:string,value:unknown){const content=JSON.stringify(value,null,2);if(byteLength(content)>MAX_REPORT)throw Error("Comparison report exceeds bounded evidence");const f=await open(file,"wx",0o600);try{await f.writeFile(content,"utf8");await f.sync();}finally{await f.close();}}
async function copyTo(dir:string,baseline:Snapshot){
 await mkdir(dir,{mode:0o700});const clone=await Workspace.create(dir),dirs=new Set<string>();
 for(const [p,f] of baseline){
  const parts=p.split("/");for(let i=1;i<parts.length;i++){const d=parts.slice(0,i).join("/");if(!dirs.has(d)){await clone.makeDirectory(d);dirs.add(d);}}
  await clone.atomicWrite(p,null,f.text);
 }
 return clone;
}
function changes(baseline:Snapshot,current:Snapshot,redact:(s:string)=>string):CompareChange[]{
 const result:CompareChange[]=[];let previewBytes=0;
 for(const p of [...new Set([...baseline.keys(),...current.keys()])].sort()){
  const a=baseline.get(p),b=current.get(p);if(a?.meta.sha256===b?.meta.sha256)continue;
  const before=a?.text??"",after=b?.text??"",left=before.split("\n"),right=after.split("\n");let x=0,tail=0;
  while(x<left.length&&x<right.length&&left[x]===right[x])x++;
  while(tail<left.length-x&&tail<right.length-x&&left[left.length-1-tail]===right[right.length-1-tail])tail++;
  const remaining=Math.max(0,16*1024-previewBytes);
  const preview=remaining>120?fit(safeTerminal(redact("Before/after changed region (not a minimal patch):\n"+left.slice(x,left.length-tail).map(s=>"- "+s).join("\n")+"\n"+right.slice(x,right.length-tail).map(s=>"+ "+s).join("\n"))),Math.min(remaining,2048)):undefined;
  if(preview)previewBytes+=byteLength(preview);
  result.push({path:p,kind:!a?"added":!b?"removed":"modified",before:a?.meta.sha256??null,after:b?.meta.sha256??null,...(preview!==undefined?{preview}:{})});
 }
 return result;
}
function scopedProvider(p:Provider):Provider{
 return {name:p.name,model:p.model,...(p.endpoint!==undefined?{endpoint:p.endpoint}:{}),listModels:signal=>p.listModels(signal),
  async complete(messages,schemas,emit,signal){
   const selected=schemas.filter(s=>allowedTools.has(s.name));
   const reply=await p.complete(messages,selected,emit,signal);
   if(reply.tools.some(t=>!allowedTools.has(t.name)))throw Error("Candidate requested a prohibited tool; no tools from that batch executed");
   for(const t of reply.tools){if(["write_file","edit_file","apply_patch","make_directory","read_file"].includes(t.name)){
     const a=JSON.parse(t.arguments) as {path?:unknown;content?:unknown;new?:unknown;hunks?:unknown};if(typeof a.path!=="string"||!safeName(a.path))throw Error("Unsafe candidate path");
     const proposed=JSON.stringify(a);if(looksSecret(proposed))throw Error("Potential credential in candidate tool arguments");
   }}
   return reply;
  }};
}
class CandidateRegistry extends Registry{
 override async invoke(call:ToolCall,signal?:AbortSignal,onPhase?:Parameters<Registry["invoke"]>[2],forced=false):Promise<ToolResult>{
  if(!allowedTools.has(call.name))return {status:"denied",content:"Tool not available inside comparison candidates"};
  return await super.invoke(call,signal,onPhase,forced);
 }
}
export async function compareImplementations(options:CompareOptions):Promise<CompareReport|null>{
 const {workspace,provider,approve,signal}=options,redact=options.redact??noRedact,progress=(s:string)=>options.onProgress?.(s);
 const objective=redact(options.objective).trim();if(!objective||byteLength(objective)>16*1024||looksSecret(objective))throw Error("Comparison objective is empty, too large or appears to contain credentials");
 cancelled(signal);const meta=await scan(workspace,signal);if(!meta.length)throw Error("No eligible bounded regular source files in this project");
 const budget=turnBudget(),candidateBudget={maxSteps:Math.min(12,budget.maxSteps),maxCalls:Math.min(24,budget.maxCalls),maxReportedTokens:Math.min(50_000,budget.maxReportedTokens),maxWallMs:Math.min(120_000,budget.maxWallMs)};
 const detail="Objective: "+objective+"\nModel: "+provider.name+"/"+provider.model+"\nTwo separate native coding candidates; each receives its own private authorized source copy. Maximum per candidate: "+candidateBudget.maxSteps+" requests, "+candidateBudget.maxCalls+" calls, "+candidateBudget.maxReportedTokens+" reported tokens. Provider calls may incur fees.\nApproved file copy scope ("+meta.length+" files):\n"+meta.map(m=>m.path+" ("+m.size+" bytes)").join("\n")+"\nHidden, binary/non-source, linked and sensitive-name files omitted. This is workspace isolation, not an OS sandbox. Model execution limited to reviewed local text operations; commands, external tools, web, Git and delegation disabled. "+(options.verify?"Optional manifest checks run only after separate command approval (full OS permissions).":"No executable checks requested.")+" No automatic merge or publish.";
 if(byteLength(detail)>32*1024)throw Error("Selected file list exceeds complete approval preview; choose a smaller project.");
 if(!await approve({title:"Run two competing implementations",detail,risk:"write"},signal))return null;
 cancelled(signal);const baseline=await obtain(workspace,meta,signal),root=await privateRoot(workspace,options.baseDir);
 const id=randomUUID(),directory=path.join(root,id);await mkdir(directory,{mode:0o700});
 const createdAt=new Date().toISOString(),manifest=[...baseline.values()].map(f=>f.meta);
 await exclusiveJson(path.join(directory,"pending.json"),{version:1,id,workspace:workspace.root,createdAt,objective,provider:provider.name,model:provider.model,baseline:manifest,status:"interrupted-or-running"});
 let tail=Promise.resolve();const gate=(label:string,candidateDirectory:string):Approve=>async(r,s)=>{
  const previous=tail;let release!:()=>void;tail=new Promise<void>(res=>{release=res;});await previous;
  try{if(s?.aborted||signal?.aborted)return false;return await approve({...r,title:"Candidate "+label+" · "+r.title,detail:"Private candidate workspace: "+candidateDirectory+"\n"+r.detail},s??signal);}finally{release();}
 };
 const candidates=async(label:"A"|"B"):Promise<CompareCandidate>=>{
  const candidateDirectory=path.join(directory,label),record:CompareCandidate={id:label,status:"failed",directory:candidateDirectory,summary:"",changes:[],evidenceComplete:false};
  let clone:Workspace|undefined;
  try{
   cancelled(signal);clone=await copyTo(candidateDirectory,baseline);const p=options.providerFactory?.(label)??provider;
   if(p.name!==provider.name||p.model!==provider.model||p.endpoint!==provider.endpoint)throw Error("Candidate provider differs from the approved provider");
   progress("Candidate "+label+" started");
   const session=freshSession(clone.root,p.name,p.model,"code",p.endpoint??"");
   const restricted=scopedProvider(p),permission=gate(label,candidateDirectory);
   const agent=new Agent(restricted,new CandidateRegistry(clone,permission,redact),session,undefined,event=>{
    if(event.type==="request")progress("Candidate "+label+" · model request "+event.step);
    options.emit?.(event.type==="tool"?{...event,id:"compare-"+label+"-"+event.id,detail:"Candidate "+label+" · "+event.detail}:event);
   },candidateBudget);
   record.turn=await agent.turn("Competing implementation "+label+". Work only in your private source copy. Your approach should be "+(label==="A"?"minimal and targeted":"independently designed and maintainable")+". Do not communicate with the other candidate. No network or command execution. Do not claim tests ran. Objective:\n"+objective,signal);
   const summary=redact([...session.messages].reverse().find(m=>m.role==="assistant")?.content??"");record.summary=looksSecret(summary)?"Model report withheld because it may contain a credential":fit(safeTerminal(summary),4096);
   const outcomes=record.turn.toolOutcomes;
   record.status=signal?.aborted||outcomes.cancelled?"cancelled":record.turn.ok&&!outcomes.denied&&!outcomes.error?"completed":"failed";
   if(record.status!=="completed"&&record.turn.ok)record.reason="Candidate had denied, failed or cancelled tool effects; cannot declare completion";
   if(record.turn.reason)record.reason=fit(safeTerminal(redact(record.turn.reason)),1024);
   if(record.status==="completed"&&options.verify&&!signal?.aborted){
    record.verification=await verifyProject(clone,permission,{save:false,redact,signal:signal??new AbortController().signal,timeoutMs:15_000});
    // Keep actual check status/exit evidence but cap stored console output.
    for(const check of record.verification.checks){check.stdout=fit(check.stdout,1024);check.stderr=fit(check.stderr,1024);}
   }
  }catch(e){record.status=signal?.aborted?"cancelled":"failed";record.reason=fit(safeTerminal(redact(e instanceof Error?e.message:"Candidate failed")),1024);}
  if(clone){try{const current=await obtain(clone,await scan(clone,undefined,false),undefined,false);record.changes=changes(baseline,current,redact);record.evidenceComplete=true;}catch(e){record.reason=(record.reason?record.reason+"; ":"")+"Candidate inventory incomplete: "+fit(safeTerminal(redact(String(e))),512);}}
  progress("Candidate "+label+" · "+record.status+" · "+record.changes.length+" observed file changes");
  return record;
 };
 const results=await Promise.all([candidates("A"),candidates("B")]);
 let originalUnchanged:boolean|null=null;try{const after=await obtain(workspace,await scan(workspace));originalUnchanged=JSON.stringify([...after.values()].map(v=>v.meta))===JSON.stringify(manifest);}catch{/* Could not verify original snapshot */}
 const report:CompareReport={version:1,verificationRequested:options.verify===true,id,objective,workspace:workspace.root,provider:provider.name,model:provider.model,createdAt,finishedAt:new Date().toISOString(),directory,baseline:manifest,candidates:results,originalUnchanged,status:signal?.aborted?"cancelled":results.every(r=>r.status==="completed"&&r.evidenceComplete&&(!options.verify||r.verification?.status==="passed"))&&originalUnchanged===true?"needs_review":"incomplete"};
 await exclusiveJson(path.join(directory,"report.json"),report);return report;
}
export async function readCompareReport(workspace:Workspace,id:string,baseDir?:string):Promise<CompareReport>{
 if(!idPattern.test(id))throw Error("Invalid comparison ID");
 const root=await privateRoot(workspace,baseDir,false),dir=path.join(root,id);
 if(!(await lstat(dir)).isDirectory()||await realpath(dir)!==dir)throw Error("Invalid comparison directory");
 const file=path.join(dir,"report.json"),before=await lstat(file,{bigint:true});if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1n||before.size>BigInt(MAX_REPORT))throw Error("Invalid report file");
 const identity=(st:typeof before)=>[st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs].join(":");
 const f=await open(file,flags.O_RDONLY|(flags.O_NOFOLLOW??0));
 try{
  const opened=await f.stat({bigint:true});if(identity(opened)!==identity(before)||!opened.isFile()||opened.nlink!==1n)throw Error("Report changed while opening");
  const b=Buffer.alloc(MAX_REPORT+1);let used=0;
  while(used<b.length){const r=await f.read(b,used,b.length-used,used);if(!r.bytesRead)break;used+=r.bytesRead;}
  const after=await f.stat({bigint:true});if(used>MAX_REPORT||BigInt(used)!==before.size||identity(after)!==identity(before))throw Error("Report changed while reading");
  const report=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(b.subarray(0,used))) as CompareReport;
  if(report.version!==1||report.id!==id||report.workspace!==workspace.root||report.directory!==dir||typeof report.objective!=="string"||!["needs_review","incomplete","cancelled"].includes(report.status)||!Array.isArray(report.baseline)||report.baseline.length>MAX_FILES||!Array.isArray(report.candidates)||report.candidates.length!==2||report.candidates.some((c,i)=>c.id!==(i===0?"A":"B")||c.directory!==path.join(dir,c.id)||!Array.isArray(c.changes)||c.changes.length>MAX_FILES*2||typeof c.summary!=="string"))throw Error("Invalid comparison report");
  return report;
 }finally{await f.close();}
}
export async function listCompareReports(workspace:Workspace,baseDir?:string):Promise<{id:string;status:string;objective?:string}[]>{
 let root:string;try{root=await privateRoot(workspace,baseDir,false);}catch(e){if((e as NodeJS.ErrnoException).code==="ENOENT")return [];throw e;}
 const result:{id:string;status:string;objective?:string}[]=[],dir=await opendir(root);let scanned=0;
 for await(const entry of dir){if(++scanned>200)break;if(!entry.isDirectory()||!idPattern.test(entry.name))continue;try{const r=await readCompareReport(workspace,entry.name,baseDir);result.push({id:r.id,status:r.status,objective:fit(safeTerminal(r.objective),256)});}catch{result.push({id:entry.name,status:"interrupted-or-unreadable"});}}
 return result;
}
