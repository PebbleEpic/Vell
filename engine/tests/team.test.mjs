import test from "node:test";
import assert from "node:assert/strict";
import {runTeam,validateTeamConfig,TEAM_LIMITS,TEAM_EXECUTORS} from "../dist/external/team.js";

const job=(id,extra={})=>({id,executor:"native",provider:"openrouter",model:"fixture-v1",role:"explorer",task:"Inspect "+id,...extra});
const config=(jobs,extra={})=>({version:1,jobs,...extra});
const done=(summary,usage={input:3,output:1})=>({ok:true,summary,...(usage===null?{}:{usage})});
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
function waitAbort(signal){
  return new Promise(resolve=>{if(signal.aborted)resolve();else signal.addEventListener("abort",resolve,{once:true});});
}
const neverHandoff=async()=>assert.fail("unexpected handoff");
const allowedHandoff=async()=>true;

test("strict versioned team config validates DAG, routes, bounded deadlines/concurrency, and rejects executable configuration",async()=>{
  const value=validateTeamConfig(config([job("first"),job("second",{dependsOn:["first"],executor:"codex",provider:"openai"})]));
  assert.equal(value.version,1);assert.equal(value.concurrency,2);assert.equal(value.deadlineMs,TEAM_LIMITS.defaultDeadlineMs);
  assert.deepEqual(value.jobs[0].dependsOn,[]);
  assert.equal(value.jobs[0].timeoutMs,TEAM_LIMITS.defaultJobTimeoutMs);
  assert.deepEqual(TEAM_EXECUTORS,["native","codex","claude","opencode"]);
  const invalid=[
    null,{},config([]),config([job("x")],{version:2}),
    config([job("x")],{command:"node evil.js"}),config([job("x")],{concurrency:9}),config([job("x")],{deadlineMs:999}),
    config(Array.from({length:9},(_,i)=>job("j"+i))),
    config([job("x"),job("x")]),config([job("bad\n")]),config([job("x",{executor:"not-an-adapter"})]),
    config([job("x",{executor:"./fake-cli"})]),config([job("x",{provider:"--dangerous"})]),
    config([job("x",{provider:"https://example.org?token=secret"})]),config([job("x",{model:"--dangerous"})]),
    config([job("x",{role:"writer"})]),config([job("x",{task:"a\u001bb"})]),config([job("x",{task:""}),job("y")]),
    config([job("x",{task:"😀".repeat(4096)})]),config([job("x",{env:{API_KEY:"bad"}})]),
    config([job("x",{args:["--dangerous"]})]),config([job("x",{permissions:"write"})]),config([job("x",{timeoutMs:300001})]),
    config([job("x",{dependsOn:["x"]})]),config([job("x",{dependsOn:["unknown"]})]),
    config([job("x",{dependsOn:["y","y"]}),job("y")]),
    config([job("a",{dependsOn:["b"]}),job("b",{dependsOn:["c"]}),job("c",{dependsOn:["a"]})]),
  ];
  let invoked=0;
  for(const input of invalid){
    assert.throws(()=>validateTeamConfig(input));
    await assert.rejects(runTeam({config:input,execute:async()=>{invoked++;return done("bad");},approveHandoff:neverHandoff}));
  }
  assert.equal(invoked,0);
});

