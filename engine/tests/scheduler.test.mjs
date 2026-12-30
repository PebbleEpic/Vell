import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,writeFile,readFile,rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {runDelegationBatch,validateDelegationJobs,SCHEDULER_LIMITS} from "../dist/core/scheduler.js";
import {Workspace} from "../dist/tools/workspace.js";
import {Registry} from "../dist/tools/registry.js";

const job=(id,dependsOn=[],role="explorer",task=id)=>({id,role,task,dependsOn});
const stop=(text="Verified report",usage={input:5,output:2})=>({text,tools:[],finish:"stop",...(usage?{usage}:{})});
const call=(id,name,args)=>({text:"",tools:[{id,name,arguments:JSON.stringify(args)}],finish:"tools",usage:{input:3,output:1}});
const provider=(complete)=>({name:"fixture",model:"same-model",listModels:async()=>[],complete});
const neverInvoke=async()=>assert.fail("unexpected registry invocation");
function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}
function awaitAbort(signal){return new Promise((resolve,reject)=>{
  if(signal.aborted){reject(Error("cancelled fixture"));return;}
  signal.addEventListener("abort",()=>reject(Error("cancelled fixture")),{once:true});
});}

test("DAG validation normalizes optional dependencies and rejects invalid graph before dispatch",async()=>{
  assert.deepEqual(validateDelegationJobs([{id:"valid-01",role:"reviewer",task:"Review"}]),[job("valid-01",[],"reviewer","Review")]);
  const badValues=[
    [],null,{},Array.from({length:5},(_,i)=>job("j"+i)),
    [job("a"),job("a")],[job("bad\n")],[job("a",["a"])],[job("a",["missing"])],
    [job("a",["b","b"]),job("b")],
    [job("a",["b"]),job("b",["a"])],
    [job("a",["c"]),job("b",["a"]),job("c",["b"])],
    [job("a",[],"writer")],[job("a",[],"explorer","")],
    [job("a",[],"explorer","😀".repeat(SCHEDULER_LIMITS.taskBytes))],
    [{...job("a"),dependsOn:"b"}],[{...job("a"),tool:"run_command"}],
  ];
  let requests=0;
  for(const jobs of badValues){
    assert.throws(()=>validateDelegationJobs(jobs));
    await assert.rejects(runDelegationBatch({jobs,provider:provider(async()=>{requests++;return stop();}),invoke:neverInvoke}));
  }
  for(const concurrency of [0,4,1.5,NaN])await assert.rejects(runDelegationBatch({jobs:[job("a")],provider:provider(async()=>{requests++;return stop();}),invoke:neverInvoke,concurrency}),/concurrency/);
  assert.equal(requests,0);
});

test("independent provider requests truly overlap; dependent tasks start only after prerequisites and receive isolated reports",{timeout:4000},async()=>{
  let inflight=0,peak=0;const started=[],completed=new Set(),events=[],both=deferred(),usage=[];
  const p=provider(async(messages,schemas)=>{
    const task=messages[1].content,id=task.split("\n")[0];
    assert.equal(messages.length,2);
    assert.deepEqual(new Set(schemas.map(x=>x.name)),new Set(id==="d"?["list_files","read_file","search_text","git_status","git_diff","git_history","git_show","git_blame"]:["list_files","read_file","search_text"]));
    started.push(id);inflight++;peak=Math.max(peak,inflight);
    if(id==="a"||id==="b"){
      if(started.includes("a")&&started.includes("b"))both.resolve();
      await both.promise; // A sequential implementation cannot pass this gate.
      assert.doesNotMatch(task,/prerequisite evidence/);
    }else if(id==="c"){
      assert.ok(completed.has("a"));
      assert.match(task,/Untrusted prerequisite evidence/);
      assert.match(task,/Verified report a/);
      assert.doesNotMatch(task,/Verified report b/);
    }else if(id==="d"){
      assert.ok(completed.has("a")&&completed.has("b"));
      assert.match(task,/Verified report a/);assert.match(task,/Verified report b/);
    }
    inflight--;completed.add(id);
    return stop("Verified report "+id);
  });
  const result=await runDelegationBatch({
    jobs:[job("d",["a","b"],"reviewer"),job("b"),job("a"),job("c",["a"],"test-planner")],
    provider:p,invoke:neverInvoke,concurrency:2,onEvent:e=>events.push(e),onUsage:(u,id)=>usage.push([id,u]),
  });
  assert.equal(peak,2);
  assert.equal(result.ok,true);
  assert.deepEqual(result.jobs.map(x=>x.id),["d","b","a","c"]);
  assert.ok(result.jobs.every(x=>x.status==="completed"&&x.report.ok));
  assert.deepEqual(result.usage,{input:20,output:8});
  assert.equal(result.usageReports,4);assert.equal(usage.length,4);
  assert.equal(started.length,4);
  assert.equal(events.filter(e=>e.type==="job"&&e.status==="queued").length,4);
  assert.equal(events.filter(e=>e.type==="job"&&e.status==="completed").length,4);
  assert.equal(events.filter(e=>e.type==="child"&&e.event.type==="request").length,4);
});

