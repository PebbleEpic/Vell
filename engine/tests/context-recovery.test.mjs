import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,readFile,rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {Sessions,freshSession,historyBytes,validatedHistory} from "../dist/core/session.js";
import {beginTurn,chooseContext,compactSession,contextBytes,providerHistory,fitToolResult,CONTEXT_TARGET_BYTES,RESULT_HEADROOM_BYTES} from "../dist/core/context.js";
import {Agent} from "../dist/core/agent.js";
import {Registry} from "../dist/tools/registry.js";
import {Workspace} from "../dist/tools/workspace.js";
import {LIMITS} from "../dist/core/limits.js";
import {turnBudget} from "../dist/core/budgets.js";
const call=(name,args,id)=>({id,name,arguments:JSON.stringify(args)});
const reply=(tools,text="")=>({text,tools,finish:tools.length?"tools":"stop"});
const stub=(complete)=>({name:"mock",model:"model",listModels:async()=>[],complete});
async function fixture(t){
  const root=await mkdtemp(path.join(os.tmpdir(),"vell-context-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const project=path.join(root,"project");await mkdir(project);
  const w=await Workspace.create(project),store=await Sessions.open(w.root,path.join(root,"state"));
  const s=freshSession(w.root,"mock","model","agent");return{root,w,store,s};
}
function fill(s,n=9,size=50000){
  for(let i=0;i<n;i++)s.messages.push({role:"user",content:"Request "+i},{role:"assistant",content:("Answer "+i+" ").padEnd(size,"x")});
}
test("automatic compaction archives exact original history, journal and plan, preserves attachment and latest turns",async t=>{
  const {s,store}=await fixture(t);fill(s);
  s.messages.push({role:"user",content:"Approved attachment A"},{role:"user",content:"Approved attachment B"});
  s.plan=[{id:"p",title:"Review",status:"active"}];
  s.journal=[{id:"old",name:"read_file",status:"ok",at:new Date().toISOString()}];
  await store.save(s);
  const original=JSON.parse(await store.exportJson(s.id)),ids=s.id;
  const report=await beginTurn(s,"Continue with attachments",store);
  assert.equal(s.id,ids);assert.ok(report.removed>0);assert.ok(contextBytes(s)<=CONTEXT_TARGET_BYTES);
  assert.equal(s.contextArchiveId,report.archiveId);
  const archive=await store.load(report.archiveId);
  assert.deepEqual(archive.messages,original.messages);
  assert.deepEqual(archive.journal,original.journal);assert.deepEqual(archive.plan,original.plan);
  assert.deepEqual(s.messages.slice(-3).map(m=>m.content),["Approved attachment A","Approved attachment B","Continue with attachments"]);
  assert.deepEqual((await store.load(s.id)).messages,s.messages);
  assert.match(providerHistory(s.messages,s.omittedMessages)[0].content,/older conversation messages were intentionally omitted/);
  assert.doesNotMatch(providerHistory(s.messages,s.omittedMessages)[0].content,new RegExp(report.archiveId));
});
test("automatic compaction is not destructive in no-save mode",async t=>{
  const {s}=await fixture(t);fill(s);const original=s.messages.slice();
  let report=await beginTurn(s,"Continue",undefined);assert.equal(report.removed,0);
  assert.deepEqual(s.messages.slice(0,-1),original);
  const noSave=await compactSession(s,2);assert.ok(noSave.removed>0);assert.equal(noSave.archiveId,undefined);
});
test("no archive created and no message modified if oversized indivisible attachment group",async t=>{
  const {s,store}=await fixture(t);
  for(let i=0;i<9;i++)s.messages.push({role:"user",content:"a".repeat(65500)});
  const before=structuredClone(s.messages);
  await assert.rejects(beginTurn(s,"Continue",store),/Context limit/);
  assert.deepEqual(s.messages,before);assert.equal((await store.list()).length,0);
});
test("small histories are kept unchanged until actual byte threshold",async t=>{
  const {s,store}=await fixture(t);fill(s,3,20000);const original=s.messages.slice();
  const report=await beginTurn(s,"Continue",store);
  assert.equal(report.removed,0);assert.deepEqual(s.messages.slice(0,-1),original);assert.equal((await store.list()).length,1);
});
test("auto window preserves complete tool batches, consecutive user attachments, and count bound",async t=>{
  const {s}=await fixture(t);fill(s,8,60000);
  const tool=call("read_file",{path:"a.txt"},"one");
  s.messages.push({role:"user",content:"latest task"},{role:"assistant",content:"read",tools:[tool]},{role:"tool",id:"one",name:"read_file",content:"evidence"},{role:"assistant",content:"done"});
  const window=chooseContext(s.messages,"next");
  assert.deepEqual(validatedHistory(window),window);
  assert.deepEqual(window.slice(-4),s.messages.slice(-4));
  const small=freshSession(s.workspace,"mock","m","agent");fill(small,1600,20);
  const byCount=chooseContext(small.messages,"next");
  assert.ok(byCount.length<2000);assert.ok(historyBytes(byCount)<CONTEXT_TARGET_BYTES);
});
test("manual compact saves a separate archive, never replays any file operation, and no-op does not duplicate archive",async t=>{
  const {s,w,store}=await fixture(t);fill(s,5,4000);
  await writeFile(path.join(w.root,"app.txt"),"untouched");await store.save(s);
  const before=structuredClone(s.messages);
  const r=await compactSession(s,2,store);
  assert.equal((await store.list()).length,2);
  assert.deepEqual((await store.load(r.archiveId)).messages,before);
  assert.equal(await readFile(path.join(w.root,"app.txt"),"utf8"),"untouched");
  assert.equal((await compactSession(s,10,store)).removed,0);
  assert.equal((await store.list()).length,2);
});
test("stale loaded copies cannot erase newer messages, even after React-style spread and reopening store",async t=>{
  const {s,store,root}=await fixture(t);await store.save(s);
  const left={...await store.load(s.id)},right={...await store.load(s.id)};
  left.messages.push({role:"user",content:"newer"});await store.save(left);
  right.messages.push({role:"user",content:"stale"});
  const reopened=await Sessions.open(s.workspace,path.join(root,"state"));
  await assert.rejects(reopened.save(right),/changed since it was loaded/);
  assert.equal((await reopened.load(s.id)).messages.at(-1).content,"newer");
  const renamed=await reopened.rename(s.id,"New title");
  await assert.rejects(store.save(left),/changed since/);
  renamed.messages.push({role:"assistant",content:"new answer"});await store.save({...renamed});
  assert.equal((await store.load(s.id)).title,"New title");
  assert.equal((await store.load(s.id)).messages.at(-1).content,"new answer");
});
test("stale session aborts before provider requests or approvals",async t=>{
  const {w,s,store}=await fixture(t);await store.save(s);const stale=await store.load(s.id);
  await store.rename(s.id,"Other window changed this");
  let requests=0,approvals=0;
  await assert.rejects(new Agent(stub(async()=>{requests++;return reply([],"done");}),new Registry(w,async()=>{approvals++;return true;},x=>x),stale,store,()=>{}).turn("Try a stale turn"),/changed since/);
  assert.equal(requests,0);assert.equal(approvals,0);
});
test("interrupted multi-tool batch retains completed real tool results, discards pending; name mismatch refused",async t=>{
  const {s,store}=await fixture(t);const a=call("read_file",{path:"a"},"a"),b=call("write_file",{path:"b",content:"never"},"b");
  s.messages.push({role:"user",content:"task"},{role:"assistant",content:"inspect",tools:[a,b]},{role:"tool",name:"read_file",id:"a",content:"actual evidence"});
  await store.save(s);const recovered=await store.load(s.id);
  assert.equal(recovered.interrupted,true);
  assert.deepEqual(recovered.messages.at(-2).tools,[a]);assert.equal(recovered.messages.at(-1).content,"actual evidence");
  const malformed=s.messages.map(m=>m.role==="tool"?{...m,name:"write_file"}:m);
  assert.throws(()=>validatedHistory(malformed),/Unexpected saved tool result/);
});
test("over-budget batch stops before any write and retains interrupted session",async t=>{
  const {w,s,store}=await fixture(t);const calls=[call("write_file",{path:"first.txt",content:"yes"},"first"),call("write_file",{path:"second.txt",content:"no"},"second")];
  let approvals=0;
  const result=await new Agent(stub(async()=>reply(calls)),new Registry(w,async()=>{approvals++;return true;},x=>x),s,store,()=>{},{...turnBudget({}),maxCalls:1}).turn("make first only");
  assert.equal(result.ok,false);assert.equal(approvals,0);await assert.rejects(w.read("first.txt"));await assert.rejects(w.read("second.txt"));
  const loaded=await store.load(s.id);assert.equal(loaded.interrupted,true);
  assert.equal(loaded.journal.length,0);assert.ok(!loaded.messages.some(m=>m.role==="tool"));
});
test("oversized serialized tool batch rejected before a single approval or effect",async t=>{
  const {s,w}=await fixture(t);
  const calls=Array.from({length:11},(_,i)=>call("write_file",{path:"f"+i+".txt",content:"x".repeat(55000)},"call"+i));
  let approvals=0;const result=await new Agent(stub(async()=>reply(calls)),new Registry(w,async()=>{approvals++;return true;},x=>x),s,undefined,()=>{}).turn("write");
  assert.equal(result.ok,false);assert.match(result.reason,/arguments exceed remaining/);assert.equal(approvals,0);assert.deepEqual((await w.list(".")).files,[]);
});
test("JSON-escaped response bytes are enforced exactly, not plain text length",async t=>{
  const {s,w}=await fixture(t);const response="\n".repeat(270000);
  const result=await new Agent(stub(async()=>reply([],response)),new Registry(w,async()=>true,x=>x),s,undefined,()=>{}).turn("respond");
  assert.equal(result.ok,false);assert.match(result.reason,/context budget/);
  assert.ok(contextBytes(s)<=LIMITS.contextBytes);
});
test("result clipping leaves headroom for final answer; exact bytes and Unicode pairing",async t=>{
  const {s,w}=await fixture(t);fill(s,1,480*1024);
  await writeFile(path.join(w.root,"large.txt"),"é".repeat(30000));
  let requests=0;const events=[];
  const result=await new Agent(stub(async(messages)=>{
    assert.ok(historyBytes(messages)<=LIMITS.contextBytes);
    if(++requests===1)return reply([call("read_file",{path:"large.txt"},"large")]);
    assert.match(messages.at(-1).content,/Tool output truncated/);
    assert.ok(historyBytes(messages)<=LIMITS.contextBytes-RESULT_HEADROOM_BYTES);
    return reply([],"Done.");
  }),new Registry(w,async()=>true,x=>x),s,undefined,e=>events.push(e)).turn("read");
  assert.equal(result.ok,true);assert.equal(requests,2);assert.ok(events.some(e=>e.type==="warning"&&e.text.includes("shortened")));
  assert.equal(result.toolOutcomes.ok,1);assert.ok(contextBytes(s)<=LIMITS.contextBytes);
  const message=fitToolResult("id","name","🙂\n".repeat(500),300);
  assert.ok(1+Buffer.byteLength(JSON.stringify(message))<=300);
  assert.doesNotMatch(message.content,/[\uD800-\uDFFF]/u);
});
test("archived context stays bound to original provider and workspace",async t=>{
  const {s,store,root}=await fixture(t);fill(s);await store.save(s);
  const report=await beginTurn(s,"Continue",store),archived=await store.load(report.archiveId);
  assert.equal(archived.provider,s.provider);assert.equal(archived.endpointIdentity,s.endpointIdentity);
  const other=await Sessions.open(path.join(root,"other"),path.join(root,"state"));
  await assert.rejects(other.load(report.archiveId),/not found/);
});