test("mixed native and installed-executor callbacks overlap, dependency graph waits, exact approved handoff only",{timeout:4000},async()=>{
  const ready=deferred(),started=[],finished=new Set(),handoffs=[],events=[],received=[];
  let inflight=0,peak=0;
  const jobs=[
    job("audit",{executor:"claude",provider:"anthropic",model:"claude-fixture",role:"reviewer",dependsOn:["map","tests"]}),
    job("map"),
    job("tests",{executor:"codex",provider:"openai",model:"codex-fixture",role:"test-planner"}),
  ];
  const execute=async(j,input)=>{
    assert.equal(j.task,input.task);assert.deepEqual(Object.keys(input).sort(),["predecessors","task"]);
    started.push(j.id);inflight++;peak=Math.max(inflight,peak);received.push({job:j,input});
    if(j.id!=="audit"){
      assert.equal(input.predecessors.length,0);
      if(started.length===2)ready.resolve();
      await ready.promise;
    }else{
      assert.ok(finished.has("map")&&finished.has("tests"));assert.equal(handoffs.length,2);
      assert.deepEqual(input.predecessors.map(x=>x.jobId),["map","tests"]);
      assert.deepEqual(input.predecessors.map(x=>x.summary),handoffs.map(x=>x.summary));
      assert.deepEqual(input.predecessors.map(x=>x.executor),["native","codex"]);
      assert.doesNotMatch(JSON.stringify(input),/PRIVATE_TRANSCRIPT|API_KEY|argv/);
    }
    inflight--;finished.add(j.id);
    return {...done("Verified "+j.id),transcript:"PRIVATE_TRANSCRIPT",apiKey:"API_KEY",argv:["--not-a-handoff"]};
  };
  const report=await runTeam({config:config(jobs,{concurrency:2}),execute,
    approveHandoff:async h=>{
      assert.ok(Object.isFrozen(h));assert.ok(Object.isFrozen(h.from));assert.ok(Object.isFrozen(h.to));
      handoffs.push(structuredClone(h));assert.equal(h.to.jobId,"audit");
      assert.equal(h.to.executor,"claude");assert.equal(h.to.provider,"anthropic");
      assert.match(h.summary,/^Verified /);
      assert.throws(()=>h.summary="Mutated",TypeError);
      return true;
    },onEvent:e=>events.push(e)});
  assert.equal(report.ok,true);assert.equal(peak,2);
  assert.deepEqual(started,["map","tests","audit"]);
  assert.deepEqual(report.jobs.map(x=>x.id??x.jobId),["audit","map","tests"]);
  assert.deepEqual(report.jobs.map(x=>x.status),["completed","completed","completed"]);
  assert.deepEqual(report.usage,{input:9,output:3});assert.equal(report.usageReports,3);
  assert.equal(events.filter(x=>x.type==="handoff"&&x.status==="approved").length,2);
  assert.equal(received.length,3);
  assert.doesNotMatch(JSON.stringify(report),/PRIVATE_TRANSCRIPT|API_KEY|argv/);
});

test("same exact native route may pass bounded predecessor summary; model changes and external labels always require approval",async()=>{
  const jobs=[
    job("root"),
    job("same",{dependsOn:["root"]}),
    job("diff-model",{model:"other-model",dependsOn:["same"]}),
    job("external",{executor:"codex",provider:"openai",dependsOn:["root"]}),
    job("same-external",{executor:"codex",provider:"openai",dependsOn:["external"]}),
  ];
  const approved=[];
  const report=await runTeam({config:config(jobs,{concurrency:3}),
    approveHandoff:async h=>{approved.push(h.from.jobId+":"+h.to.jobId);return true;},
    execute:async(j,input)=>{
      if(j.dependsOn.length)assert.match(input.predecessors[0].summary,/Report/);
      return done("Report "+j.id);
    }});
  assert.equal(report.ok,true);
  assert.deepEqual(approved.sort(),["external:same-external","root:external","same:diff-model"].sort());
});

test("denied cross-provider edge blocks destination and descendants; no partial evidence reaches executor",async()=>{
  const jobs=[
    job("a"),job("b",{executor:"codex",provider:"openai"}),
    job("c",{executor:"claude",provider:"anthropic",dependsOn:["a","b"]}),
    job("d",{dependsOn:["c"]}),job("independent"),
  ];
  const decisions=[],executed=[];
  const result=await runTeam({config:config(jobs,{concurrency:3}),
    execute:async j=>{executed.push(j.id);return done("Report "+j.id);},
    approveHandoff:async h=>{decisions.push(h.from.jobId);return h.from.jobId==="a";}});
  assert.equal(result.ok,false);assert.deepEqual(decisions,["a","b"]);
  assert.deepEqual(executed.sort(),["a","b","independent"]);
  assert.deepEqual(result.jobs.map(x=>x.status),["completed","completed","blocked","blocked","completed"]);
  assert.match(result.jobs[2].reason,/denied from b/);assert.match(result.jobs[3].reason,/c/);
});

test("handoff approvals are serialized across simultaneously ready mixed-provider jobs",{timeout:4000},async()=>{
  const entered=[deferred(),deferred()],release=[deferred(),deferred()];let inflight=0,peak=0,count=0;
  const jobs=[job("root"),job("a",{executor:"codex",provider:"openai",dependsOn:["root"]}),job("b",{executor:"claude",provider:"anthropic",dependsOn:["root"]})];
  const executed=[],events=[];
  const promise=runTeam({config:config(jobs,{concurrency:3}),onEvent:e=>events.push(e),
    execute:async j=>{executed.push(j.id);return done("Report "+j.id);},
    approveHandoff:async()=>{const i=count++;inflight++;peak=Math.max(peak,inflight);entered[i].resolve();await release[i].promise;inflight--;return true;}});
  await entered[0].promise;assert.equal(count,1);assert.deepEqual(executed,["root"]);
  assert.equal(events.filter(x=>x.type==="handoff"&&x.status==="awaiting-approval").length,1);
  release[0].resolve();await entered[1].promise;assert.equal(count,2);release[1].resolve();
  const report=await promise;
  assert.equal(report.ok,true);assert.equal(peak,1);assert.deepEqual(executed,["root","a","b"]);
});

