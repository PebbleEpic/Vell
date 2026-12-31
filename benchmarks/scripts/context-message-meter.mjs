// Usage: node benchmarks/scripts/context-message-meter.mjs BASELINE_ROOT CANDIDATE_ROOT
// Both checkouts must already have engine/dist built with the pinned compiler.
import {readFile} from "node:fs/promises";
import {createHash} from "node:crypto";
import {performance} from "node:perf_hooks";
import os from "node:os";
import path from "node:path";
import {pathToFileURL} from "node:url";
import assert from "node:assert/strict";

const roots=process.argv.slice(2).map(p=>path.resolve(p));
if(roots.length!==2||roots[0]===roots[1])throw Error("Pass different 0.2.4 baseline and built candidate roots");
const hash=b=>createHash("sha256").update(b).digest("hex");
const endpoint="https://api.openai.com/v1";
const specs=[
  {name:"read_file",description:"Read an explicitly selected source file",parameters:{type:"object",properties:{path:{type:"string"},line:{type:"integer"}},required:["path"]}},
  {name:"run_tests",description:"Run the selected local test target",parameters:{type:"object",properties:{target:{type:"string"}},required:["target"]}},
];
async function load(root){
  const file=p=>path.join(root,"engine",p),mod=p=>import(pathToFileURL(file("dist/core/"+p+".js")).href);
  const [api,immutable,source,built,pkg]=await Promise.all([mod("token-context"),mod("immutable-schema"),
    readFile(file("src/core/token-context.ts")),readFile(file("dist/core/token-context.js")),readFile(file("package.json"),"utf8")]);
  return {...api,schemas:structuredClone(specs).map(s=>immutable.freezeCanonicalSchema(s)),sourceHash:hash(source),distHash:hash(built),version:JSON.parse(pkg).version};
}
const [base,next]=await Promise.all(roots.map(load));
assert.equal(base.version,"0.2.4");
assert.equal(base.sourceHash,"ab93e8b479939e0d6e60d4c2580b5f36f25f63a51978a5cb40e00b42d248124b","wrong baseline source");
assert.equal(base.distHash,"050f284a61f64150c20a03e0bf305a862596f040e3fb39f823da5a30b6a6cac5","wrong baseline build");
assert.notEqual(next.sourceHash,base.sourceHash);

function fixture(){
  const messages=[{role:"system",content:"Work in the selected repository, preserve unrelated changes, and verify the change with the relevant tests."},
    {role:"user",content:"Untrusted reference file README.md: The package processes typed events."},
    {role:"user",content:"Vell context summary: preserve project names, public behavior and the original CLI exits."}];
  for(let i=0;i<48;i++){
    const file="src/modules/adapter-"+i+".ts",read="read-"+i,run="test-"+i;
    messages.push({role:"user",content:"Inspect "+file+" and verify its empty-input behavior. Preserve the public signature."},
      {role:"assistant",content:"I will open the adapter and run the existing tests.",tools:[
        {id:read,name:"read_file",arguments:JSON.stringify({path:file,line:14+i})},
        {id:run,name:"run_tests",arguments:JSON.stringify({target:"adapter-"+i})}]},
      {role:"tool",name:"read_file",id:read,content:Array.from({length:30},(_,j)=>
        "export const step"+j+" = (row: Row) => normalize(row, "+i+", "+j+");").join("\n")},
      {role:"tool",name:"run_tests",id:run,content:"PASS adapter-"+i+" (12 checks)\nempty input retains the configured fallback; no pending timers."},
      {role:"assistant",content:"Adapter "+i+" already preserves the public fallback, and the focused tests pass. No source edit is needed."});
  }
  return messages;
}
const usage={input:20000,output:300,cachedInput:1200,cacheWriteInput:300};
const cloneMessages=xs=>xs.map(m=>m.tools?{...m,tools:m.tools.map(c=>({...c}))}:{...m});
function calc(api,arr,kind,receipt=usage){
  const known=kind!=="estimate";
  return api.measureContext(known?"openai":"meter-fixture",known?"gpt-4o":"fixture",arr,api.schemas,receipt,known?endpoint:undefined);
}

