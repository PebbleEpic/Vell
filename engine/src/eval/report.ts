import {randomBytes} from "node:crypto";
import {constants as fsFlags} from "node:fs";
import {lstat,open,link,unlink} from "node:fs/promises";
import path from "node:path";
import type {Workspace} from "../tools/workspace.js";
import {safeTerminal,byteLength,asObject} from "../core/limits.js";
import {FAMILIES,MAX_CASES,MAX_TRIALS,OUTCOMES} from "./manifest.js";
import {EVAL_PROTOCOL,type EvalReport,type Trial} from "./run.js";

const MAX_REPORT_BYTES=4*1024*1024;
const hash=/^[a-f0-9]{64}$/u,id=/^[a-z][a-z0-9-]{0,63}$/u;
const date=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;
function check(condition:unknown,description:string):asserts condition{if(!condition)throw Error("Invalid evaluation report: "+description);}
function obj(v:unknown){return asObject(v);}
function list(v:unknown,max:number){check(Array.isArray(v)&&v.length<=max,"array bounds");return v as unknown[];}
function string(v:unknown,max=4096){check(typeof v==="string"&&byteLength(v)<=max,"string bounds");return v;}
function integer(v:unknown,min=0,max=Number.MAX_SAFE_INTEGER){check(typeof v==="number"&&Number.isSafeInteger(v)&&v>=min&&v<=max,"integer bounds");return v;}
function number(v:unknown){check(typeof v==="number"&&Number.isFinite(v)&&v>=0&&v<Number.MAX_SAFE_INTEGER,"number bounds");return v;}
function boolean(v:unknown){check(typeof v==="boolean","boolean");return v;}
function sha(v:unknown){check(hash.test(string(v,64)),"digest");}
function identifier(v:unknown){const s=string(v,64);check(id.test(s),"case ID");return s;}
function snapshot(v:unknown){
 const o=obj(v);
 const names=[...list(o.files,96).map(f=>{const x=obj(f);integer(x.bytes,0,131072);sha(x.sha256);return string(x.path,1024);}),...list(o.directories,96).map(d=>string(d,1024))];
 check(names.length===new Set(names.map(n=>n.toLowerCase())).size,"duplicate file/directory path");
}
/** Imported reports are inert evidence, not authorization or signed results.
 * Validate complete matrices, metrics, and the consistency of per-trial grade
 * conclusions before computing a summary instead of trusting a score field. */
