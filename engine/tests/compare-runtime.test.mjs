import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,readFile,rm,symlink,link,readdir,lstat} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {Workspace} from "../dist/tools/workspace.js";
import {compareImplementations,listCompareReports,readCompareReport} from "../dist/core/compare-runtime.js";

async function fixture(t){
 const root=await mkdtemp(path.join(os.tmpdir(),"vell-compare-test-"));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const project=path.join(root,"project"),baseDir=path.join(root,"state");await mkdir(project);await writeFile(path.join(project,"hello.txt"),"before\n");
 return {root,project,baseDir,workspace:await Workspace.create(project)};
}
function model(label,requests,forbidden=false){
 return {name:"fixture",model:"fixed",endpoint:"http://127.0.0.1:12345/v1",async listModels(){return[];},async complete(messages,tools){
   requests.push({label,tools:tools.map(t=>t.name),messages});
   if(!messages.some(m=>m.role==="tool")){
    const edit={id:label+"edit",name:"edit_file",arguments:JSON.stringify({path:"hello.txt",old:"before",new:"candidate-"+label})};
    return {text:"",finish:"tools",tools:forbidden?[edit,{id:"bad",name:"run_command",arguments:JSON.stringify({argv:["node","-e","throw Error('not allowed')"]})}]:[edit],usage:{input:4,output:2}};
   }
   return {text:"Candidate "+label+" edited independently. No tests executed.",tools:[],finish:"stop",usage:{input:4,output:2}};
 }};
}
test("two native candidates make independent actual edits, review serialized, original unchanged, persisted report",async t=>{
 const f=await fixture(t),{project,baseDir,workspace}=f;const requests=[];
 await writeFile(path.join(project,".env"),"credential never copied");
 await writeFile(path.join(project,"credentials.json"),"not copied");await writeFile(path.join(project,"binary.bin"),Buffer.from([0,1,2]));
 await writeFile(path.join(project,"linked-a.txt"),"hard linked fixture");await link(path.join(project,"linked-a.txt"),path.join(project,"linked-b.txt"));
 if(process.platform!=="win32")await symlink(path.join(project,"hello.txt"),path.join(project,"alias.txt"));
 let concurrent=0,peak=0;const approvals=[];
 const r=await compareImplementations({workspace,baseDir,objective:"Improve greeting",provider:model("A",requests),providerFactory:l=>model(l,requests),approve:async req=>{approvals.push(req);if(req.title.startsWith("Candidate ")){concurrent++;peak=Math.max(peak,concurrent);await new Promise(r=>setTimeout(r,20));concurrent--;}return true;}});
 assert(r);assert.equal(r.status,"needs_review");assert.equal(peak,1);assert.equal(approvals.length,3);
 assert.equal(r.originalUnchanged,true);assert.equal(await readFile(path.join(project,"hello.txt"),"utf8"),"before\n");
 assert.deepEqual(r.baseline.map(x=>x.path),["hello.txt"]);
 for(const c of r.candidates){assert.equal(c.status,"completed");assert(c.evidenceComplete);assert.equal(await readFile(path.join(c.directory,"hello.txt"),"utf8"),"candidate-"+c.id+"\n");assert.deepEqual(await readdir(c.directory),["hello.txt"]);assert.equal(c.changes.length,1);assert.equal(c.changes[0].path,"hello.txt");assert.notEqual(c.changes[0].before,c.changes[0].after);}
 assert.equal(r.candidates[0].changes[0].before,r.candidates[1].changes[0].before);assert.notEqual(r.candidates[0].changes[0].after,r.candidates[1].changes[0].after);
 assert.equal(requests.length,4);assert(requests.every(x=>!x.tools.some(n=>["run_command","mcp_call","git_diff","delegate","web_search"].includes(n))));
 assert.equal((await readCompareReport(workspace,r.id,baseDir)).id,r.id);assert.equal((await listCompareReports(workspace,baseDir))[0].status,"needs_review");
});
test("denied comparison does not create copies or call providers",async t=>{
 const {workspace,baseDir}=await fixture(t),requests=[];const r=await compareImplementations({workspace,baseDir,objective:"Edit",provider:model("A",requests),approve:async()=>false});
 assert.equal(r,null);assert.equal(requests.length,0);await assert.rejects(lstat(baseDir),{code:"ENOENT"});
});
test("prohibited tool in mixed batch rejects both write and command before any candidate edit",async t=>{
 const {workspace,baseDir,project}=await fixture(t),requests=[];let approvals=0;
 const r=await compareImplementations({workspace,baseDir,objective:"Edit",provider:model("A",requests,true),providerFactory:l=>model(l,requests,true),approve:async()=>{approvals++;return true;}});
 assert.equal(r.status,"incomplete");assert.equal(approvals,1);assert.equal(requests.length,2);assert(r.candidates.every(c=>c.status==="failed"&&c.changes.length===0));assert.equal(await readFile(path.join(project,"hello.txt"),"utf8"),"before\n");
 for(const c of r.candidates)assert.equal(await readFile(path.join(c.directory,"hello.txt"),"utf8"),"before\n");
});
test("snapshot rejects changed source during approval and likely credentials before any copy/provider request",async t=>{
 const {workspace,baseDir,project}=await fixture(t),requests=[];const source=path.join(project,"hello.txt");
 await assert.rejects(compareImplementations({workspace,baseDir,objective:"Edit",provider:model("A",requests),approve:async()=>{await writeFile(source,"changed\n");return true;}}),/changed during comparison snapshot/);
 assert.equal(requests.length,0);await assert.rejects(lstat(baseDir),{code:"ENOENT"});
 await writeFile(source,"OPENAI_API_KEY="+"A".repeat(40));
 await assert.rejects(compareImplementations({workspace,baseDir,objective:"Edit",provider:model("A",requests),approve:async()=>true}),/Potential secret/);
 await assert.rejects(lstat(baseDir),{code:"ENOENT"});assert.equal(requests.length,0);
});
test("comparison storage inside original project is refused before any copy",async t=>{
 const {workspace,project}=await fixture(t),requests=[];
 await assert.rejects(compareImplementations({workspace,baseDir:path.join(project,"compare"),objective:"Edit",provider:model("A",requests),approve:async()=>true}),/outside the original project/);
 assert.equal(requests.length,0);await assert.rejects(lstat(path.join(project,"compare")),{code:"ENOENT"});
});
test("optional verification requires separately reviewed commands and reports actual exit evidence",async t=>{
 const {workspace,baseDir,project}=await fixture(t),requests=[];
 await writeFile(path.join(project,"package.json"),JSON.stringify({private:true,scripts:{test:"node -e \"process.exit(0)\""}}));
 const approvals=[];const r=await compareImplementations({workspace,baseDir,objective:"Edit greeting and check",provider:model("A",requests),providerFactory:l=>model(l,requests),verify:true,approve:async req=>{approvals.push(req);return true;}});
 assert(r.verificationRequested);assert(r.candidates.every(c=>c.verification&&c.verification.checks.length===1));
 const checks=r.candidates.flatMap(c=>c.verification.checks);
 // npm must exist in the testing environment; actual execution rather than a synthetic pass.
 assert(checks.every(c=>c.status==="passed"&&c.exitCode===0),JSON.stringify(checks));
 assert.equal(approvals.filter(a=>a.risk==="execute").length,2);assert.equal(r.status,"needs_review");
});

test("denied candidate edit cannot become completed just because the model says it succeeded",async t=>{
 const {workspace,baseDir}=await fixture(t),requests=[];
 const result=await compareImplementations({workspace,baseDir,objective:"Edit",provider:model("A",requests),providerFactory:l=>model(l,requests),verify:true,approve:async req=>!req.title.startsWith("Candidate ")});
 assert.equal(result.status,"incomplete");
 for(const c of result.candidates){
   assert.equal(c.status,"failed");assert.equal(c.turn.toolOutcomes.denied,1);
   assert.equal(c.changes.length,0);assert.equal(c.verification,undefined);
 }
});