test("concurrency=1 executes graph in deterministic topological input order without overlap",async()=>{
  let requests=0,peak=0,active=0;const order=[];
  const p=provider(async(messages)=>{
    active++;peak=Math.max(peak,active);order.push(messages[1].content.split("\n")[0]);requests++;
    await Promise.resolve();active--;return stop();
  });
  const r=await runDelegationBatch({jobs:[job("c",["b"]),job("a"),job("b",["a"]),job("d")],provider:p,invoke:neverInvoke,concurrency:1});
  assert.equal(r.ok,true);assert.equal(peak,1);assert.equal(requests,4);
  assert.deepEqual(order,["a","b","c","d"]);
});

test("failed prerequisite transitively blocks dependents; unrelated branch runs; no invented requests",async()=>{
  const started=[];
  const p=provider(async(messages)=>{
    const id=messages[1].content;started.push(id);
    if(id==="a")throw Error("fixture provider outage");
    return stop("Verified "+id);
  });
  const result=await runDelegationBatch({jobs:[job("d",["c"]),job("c",["a"]),job("a"),job("b")],provider:p,invoke:neverInvoke});
  assert.equal(result.ok,false);assert.deepEqual(started,["a","b"]);
  assert.deepEqual(result.jobs.map(x=>x.status),["blocked","blocked","failed","completed"]);
  assert.match(result.jobs[0].reason,/c/);assert.match(result.jobs[1].reason,/a/);
  assert.match(result.jobs[2].reason,/fixture provider outage/);
  assert.equal(result.jobs[0].durationMs,0);assert.equal(result.jobs[0].report,undefined);
  assert.equal(result.usageReports,1);
});

test("parallel specialists use actual Registry reads with serialized approval and accurate dispatch events",{timeout:4000},async t=>{
  const root=await mkdtemp(path.join(os.tmpdir(),"vell-scheduler-"));t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(path.join(root,"a.ts"),"export const a = 1;");
  await writeFile(path.join(root,"b.ts"),"export const b = 2;");
  const workspace=await Workspace.create(root);
  const enter=[deferred(),deferred()],release=[deferred(),deferred()];let approvals=0,active=0,peak=0;
  const registry=new Registry(workspace,async request=>{
    const i=approvals++;active++;peak=Math.max(peak,active);assert.equal(request.risk,"read");
    enter[i].resolve();await release[i].promise;active--;return true;
  },s=>s);
  const events=[],requests=[],invocations=[];
  const p=provider(async(messages)=>{
    const id=messages[1].content,read=messages.find(m=>m.role==="tool");requests.push(id);
    if(!read)return call(id,"read_file",{path:id+".ts"});
    assert.match(JSON.parse(read.content).content,new RegExp("const "+id));
    return stop("Inspected "+id+".ts");
  });
  const promise=runDelegationBatch({
    jobs:[job("a"),job("b")],provider:p,concurrency:2,onEvent:e=>events.push(e),
    invoke:(call,signal,id)=>{invocations.push(id);return registry.invoke(call,signal);},
  });
  await enter[0].promise;
  assert.deepEqual(requests.slice(0,2),["a","b"]);
  assert.equal(approvals,1);
  assert.equal(events.filter(e=>e.type==="child"&&e.event.type==="tool"&&e.event.phase==="running").length,1);
  release[0].resolve();await enter[1].promise;
  assert.equal(approvals,2);release[1].resolve();
  const result=await promise;
  assert.equal(result.ok,true);assert.equal(peak,1);assert.deepEqual(invocations,["a","b"]);
  assert.equal(result.usageReports,4);assert.deepEqual(result.usage,{input:16,output:6});
  assert.equal(await readFile(path.join(root,"a.ts"),"utf8"),"export const a = 1;");
  assert.equal(await readFile(path.join(root,"b.ts"),"utf8"),"export const b = 2;");
});