export function parseReport(source:string):EvalReport{
 check(byteLength(source)<=MAX_REPORT_BYTES,"size exceeds 4 MiB");
 const o=obj(JSON.parse(source));
 check(o.schema===1&&o.protocol===EVAL_PROTOCOL&&o.measurement==="deterministic-offline-runtime","schema or protocol");
 const m=obj(o.manifest);identifier(m.id);sha(m.sha256);
 const cases=list(m.cases,MAX_CASES).map(v=>{const c=obj(v);const cid=identifier(c.id);check(FAMILIES.includes(c.family as typeof FAMILIES[number]),"family");return {id:cid,family:c.family};});
 check(cases.length>0&&new Set(cases.map(c=>c.id)).size===cases.length,"duplicate or missing cases");
 const environment=obj(o.environment);
 for(const field of ["node","platform","arch","osRelease","cpuModel","engineVersion"])string(environment[field],1024);
 integer(environment.cpuCount,0,65536);sha(environment.engineFingerprint);
 const repeats=integer(o.repeats,1,MAX_TRIALS);
 check(date.test(string(o.startedAt,32))&&date.test(string(o.finishedAt,32))&&Date.parse(o.startedAt as string)<=Date.parse(o.finishedAt as string),"dates");
 const trials=list(o.trials,MAX_CASES*MAX_TRIALS);check(trials.length===cases.length*repeats,"complete trial matrix");
 const keys=new Set<string>();
 for(const value of trials){
  const t=obj(value),cid=identifier(t.caseId),repeat=integer(t.repeat,1,repeats),key=cid+":"+repeat;
  check(cases.some(c=>c.id===cid&&c.family===t.family)&&!keys.has(key),"case/repeat matrix");keys.add(key);
  number(t.wallMs);integer(t.cpuMicros);integer(t.rssBeforeBytes);integer(t.rssAfterBytes);integer(t.omittedMessages);
  const pass=boolean(t.pass),grades=list(t.grades,128);
  check(grades.length>0&&grades.every(g=>{const q=obj(g);string(q.check,160);string(q.detail,2000);return typeof q.pass==="boolean";}),"grade records");
  check(grades.every(g=>obj(g).pass===true)===pass,"grade result consistency");
  const gradeIds=grades.map(g=>obj(g).check);
  check(gradeIds.length===new Set(gradeIds).size,"duplicate grade names");
  snapshot(t.before);snapshot(t.after);
  for(const request of list(t.requests,16)){
   const r=obj(request);integer(r.step,1,16);integer(r.messages,0,4096);integer(r.wireBytes,0,1048576);sha(r.wireDigest);
   list(r.calls,8).forEach(c=>string(c,64));
   for(const p of list(r.probes,8)){const probe=obj(p);string(probe.role,64);if(probe.tool!==undefined)string(probe.tool,64);sha(probe.needleDigest);boolean(probe.absent);boolean(probe.matched);}
  }
  for(const tool of list(t.tools,48)){
   const row=obj(tool);string(row.name,64);check(OUTCOMES.includes(row.status as typeof OUTCOMES[number]),"tool status");
   number(row.ms);integer(row.bytes,0,2*1024*1024);sha(row.sha256);sha(row.argumentDigest);string(row.excerpt,2000);
  }
  for(const review of list(t.reviews,48)){const r=obj(review);check(["read","write","execute"].includes(r.risk as string),"approval risk");string(r.title,512);boolean(r.allowed);}
  for(const value of list(t.compactions,16)){const c=obj(value);integer(c.removed);integer(c.before);integer(c.after);check(c.source==="estimate"||c.source==="tokenizer","token source");number(c.ms);}
  if(t.result!==null){const r=obj(t.result);boolean(r.ok);integer(r.steps,0,16);if(r.reason!==undefined)string(r.reason,4096);if(r.final!==null)string(r.final,4096);}
 }
 return o as unknown as EvalReport;
}
type FileID={dev:bigint;ino:bigint;size:bigint;mtimeNs:bigint;ctimeNs:bigint;mode:bigint;nlink:bigint};
const equivalent=(a:FileID,b:FileID)=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs&&a.mode===b.mode&&a.nlink===b.nlink;
const sameDir=(a:FileID,b:FileID)=>a.dev===b.dev&&a.ino===b.ino;
function reportPath(p:string){
 if(!p.endsWith(".json"))throw Error("Evaluation report path must end in .json");
 return p;
}
export async function readReport(workspace:Workspace,relative:string):Promise<EvalReport>{
 const target=await workspace.checked(reportPath(relative),"read"),before=await lstat(target.absolute,{bigint:true});
 if(!before.isFile()||before.nlink!==1n||before.size>BigInt(MAX_REPORT_BYTES))throw Error("Report is not a bounded regular file");
 const fd=await open(target.absolute,fsFlags.O_RDONLY|(fsFlags.O_NOFOLLOW??0));
 try{
  const opened=await fd.stat({bigint:true});if(!equivalent(before,opened))throw Error("Report changed during open");
  const buf=Buffer.alloc(Number(before.size)+1);let used=0;
  while(used<buf.length){const r=await fd.read(buf,used,buf.length-used,used);if(!r.bytesRead)break;used+=r.bytesRead;}
  const now=await fd.stat({bigint:true}),checked=await workspace.checked(relative,"read"),named=await lstat(checked.absolute,{bigint:true});
  if(checked.absolute!==target.absolute||!equivalent(opened,now)||!equivalent(now,named)||BigInt(used)!==now.size)throw Error("Report changed while reading");
  return parseReport(new TextDecoder("utf-8",{fatal:true}).decode(buf.subarray(0,used)));
 }finally{await fd.close();}
}
export async function writeReport(workspace:Workspace,relative:string,report:EvalReport):Promise<void>{
 const body=JSON.stringify(report)+"\n";parseReport(body);
 const target=await workspace.checked(reportPath(relative),"write");
 if(target.exists)throw Error("Evaluation report already exists; choose a new path");
 const dir=path.dirname(target.absolute),before=await lstat(dir,{bigint:true});
 if(!before.isDirectory()||before.isSymbolicLink())throw Error("Invalid report parent directory");
 const tmp=path.join(dir,".vell-eval-"+randomBytes(12).toString("hex")+".tmp");
 let created=false;
 try{
  const file=await open(tmp,"wx",0o600);created=true;
  try{await file.writeFile(body,"utf8");await file.sync();}finally{await file.close();}
  const checked=await workspace.checked(relative,"write"),after=await lstat(dir,{bigint:true});
  if(checked.absolute!==target.absolute||checked.exists||!sameDir(before,after)||!after.isDirectory()||after.isSymbolicLink())throw Error("Report destination changed");
  // Hard-link publication is atomic, refuses an existing destination, and
  // never silently falls back to a non-atomic overwrite.
  await link(tmp,target.absolute);
 }finally{if(created)await unlink(tmp).catch(()=>{});}
}
function median(values:number[]):number{
 const a=[...values].sort((x,y)=>x-y);if(!a.length)return 0;const i=Math.floor(a.length/2);return a.length%2?a[i]!:(a[i-1]!+a[i]!)/2;
}
function percentile(values:number[],p:number):number{
 const a=[...values].sort((x,y)=>x-y);return a[Math.max(0,Math.ceil(a.length*p)-1)]??0;
}
export function summarize(trials:readonly Trial[]){
 return {passed:trials.filter(t=>t.pass).length,total:trials.length,
 wallMedianMs:median(trials.map(t=>t.wallMs)),wallP95Ms:percentile(trials.map(t=>t.wallMs),.95),wallTotalMs:trials.reduce((n,t)=>n+t.wallMs,0),
 cpuMedianMicros:median(trials.map(t=>t.cpuMicros)),maxObservedRssBytes:Math.max(0,...trials.flatMap(t=>[t.rssBeforeBytes,t.rssAfterBytes])),
 providerRequests:trials.reduce((n,t)=>n+t.requests.length,0),toolCalls:trials.reduce((n,t)=>n+t.tools.length,0),
 toolErrors:trials.reduce((n,t)=>n+t.tools.filter(k=>k.status==="error").length,0),
 wireBytes:trials.reduce((n,t)=>n+t.requests.reduce((v,r)=>v+r.wireBytes,0),0),
 resultBytes:trials.reduce((n,t)=>n+t.tools.reduce((v,r)=>v+r.bytes,0),0)};
}
function ms(n:number){return n.toFixed(2)+" ms";}
function formatMetrics(s:ReturnType<typeof summarize>){
 return [s.passed+"/"+s.total+" trial checks passed","Turn wall: median "+ms(s.wallMedianMs)+" · p95 "+ms(s.wallP95Ms)+" · total "+ms(s.wallTotalMs),
  "Parent CPU median "+ms(s.cpuMedianMicros/1000)+" · sampled max RSS "+(s.maxObservedRssBytes/(1024*1024)).toFixed(1)+" MiB",
  s.providerRequests+" scripted requests · "+s.toolCalls+" observed tools · "+s.toolErrors+" tool errors (some deliberately expected)",
  s.wireBytes+" measured serialized request bytes · "+s.resultBytes+" tool result bytes"];
}
export function formatReport(r:EvalReport):string{
 const s=summarize(r.trials);
 return safeTerminal(["Vell evaluation · "+r.manifest.id,
 "Deterministic offline runtime replay — not model intelligence, external harness ranking, real API latency or cost.",
 "Manifest "+r.manifest.sha256.slice(0,12)+" · engine "+r.environment.engineVersion+" / "+r.environment.engineFingerprint.slice(0,12),
 ...formatMetrics(s),
 ...r.manifest.cases.map(c=>{const ts=r.trials.filter(t=>t.caseId===c.id),x=summarize(ts);return (x.passed===x.total?"PASS":"FAIL")+" · "+c.id+" · "+x.passed+"/"+x.total+" · "+ms(x.wallMedianMs)+
   ts.flatMap(t=>t.grades.filter(g=>!g.pass).map(g=>"\n   Trial "+t.repeat+" · "+g.check+": "+g.detail)).join("");}),
 "RSS is sampled in the parent Node process; child process memory and CPU are not measured. No provider token usage is claimed."].join("\n"));
}
export type Comparison={comparableTiming:boolean;fasterCases:number;slowerCases:number;regressedCases:string[];improvedCases:string[];rows:string[]};
export function compareReports(baseline:EvalReport,candidate:EvalReport):Comparison{
 if(baseline.manifest.sha256!==candidate.manifest.sha256||baseline.manifest.id!==candidate.manifest.id||JSON.stringify(baseline.manifest.cases)!==JSON.stringify(candidate.manifest.cases)||baseline.protocol!==candidate.protocol||baseline.repeats!==candidate.repeats)
  throw Error("Reports must use the identical manifest, protocol, cases and repetition count");
 const comparableTiming=(["node","platform","arch","osRelease","cpuModel","cpuCount"] as const).every(k=>baseline.environment[k]===candidate.environment[k]);
 const regressedCases:string[]=[],improvedCases:string[]=[],rows:string[]=[];let fasterCases=0,slowerCases=0;
 for(const c of baseline.manifest.cases){
  const b=summarize(baseline.trials.filter(t=>t.caseId===c.id)),n=summarize(candidate.trials.filter(t=>t.caseId===c.id));
  if(n.passed<b.passed)regressedCases.push(c.id);
  else if(n.passed>b.passed)improvedCases.push(c.id);
  const timing=comparableTiming&&b.passed===b.total&&n.passed===n.total;
  const change=b.wallMedianMs===0?null:(n.wallMedianMs-b.wallMedianMs)/b.wallMedianMs*100;
  // A descriptive threshold only, not a hypothesis test or significance claim.
  if(timing&&change!==null&&baseline.repeats>=3){if(change<=-10)fasterCases++;else if(change>=10)slowerCases++;}
  rows.push(c.id+" · "+b.passed+"/"+b.total+" → "+n.passed+"/"+n.total+
   (timing?" · median "+ms(b.wallMedianMs)+" → "+ms(n.wallMedianMs)+(change===null?"":" ("+(change>0?"+":"")+change.toFixed(1)+"%)"):" · timing comparison withheld")+
   " · requests "+b.providerRequests+" → "+n.providerRequests+" · tools "+b.toolCalls+" → "+n.toolCalls);
 }
 return {comparableTiming,fasterCases,slowerCases,regressedCases,improvedCases,rows};
}
export function formatComparison(a:EvalReport,b:EvalReport,c:Comparison):string{
 return safeTerminal(["Vell evaluation comparison · "+a.manifest.id,"Baseline "+a.environment.engineVersion+" / "+a.environment.engineFingerprint.slice(0,12)+" → candidate "+b.environment.engineVersion+" / "+b.environment.engineFingerprint.slice(0,12),
  "Passed trials "+summarize(a.trials).passed+"/"+a.trials.length+" → "+summarize(b.trials).passed+"/"+b.trials.length,
  "Regressed cases: "+(c.regressedCases.join(", ")||"none"),"Improved cases: "+(c.improvedCases.join(", ")||"none"),
  c.comparableTiming?(a.repeats>=3?c.fasterCases+" / "+c.slowerCases+" cases with ≥10% lower / higher median wall time (descriptive, not significant).":"Fewer than three repeats; no directional timing counts."):"Different runtime/CPU/OS metadata — timing comparisons withheld.",
  ...c.rows,"Imported reports are not signed or independently authenticated; offline replay does not establish performance against other agents or LLMs."].join("\n"));
}
