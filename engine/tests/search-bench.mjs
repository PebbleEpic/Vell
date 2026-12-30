import {searchTS,search,nativeAvailable} from "../dist/tools/search.js";
import {performance} from "node:perf_hooks";
import assert from "node:assert/strict";
process.env.VELL_SEARCH_ENGINE="blood";
const sizes=[32,450],runs=7,rows=[];
if(!await nativeAvailable()){console.log(JSON.stringify({skipped:"Native helper unavailable"}));process.exit(0);}
for(const n of sizes){
 const files=Array.from({length:n},(_,i)=>({path:"src/f"+i+".ts",text:("const item = 1234567890;\n").repeat(650)+(i===n-1?"\nunique-marker":"")}));
 const query="unique-marker",ref=searchTS(files,query);
 for(let i=0;i<2;i++)await search(files,query,process.cwd());
 const js=[],blood=[];
 for(let i=0;i<runs;i++){
  const runJS=()=>{const at=performance.now();const r=searchTS(files,query);js.push(performance.now()-at);assert.deepEqual(r.hits,ref.hits);};
  const runNative=async()=>{const at=performance.now();const r=await search(files,query,process.cwd());blood.push(performance.now()-at);assert.equal(r.engine,"blood");assert.deepEqual(r.hits,ref.hits);};
  if(i%2){await runNative();runJS();}else{runJS();await runNative();}
 }
 const median=x=>[...x].sort((a,b)=>a-b)[Math.floor(x.length/2)];
 rows.push({files:n,bytes:files.reduce((a,b)=>a+Buffer.byteLength(b.text),0),runs,typescript_ms:js,blood_subprocess_ms:blood,median_typescript_ms:median(js),median_blood_ms:median(blood),matches:ref.hits.length});
}
console.log(JSON.stringify({scope:"Already-collected synthetic UTF-8 text; includes native verification, JSON serialization and child startup, excludes filesystem enumeration and model inference.",node:process.version,rows},null,2));
