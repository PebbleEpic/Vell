import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {Agent} from "../dist/core/agent.js";
import {freshSession,Sessions} from "../dist/core/session.js";
import {Workspace} from "../dist/tools/workspace.js";
import {Registry} from "../dist/tools/registry.js";
import {turnBudget} from "../dist/core/budgets.js";
const tool=(name,args,id="same")=>({id,name,arguments:JSON.stringify(args)});
const fixture=async(t,approve=async()=>true)=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),"vell-life-"));t.after(()=>rm(dir,{recursive:true,force:true}));
 const w=await Workspace.create(dir);return {w,registry:new Registry(w,approve,x=>x),s:freshSession(dir,"mock","m","agent"),events:[]};
};
const provider=(fn)=>({name:"mock",model:"m",listModels:async()=>[],complete:fn});
const request=(...tools)=>({text:"",tools,finish:"tools"});
const stop={text:"Done",tools:[],finish:"stop"};
const run=(f,p,budget)=>new Agent(provider(p),f.registry,f.s,undefined,e=>f.events.push(e),budget).turn("test lifecycle");
test("tool lifecycle is causal, durations measured and reused wire IDs have unique UI IDs",async t=>{
 const f=await fixture(t); await writeFile(path.join(f.w.root,"a.txt"),"hello");
 let step=0;
 const result=await run(f,async()=>++step===1?request(tool("read_file",{path:"a.txt"})):step===2?request(tool("list_files",{path:"."})):stop);
 assert.equal(result.ok,true);
 const tools=f.events.filter(e=>e.type==="tool");
 assert.deepEqual(tools.map(e=>e.phase),["proposed","awaiting_approval","running","done","proposed","running","done"]);
 assert.equal(new Set(tools.map(e=>e.id)).size,2);
 assert.ok(tools.filter(e=>e.phase==="done").every(e=>Number.isFinite(e.durationMs)&&e.durationMs>=0));
 const store=await Sessions.open(f.w.root,path.join(f.w.root,"state"));await store.save(f.s);
 assert.ok((await store.load(f.s.id)).journal.every(j=>typeof j.durationMs==="number"));
});
test("failed process exit is not presented as success",async t=>{
 const f=await fixture(t);const r=await f.registry.invoke(tool("run_command",{argv:[process.execPath,"-e","console.error('real failure');process.exit(7)"]}));
 assert.equal(r.status,"error");assert.equal(JSON.parse(r.content).status,7);assert.match(r.content,/real failure/);
});
test("repeat denial and canonical identical calls halt without multiple approvals",async t=>{
 let approvals=0;const f=await fixture(t,async()=>{approvals++;return false});await writeFile(path.join(f.w.root,"a.txt"),"original");
 let n=0;const r=await run(f,async()=>request(tool("edit_file",++n===1?{path:"a.txt",old:"original",new:"changed"}:{new:"changed",path:"a.txt",old:"original"})));
 assert.equal(r.ok,false);assert.match(r.reason,/Repeated denied/);assert.equal(approvals,1);assert.equal(await f.w.read("a.txt"),"original");
});
test("read-only loop and call budget stop provider churn",async t=>{
 const f=await fixture(t);const r=await run(f,async()=>request(tool("list_files",{path:"."})));
 assert.equal(r.ok,false);assert.match(r.reason,/identical tool loop/);assert.equal(f.s.journal.length,3);
 const g=await fixture(t);const limited=await run(g,async()=>request(tool("list_files",{path:"."}),tool("get_plan",{},"other")),{...turnBudget({}),maxCalls:1});
 assert.equal(limited.ok,false);assert.match(limited.reason,/call budget/);assert.equal(g.s.journal.length,0);
});
test("reported token cap prevents side effects; unknown arguments fail closed",async t=>{
 const f=await fixture(t);const r=await run(f,async()=>({...request(tool("write_file",{path:"a.txt",content:"no"})),usage:{input:10,output:1}}),{...turnBudget({}),maxReportedTokens:10});
 assert.equal(r.ok,false);assert.match(r.reason,/token budget/);await assert.rejects(f.w.read("a.txt"));
 assert.equal((await f.registry.invoke(tool("list_files",{path:".",unused:1}))).status,"error");
 assert.throws(()=>turnBudget({VELL_MAX_STEPS:"0"}));assert.throws(()=>turnBudget({VELL_MAX_WALL_MS:"100"}));
});
test("cancel before approval resolves is classified cancelled; no write",async t=>{
 const c=new AbortController();const f=await fixture(t,async()=>{c.abort();return true;});
 const r=await f.registry.invoke(tool("write_file",{path:"a.txt",content:"no"}),c.signal);
 assert.equal(r.status,"cancelled");await assert.rejects(f.w.read("a.txt"));
});
test("Agent delegates actual isolated provider turns and charges child usage",async t=>{
 const f=await fixture(t);await writeFile(path.join(f.w.root,"a.txt"),"evidence");
 let calls=0;
 const r=await run(f,async (messages,schemas)=>{
  calls++;
  if(calls===1)return request(tool("delegate",{role:"explorer",task:"Map a.txt"}));
  if(calls===2){assert.match(messages[0].content,/delegated read-only/);assert.equal(messages.length,2);assert.equal(schemas.some(s=>s.name==="write_file"),false);return {...request(tool("read_file",{path:"a.txt"},"child")),usage:{input:5,output:2}};}
  if(calls===3){assert.match(messages.at(-1).content,/evidence/);return {...stop,text:"Inspected a.txt.",usage:{input:7,output:3}};}
  assert.match(messages.at(-1).content,/Inspected a.txt/);assert.match(messages.at(-1).content,/"role":"explorer"/);return stop;
 });
 assert.equal(r.ok,true);assert.equal(calls,4);assert.equal(r.inputTokens,12);assert.equal(r.outputTokens,5);assert.ok(f.events.some(e=>e.phase==="running"&&e.detail.includes("explorer")));
});
test("specialist truncates execution before next request when shared reported token budget is reached",async t=>{
 const f=await fixture(t);let requests=0;
 const result=await run(f,async()=>++requests===1?request(tool("delegate",{role:"reviewer",task:"Inspect code"})):{...request(tool("list_files",{path:"."},"child")),usage:{input:20,output:3}},{...turnBudget({}),maxReportedTokens:20});
 assert.equal(result.ok,false);assert.equal(requests,2);assert.equal(result.inputTokens,20);assert.match(result.reason,/budget/);
});
test("repository tool keeps cache within same workspace and requires read approval",async t=>{
 const f=await fixture(t);await writeFile(path.join(f.w.root,"app.ts"),"export function launch() {}");
 const q=tool("search_repository",{query:"launch",directory:".",kind:"symbol"});
 const first=await f.registry.invoke(q);assert.equal(first.status,"ok");const a=JSON.parse(first.content);assert.equal(a.hits[0].name,"launch");assert.equal(a.stats.read,1);
 const second=await new Registry(f.w,async()=>true,x=>x).invoke(q);assert.equal(JSON.parse(second.content).stats.read,0);
 assert.equal((await new Registry(f.w,async()=>false,x=>x).invoke(q)).status,"denied");
});
test("read-only mode rejects an entire mixed batch before any approval or filesystem effect",async t=>{
 let approvals=0;const f=await fixture(t,async()=>{approvals++;return true;});f.s.mode="read-only";await writeFile(path.join(f.w.root,"a.txt"),"safe");
 const result=await run(f,async(_m,tools)=>{
  assert.ok(tools.some(s=>s.name==="read_file"));assert.ok(!tools.some(s=>s.name==="write_file"||s.name==="run_command"));
  return request(tool("read_file",{path:"a.txt"}),tool("write_file",{path:"a.txt",content:"bad"},"write"));
 });
 assert.equal(result.ok,false);assert.equal(approvals,0);assert.equal(await f.w.read("a.txt"),"safe");
 const store=await Sessions.open(f.w.root,path.join(f.w.root,"state"));await store.save(f.s);assert.equal((await store.load(f.s.id)).mode,"read-only");
});

