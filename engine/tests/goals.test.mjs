import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,readFile,rm,symlink} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {spawn} from "node:child_process";
import {randomUUID} from "node:crypto";
import {fileURLToPath} from "node:url";
import {GoalStore,goalTotals} from "../dist/core/goal-store.js";
import {validateWorkflow,builtinWorkflow} from "../dist/core/workflow.js";
import {runGoal,requestGoalControl,retryGoalStage} from "../dist/core/goal-runtime.js";
import {Sessions} from "../dist/core/session.js";
import {Workspace} from "../dist/tools/workspace.js";
const endpoint="http://127.0.0.1:49192/v1";
const tool=(id,name,args)=>({id,name,arguments:JSON.stringify(args)});
const text=(s="Done in fixture.")=>({text:s,tools:[],finish:"stop",usage:{input:20,output:8}});
const call=(...tools)=>({text:"",tools,finish:"tools",usage:{input:15,output:4}});
const provider=complete=>({name:"fixture",model:"test",endpoint,listModels:async()=>[],complete});
const stage=(id,mode="code",dependsOn=[],verify=[])=>({id,title:id,task:"Handle "+id,mode,dependsOn,verify,budget:{maxSteps:8,maxCalls:8,maxReportedTokens:2000,maxWallMs:10000}});
const workflow=stages=>({version:1,title:"Fixture goal",objective:"Correct output with verified evidence",stages,budget:{maxStageRuns:12,maxReportedTokens:30000,maxWallMs:120000}});
async function fixture(t){
 const root=await mkdtemp(path.join(os.tmpdir(),"vell-goal-"));t.after(()=>rm(root,{recursive:true,force:true}));
 const project=path.join(root,"project");await mkdir(project);
 const workspace=await Workspace.create(project),base=path.join(root,"goals"),store=await GoalStore.open(project,base),sessionStore=await Sessions.open(project,path.join(root,"sessions"));
 return {root,workspace,base,store,sessionStore};
}
const run=(f,g,p,approve=async()=>true,signal)=>runGoal({store:f.store,workspace:f.workspace,goalId:g.id,provider:p,approve,sessionStore:f.sessionStore,signal});
test("strict workflow validation and honest fixed templates",()=>{
 const good=validateWorkflow(workflow([stage("build"),stage("review","read-only",["build"])]));
 assert.equal(good.stages[1].dependsOn[0],"build");
 for(const bad of [
  workflow([stage("a","code",["b"]),stage("b","code",["a"])]),
  workflow([stage("a"),stage("a")]),
  workflow([stage("a","code",["missing"])]),
  workflow([stage("a","bypass")]),
  workflow([stage("a","read-only",[],[[process.execPath,"-v"]])]),
  {...workflow([stage("a")]),apiKey:"forbidden"},
 ])assert.throws(()=>validateWorkflow(bad));
 assert.deepEqual(builtinWorkflow("Build a feature").stages.map(s=>s.mode),["read-only","plan","code","read-only"]);
});
test("goal runs a real dependency DAG via native Agent; write and actual approved verification, distinct sessions",async t=>{
 const f=await fixture(t);
 const verify=[[process.execPath,"-e","if(require('fs').readFileSync('created.txt','utf8')!=='expected')process.exit(7)"]];
 const g=await f.store.create(workflow([stage("review","read-only",["build"]),stage("inspect","read-only"),stage("build","code",["inspect"],verify)]));
 const observed=[],approvals=[];
 const p=provider(async(messages,schemas)=>{
  const prompt=messages.find(m=>m.role==="user")?.content??"";
  const id=prompt.match(/Stage: (\w+) \(/)?.[1];observed.push(id);
  if(id==="inspect"){assert.ok(!schemas.some(x=>x.name==="write_file"));return text("Inspect report");}
  if(id==="build"){
   assert.match(prompt,/Inspect report/);
   if(messages.at(-1)?.role!=="tool")return call(tool("write","write_file",{path:"created.txt",content:"expected"}));
   assert.match(messages.at(-1).content,/Wrote created.txt/);return text("Wrote expected fixture file.");
  }
  assert.equal(id,"review");assert.match(prompt,/passed/);assert.ok(!schemas.some(x=>x.name==="run_command"));return text("Reviewed actual dependency evidence.");
 });
 const r=await run(f,g,p,async req=>{approvals.push(req.title);return true;});
 assert.equal(r.ok,true);assert.equal(r.goal.status,"completed");assert.deepEqual(observed,["inspect","build","build","review"]);
 assert.equal(await f.workspace.read("created.txt"),"expected");
 const saved=await f.store.load(g.id);const records=saved.stages.flatMap(s=>s.attempts);
 assert.equal(new Set(records.map(a=>a.sessionId)).size,3);assert.equal(saved.stages.find(s=>s.id==="build").attempts[0].checks[0].status,"passed");
 assert.deepEqual(saved.stages.find(s=>s.id==="build").attempts[0].changedPaths,["created.txt"]);
 assert.ok(approvals.includes("Write file"));assert.ok(approvals.includes("Execute declared verification"));assert.equal(goalTotals(saved).verifiedChecks,1);
 assert.equal(await f.store.resolve(g.id.slice(0,8)),g.id);assert.equal((await f.sessionStore.list()).length,3);
 const raw=await readFile(path.join(f.store.directory,g.id+".json"),"utf8");assert.doesNotMatch(raw,/49192|apiKey|accessToken/);
});
test("successful model text without real executable checks is needs_review, not completed",async t=>{
 const f=await fixture(t),g=await f.store.create(workflow([stage("a","read-only")]));
 const r=await run(f,g,provider(async()=>text("I finished.")));
 assert.equal(r.ok,false);assert.equal(r.goal.status,"needs_review");assert.match(r.goal.reason,/unverified/);
 await assert.rejects(run(f,g,provider(async()=>{assert.fail("Terminal goal reran");})),/terminal/);
});
test("declined stage approval makes no provider calls, no attempt budget spent; can explicitly resume",async t=>{
 const f=await fixture(t),g=await f.store.create(workflow([stage("a","read-only")]));let n=0;
 const p=provider(async()=>{n++;return text();});
 const r=await run(f,g,p,async req=>!req.title.startsWith("Run stage"));
 assert.equal(r.goal.status,"paused");assert.equal(n,0);assert.equal(goalTotals(r.goal).attempts,0);
 const resumed=await run(f,g,p);assert.equal(resumed.goal.status,"needs_review");assert.equal(n,1);
});
test("failed executable check blocks dependencies; explicit retry preserves attempt history and reservations",async t=>{
 const f=await fixture(t),verify=[[process.execPath,"-e","if(require('fs').readFileSync('retry.txt','utf8')!=='ok')process.exit(3)"]];
 const g=await f.store.create(workflow([stage("build","code",[],verify),stage("review","read-only",["build"])]));let attempts=0,review=0;
 const p=provider(async(messages)=>{
   const prompt=messages.find(m=>m.role==="user")?.content??"";
   if(prompt.includes("Stage: review")){review++;return text("Reviewed.");}
   if(messages.at(-1)?.role!=="tool"){attempts++;return call(tool("write","write_file",{path:"retry.txt",content:attempts===1?"bad":"ok"}));}return text("Ran fixture.");
 });
 const failed=await run(f,g,p);assert.equal(failed.goal.status,"failed");assert.equal(review,0);assert.equal(failed.goal.stages[0].attempts[0].checks[0].exitCode,3);
 await assert.rejects(run(f,g,p),/explicitly retry/);assert.equal(attempts,1);
 await assert.rejects(retryGoalStage(f.store,g.id,"build",async()=>false),/declined/);
 await retryGoalStage(f.store,g.id,"build",async()=>true);
 const recovered=await run(f,g,p);assert.equal(recovered.goal.status,"completed");assert.equal(review,1);
 assert.equal(recovered.goal.stages[0].attempts.length,2);assert.equal(goalTotals(recovered.goal).attempts,3);
 assert.equal(await f.workspace.read("retry.txt"),"ok");
});
test("approved write followed by interruption remains in workspace; no automatic replay",async t=>{
 const f=await fixture(t),g=await f.store.create(workflow([stage("build")])),controller=new AbortController();let n=0;
 const p=provider(async(messages)=>{
  if(++n===1)return call(tool("real","write_file",{path:"interrupted.txt",content:"changed"}));
  controller.abort();return text();
 });
 const r=await run(f,g,p,async()=>true,controller.signal);
 assert.equal(r.goal.status,"interrupted");assert.equal(await f.workspace.read("interrupted.txt"),"changed");
 const durable=await f.store.load(g.id);assert.equal(durable.stages[0].attempts[0].status,"interrupted");
 await assert.rejects(run(f,g,p),/explicitly retry/);assert.equal(n,2);
});
test("cross-process style pause control request propagates cancellation and stores interrupted attempt",async t=>{
 const f=await fixture(t),g=await f.store.create(workflow([stage("a","read-only")]));
 let startedResolve;const started=new Promise(r=>startedResolve=r);
 const p=provider(async(_messages,_tools,_emit,signal)=>{
  startedResolve();return await new Promise((resolve,reject)=>{if(signal.aborted)reject(Error("aborted"));else signal.addEventListener("abort",()=>reject(Error("aborted")),{once:true});});
 });
 const running=run(f,g,p);await started;
 const requested=await requestGoalControl(f.store,g.id,"pause");assert.match(requested,/requested/);
 const r=await running;assert.equal(r.goal.status,"paused");assert.equal(r.goal.stages[0].status,"interrupted");assert.equal(await f.store.active(g.id),null);
});
test("exclusive lease rejects duplicate runners and optimistic state changes",async t=>{
 const f=await fixture(t),g=await f.store.create(workflow([stage("a","read-only")]));
 const settled=await Promise.allSettled([f.store.claim(g.id),f.store.claim(g.id)]);
 assert.equal(settled.filter(x=>x.status==="fulfilled").length,1);
 const lease=settled.find(x=>x.status==="fulfilled").value;
 const left=await f.store.load(g.id),right=await f.store.load(g.id);
 left.status="paused";await f.store.save(left,lease);right.status="cancelled";await assert.rejects(f.store.save(right,lease),/changed/);
 assert.equal((await f.store.load(g.id)).status,"paused");await f.store.release(lease);
});
test("explicit stale-process recovery preserves unknown attempt and never replays",async t=>{
 const f=await fixture(t),g=await f.store.create(workflow([stage("a","read-only")]));
 const modulePath=new URL("../dist/core/goal-store.js",import.meta.url).href;
 const script="import {GoalStore} from "+JSON.stringify(modulePath)+"; import {randomUUID} from 'node:crypto'; const s=await GoalStore.open("+JSON.stringify(f.workspace.root)+","+JSON.stringify(f.base)+"); const l=await s.claim("+JSON.stringify(g.id)+"); const g=await s.load(l.goalId);g.binding={provider:'fixture',model:'test',endpointIdentity:'a'.repeat(64)};g.status='running';g.stages[0].status='running';g.stages[0].attempts.push({id:randomUUID(),sessionId:randomUUID(),startedAt:new Date().toISOString(),status:'running',reservedTokens:20,reservedWallMs:1000,reportedInput:0,reportedOutput:0,summary:'',changedPaths:[],checks:[]});await s.save(g,l);";
 await new Promise((resolve,reject)=>{const child=spawn(process.execPath,["--input-type=module","-e",script],{stdio:"ignore"});child.once("error",reject);child.once("close",code=>code===0?resolve():reject(Error("fixture child "+code)));});
 await assert.rejects(f.store.claim(g.id),/lease/);
 const recovered=await f.store.recover(g.id);assert.equal(recovered.status,"interrupted");assert.equal(recovered.stages[0].status,"interrupted");
 assert.equal(goalTotals(recovered).reservedTokens,20);assert.equal(await f.store.active(g.id),null);
});
test("goal provider binding cannot silently change after a successful stage",async t=>{
 const f=await fixture(t),g=await f.store.create(workflow([stage("a","read-only"),stage("b","read-only",["a"])]));
 let n=0;const p=provider(async()=>{n++;return text();});
 const first=await run(f,g,p,async req=>req.title!=="Run stage: b");assert.equal(first.goal.status,"paused");assert.equal(n,1);
 const wrong={...p,model:"different"};
 await assert.rejects(run(f,g,wrong),/binding/);assert.equal(n,1);
 const final=await run(f,g,p);assert.equal(final.goal.status,"needs_review");assert.equal(n,2);
});
test("different goals sharing one workspace cannot run concurrently",async t=>{
 const f=await fixture(t),a=await f.store.create(workflow([stage("a")])),b=await f.store.create(workflow([stage("b")]));
 const first=await f.store.claim(a.id);
 await assert.rejects(f.store.claim(b.id),/lease/);assert.equal(await f.store.active(b.id),null);
 await f.store.release(first);const second=await f.store.claim(b.id);await f.store.release(second);
});
test("control during a rejecting approval still durably records pause instead of generic interruption",async t=>{
 const f=await fixture(t),g=await f.store.create(workflow([stage("a","read-only")]));let entered;const waiting=new Promise(r=>entered=r);
 const pending=run(f,g,provider(async()=>{assert.fail("Provider must not run without approval")}),async(_request,signal)=>{
  entered();return await new Promise((resolve,reject)=>{signal.addEventListener("abort",()=>reject(Error("approval aborted")),{once:true});});
 });
 await waiting;await requestGoalControl(f.store,g.id,"pause");const r=await pending;
 assert.equal(r.goal.status,"paused");assert.equal((await f.store.load(g.id)).status,"paused");assert.equal(goalTotals(r.goal).attempts,0);
});
test("reservation exhaustion stops before another stage request even with tiny reported usage",async t=>{
 const f=await fixture(t),spec=workflow([stage("a","read-only"),stage("b","read-only",["a"])]);
 spec.budget.maxReportedTokens=2000;const g=await f.store.create(spec);let calls=0;
 const r=await run(f,g,provider(async()=>{calls++;return text();}));
 assert.equal(r.goal.status,"blocked");assert.match(r.goal.reason,/budget exhausted/);assert.equal(calls,1);assert.equal(goalTotals(r.goal).reservedTokens,2000);
});
