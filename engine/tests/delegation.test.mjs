import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,writeFile,readFile,rm,symlink} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {runDelegation,DELEGATE_ROLES,DELEGATION_LIMITS} from "../dist/core/delegation.js";
import {Registry} from "../dist/tools/registry.js";
import {Workspace} from "../dist/tools/workspace.js";
const tool=(id,name,args)=>({id,name,arguments:JSON.stringify(args)});
const callReply=(...tools)=>({text:"",tools,finish:"tools",usage:{input:10,output:4}});
const stopReply=(text="Final report")=>({text,tools:[],finish:"stop",usage:{input:15,output:8}});
function scripted(steps){
  let index=0;const requests=[];
  const provider={
    name:"fixture",model:"fixture-v1",listModels:async()=>[],
    async complete(history,schemas,emit,signal){
      requests.push({history:structuredClone(history),schemas:structuredClone(schemas),signal});
      const step=steps[index++];
      if(!step)throw Error("Unexpected provider request");
      emit({type:"text",text:"Intermediate child output; do not stream as parent."});
      return typeof step==="function"?step(history,schemas,signal):step;
    },
  };
  return {provider,requests};
}
async function fixture(t,approve=async()=>true){
  const root=await mkdtemp(path.join(os.tmpdir(),"vell-delegation-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(path.join(root,"main.ts"),"export const answer = 42;\n");
  await writeFile(path.join(root,".env"),"TOP_SECRET=do-not-disclose");
  const workspace=await Workspace.create(root);
  const approvals=[];
  const registry=new Registry(workspace,async(r)=>{approvals.push(r);return approve(r);},s=>s.replaceAll("FAKE_KEY","[REDACTED]"));
  const invocations=[];
  const invoke=(call,signal)=>{invocations.push(call);return registry.invoke(call,signal);};
  return {root,workspace,approvals,invocations,invoke};
}

test("explorer invokes actual read-only Registry tools; child context stays isolated and telemetry is factual",async t=>{
  const f=await fixture(t);
  const {provider,requests}=scripted([
    callReply(tool("1","list_files",{path:"."}),tool("2","read_file",{path:"main.ts"})),
    (history,schemas)=>{
      assert.deepEqual(schemas.map(x=>x.name),["list_files","read_file","search_text"]);
      const observed=history.filter(m=>m.role==="tool").map(m=>JSON.parse(m.content));
      assert.match(observed[0].content,/main\.ts/);
      assert.doesNotMatch(observed[0].content,/\.env/);
      assert.match(observed[1].content,/answer = 42/);
      assert.equal(observed.every(x=>x.status==="ok"),true);
      return stopReply("Verified main.ts exports answer = 42.");
    },
  ]);
  const events=[];
  const report=await runDelegation({provider,invoke:f.invoke,role:"explorer",task:"Locate answer",onEvent:e=>events.push(e)});
  assert.equal(report.ok,true);
  assert.match(report.summary,/42/);
  assert.equal(report.steps,2);
  assert.deepEqual(report.usage,{input:25,output:12});
  assert.equal(report.usageReported,true);
  assert.equal(report.usageReports,2);
  assert.deepEqual(report.trace.map(x=>[x.name,x.status]),[["list_files","ok"],["read_file","ok"]]);
  assert.ok(report.trace.every(x=>Number.isInteger(x.durationMs)&&x.durationMs>=0));
  assert.equal(f.approvals.length,1);
  assert.equal(f.approvals[0].risk,"read");
  assert.equal(requests[0].history.length,2);
  assert.equal(requests[0].history[1].content,"Locate answer");
  assert.match(requests[0].history[0].content,/entry points/);
  assert.deepEqual(events.map(x=>x.type==="request"?x.type:x.phase),["request","running","done","running","done","request"]);
  assert.doesNotMatch(JSON.stringify(events),/Intermediate child output|answer = 42/);
  assert.equal(await readFile(path.join(f.root,"main.ts"),"utf8"),"export const answer = 42;\n");
});

test("specializations change the actual isolated system guidance",async()=>{
  const systems=[];
  for(const role of DELEGATE_ROLES){
    const {provider,requests}=scripted([stopReply()]);
    const report=await runDelegation({provider,invoke:async()=>assert.fail("unexpected tool"),role,task:"Inspect relevant code"});
    assert.equal(report.ok,true);
    systems.push(requests[0].history[0].content);
  }
  assert.equal(new Set(systems).size,DELEGATE_ROLES.length);
  assert.match(systems[0],/entry points/);
  assert.match(systems[1],/severity/);
  assert.match(systems[2],/boundary and failure cases/);
});

test("malicious mixed batch is rejected before any valid read or write; no recursive delegation",async t=>{
  const f=await fixture(t);
  for(const [name,args] of [
    ["write_file",{path:"main.ts",content:"evil"}],
    ["run_command",{argv:["node","-e","process.exit(0)"]}],
    ["delegate",{role:"explorer",task:"recurse"}],
    ["delegate_task",{role:"reviewer",task:"recurse"}],
  ]){
    const {provider,requests}=scripted([callReply(tool("1","read_file",{path:"main.ts"}),tool("2",name,args))]);
    const report=await runDelegation({provider,invoke:f.invoke,role:"reviewer",task:"Check code"});
    assert.equal(report.ok,false);
    assert.match(report.reason,/non-read-only/);
    assert.equal(requests.length,1);
  }
  assert.equal(f.invocations.length,0);
  assert.equal(f.approvals.length,0);
  assert.equal(await readFile(path.join(f.root,"main.ts"),"utf8"),"export const answer = 42;\n");
});

test("dangerous paths remain governed by actual Workspace checks",async t=>{
  const f=await fixture(t);
  await symlink(path.join(f.root,".env"),path.join(f.root,"leak.txt"));
  const {provider,requests}=scripted([
    callReply(tool("1","read_file",{path:".env"}),tool("2","read_file",{path:"../outside"}),tool("3","read_file",{path:"leak.txt"})),
    history=>{
      assert.doesNotMatch(JSON.stringify(history),/TOP_SECRET/);
      assert.ok(history.filter(m=>m.role==="tool").every(m=>JSON.parse(m.content).status==="error"));
      return stopReply("Protected paths unavailable.");
    },
  ]);
  const report=await runDelegation({provider,invoke:f.invoke,role:"reviewer",task:"Inspect errors safely"});
  assert.equal(report.ok,true);
  assert.deepEqual(report.trace.map(x=>x.status),["error","error","error"]);
  assert.equal(f.approvals.length,0);
  assert.equal(requests.length,2);
});

test("a declined read ends delegation; subsequent batch calls and retries never run",async t=>{
  const f=await fixture(t,async()=>false);
  const {provider,requests}=scripted([callReply(tool("1","read_file",{path:"main.ts"}),tool("2","list_files",{path:"."}))]);
  const report=await runDelegation({provider,invoke:f.invoke,role:"reviewer",task:"Review"});
  assert.equal(report.ok,false);
  assert.equal(report.reason,"User denied tool");
  assert.deepEqual(report.trace.map(x=>x.status),["denied"]);
  assert.equal(f.invocations.length,1);
  assert.equal(requests.length,1);
});

test("invalid schema, duplicate identifiers, duplicate operations and invalid finish all dispatch nothing",async()=>{
  const valid=tool("1","list_files",{path:"."});
  const invalid=[
    callReply(valid,tool("1","read_file",{path:"main.ts"})),
    callReply(valid,tool("2","list_files",{path:"."})),
    callReply(valid,tool("2","read_file",{path:"main.ts",extra:"bad"})),
    callReply({...valid,arguments:"["}),
    {...callReply(valid),finish:"incomplete"},
    {...callReply(valid),finish:"stop"},
    {...stopReply("oops"),finish:"tools"},
    callReply(tool("2","search_text",{path:".",query:""})),
  ];
  for(const response of invalid){
    const {provider}=scripted([response]);
    const report=await runDelegation({provider,invoke:async()=>assert.fail("invalid batch dispatched"),role:"explorer",task:"Explore"});
    assert.equal(report.ok,false);
    assert.equal(report.trace.length,0);
  }
});

test("duplicate operation is rejected even when the model generates a different id on a new step",async()=>{
  let invoked=0;
  const {provider}=scripted([callReply(tool("1","list_files",{path:"."})),callReply(tool("2","list_files",{path:"."}))]);
  const report=await runDelegation({provider,invoke:async()=>{invoked++;return {status:"ok",content:"[]"};},role:"explorer",task:"Explore"});
  assert.equal(report.ok,false);
  assert.match(report.reason,/Duplicate specialist operation/);
  assert.equal(invoked,1);
});

test("caps total tool count and preserves request budget for final report",async()=>{
  let invoked=0;
  const {provider,requests}=scripted([
    callReply(tool("1","list_files",{path:"src"}),tool("2","list_files",{path:"tests"})),
    callReply(tool("3","list_files",{path:"docs"}),tool("4","list_files",{path:"app"})),
    callReply(tool("5","read_file",{path:"README.md"}),tool("6","read_file",{path:"LICENSE"})),
    callReply(tool("7","list_files",{path:"engine"})),
  ]);
  const report=await runDelegation({provider,invoke:async()=>{invoked++;return {status:"ok",content:"fixture"};},role:"explorer",task:"Explore"});
  assert.equal(report.ok,false);assert.equal(invoked,DELEGATION_LIMITS.tools);
  assert.equal(requests.length,DELEGATION_LIMITS.requests);
  assert.equal(report.trace.length,6);
  assert.match(report.reason,/budget/);
  let invoked2=0;
  const p=scripted(Array.from({length:4},(_,i)=>callReply(tool(String(i),"list_files",{path:"dir"+i}))));
  const r=await runDelegation({provider:p.provider,invoke:async()=>{invoked2++;return {status:"ok",content:"fixture"};},role:"explorer",task:"Explore"});
  assert.equal(invoked2,3);assert.equal(r.reason,"Request limit");
});

test("oversized final text and tool content are bounded in actual UTF-8, secrets and unsafe controls redacted",async()=>{
  const {provider,requests}=scripted([callReply(tool("1","read_file",{path:"main.ts"})),stopReply("SECRET\u001b"+"😀".repeat(5000))]);
  const redact=s=>s.replaceAll("SECRET","[REDACTED]");
  const report=await runDelegation({provider,invoke:async()=>({status:"ok",content:"SECRET"+"日本語".repeat(5000)}),role:"explorer",task:"SECRET task",redact});
  assert.equal(report.ok,true);
  const toolMessage=requests[1].history.find(x=>x.role==="tool");
  assert.ok(Buffer.byteLength(JSON.parse(toolMessage.content).content)<=DELEGATION_LIMITS.toolBytes);
  assert.ok(Buffer.byteLength(report.summary)<=DELEGATION_LIMITS.reportBytes);
  assert.doesNotMatch(report.summary,/SECRET|\u001b|\uFFFD/);
  assert.doesNotMatch(JSON.stringify(requests),/SECRET/);
  assert.match(report.summary,/\[truncated\]$/);
});

test("cancellation before request and during tool or provider stops subsequent requests",async()=>{
  const already=new AbortController();already.abort();
  const f=scripted([]);
  let report=await runDelegation({provider:f.provider,invoke:async()=>assert.fail(),role:"reviewer",task:"Inspect",signal:already.signal});
  assert.equal(report.reason,"Cancelled");assert.equal(report.steps,0);
  const duringTool=new AbortController();
  const t=scripted([callReply(tool("1","read_file",{path:"main.ts"}),tool("2","list_files",{path:"."}))]);
  report=await runDelegation({provider:t.provider,invoke:async(call,signal)=>{
    assert.equal(signal,duringTool.signal);assert.equal(call.id,"1");duringTool.abort();return {status:"ok",content:"read"};
  },role:"reviewer",task:"Inspect",signal:duringTool.signal});
  assert.equal(report.trace[0].status,"cancelled");assert.equal(report.reason,"Cancelled");
  assert.equal(t.requests.length,1);
  const duringProvider=new AbortController();
  const p=scripted([(history,schemas,signal)=>{assert.equal(signal,duringProvider.signal);duringProvider.abort();return callReply(tool("1","read_file",{path:"main.ts"}));}]);
  report=await runDelegation({provider:p.provider,invoke:async()=>assert.fail(),role:"reviewer",task:"Inspect",signal:duringProvider.signal});
  assert.equal(report.reason,"Cancelled");assert.equal(report.steps,1);assert.equal(report.trace.length,0);
});

test("provider mutation of advertised schema cannot change dispatch and invocation errors are bounded",async()=>{
  const p=scripted([(history,schemas)=>{schemas[0].name="run_command";return callReply(tool("1","run_command",{path:"."}));}]);
  const r=await runDelegation({provider:p.provider,invoke:async()=>assert.fail(),role:"explorer",task:"Explore"});
  assert.equal(r.ok,false);assert.match(r.reason,/non-read-only/);
  const p2=scripted([callReply(tool("1","read_file",{path:"main.ts"})),stopReply("Could not read")]);
  const r2=await runDelegation({provider:p2.provider,invoke:async()=>{throw Error("read failed");},role:"explorer",task:"Explore"});
  assert.equal(r2.ok,true);assert.equal(r2.trace[0].status,"error");
});

test("usage not exposed is not identified as measured; input validation prevents invalid initialization",async()=>{
  const {provider}=scripted([{text:"No token count reported",tools:[],finish:"stop"}]);
  const report=await runDelegation({provider,invoke:async()=>assert.fail(),role:"test-planner",task:"Plan"});
  assert.equal(report.usageReported,false);assert.equal(report.usageReports,0);
  assert.deepEqual(report.usage,{input:0,output:0});
  const invalid=scripted([{...stopReply(),usage:{input:NaN,output:-4}}]);
  const unreported=await runDelegation({provider:invalid.provider,invoke:async()=>assert.fail(),role:"explorer",task:"Plan"});
  assert.equal(unreported.usageReported,false);assert.equal(unreported.usageReports,0);
  assert.deepEqual(unreported.usage,{input:0,output:0});
  await assert.rejects(runDelegation({provider,invoke:async()=>assert.fail(),role:"unknown",task:"Plan"}),/Unknown specialist role/);
  await assert.rejects(runDelegation({provider,invoke:async()=>assert.fail(),role:"explorer",task:" "}),/empty/);
  await assert.rejects(runDelegation({provider,invoke:async()=>assert.fail(),role:"explorer",task:"a".repeat(DELEGATION_LIMITS.taskBytes+1)}),/exceeds/);
});

test("researcher has only explicitly allowed public web tools; other roles cannot dispatch a web request",async()=>{
 const request=callReply(tool("1","web_search",{query:"site:nodejs.org node API",max_results:2}));
 let dispatched=0;
 const researcher=scripted([(h,s)=>{assert.ok(s.some(x=>x.name==="web_search"));assert.ok(!s.some(x=>x.name==="run_command"));return request;},stopReply("Fixture evidence only")]);
 const report=await runDelegation({provider:researcher.provider,role:"researcher",task:"Read public documentation",invoke:async(call)=>{dispatched++;assert.equal(call.name,"web_search");return {status:"ok",content:"Local deterministic search contract fixture"};}});
 assert.equal(report.ok,true);assert.equal(dispatched,1);
 const denied=scripted([request]);
 const bad=await runDelegation({provider:denied.provider,role:"explorer",task:"Explore code",invoke:async()=>assert.fail("Unexpected network dispatch")});
 assert.equal(bad.ok,false);assert.match(bad.reason,/non-read-only/);
});

test("specialist model-aware context refuses before claiming a request and safely clips paired JSON output",async()=>{
 const {registerModelCatalog,measureContext}=await import("../dist/core/token-context.js");
 const endpoint="http://127.0.0.1:54328/v1",name="context-child";
 registerModelCatalog(name,endpoint,[{id:"too-small",label:"Fixture",contextWindow:128,maxOutputTokens:32},{id:"small",label:"Fixture",contextWindow:3500,maxOutputTokens:500}]);
 let requests=0,invocations=0;const events=[];
 const tooSmall={name,model:"too-small",endpoint,listModels:async()=>[],complete:async()=>{requests++;return stopReply("bad");}};
 const blocked=await runDelegation({provider:tooSmall,invoke:async()=>{invocations++;return {status:"ok",content:"bad"};},role:"explorer",task:"Review",onEvent:e=>events.push(e)});
 assert.equal(blocked.ok,false);assert.equal(blocked.steps,0);assert.equal(requests,0);assert.equal(invocations,0);assert.equal(events.length,0);
 const small={name,model:"small",endpoint,listModels:async()=>[],complete:async(history,schemas)=>{
  requests++;
  const m=measureContext(name,"small",history,schemas,undefined,endpoint);assert.ok(m.used+m.reserved<=m.limit);
  if(requests===1)return callReply(tool("ctx-read","read_file",{path:"big.txt"}));
  const output=JSON.parse(history.at(-1).content);assert.equal(output.status,"ok");assert.match(output.content,/shortened to fit/);
  return {text:"Bounded report",tools:[],finish:"stop"};
 }};
 const good=await runDelegation({provider:small,invoke:async()=>{invocations++;return {status:"ok",content:"a".repeat(8000)};},role:"explorer",task:"Review"});
 assert.equal(good.ok,true,good.reason);assert.equal(requests,2);assert.equal(invocations,1);
});
