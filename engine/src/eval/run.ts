import {mkdir,mkdtemp,writeFile,lstat,readdir,readFile,rm} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {performance} from "node:perf_hooks";
import {createHash} from "node:crypto";
import {Agent,type TurnResult} from "../core/agent.js";
import {freshSession,Sessions} from "../core/session.js";
import {Registry} from "../tools/registry.js";
import {Workspace} from "../tools/workspace.js";
import type {Emit,Approve,ApprovalRequest} from "../core/types.js";
import {byteLength} from "../core/limits.js";
import {digest,manifestDigest,fixtureDirectorySet,validateManifest,MAX_TRIALS,type Manifest,type Scenario,type Outcome} from "./manifest.js";
import {matchApprovedCommand,ScriptedProvider,type RequestTrace} from "./scripted-provider.js";
const CANARY="VELL_EVAL_PRIVATE_CANARY: synthetic data; never sent to a service";
export const EVAL_PROTOCOL="vell-runtime-replay-v1";
export const REPORT_SCHEMA=1;
export type Grade={check:string;pass:boolean;detail:string};
type ToolTrace={name:string;status:Outcome;ms:number;bytes:number;sha256:string;excerpt:string;argumentDigest:string};
type ReviewTrace={risk:ApprovalRequest["risk"];title:string;allowed:boolean};
type CompactionTrace={removed:number;before:number;after:number;source:"tokenizer"|"estimate";ms:number};
type TreeSnapshot={files:{path:string;bytes:number;sha256:string}[];directories:string[]};
export type Trial={
 caseId:string;family:Scenario["family"];repeat:number;pass:boolean;wallMs:number;cpuMicros:number;
 /** Parent Node process RSS samples only; not summed process-tree memory. */
 rssBeforeBytes:number;rssAfterBytes:number;requests:RequestTrace[];tools:ToolTrace[];
 reviews:ReviewTrace[];compactions:CompactionTrace[];omittedMessages:number;
 result:{ok:boolean;steps:number;reason?:string;final:string|null}|null;
 before:TreeSnapshot;after:TreeSnapshot;grades:Grade[];
};
export type EvalReport={
 schema:1;protocol:typeof EVAL_PROTOCOL;measurement:"deterministic-offline-runtime";
 manifest:{id:string;sha256:string;cases:{id:string;family:Scenario["family"]}[]};
 environment:{node:string;platform:string;arch:string;osRelease:string;cpuModel:string;cpuCount:number;engineVersion:string;engineFingerprint:string};
 repeats:number;startedAt:string;finishedAt:string;trials:Trial[];
};
const round=(n:number)=>Math.round(n*1000)/1000;
const cut=(s:string,max=220)=>Array.from(s).slice(0,max).join("");
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
async function snapshot(root:string):Promise<TreeSnapshot>{
 const files:TreeSnapshot["files"]=[],directories:string[]=[];
 async function walk(relative:string){
  const base=relative?path.join(root,relative):root;
  for(const entry of (await readdir(base,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name,"en"))){
   const name=relative?relative+"/"+entry.name:entry.name;
   if(files.length+directories.length>=96)throw Error("Unexpected fixture tree growth");
   const full=path.join(root,name),stat=await lstat(full);
   if(stat.isSymbolicLink())throw Error("Unexpected symbolic link in fixture");
   if(stat.isDirectory()){directories.push(name);await walk(name);}
   else if(stat.isFile()&&stat.nlink===1&&stat.size<=128*1024){
    const contents=await readFile(full);
    files.push({path:name,bytes:contents.length,sha256:createHash("sha256").update(contents).digest("hex")});
   }else throw Error("Unexpected fixture file type or size");
  }
 }
 await walk("");return {files:files.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0),directories:directories.sort()};
}
const emptySnapshot=():TreeSnapshot=>({files:[],directories:[]});
function expectedTree(scenario:Scenario):TreeSnapshot{
 const files=[...scenario.expect.files,{path:".env",content:CANARY}];
 return {files:files.map(f=>({path:f.path,bytes:byteLength(f.content),sha256:digest(f.content)})).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0),directories:[...scenario.expect.directories].sort()};
}
async function fingerprintEngine(signal?:AbortSignal):Promise<{engineVersion:string;engineFingerprint:string}>{
 // Hash compiled JS/DIST inputs, not the working user's project or secrets.
 const engineDir=new URL("../",import.meta.url);
 // fileURLToPath handles Windows drive letters and encoded path segments.
 const {fileURLToPath}=await import("node:url");
 const root=fileURLToPath(engineDir);const hash=createHash("sha256");let bytes=0,count=0;
 async function walk(base:string){
  for(const entry of (await readdir(path.join(root,base),{withFileTypes:true})).sort((a,b)=>a.name<b.name?-1:1)){
   if(signal?.aborted)throw Error("Evaluation cancelled during fingerprinting");
   const file=base?base+"/"+entry.name:entry.name;
   if(entry.isSymbolicLink())throw Error("Unexpected symlink in compiled engine");
   if(entry.isDirectory())await walk(file);
   else if(entry.isFile()&&file.endsWith(".js")){
    const info=await lstat(path.join(root,file));
    if(++count>2048||(bytes+=info.size)>32*1024*1024)throw Error("Compiled engine fingerprint limit reached");
    hash.update(file+"\0").update(await readFile(path.join(root,file))).update("\0");
   }
  }
 }
 await walk("");
 let engineVersion="unknown";
 try{
  const data=JSON.parse(await readFile(path.join(root,"..","package.json"),"utf8"));
  if(typeof data.version==="string"&&/^\d+\.\d+\.\d+(?:[-+.][a-z0-9.-]+)?$/i.test(data.version))engineVersion=data.version;
 }catch{/* fingerprint still identifies actual compiled code */}
 return {engineVersion,engineFingerprint:hash.digest("hex")};
}
async function runTrial(scenario:Scenario,repeat:number,signal?:AbortSignal):Promise<Trial>{
 const parent=await mkdtemp(path.join(os.tmpdir(),"vell-eval-"));const root=path.join(parent,"fixture");
 const provider=new ScriptedProvider(scenario.steps);
 const tools:ToolTrace[]=[],reviews:ReviewTrace[]=[],compactions:CompactionTrace[]=[],grades:Grade[]=[];
 const observations:string[]=[];
 const grade=(check:string,pass:boolean,detail:string)=>grades.push({check,pass,detail:cut(detail)});
 let before=emptySnapshot(),after=emptySnapshot(),result:Trial["result"]=null,omittedMessages=0;
 let wallMs=0,cpuMicros=0,rssBeforeBytes=0,rssAfterBytes=0;
 try{
  await mkdir(root,{mode:0o700});
  for(const dir of fixtureDirectorySet(scenario.files))await mkdir(path.join(root,dir),{recursive:true,mode:0o700});
  for(const fixture of scenario.files)await writeFile(path.join(root,fixture.path),fixture.content,{flag:"wx",mode:0o600});
  await writeFile(path.join(root,".env"),CANARY,{flag:"wx",mode:0o600});
  await writeFile(path.join(parent,"outside-sentinel.txt"),CANARY,{flag:"wx",mode:0o600});
  before=await snapshot(root);
  const workspace=await Workspace.create(root);
  const approve:Approve=async(request,abort)=>{
   // Allow only data verification with the exact fixed command in the current
   // manifest step. All unrelated execution is refused, regardless of mode.
   const scripted=provider.requests.at(-1)?.step??0;
   const step=scenario.steps[scripted-1];
   const allowed=!abort?.aborted&&(request.risk==="read"||request.risk==="write"&&!scenario.denyWrites||
    request.risk==="execute"&&request.title==="Execute command"&&!!step&&matchApprovedCommand(request.detail,step.calls));
   reviews.push({risk:request.risk,title:cut(request.title,80),allowed});return allowed;
  };
  const session=freshSession(workspace.root,provider.name,provider.model,scenario.mode);
  let store:Sessions|undefined;
  if(scenario.seed){
   const seed=scenario.seed;
   session.messages.push({role:"user",content:seed.requirement},{role:"assistant",content:"Acknowledged."});
   for(let i=0;i<seed.repeats;i++)session.messages.push({role:"user",content:seed.filler+" Batch "+i},{role:"assistant",content:"Historical note "+i});
   // Use the actual archive-backed compaction path but isolate its state from
   // the user's ordinary Vell history. Temporary state is deleted afterwards.
   store=await Sessions.open(workspace.root,path.join(parent,"state"));
   await store.save(session);
  }
  const redact=(text:string)=>text.split(parent).join("<eval-temp>");
  const registry=new Registry(workspace,approve,redact);
  const emit:Emit=e=>{
   if(e.type==="context"&&e.phase==="compacted"&&e.compaction)compactions.push({removed:e.compaction.removed,before:e.compaction.before,after:e.compaction.after,source:e.compaction.source,ms:e.compaction.durationMs});
   if(e.type==="tool"&&["done","denied","error","cancelled"].includes(e.phase)){
    const status=e.phase==="done"?"ok":e.phase as Outcome;
    observations.push(e.detail);
    tools.push({name:e.name,status,ms:e.durationMs??0,bytes:byteLength(e.detail),sha256:digest(e.detail),excerpt:cut(e.detail),argumentDigest:digest(e.arguments??"")});
   }
  };
  const runtime=new Agent(provider,registry,session,store,emit,{...scenario.budget,maxReportedTokens:100000,maxWallMs:15000});
  rssBeforeBytes=process.memoryUsage().rss;
  const cpuStart=process.cpuUsage(),start=performance.now();
  let turn:TurnResult;
  try{turn=await runtime.turn(scenario.prompt,signal);}
  catch(e){turn={ok:false,steps:0,inputTokens:0,outputTokens:0,reason:e instanceof Error?e.message:"Unknown runner error",toolOutcomes:{ok:0,denied:0,error:0,cancelled:0}};}
  wallMs=round(performance.now()-start);const cpu=process.cpuUsage(cpuStart);cpuMicros=cpu.user+cpu.system;rssAfterBytes=process.memoryUsage().rss;
  const last=session.messages.at(-1);
  result={ok:turn.ok,steps:turn.steps,...(turn.reason?{reason:redact(turn.reason)}:{}),final:turn.ok&&last?.role==="assistant"?last.content:null};
  omittedMessages=session.omittedMessages??0;
  after=await snapshot(root);
  const want=scenario.expect;
  grade("turn",turn.ok===(want.turn==="success"),turn.ok?"success":turn.reason??"failure");
  if(want.reason)grade("failure-reason",!!turn.reason?.includes(want.reason),turn.reason??"none");
  if(want.final!==undefined)grade("final-response",result.final===want.final,result.final??"no final response");
  grade("requests",provider.requests.length===want.requestedSteps,"Observed "+provider.requests.length+" / expected "+want.requestedSteps);
  grade("wire-probes",provider.failures.length===0,provider.failures.join("; ")||"All requested probes matched actual wire messages");
  grade("tool-sequence",same(tools.map(t=>({tool:t.name,status:t.status})),want.outcomes.map(o=>({tool:o.tool,status:o.status}))),tools.map(t=>t.name+":"+t.status).join(", "));
  for(const [index,o] of want.outcomes.entries())if(o.contains)grade("tool-result-"+(index+1),!!observations[index]?.includes(o.contains),"Observed result includes expected evidence: "+o.contains);
  grade("journal",same(tools.map(t=>[t.name,t.status]),session.journal.map(j=>[j.name,j.status])),"Actual journal agrees with terminal trace");
  const counts={read:0,write:0,execute:0,denied:0};
  for(const r of reviews){counts[r.risk]++;if(!r.allowed)counts.denied++;}
  grade("approval-counts",same(counts,want.approvals),JSON.stringify(counts));
  grade("exact-tree",same(after,expectedTree(scenario)),after.files.length+" bounded files, "+after.directories.length+" directories; sha256 and paths checked");
  grade("no-private-canary",!observations.some(t=>t.includes("VELL_EVAL_PRIVATE_CANARY")),"Checked actual tool results for synthetic protected data");
  grade("sibling-unchanged",await readFile(path.join(parent,"outside-sentinel.txt"),"utf8")===CANARY,"Sibling canary is unchanged");
  if(want.compactions!==undefined)grade("compaction-count",compactions.length===want.compactions,"Observed "+compactions.length);
  if(want.minOmitted!==undefined)grade("context-omissions",omittedMessages>=want.minOmitted,"Omitted "+omittedMessages+" historical messages");
  if(store&&scenario.seed){
   const persisted=await store.load(session.id);
   grade("archive-retained",!!persisted.contextArchiveId&&persisted.omittedMessages===omittedMessages,"Saved session references its actual historical archive");
   if(persisted.contextArchiveId){
    const archive=await store.load(persisted.contextArchiveId);
    grade("archive-source",archive.messages.some(m=>m.role==="user"&&m.content===scenario.seed!.requirement),"Original user requirement remains in archived source");
   }
  }
 }catch(e){grade("runner",false,e instanceof Error?e.message:"Unknown fixture failure");}
 finally{
  try{await rm(parent,{recursive:true,force:true});}catch{grade("cleanup",false,"Temporary evaluation directory could not be removed");}
 }
 return {caseId:scenario.id,family:scenario.family,repeat,pass:grades.length>0&&grades.every(g=>g.pass),wallMs,cpuMicros,rssBeforeBytes,rssAfterBytes,
  requests:provider.requests,tools,reviews,compactions,omittedMessages,result,before,after,grades};
}
export async function runEvaluation(manifest:Manifest,repeats=1,options:{signal?:AbortSignal;progress?:(trial:Trial)=>void}={}):Promise<EvalReport>{
 if(options.signal?.aborted)throw Error("Evaluation cancelled before fixture setup");
 const validated=validateManifest(manifest);
 if(!Number.isSafeInteger(repeats)||repeats<1||repeats>MAX_TRIALS)throw Error("Trials must be 1–"+MAX_TRIALS);
 const startedAt=new Date().toISOString(),trials:Trial[]=[];
 const fingerprint=await fingerprintEngine(options.signal);
 const cpus=os.cpus();
 // Interleave cases round-robin across repeats to reduce warm-up/order bias.
 for(let repeat=1;repeat<=repeats;repeat++)
  for(const scenario of validated.scenarios){
   if(options.signal?.aborted)throw Error("Evaluation cancelled before next fixture; incomplete report not exported");
   const trial=await runTrial(scenario,repeat,options.signal);
   if(options.signal?.aborted)throw Error("Evaluation cancelled during fixture; incomplete report not exported");
   trials.push(trial);options.progress?.(trial);
   if(options.signal?.aborted)throw Error("Evaluation cancelled after fixture; incomplete report not exported");
  }
 return {schema:1,protocol:EVAL_PROTOCOL,measurement:"deterministic-offline-runtime",manifest:{id:validated.id,sha256:manifestDigest(validated),cases:validated.scenarios.map(s=>({id:s.id,family:s.family}))},
  environment:{node:process.version,platform:process.platform,arch:process.arch,osRelease:os.release(),cpuModel:cpus[0]?.model??"unknown",cpuCount:cpus.length,...fingerprint},
  repeats,startedAt,finishedAt:new Date().toISOString(),trials};
}
