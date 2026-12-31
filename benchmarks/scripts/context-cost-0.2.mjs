// Run with paths to exact baseline and built candidate. No API calls.
import {pathToFileURL} from "node:url";
import path from "node:path";
import {performance} from "node:perf_hooks";
import assert from "node:assert/strict";
const [oldDir,newDir]=process.argv.slice(2);
if(!oldDir||!newDir)throw Error("usage: node context-cost-0.2.mjs BASELINE CANDIDATE");
const load=async dir=>{
 const module=rel=>import(pathToFileURL(path.join(path.resolve(dir),"engine/dist",rel)).href);
 const [{measureContext},{schemas}]=await Promise.all([module("core/token-context.js"),module("tools/registry.js")]);
 return {measureContext,schemas};
};
const modules=await Promise.all([load(oldDir),load(newDir)]);
const messages=Array.from({length:70},(_,i)=>({role:i%2?"assistant":"user",content:"A local code task: inspect the file and verify the change "+i}));
const results=[[],[]];let reference;
for(let round=0;round<22;round++){
 for(const index of (round%2?[1,0]:[0,1])){
  const {measureContext,schemas}=modules[index];let output;const start=performance.now();
  for(let i=0;i<500;i++)output=measureContext("custom","fixture",messages,schemas,undefined,"http://127.0.0.1:9999/v1");
  if(round>=2)results[index].push(performance.now()-start);
  if(!reference)reference=output;
  assert.deepEqual(output,reference,"context totals differ");
 }
}
const median=a=>{const s=[...a].sort((a,b)=>a-b);return (s[9]+s[10])/2;};
console.log(JSON.stringify({method:"20 interleaved rounds x 500 actual measureContext calls, 70 messages, exact schema set, no provider",scope:"local context planning only",oldMs:median(results[0]),newMs:median(results[1]),sameSnapshot:true,raw:results},null,2));