test("whole native batch is validated before any proposed journal row, approval, or effect",async t=>{
 let approvals=0;const f=await fixture(t,async()=>{approvals++;return true;});
 const r=await run(f,async()=>request(tool("write_file",{path:"a.txt",content:"should-not-write"}),tool("read_file",{path:123},"bad")));
 assert.equal(r.ok,false);assert.equal(f.s.journal.length,0);assert.equal(approvals,0);await assert.rejects(f.w.read("a.txt"));
 assert.ok(!f.events.some(e=>e.type==="tool"));
});
test("duplicate and denied operations reject the entire later batch before unrelated effects",async t=>{
 let approvals=0;const f=await fixture(t,async()=>{approvals++;return false;});await writeFile(path.join(f.w.root,"a.txt"),"original");
 let n=0;const r=await run(f,async()=>++n===1?request(tool("edit_file",{path:"a.txt",old:"original",new:"changed"})):
 request(tool("write_file",{path:"b.txt",content:"bad"},"other"),tool("edit_file",{new:"changed",old:"original",path:"a.txt"},"retry")));
 assert.equal(r.ok,false);assert.match(r.reason,/Repeated denied/);assert.equal(approvals,1);assert.equal(f.s.journal.length,1);await assert.rejects(f.w.read("b.txt"));
 const g=await fixture(t,async()=>{assert.fail("duplicate batch requested approval");});
 const duplicate=await run(g,async()=>request(tool("write_file",{path:"x",content:"same"}),tool("write_file",{content:"same",path:"x"},"different")));
 assert.equal(duplicate.ok,false);assert.match(duplicate.reason,/Duplicate operation/);assert.equal(g.s.journal.length,0);await assert.rejects(g.w.read("x"));
});
test("last reserved model request never launches unconsumable tool effects",async t=>{
 const f=await fixture(t,async()=>assert.fail("last request prompted for approval"));
 const r=await run(f,async()=>request(tool("write_file",{path:"a.txt",content:"not written"})),{...turnBudget({}),maxSteps:1});
 assert.equal(r.ok,false);assert.equal(r.steps,1);assert.match(r.reason,/request budget/);assert.equal(f.s.journal.length,0);await assert.rejects(f.w.read("a.txt"));
});
test("native and delegated model requests use one shared total request budget with final parent slot",async t=>{
 const f=await fixture(t);let calls=0;
 const r=await run(f,async(messages,schemas)=>{
  calls++;
  if(calls===1)return request(tool("delegate",{role:"explorer",task:"Review tree"}));
  if(calls===2){assert.match(messages[0].content,/delegated read-only/);return request(tool("list_files",{path:"."},"child"));}
  assert.equal(calls,3);assert.match(messages.at(-1).content,/Specialist could not complete|request budget/);return stop;
 },{...turnBudget({}),maxSteps:3});
 assert.equal(r.ok,true);assert.equal(r.steps,3);assert.equal(calls,3);
});
test("parent call reservations leave no child tool slots when budget is exhausted",async t=>{
 const f=await fixture(t);let req=0;
 const r=await run(f,async(messages)=>{
  if(++req===1)return request(tool("delegate",{role:"explorer",task:"Review"}),tool("get_plan",{},"next"));
  if(req===2)return request(tool("list_files",{path:"."},"child"));
  assert.match(JSON.stringify(messages),/Shared tool call budget reached/);return stop;
 },{...turnBudget({}),maxCalls:2});
 assert.equal(r.ok,true);assert.equal(f.s.journal.length,2);assert.equal(req,3);assert.equal(r.toolOutcomes.error,1);
});
test("completed intermediate result survives interrupted multi-call batch without replay",async t=>{
 const f=await fixture(t);const store=await Sessions.open(f.w.root,path.join(f.w.root,"state"));const stopSignal=new AbortController();let providerCalls=0;
 const p=provider(async()=>{providerCalls++;return request(tool("write_file",{path:"first.txt",content:"approved"}, "first"),tool("write_file",{path:"second.txt",content:"never"}, "second"));});
 const r=await new Agent(p,f.registry,f.s,store,e=>{f.events.push(e);if(e.type==="tool"&&e.phase==="done")stopSignal.abort();}).turn("archive completed evidence",stopSignal.signal);
 assert.equal(r.ok,false);assert.equal(providerCalls,1);assert.equal(await f.w.read("first.txt"),"approved");await assert.rejects(f.w.read("second.txt"));
 const loaded=await store.load(f.s.id);assert.equal(loaded.interrupted,true);assert.ok(!loaded.messages.some(m=>m.role==="assistant"&&m.tools?.some(x=>x.id==="second")));
 assert.equal(loaded.journal.length,1);assert.equal(loaded.journal[0].status,"ok");assert.equal(loaded.toolEvidence.length,1);
 assert.match(await store.toolEvidence(loaded,loaded.toolEvidence[0]),/Wrote first.txt/);
});
