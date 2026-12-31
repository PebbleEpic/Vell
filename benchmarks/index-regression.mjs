#!/usr/bin/env node
import assert from "node:assert/strict";
import {performance} from "node:perf_hooks";
import {mkdtemp,mkdir,writeFile,rm,realpath} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {pathToFileURL} from "node:url";
const argv=process.argv.slice(2);
const baseline=argv[0],current=argv[1],actual=argv[2],rounds=Number(argv[3]??7);
if(!baseline||!current||!actual||!Number.isSafeInteger(rounds)||rounds<3||rounds>25){
 console.error("Usage: node benchmarks/index-regression.mjs BASELINE_ENGINE_DIST CURRENT_ENGINE_DIST ACTUAL_PROJECT_SOURCE [rounds=7]");
 process.exit(2);
}
async function load(dir){
 const url=p=>pathToFileURL(path.resolve(dir,p)).href;
 const [{Workspace},{RepositoryIndex},{buildProjectBrief,verifyProjectBrief}]=await Promise.all([
  import(url("tools/workspace.js")),import(url("tools/repository-index.js")),import(url("intelligence/project-brief.js"))]);
 return {Workspace,RepositoryIndex,buildProjectBrief,verifyProjectBrief};
}
const builds={baseline:await load(baseline),current:await load(current)};
const tmp=await mkdtemp(path.join(os.tmpdir(),"vell-index-bench-"));
const fixture=path.join(tmp,"fixture");
try{
 for(let group=0;group<32;group++){
  const folder=path.join(fixture,"src","feature"+String(group).padStart(2,"0"));await mkdir(folder,{recursive:true});
  await Promise.all(Array.from({length:48},(_,i)=>{
   const n=group*48+i;
   const source=[
    "export interface Model"+n+" { id: string; active: boolean }",
    "export function calculate"+n+"(data: Model"+n+") { return data.active ? 1 : 0; }",
    "export const status"+n+" = (value: number) => value > 0;",
    "// lexical workload with representative module text",
    ...Array.from({length:18},(_,line)=>"// module "+n+" line "+line+" integrity check and validation documentation")
   ].join("\n");
   return writeFile(path.join(folder,"module"+n+".ts"),source);
  }));
 }
 await writeFile(path.join(fixture,"src","feature00","checkout.ts"),"export function verifyCheckoutToken() { return true; }\n");
 const corpora=[
  {name:"actual 0.1.0 engine source",root:await realpath(actual),query:"Workspace",warmQuery:"Session",briefQuery:"tools/workspace.ts Workspace verifyRoot",expect:"tools/workspace.ts"},
  {name:"generated deterministic 1537-file fixture",root:fixture,query:"verifyCheckoutToken",warmQuery:"calculate100",briefQuery:"src/feature00/checkout.ts verifyCheckoutToken",expect:"src/feature00/checkout.ts"},
 ];
 function stats(rows,field){
  const values=rows.map(r=>r[field]).sort((a,b)=>a-b);
  return {medianMs:+values[Math.floor(values.length/2)].toFixed(3),p95Ms:+values[Math.min(values.length-1,Math.ceil(values.length*.95)-1)].toFixed(3),rawMs:rows.map(r=>+r[field].toFixed(3))};
 }
 const summary=[];
 for(const corpus of corpora){
  const results={baseline:[],current:[]};
  for(let round=-1;round<rounds;round++){
   for(const variant of round%2===0?["baseline","current"]:["current","baseline"]){
    const {Workspace,RepositoryIndex,buildProjectBrief,verifyProjectBrief}=builds[variant];
    const workspace=await Workspace.create(corpus.root),idx=new RepositoryIndex(workspace);
    let start=performance.now(),cold=await idx.search({query:corpus.query,kind:"symbol",limit:30});
    const coldMs=performance.now()-start;
    assert.ok(cold.hits.some(h=>h.path===corpus.expect),variant+" missing expected target "+corpus.expect);
    start=performance.now();const warm=await idx.search({query:corpus.warmQuery,kind:"symbol",limit:30});
    const warmMs=performance.now()-start;assert.ok(warm.hits.length);
    start=performance.now();const file=await idx.search({query:path.basename(corpus.expect),kind:"file",limit:30});
    const fileMs=performance.now()-start;assert.equal(file.stats.read,0);assert.ok(file.hits.some(h=>h.path===corpus.expect));
    start=performance.now();const brief=await buildProjectBrief(workspace,corpus.briefQuery,{maxCandidates:60,maxFiles:8,maxBytes:1024*1024});
    const briefMs=performance.now()-start;
    assert.equal(brief.evidence[0]?.path,corpus.expect);
    await verifyProjectBrief(workspace,brief);
    start=performance.now();const warmBrief=await buildProjectBrief(workspace,corpus.briefQuery,{maxCandidates:60,maxFiles:8,maxBytes:1024*1024});
    const warmBriefMs=performance.now()-start;assert.equal(warmBrief.evidence[0]?.path,corpus.expect);
    await verifyProjectBrief(workspace,warmBrief);
    if(round>=0)results[variant].push({coldMs,warmMs,fileMs,briefMs,warmBriefMs,cold:cold.stats,warm:warm.stats,brief:{files:brief.inventory.files,candidates:brief.candidatesExamined,bytes:brief.bytesRead,verified:true},warmBrief:{files:warmBrief.inventory.files,candidates:warmBrief.candidatesExamined,bytes:warmBrief.bytesRead,verified:true}});
   }
  }
  const measured={corpus:corpus.name,rounds,variants:{}};
  for(const variant of ["baseline","current"]){
   const rows=results[variant];
   measured.variants[variant]={cold:stats(rows,"coldMs"),warm:stats(rows,"warmMs"),fileOnly:stats(rows,"fileMs"),brief:stats(rows,"briefMs"),warmBrief:stats(rows,"warmBriefMs"),
      coldStats:rows[0].cold,warmStats:rows[0].warm,briefStats:rows[0].brief,warmBriefStats:rows[0].warmBrief};
  }
  summary.push(measured);
 }
 console.log(JSON.stringify({node:process.version,platform:process.platform,arch:process.arch,cpus:os.cpus().length,
   methodology:"Alternating versions with a discarded warmup, fresh application index for cold, same index for warm, real filesystem reads, OS page cache not cleared. Timings exclude fixture creation and post-brief verification; every brief verified separately.",summary},null,2));
}finally{await rm(tmp,{recursive:true,force:true});}
