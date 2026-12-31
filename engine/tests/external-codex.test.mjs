import test from "node:test";
import assert from "node:assert/strict";
import {writeFileSync} from "node:fs";
import {mkdtemp,mkdir,writeFile,readFile,chmod,rm,lstat} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {runCodex,codexStatus,codexExecArgs,codexLoginArgs} from "../dist/external/codex.js";

const fixtureSource=String.raw`
import fs from "node:fs";
const args=process.argv.slice(2);
if(args[0]==="--version"){
 fs.appendFileSync(record,JSON.stringify({args})+"\n");console.log("codex-cli 0.170.0");process.exit(0);
}
if(args[0]==="login"){
 fs.appendFileSync(record,JSON.stringify({args})+"\n");
 console.log("auth-status-secret-sentinel");console.error("diagnostic-secret-sentinel");
 process.exit(mode==="signed-out"?1:0);
}
const prompt=fs.readFileSync(0,"utf8");
fs.appendFileSync(record,JSON.stringify({args,prompt,cwd:process.cwd(),keyInherited:Boolean(process.env.OPENAI_API_KEY||process.env.ANTHROPIC_API_KEY)})+"\n");
const event=(obj)=>process.stdout.write(JSON.stringify(obj)+"\n");
const item=(phase,detail)=>event({type:"item."+phase,item:detail});
console.error("diagnostic-secret-sentinel");
if(mode==="invalid"){process.stdout.write("not JSON\n");process.exit(0);}
if(mode==="oversized"){process.stdout.write("x".repeat(300000),()=>process.exit(0));}
else if(mode==="stderr-limit"){process.stderr.write("x".repeat(2200000));setTimeout(()=>{},2000); }
else{
 event({type:"thread.started",thread_id:"fixture-thread"});
 event({type:"turn.started"});
 if(mode==="delayed"||mode==="revised"){
  item("started",{id:"public1",type:"agent_message",phase:"commentary",text:"Checking "});
  item("updated",{id:"public1",type:"agent_message",phase:"commentary",text:"Checking workspace"});
  item("completed",{id:"public1",type:"agent_message",phase:"commentary",text:"Checking workspace"});
  item("started",{id:"answer1",type:"agent_message",phase:"final_answer",text:"Hello "});
  if(mode==="revised"){item("updated",{id:"answer1",type:"agent_message",phase:"final_answer",text:"Different"});}
  else{
    const gate=record+".go";
    const until=Date.now()+4000;
    while(!fs.existsSync(gate)&&Date.now()<until)await new Promise(r=>setTimeout(r,10));
    if(!fs.existsSync(gate)){process.exit(9);}
    item("updated",{id:"answer1",type:"agent_message",phase:"final_answer",text:"Hello world"});
    item("completed",{id:"answer1",type:"agent_message",phase:"final_answer",text:"Hello world!"});
    event({type:"turn.completed",usage:{input_tokens:40,output_tokens:12}});
  }
  process.exit(0);
 }
 if(mode==="unknown"){event({type:"future.event"});process.exit(0);}
 if(mode==="forbidden"){item("completed",{id:"file1",type:"file_change",status:"completed",changes:[]});process.exit(0);}
 if(mode==="stall"){setTimeout(()=>{fs.appendFileSync(record,"unexpected-late-effect\n");process.exit(0);},1500);}
 else if(mode==="failure"){event({type:"turn.failed",error:{message:"never expose secret sentinel"}});process.exit(1);}
 else{
 item("started",{id:"cmd1",type:"command_execution",status:"in_progress",command:"do not reveal",aggregated_output:"hidden-output-sentinel",exit_code:null});
 item("completed",{id:"cmd1",type:"command_execution",status:"completed",command:"do not reveal",aggregated_output:"hidden-output-sentinel",exit_code:0});
 item("completed",{id:"reason1",type:"reasoning",text:"never display reasoning sentinel"});
 if(mode!=="no-answer"){
  const output=Buffer.from(JSON.stringify({type:"item.completed",item:{id:"answer1",type:"agent_message",phase:"final_answer",text:"Fixture café result"}})+"\n");
  const split=output.indexOf(Buffer.from([0xc3,0xa9]))+1;
  process.stdout.write(output.subarray(0,split));
  process.stdout.write(output.subarray(split));
 }
 if(mode!=="no-turn")event({type:"turn.completed",usage:{input_tokens:40,output_tokens:12,cached_input_tokens:9}});
 if(mode==="after-turn")event({type:"turn.started"});
 process.exitCode=mode==="bad-exit"?1:0;
 }
}
`;

