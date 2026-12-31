import test from "node:test";
import assert from "node:assert/strict";
import {appendFile,chmod,copyFile,mkdir,mkdtemp,readFile,rm,writeFile} from "node:fs/promises";
import os from "node:os";import path from "node:path";
import {ExternalStore} from "../dist/external/store.js";
import {runTeamConfig} from "../dist/cli/team-command.js";
const fixture=new URL("./fixtures/team-worker.cjs",import.meta.url);
const options={skip:process.platform==="win32",timeout:25000};
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function setup(t,count=5,providers=["claude","opencode"],hang=false){
 const tmp=await mkdtemp(path.join(os.tmpdir(),"vell-team-")),root=path.join(tmp,"project"),dir=path.join(tmp,"state");
 const prev=process.env.VELL_EXTERNAL_STATE_DIR;process.env.VELL_EXTERNAL_STATE_DIR=dir;
 t.after(async()=>{if(prev===undefined)delete process.env.VELL_EXTERNAL_STATE_DIR;else process.env.VELL_EXTERNAL_STATE_DIR=prev;await rm(tmp,{recursive:true,force:true});});
 await mkdir(root);await writeFile(path.join(root,"fixture-mode.json"),JSON.stringify({count,hang}));await writeFile(path.join(root,"workers.ndjson"),"");
 const store=await ExternalStore.open(root),bin={};
 for(const name of providers){const target=path.join(tmp,name);await copyFile(fixture,target);await chmod(target,0o700);await store.setExecutable(name,target);bin[name]=target;}
 const rows=async()=>(await readFile(path.join(root,"workers.ndjson"),"utf8")).split("\n").filter(Boolean).map(JSON.parse);
 return {store,root,bin,rows};
}
function graph(names=["claude","claude","claude","opencode","opencode"]){
 return {version:1,concurrency:5,jobs:names.map((provider,i)=>({id:provider+"-"+i,provider,executor:provider,role:"reviewer",task:"Assignment "+i,timeoutMs:15000}))};
}
function ui(approve){const info=[];return {interactive:true,approve,info:m=>info.push(m),events:info,setAbort(){}};}
test("3 Claude plus 2 OpenCode: five independent simultaneous provider turns, serialized labelled permissions, measured results",options,async t=>{
 const f=await setup(t),reviews=[];let pending=0,peak=0;
 const screen=ui(async r=>{reviews.push(r);if(reviews.length===1)return true;
   peak=Math.max(peak,++pending);await wait(25);pending--;return r.title.startsWith("opencode-3");
 });
 const result=await runTeamConfig(graph(),screen,{root:f.root},true);
 assert.equal(result.exitCode,0,JSON.stringify(result));assert.equal(result.report.jobs.length,5);
 assert.equal(peak,1);assert.equal(reviews.length,3);assert.match(reviews[0].detail,/OS authority/);assert.match(reviews[0].detail,/API-key account/);
 assert.deepEqual(reviews.slice(1).map(r=>r.title.split(" · ")[0]).sort(),["opencode-3","opencode-4"]);
 assert.deepEqual(result.report.jobs.slice(-2).map(j=>j.summary),["Read permission approved","Read permission denied"]);
 const rows=await f.rows(),starts=rows.filter(r=>r.ev==="start");assert.equal(starts.length,5);
 assert.equal(new Set(starts.map(x=>x.pid)).size,5);assert.equal(new Set(starts.map(x=>x.id)).size,5);
 assert.equal(rows.filter(r=>r.ev==="new").length,2);assert.equal(rows.slice(0,rows.findIndex(r=>r.ev==="end")).filter(r=>r.ev==="start").length,5);
 assert.equal((await f.store.listRuns()).length,5);
 for(const s of starts){assert.equal(s.prompt.match(/Assignment [0-9]+/g)?.length,1);}
 assert.equal(screen.events.filter(x=>x.startsWith("[team] ")&&x.includes('"status":"completed"')).length,5);
});
test("batch denial, changed binding, absent provider, pre-cancel: no worker admitted or run journal",options,async t=>{
 const f=await setup(t,1,["claude"]);
 assert.equal((await runTeamConfig(graph(["claude"]),ui(async()=>false),{root:f.root},true)).exitCode,1);
 await assert.rejects(runTeamConfig(graph(["claude","opencode"]),ui(async()=>assert.fail("unexpected approval")),{root:f.root},true),/Configure opencode/);
 await assert.rejects(runTeamConfig(graph(["claude"]),ui(async()=>{await appendFile(f.bin.claude,"\n// changed\n");return true;}),{root:f.root},true),/changed after team review/);
 assert.equal((await runTeamConfig(graph(["claude"]),ui(async()=>assert.fail("unexpected approval")),{root:f.root},true,AbortSignal.abort())).exitCode,1);
 assert.deepEqual(await f.rows(),[]);assert.deepEqual(await f.store.listRuns(),[]);
});
test("cancelling foreground tears down active mixed batch and leaves no Vell journal with no-save",options,async t=>{
 const f=await setup(t,2,["claude","opencode"],true),controller=new AbortController(),screen=ui(async()=>true);
 screen.setAbort=()=>assert.fail("overwrote caller's abort controller");
 const running=runTeamConfig(graph(["claude","opencode"]),screen,{root:f.root},false,controller.signal);
 try{
   const until=Date.now()+6500;
   while((await f.rows()).filter(x=>x.ev==="start").length<2 && Date.now()<until)await wait(20);
   assert.equal((await f.rows()).filter(x=>x.ev==="start").length,2);
 }finally{controller.abort();}
 const result=await running;assert.equal(result.exitCode,1);assert.deepEqual(result.report.jobs.map(j=>j.status),["cancelled","cancelled"]);
 assert.deepEqual(await f.store.listRuns(),[]);
});