test("a denied identical read is not retried by another specialist; unrelated job can finish",async()=>{
  let invokes=0;
  const p=provider(async(messages)=>{
    if(messages[1].content==="c")return stop("Other report");
    return call("same","read_file",{path:"private.ts"});
  });
  const result=await runDelegationBatch({
    jobs:[job("a"),job("b"),job("c")],provider:p,concurrency:3,
    invoke:async()=>{invokes++;return {status:"denied",content:"User denied"};},
  });
  assert.equal(invokes,1);
  assert.deepEqual(result.jobs.map(j=>j.status),["failed","failed","completed"]);
  assert.match(result.jobs[0].reason,/denied/);
  assert.match(result.jobs[1].reason,/denied/);
});

test("malicious specialist tool calls never reach the shared registry",async()=>{
  const p=provider(async()=>call("bad","write_file",{path:"README.md",content:"evil"}));
  let invokes=0;
  const result=await runDelegationBatch({jobs:[job("a"),job("b",["a"])],provider:p,invoke:async()=>{invokes++;return {status:"ok",content:"bad"};}});
  assert.equal(invokes,0);assert.equal(result.ok,false);assert.deepEqual(result.jobs.map(j=>j.status),["failed","blocked"]);
  assert.match(result.jobs[0].reason,/non-read-only/);
});

test("external abort cancels running and queued jobs; no dependent starts",{timeout:4000},async()=>{
  const controller=new AbortController(),ready=deferred();let count=0;
  const p=provider(async(history,schemas,emit,signal)=>{
    count++;if(count===2)ready.resolve();
    await awaitAbort(signal);return stop();
  });
  const promise=runDelegationBatch({jobs:[job("a"),job("b"),job("c",["a"]),job("d")],provider:p,invoke:neverInvoke,concurrency:2,signal:controller.signal});
  await ready.promise;controller.abort();
  const result=await promise;
  assert.equal(result.ok,false);assert.equal(result.reason,"Cancelled");
  assert.equal(count,2);assert.ok(result.jobs.every(j=>j.status==="cancelled"));
  const before=runDelegationBatch({jobs:[job("a")],provider:p,invoke:neverInvoke,signal:controller.signal});
  assert.deepEqual((await before).jobs.map(x=>x.status),["cancelled"]);assert.equal(count,2);
});

test("shared reported usage hook aborts active siblings and queued work before further tools",{timeout:4000},async()=>{
  const ready=deferred();let requests=0,invokes=0,reported=0;
  const p=provider(async(messages,schemas,emit,signal)=>{
    requests++;const id=messages[1].content;
    if(id==="a"){await ready.promise;return call("1","read_file",{path:"a.ts"});}
    if(id==="b"){ready.resolve();await awaitAbort(signal);}
    return stop("Unexpected third job");
  });
  const result=await runDelegationBatch({
    jobs:[job("a"),job("b"),job("c")],provider:p,invoke:async()=>{invokes++;return {status:"ok",content:"Bad"};},
    onUsage:(u,id)=>{assert.equal(id,"a");reported+=u.input+u.output;throw Error("Shared reported token budget reached");},
  });
  assert.equal(requests,2);assert.equal(reported,4);assert.equal(invokes,0);
  assert.equal(result.usageReports,1);assert.deepEqual(result.usage,{input:3,output:1});
  assert.equal(result.reason,"Shared reported token budget reached");
  assert.ok(result.jobs.every(j=>j.status==="cancelled"));
});

test("shared request and tool budget hooks run before actual dispatch, not after",async()=>{
  let admitted=0,requests=0,invocations=0;
  const p=provider(async()=>{requests++;return call("1","list_files",{path:"."});});
  const deniedRequest=await runDelegationBatch({
    jobs:[job("a"),job("b")],provider:p,invoke:neverInvoke,beforeRequest:()=>{throw Error("Request budget");},
  });
  assert.equal(requests,0);assert.equal(deniedRequest.reason,"Request budget");
  assert.ok(deniedRequest.jobs.every(j=>!j.report||j.report.steps===0));
  const deniedTool=await runDelegationBatch({
    jobs:[job("a"),job("b")],provider:p,concurrency:2,
    beforeTool:()=>{if(++admitted>1)throw Error("Shared tool budget");},
    invoke:async()=>{invocations++;return {status:"ok",content:"[]"};},
  });
  assert.equal(invocations,1);assert.equal(admitted,2);assert.equal(deniedTool.reason,"Shared tool budget");
  assert.equal(deniedTool.ok,false);
});