test("executor error or failed response blocks descendants transitively but unrelated jobs complete",async()=>{
  const executed=[];
  const result=await runTeam({
    config:config([job("leaf",{dependsOn:["dependent"]}),job("bad"),job("dependent",{dependsOn:["bad"]}),job("good"),job("bad-result")]),
    execute:async j=>{executed.push(j.id);if(j.id==="bad")throw Error("installed adapter failed");
      if(j.id==="bad-result")return {ok:false,summary:"No final report",reason:"Provider unavailable"};
      return done("Verified "+j.id);},approveHandoff:neverHandoff,
  });
  assert.equal(result.ok,false);assert.deepEqual(executed.sort(),["bad","bad-result","good"]);
  assert.deepEqual(result.jobs.map(x=>x.status),["blocked","failed","blocked","completed","failed"]);
  assert.match(result.jobs[1].reason,/installed adapter failed/);
  assert.match(result.jobs[4].reason,/Provider unavailable/);
  assert.equal(result.usageReports,1);
});

test("approval callback failure is reported honestly and does not run destination",async()=>{
  const events=[],executed=[];
  const result=await runTeam({config:config([job("a"),job("b",{executor:"codex",provider:"openai",dependsOn:["a"]})]),
    execute:async j=>{executed.push(j.id);return done("Verified");},approveHandoff:async()=>{throw Error("Approval channel disconnected");},
    onEvent:e=>events.push(e)});
  assert.deepEqual(executed,["a"]);assert.equal(result.jobs[1].status,"failed");
  assert.match(result.jobs[1].reason,/Approval channel disconnected/);
  assert.deepEqual(events.filter(x=>x.type==="handoff").map(x=>x.status),["awaiting-approval","failed"]);
});

test("external cancellation aborts active and queued jobs without invoking blocked dependencies",{timeout:4000},async()=>{
  const controller=new AbortController(),ready=deferred();let count=0;
  const resultPromise=runTeam({
    config:config([job("a"),job("b",{executor:"codex",provider:"openai"}),job("c",{dependsOn:["a"]}),job("d")],{concurrency:2}),
    signal:controller.signal,approveHandoff:neverHandoff,
    execute:async(j,input,signal)=>{count++;if(count===2)ready.resolve();await waitAbort(signal);return done("Late provider output");},
  });
  await ready.promise;controller.abort();const result=await resultPromise;
  assert.equal(count,2);assert.equal(result.reason,"Team cancelled");
  assert.ok(result.jobs.every(x=>x.status==="cancelled"));
  // Late reported usage is accounted without pretending the jobs completed.
  assert.deepEqual(result.usage,{input:6,output:2});assert.equal(result.usageReports,2);
  assert.equal(result.jobs[0].summary,undefined);
  const pre=await runTeam({config:config([job("x")]),signal:controller.signal,
    execute:async()=>assert.fail("pre-cancelled team ran"),approveHandoff:neverHandoff});
  assert.equal(pre.jobs[0].status,"cancelled");
});

test("per-job deadline interrupts adapter and blocks its dependency while other work completes",{timeout:3500},async()=>{
  const executed=[];
  const result=await runTeam({config:config([job("slow",{timeoutMs:1000}),job("dependent",{dependsOn:["slow"]}),job("fast")],{deadlineMs:2500}),
    execute:async(j,input,signal)=>{
      executed.push(j.id);if(j.id==="slow"){await waitAbort(signal);throw Error("adapter stopped after deadline");}
      return done("Fast report");
    },approveHandoff:neverHandoff});
  assert.deepEqual(executed,["slow","fast"]);assert.equal(result.ok,false);
  assert.deepEqual(result.jobs.map(x=>x.status),["timed-out","blocked","completed"]);
  assert.match(result.jobs[0].reason,/job deadline/);
});

test("whole-team deadline signals active adapter and cancels not-yet-admitted jobs",{timeout:3500},async()=>{
  let count=0;
  const result=await runTeam({config:config([job("slow",{timeoutMs:2500}),job("queued")],{deadlineMs:1000,concurrency:1}),
    execute:async(j,input,signal)=>{count++;await waitAbort(signal);return done("Late output");},
    approveHandoff:neverHandoff});
  assert.equal(count,1);assert.equal(result.reason,"Team deadline exceeded");
  assert.deepEqual(result.jobs.map(x=>x.status),["timed-out","cancelled"]);
  assert.match(result.jobs[1].reason,/before admission/);
  assert.equal(result.usageReports,1);
});

