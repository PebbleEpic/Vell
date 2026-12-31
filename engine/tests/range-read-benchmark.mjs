// Controlled repository context measurement. No provider requests.
import {mkdtemp,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {performance} from "node:perf_hooks";
import assert from "node:assert/strict";
import {Workspace} from "../dist/tools/workspace.js";
import {Registry} from "../dist/tools/registry.js";
const root=await mkdtemp(join(tmpdir(),"vell-range-bench-"));
const samples=[];
try{
 const project=await Workspace.create(root);const registry=new Registry(project,async()=>true,s=>s);registry.setMode("auto");
 const contents=Array.from({length:400},(_,i)=>"export const item"+(i+1)+" = \"value"+(i+1)+"\"; // fixture source\n").join("");
 await writeFile(join(root,"small.ts"),contents);
 const huge=Array.from({length:100000},(_,i)=>"export const item"+(i+1)+" = \"value"+(i+1)+"\"; // fixture source\n").join("");
 await writeFile(join(root,"large.ts"),huge);
 async function run(args){const start=performance.now();const r=await registry.invoke({name:"read_file",id:"bench",arguments:JSON.stringify(args)});return {result:r,ms:performance.now()-start};}
 for(let i=0;i<26;i++){
  for(const [kind,args] of [["whole",{path:"small.ts"}],["focus",{path:"small.ts",startLine:151,endLine:160}],["large-whole",{path:"large.ts"}],["large-focus",{path:"large.ts",startLine:80001,endLine:80010}]]){
   const a=await run(args);if(kind==="large-whole")assert.equal(a.result.status,"error");else assert.equal(a.result.status,"ok");
   if(kind.endsWith("focus")){const r=JSON.parse(a.result.content);assert.equal(r.lines.length,10);assert.equal(r.lines[0].line,args.startLine);}
   if(i)samples.push({kind,elapsedMs:a.ms,bytes:Buffer.byteLength(a.result.content),status:a.result.status});
  }
 }
 const summaries={};
 for(const kind of new Set(samples.map(x=>x.kind))){const rows=samples.filter(x=>x.kind===kind);summaries[kind]={trials:rows.length,medianMs:rows.map(x=>x.elapsedMs).sort((a,b)=>a-b)[12],bytes:rows[0].bytes,status:rows[0].status};}
 console.log(JSON.stringify({scope:"same-version local tool response, warm OS cache; no model calls",node:process.version,platform:process.platform,smallBytes:Buffer.byteLength(contents),largeBytes:Buffer.byteLength(huge),summaries,samples},null,2));
}finally{await rm(root,{recursive:true,force:true});}
