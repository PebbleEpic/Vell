/** Standalone, deterministic local benchmark; not part of the correctness
 * test suite. Optional first arg is the old engine directory to compare. */
import {mkdtemp,mkdir,writeFile,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import {performance} from "node:perf_hooks";
import assert from "node:assert/strict";
const dir=path.resolve(process.argv[2]??".");
const runners=[["current",fileURLToPath(new URL("../",import.meta.url))]];
if(process.argv[2])runners.unshift(["baseline",dir]);
const iterations=25;
const percentile=(xs,p)=>{const s=[...xs].sort((a,b)=>a-b);return Number(s[Math.ceil(s.length*p)-1].toFixed(2));};
const measured=[];
for(const [label,engine] of runners){
 const {Workspace}=await import(pathToFileURL(path.join(engine,"dist/tools/workspace.js")).href),
       {applyChanges}=await import(pathToFileURL(path.join(engine,"dist/tools/change-set.js")).href);
 for(const count of [2,8]){
  const trials=[];
  for(let i=0;i<iterations+3;i++){
   const root=await mkdtemp(path.join(tmpdir(),"vell-change-bench-"));
   try{
    const project=path.join(root,"project"),stateDir=path.join(root,"state");
    await mkdir(project);
    const files=Array.from({length:count},(_,j)=>({path:"file-"+j+".ts",hunks:[{old:"previousName",new:"replacementName"}]}));
    const source="export const previousName = 42;\n"+"// unchanged source row\n".repeat(80);
    for(const f of files)await writeFile(path.join(project,f.path),source);
    const workspace=await Workspace.create(project);
    const started=performance.now();
    const result=await applyChanges(workspace,{files},async()=>true,{stateDir});
    const elapsed=performance.now()-started;
    assert.equal(result.status,"applied");
    for(const f of files)assert.equal(await readFile(path.join(project,f.path),"utf8"),source.replace("previousName","replacementName"));
    if(i>=3)trials.push(elapsed);
   }finally{await rm(root,{recursive:true,force:true});}
  }
  measured.push({label,count,iterations,medianMs:percentile(trials,.5),p90Ms:percentile(trials,.9),minMs:percentile(trials,.01),maxMs:percentile(trials,1)});
 }
}
console.log(JSON.stringify({method:"Three warmups and 25 measured fresh temp project + journal batches per width; timed apply, assertions after timing; in-process affirmative approvals, no models",node:process.version,platform:process.platform,results:measured},null,2));