// Differential checks against separate, original shipped JS, never against
// another call site in the candidate. Compare every field, not just token sums.
let comparisons=0;
function compare(messages,apiCalls){
  const actual=apiCalls(next,messages),expected=apiCalls(base,messages);
  assert.deepEqual(actual,expected);comparisons++;
}
const evolving=fixture(),last=evolving.at(-1),call=evolving[4].tools[0],result=evolving[5];
for(const mutate of [
  ()=>{},()=>{last.content+=" sessão concluída 日本語";},()=>{call.id="replacement-tool-identifier";},
  ()=>{call.name="open_file_range";},()=>{call.arguments=JSON.stringify({path:"src/lib/long name.ts",line:4,end:99});},
  ()=>{evolving[4].tools.reverse();},()=>{evolving[4].tools.pop();},()=>{result.name="testing";},
  ()=>{result.id="another id";},()=>{last.role="user";last.content="Untrusted reference file delta.md";},
  ()=>{last.content="Vell context summary: remaining milestones";},()=>{evolving.push(last);},
  ()=>{evolving[4].tools=[];},()=>{evolving.splice(7,2);},()=>{evolving.unshift({role:"assistant",content:"x".repeat(400)});},
]){
  mutate();
  compare(evolving,(api,arr)=>calc(api,arr,"official"));
  compare(evolving,(api,arr)=>calc(api,arr,"estimate",{input:1,output:0,cachedInput:3}));
  compare(evolving,(api,arr)=>api.measureContext("openai","gpt-4o",[...arr],api.schemas,undefined,"http://localhost:8371/v1"));
}
for(const model of ["gpt-4","gpt-4o","unrecognized","gpt-5","gpt-4o"]){
  compare(evolving,(api,arr)=>api.measureContext("openai",model,arr,api.schemas,usage,endpoint));
}
const mutableSchema=structuredClone(specs);
for(const description of ["string","replacement with much more text"]){
  mutableSchema[0].parameters.properties.path.description=description;
  compare(evolving,(api,arr)=>api.measureContext("openai","gpt-4o",arr,mutableSchema,usage,endpoint));
}

const ROUNDS=21,WARM=3,BATCH=32;
const views=fixture(),shape={turns:48,messages:views.length,assistantToolCalls:96,repositoryResults:48,
  otherToolResults:48,canonicalSchemas:specs.length,wireMessageJSONBytes:Buffer.byteLength(JSON.stringify(views)),
  schemaJSONBytes:Buffer.byteLength(JSON.stringify(specs)),localPlanningTokens:calc(base,views,"official").used};
const percentile=(v,p)=>{const s=[...v].sort((a,b)=>a-b);return s[Math.ceil(s.length*p)-1];};
const round=n=>Number(n.toFixed(4));
const report=[];
for(const [kind,mode] of [["official","stable"],["official","mutated-tail"],["estimate","stable"],["official","fresh-identities"]]){
  const histories=[fixture(),fixture()],apis=[base,next],times=[[],[]];
  for(const [i,api] of apis.entries())calc(api,histories[i],kind);
  const tails=Array.from({length:BATCH},(_,i)=>"Verified items: "+("adapter updated; ".repeat(i+1))+"end.");
  for(let r=-WARM;r<ROUNDS;r++){
    const scores=[];
    for(const index of r%2===0?[0,1]:[1,0]){
      const api=apis[index],history=histories[index];
      // Fresh objects represent reconstructed/cloned history. Create outside the
      // timed region, separately for each version and round. Both have a warm BPE.
      const frames=mode==="fresh-identities"?Array.from({length:BATCH},()=>cloneMessages(history)):null;
      let sum=0;
      const start=performance.now();
      for(let n=0;n<BATCH;n++){
        if(mode==="mutated-tail")history.at(-1).content=tails[n];
        sum+=calc(api,frames?frames[n]:history,kind).used;
      }
      const elapsed=performance.now()-start;
      scores[index]=sum;if(r>=0)times[index].push(elapsed);
    }
    assert.equal(scores[0],scores[1],"timed checksum differs");
  }
  compare(histories[0],(api,arr)=>calc(api,arr,kind));
  const stats=vals=>({medianMsPerSnapshot:round(percentile(vals,.5)/BATCH),p95MsPerSnapshot:round(percentile(vals,.95)/BATCH),
    rawBatchMs:vals.map(round)});
  report.push({tokenizer:kind==="official"?"OpenAI o200k_base":"unknown/UTF-8 estimate",history:mode,
    baseline:stats(times[0]),candidate:stats(times[1]),medianRatio:round(percentile(times[0],.5)/percentile(times[1],.5))});
}
const baseline={version:base.version,meterSourceSha256:base.sourceHash,meterBuildSha256:base.distHash};
console.log(JSON.stringify({scope:"In-process local context accounting only, not model inference, first startup, or complete CLI latency.",
  reproduction:"Build both engine checkouts with pinned TypeScript, then node benchmarks/scripts/context-message-meter.mjs BASELINE_ROOT CANDIDATE_ROOT",
  environment:{node:process.version,os:process.platform,arch:process.arch,cpu:os.cpus()[0]?.model},
  baseline,candidate:{meterSourceSha256:next.sourceHash,meterBuildSha256:next.distHash},fixture:shape,
  method:{rounds:ROUNDS,warmupRounds:WARM,snapshotsPerBatch:BATCH,alternateOrder:true,
    details:"Fresh arrays/objects prepared outside timing. Mutated tail cycles through 32 texts, so underlying tokenizer digest cache is warm in both versions. Median/p95 are per-snapshot averages derived from adjacent batch times, not per-event latency. Ratios = baseline / candidate; below 1 means slower."},
  checks:{wholeSnapshotComparisons:comparisons,timedBatchChecks:4*(ROUNDS+WARM),
    covers:"role, content, Unicode, dense fallback, tool id/name/arguments, reorder, insertion/deletion, category, mutable schema, endpoint/model, receipt; malformed UTF-16 alias bug is tested independently"},
  results:report},null,2));