test("shared evidence is reviewed once, identical across workers and revalidated before any launch",options,async t=>{
 const f=await setup(t,2,["claude","opencode"]);let checks=0;
 const screen=ui(async r=>{if(r.title==="Run team graph")assert.match(r.detail,/shared local fixture evidence/);return true;});
 const shared={text:"shared local fixture evidence",verify:async()=>{checks++;}};
 const result=await runTeamConfig(graph(["claude","opencode"]),screen,{root:f.root},false,undefined,shared);
 assert.equal(result.exitCode,0);assert.equal(checks,1);
 const starts=(await f.rows()).filter(x=>x.ev==="start");assert.equal(starts.length,2);assert.ok(starts.every(x=>x.prompt.includes("shared local fixture evidence")));
 await assert.rejects(runTeamConfig(graph(["claude"]),ui(async()=>true),{root:f.root},false,undefined,{...shared,verify:async()=>{throw Error("changed after review");}}),/changed after review/);
 assert.equal((await f.rows()).filter(x=>x.ev==="start").length,2);
});

test("first launchable discovered path is reviewed for this batch only, no configuration or implicit trust",options,async t=>{
 const f=await setup(t,1,[]);const tmp=path.dirname(f.root),exe=path.join(tmp,"claude");
 await copyFile(fixture,exe);await chmod(exe,0o700);
 const previous=process.env.PATH;process.env.PATH=tmp+path.delimiter+previous;
 t.after(()=>{process.env.PATH=previous;});
 const approved=ui(async req=>{assert.match(req.detail,/detected from PATH/);assert.ok(req.detail.includes(exe));assert.match(req.detail,/does not register/);return true;});
 const denied=await runTeamConfig(graph(["claude"]),ui(async()=>false),{root:f.root},false);assert.equal(denied.exitCode,1);assert.deepEqual(await f.rows(),[]);
 assert.equal((await runTeamConfig(graph(["claude"]),approved,{root:f.root},false)).exitCode,0);
 assert.equal((await f.rows()).filter(x=>x.ev==="start").length,1);assert.equal(await f.store.getExecutable("claude"),undefined);assert.deepEqual(await f.store.listRuns(),[]);
 await assert.rejects(runTeamConfig(graph(["claude"]),ui(async()=>{await f.store.setExecutable("claude",exe);return true;}),{root:f.root},false),/configuration changed/);
 assert.equal((await f.rows()).filter(x=>x.ev==="start").length,1);
});