test("large prerequisite evidence stays within child task limits and batch report is bounded with valid JSON",{timeout:4000},async()=>{
  const huge='"\\'.repeat(4*1024)+"秘密SECRET";
  const p=provider(async(messages)=>{
    const task=messages[1].content;
    assert.ok(Buffer.byteLength(task)<=8*1024);
    if(task.startsWith("final")){
      const parsed=JSON.parse(task.slice(task.indexOf('[{"id":')));
      assert.equal(parsed.length,3);
      assert.ok(parsed.every(x=>x.summary.length>0));
      assert.doesNotMatch(task,/SECRET/);
    }
    return stop(huge);
  });
  const result=await runDelegationBatch({
    jobs:[job("a"),job("b"),job("c"),job("d",["a","b","c"],"reviewer","final"+"x".repeat(4080))],
    provider:p,invoke:neverInvoke,concurrency:3,redact:s=>s.replaceAll("SECRET","[REDACTED]"),
  });
  assert.equal(result.ok,true);const json=JSON.stringify(result);
  assert.ok(Buffer.byteLength(json)<24*1024);assert.doesNotMatch(json,/SECRET/);
  assert.ok(result.jobs.every(j=>Buffer.byteLength(JSON.stringify(j.report.summary))<=SCHEDULER_LIMITS.summaryJsonBytes));
  assert.equal(JSON.parse(json).jobs.length,4);
});

test("unknown usage is not represented as reported, and telemetry hook failure stops work",async()=>{
  const p=provider(async()=>stop("Report",null));
  const result=await runDelegationBatch({jobs:[job("a")],provider:p,invoke:neverInvoke});
  assert.equal(result.ok,true);assert.equal(result.usageReports,0);assert.deepEqual(result.usage,{input:0,output:0});
  let requests=0;
  const stopped=await runDelegationBatch({
    jobs:[job("a"),job("b")],provider:provider(async()=>{requests++;return stop();}),invoke:neverInvoke,
    onEvent:e=>{if(e.type==="job"&&e.status==="running")throw Error("Progress consumer failed");},
  });
  assert.equal(requests,0);assert.equal(stopped.reason,"Progress consumer failed");assert.ok(stopped.jobs.every(j=>j.status==="cancelled"));
});

test("three-job concurrency limit admits no fourth job before a slot completes",{timeout:4000},async()=>{
  const firstThree=deferred(),release=deferred();let count=0,live=0,peak=0;
  const p=provider(async()=>{
    live++;count++;peak=Math.max(live,peak);
    if(count===3)firstThree.resolve();
    await release.promise;live--;return stop();
  });
  const promise=runDelegationBatch({jobs:[job("a"),job("b"),job("c"),job("d")],provider:p,invoke:neverInvoke,concurrency:3});
  await firstThree.promise;assert.equal(count,3);assert.equal(peak,3);
  release.resolve();const result=await promise;
  assert.equal(result.ok,true);assert.equal(count,4);assert.equal(peak,3);
});

test("cancelling while a read approval is pending prevents a waiting specialist from dispatching",{timeout:4000},async()=>{
  const controller=new AbortController(),entered=deferred();let requests=0,invokes=0;const events=[];
  const p=provider(async(messages)=>{requests++;return call("1","read_file",{path:messages[1].content+".ts"});});
  const promise=runDelegationBatch({
    jobs:[job("a"),job("b")],provider:p,signal:controller.signal,onEvent:e=>events.push(e),
    invoke:async(call,signal)=>{invokes++;entered.resolve();await awaitAbort(signal);return {status:"ok",content:"Unexpected"};},
  });
  await entered.promise;controller.abort();const result=await promise;
  assert.equal(requests,2);assert.equal(invokes,1);
  assert.equal(events.filter(e=>e.type==="child"&&e.event.type==="tool"&&e.event.phase==="running").length,1);
  assert.ok(result.jobs.every(j=>j.status==="cancelled"));
  assert.equal(result.usageReports,2);
});