async function fixture(t,mode="normal"){
 const root=await mkdtemp(path.join(os.tmpdir(),"vell-codex-"));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const cwd=path.join(root,"workspace"),executable=path.join(root,"codex-fixture.mjs"),record=path.join(root,"record.jsonl");
 await mkdir(cwd);
 await writeFile(executable,"#!/usr/bin/env node\nconst mode="+JSON.stringify(mode)+";const record="+JSON.stringify(record)+";\n"+fixtureSource,{mode:0o700});await chmod(executable,0o700);
 return {root,cwd,executable,record};
}
const linuxTest={skip:process.platform==="win32"?"fixture uses POSIX executable shebang; native Windows Codex not verified":false};

test("fixed Codex argv uses documented read-only/ephemeral stdin request and safe login commands",()=>{
 const args=codexExecArgs("fixture-model");
 assert.equal(args[0],"exec");assert.equal(args.at(-1),"-");
 assert.ok(args.includes("--json"));assert.deepEqual(args.slice(args.indexOf("--sandbox"),args.indexOf("--sandbox")+2),["--sandbox","read-only"]);
 assert.ok(args.includes("--ignore-user-config"));assert.ok(args.includes("--ephemeral"));assert.ok(args.includes("multi_agent"));assert.ok(args.includes("multi_agent_v2"));assert.ok(args.includes('web_search="disabled"'));
 assert.ok(!args.includes("--trust")&&!args.includes("--dangerously-bypass-approvals-and-sandbox")&&!args.includes("--ignore-rules"));
 assert.throws(()=>codexExecArgs("--danger-full-access"),/Invalid/);
 assert.deepEqual(codexLoginArgs(),["login"]);assert.deepEqual(codexLoginArgs(true),["login","--device-auth"]);
});
test("real Codex-compatible subprocess streams completed answer, usage and labeled tool events via stdin",linuxTest,async t=>{
 const f=await fixture(t),events=[];
 const old=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY="test-only-sensitive";t.after(()=>{if(old===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=old;});
 const prompt="--dangerously-bypass-approvals-and-sandbox \n ordinary literal prompt from stdin";
 const r=await runCodex({...f,prompt,model:"fixture-model",timeoutMs:1000,onEvent:e=>events.push(e)});
 assert.deepEqual(r,{ok:true,summary:"Fixture café result",exitCode:0,sessionId:"fixture-thread",usage:{input:40,output:12,cachedInput:9}});
 const actual=JSON.parse((await readFile(f.record,"utf8")).trim());
 assert.equal(actual.prompt,prompt);assert.equal(actual.cwd,await import("node:fs/promises").then(fs=>fs.realpath(f.cwd)));assert.deepEqual(actual.args,codexExecArgs("fixture-model"));assert.equal(actual.keyInherited,false);
 assert.ok(events.some(e=>e.type==="tool"&&e.status==="completed"));
 assert.ok(events.some(e=>e.type==="session"&&e.id==="fixture-thread"));
 assert.ok(events.some(e=>e.type==="usage"&&e.usage.input===40));
 assert.doesNotMatch(JSON.stringify(events),/hidden-output|never display reasoning|diagnostic-secret/);
});
test("official status probes do not expose diagnostic or auth output and are never implicit run preflight",linuxTest,async t=>{
 const f=await fixture(t);
 const status=await codexStatus(f.executable,f.cwd);
 assert.equal(status.available,true);assert.equal(status.version,"0.170.0");assert.equal(status.authenticated,true);
 assert.doesNotMatch(JSON.stringify(status),/auth-status-secret|diagnostic-secret/);
 const log=(await readFile(f.record,"utf8")).trim().split("\n").map(x=>JSON.parse(x));
 assert.deepEqual(log.map(x=>x.args),[["--version"],["login","status"]]);
 const out=await fixture(t,"signed-out");assert.equal((await codexStatus(out.executable,out.cwd)).authenticated,false);
});
test("truncation, invalid JSON, unknown and unexpected effect events fail closed",linuxTest,async t=>{
 for(const [mode,reason] of [["invalid",/Malformed/],["oversized",/exceeds/],["unknown",/Unknown Codex event/],["forbidden",/outside the requested/],["stderr-limit",/exceeds/]]){
  const f=await fixture(t,mode);const r=await runCodex({...f,prompt:"test",timeoutMs:1000});
  assert.equal(r.ok,false,mode);assert.match(r.reason,reason,mode);
 }
});
test("success requires process exit zero, completed turn and actual final message",linuxTest,async t=>{
 for(const mode of ["no-answer","no-turn","bad-exit","after-turn","failure"]){
  const f=await fixture(t,mode);const r=await runCodex({...f,prompt:"test",timeoutMs:1000});
  assert.equal(r.ok,false,mode);assert.ok(r.reason,mode);
  assert.doesNotMatch(JSON.stringify(r),/diagnostic-secret|never expose secret/);
 }
});
test("timeouts and cancellation stop the child without retry",linuxTest,async t=>{
 const f=await fixture(t,"stall");
 const timeout=await runCodex({...f,prompt:"test",timeoutMs:500});assert.equal(timeout.ok,false);assert.match(timeout.reason,/timed out/);
 const g=await fixture(t,"stall"),ac=new AbortController();
 const r=await runCodex({...g,prompt:"test",timeoutMs:3000,signal:ac.signal,onEvent:e=>{if(e.type==="session")ac.abort();}});
 assert.equal(r.ok,false);assert.equal(r.cancelled,true);
 for(const x of [f,g]){const log=await readFile(x.record,"utf8");assert.equal(log.trim().split("\n").length,1);assert.doesNotMatch(log,/unexpected-late-effect/);}
});
test("invalid inputs and project-controlled executables fail before launching",linuxTest,async t=>{
 const f=await fixture(t);
 for(const request of [{...f,prompt:"test",model:"--trust"},{...f,prompt:"\0"},{...f,prompt:"x".repeat(65537)},{...f,prompt:"test",executable:"codex"},{...f,prompt:"test",timeoutMs:0}]){
   assert.equal((await runCodex(request)).ok,false);
 }
 const inside=path.join(f.cwd,"codex");await writeFile(inside,"#!/bin/sh\nexit 0",{mode:0o700});
 assert.match((await runCodex({...f,executable:inside,prompt:"test"})).reason,/outside the workspace/);
 await assert.rejects(lstat(f.record),{code:"ENOENT"});
});

test("public Codex commentary and incremental snapshots arrive while subprocess is still running; completion deduplicated",linuxTest,async t=>{
 const f=await fixture(t,"delayed"),events=[];let settled=false;
 const result=await runCodex({...f,prompt:"live",timeoutMs:5000,onEvent:e=>{events.push(e);if(e.type==="text"&&e.text==="Hello "){assert.equal(settled,false);writeFileSync(f.record+".go","ready");}}}).finally(()=>{settled=true;});
 assert.equal(result.ok,true,result.reason);
 assert.equal(result.summary,"Hello world!");
 assert.equal(events.filter(e=>e.type==="text"&&e.id==="public1").map(e=>e.text).join(""),"Checking workspace");
 assert.equal(events.filter(e=>e.type==="text"&&e.id==="answer1").map(e=>e.text).join(""),"Hello world!");
});
test("revised Codex public snapshot cannot falsely complete an already displayed response",linuxTest,async t=>{
 const f=await fixture(t,"revised"),events=[];const r=await runCodex({...f,prompt:"live",timeoutMs:5000,onEvent:e=>events.push(e)});
 assert.equal(r.ok,false);assert.match(r.reason,/revised/);assert.ok(events.some(e=>e.type==="text"&&e.text==="Hello "));
 assert.ok(!events.some(e=>e.type==="text"&&e.text==="Different"));
});

test("failed managed turn preserves bounded public partial response for inspection but does not mark completion",linuxTest,async t=>{
 const f=await fixture(t,"revised");
 const {ExternalStore}=await import("../dist/external/store.js"),{runManaged}=await import("../dist/external/runtime.js");
 const store=await ExternalStore.open(f.cwd,path.join(f.root,"state"));await store.setExecutable("codex",f.executable);
 const result=await runManaged({store,cwd:f.cwd,provider:"codex",prompt:"live",timeoutMs:3000});
 assert.equal(result.ok,false);const run=await store.loadRun(result.runId);assert.equal(run.status,"failed");
 assert.ok(run.transcript.some(e=>e.kind==="event"&&e.text.includes("Incomplete turn")));
 assert.ok(run.transcript.some(e=>e.kind==="assistant"&&e.text.includes("Hello ")));
});