test("a cancelled approval waiter never triggers a second modal and no destination executes",{timeout:4000},async()=>{
  const controller=new AbortController(),entered=deferred();let approvals=0;const executed=[],events=[];
  const promise=runTeam({config:config([
    job("root"),job("a",{executor:"codex",provider:"openai",dependsOn:["root"]}),job("b",{executor:"claude",provider:"anthropic",dependsOn:["root"]}),
  ],{concurrency:3}),signal:controller.signal,onEvent:e=>events.push(e),
    execute:async j=>{executed.push(j.id);return done("Root report");},
    approveHandoff:async(h,signal)=>{approvals++;entered.resolve();await waitAbort(signal);return false;}});
  await entered.promise;controller.abort();const result=await promise;
  assert.equal(approvals,1);assert.deepEqual(executed,["root"]);
  assert.deepEqual(result.jobs.map(x=>x.status),["completed","cancelled","cancelled"]);
  assert.equal(events.filter(e=>e.type==="handoff"&&e.status==="cancelled").length,1);
});

test("redaction and exact size limits bound all approved predecessor evidence and final summaries",async()=>{
  const first=Array.from({length:7},(_,i)=>job("j"+i,{executor:i%2?"codex":"native",provider:"p"+i,task:"SECRET"+i}));
  const jobs=[...first,job("last",{executor:"claude",provider:"anthropic",task:"z".repeat(4096),dependsOn:first.map(j=>j.id)})];
  const approvals=[];
  const redact=text=>text.replaceAll("SECRET","[REDACTED]");
  const report=await runTeam({config:config(jobs,{concurrency:3}),redact,approveHandoff:async h=>{
    assert.doesNotMatch(h.summary,/SECRET|\u001b/);approvals.push({id:h.from.jobId,summary:h.summary});return true;
  },execute:async(j,input)=>{
    assert.doesNotMatch(j.task,/SECRET/);assert.equal(j.task,input.task);
    if(j.id==="last"){
      assert.equal(input.predecessors.length,7);
      assert.ok(Buffer.byteLength(JSON.stringify(input.predecessors))<=TEAM_LIMITS.predecessorJsonBytes);
      assert.deepEqual(input.predecessors.map(x=>({id:x.jobId,summary:x.summary})),approvals);
      assert.ok(Buffer.byteLength(input.task)+Buffer.byteLength(JSON.stringify(input.predecessors))<8*1024);
    }
    return done("SECRET\u001b"+"😀\"\\".repeat(3000));
  }});
  assert.equal(report.ok,true);assert.equal(approvals.length,7);
  assert.ok(report.jobs.every(x=>Buffer.byteLength(JSON.stringify(x.summary))<=TEAM_LIMITS.summaryJsonBytes));
  assert.doesNotMatch(JSON.stringify(report),/SECRET|\\u001b/);
  assert.ok(Buffer.byteLength(JSON.stringify(report))<22*1024);
});

test("malformed results do not mark jobs complete, extra fields discarded, unreported usage distinguished",async()=>{
  const result=await runTeam({config:config([job("empty"),job("bad"),job("good"),job("missing-usage")]),
    approveHandoff:neverHandoff,execute:async j=>{
      if(j.id==="empty")return {ok:true,summary:""};
      if(j.id==="bad")return {ok:"true",summary:"Malformed",usage:{input:1,output:2}};
      if(j.id==="good")return {ok:true,summary:"Verified",usage:{input:4,output:3,apiKey:"DO_NOT_LOG"},rawOutput:"DO_NOT_LOG"};
      return done("No count",null);
    }});
  assert.equal(result.ok,false);assert.deepEqual(result.jobs.map(x=>x.status),["failed","failed","completed","completed"]);
  assert.equal(result.usageReports,2);assert.deepEqual(result.usage,{input:5,output:5});
  assert.deepEqual(result.jobs[2].usage,{input:4,output:3});assert.equal(result.jobs[3].usage,undefined);
  assert.doesNotMatch(JSON.stringify(result),/DO_NOT_LOG/);
});

test("telemetry failure stops scheduling rather than falsely reporting completion",async()=>{
  let count=0;
  const result=await runTeam({config:config([job("a"),job("b")]),
    execute:async()=>{count++;return done("No");},approveHandoff:neverHandoff,
    onEvent:e=>{if(e.type==="job"&&e.status==="running")throw Error("Telemetry consumer failed");}});
  assert.equal(count,0);assert.equal(result.ok,false);assert.equal(result.reason,"Telemetry consumer failed");
  assert.ok(result.jobs.every(x=>x.status==="cancelled"));
});
