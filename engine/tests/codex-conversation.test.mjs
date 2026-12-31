import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,readFile,rm} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {runManaged,CodexConversation} from "../dist/external/runtime.js";
import {ExternalStore} from "../dist/external/store.js";
import {ExternalPublicText,externalCredentials} from "../dist/external/public-text.js";
const POSIX={skip:process.platform==="win32"?"Fixture uses a POSIX executable; no native Windows CLI coverage":false};
const ID="12345678-1234-4000-8000-123456789abc",OTHER="12345678-1234-4000-8000-123456789abd";
const secret="test-key-PRIVATE-split-fixture";
async function setup(t){
 const root=await mkdtemp(path.join(os.tmpdir(),"vell-thread-"));t.after(()=>rm(root,{recursive:true,force:true}));
 const cwd=path.join(root,"work");await mkdir(cwd);
 const exe=path.join(root,"codex-fixture.mjs"),calls=path.join(root,"calls.jsonl"),scratch=path.join(root,"provider.json");
 const fixture=`
import fs from "node:fs";
const args=process.argv.slice(2),prompt=fs.readFileSync(0,"utf8");
fs.appendFileSync(calls,JSON.stringify({args,prompt,cwd:process.cwd()})+"\\n");
const native=!args.includes("--ephemeral"),resume=args.includes("resume"),thread=prompt==="mismatch"?other:uuid;
const emit=e=>console.log(JSON.stringify(e));
if(resume&&(args.at(-2)!==uuid||!fs.existsSync(scratch)))process.exit(14);
emit({type:"thread.started",thread_id:thread});emit({type:"turn.started"});
const item=(phase,text)=>emit({type:"item."+phase,item:{type:"agent_message",phase:"final_answer",id:"m1",text}});
if(prompt==="stall"){await new Promise(r=>setTimeout(r,2500));process.exit(11);}
if(prompt==="secret"||prompt==="fail-secret"){
 item("started","Output: "+key.slice(0,11));
 if(prompt==="fail-secret"){emit({type:"turn.failed",error:{message:"opaque"}});process.exit(1);}
 item("updated","Output: "+key);item("completed","Output: "+key);
}else{
 const answer=resume?"Recall: "+JSON.parse(fs.readFileSync(scratch,"utf8")):"Accepted "+prompt;
 if(native&&!resume)fs.writeFileSync(scratch,JSON.stringify(prompt));
 item("completed",answer);
}
emit({type:"turn.completed",usage:{input_tokens:18,output_tokens:3}});
`;
 await writeFile(exe,"#!/usr/bin/env node\nconst calls="+JSON.stringify(calls)+",scratch="+JSON.stringify(scratch)+",uuid="+JSON.stringify(ID)+",other="+JSON.stringify(OTHER)+",key="+JSON.stringify(secret)+";\n"+fixture,{mode:0o700});
 const store=await ExternalStore.open(cwd,path.join(root,"state"));await store.setExecutable("codex",exe);
 const binding=await store.managedBinding("codex",exe),con=new CodexConversation();
 const make=(prompt,extra={})=>runManaged({store,cwd,provider:"codex",prompt,model:"fixture",timeoutMs:3000,expectedExecutable:exe,expectedBinding:binding,codexConversation:con,...extra});
 const log=async()=>JSON.parse("["+(await readFile(calls,"utf8")).trim().split("\n").join(",")+"]");
 return {root,cwd,exe,store,binding,con,make,log};
}
test("fresh by default; explicitly bound native turn resumes exactly one observed thread, not latest",POSIX,async t=>{
 const f=await setup(t);
 assert.equal((await f.make("no history",{codexConversation:undefined,save:false})).ok,true);
 const first=await f.make("lilac-712");const second=await f.make("what was it?");
 assert.equal(first.ok,true);assert.equal(second.ok,true);assert.equal(second.summary,"Recall: lilac-712");assert.equal(f.con.state,"ready");
 const [ephemeral,a,b]=await f.log();assert.ok(ephemeral.args.includes("--ephemeral"));assert.ok(!a.args.includes("--ephemeral"));assert.ok(!a.args.includes("resume"));assert.equal(a.cwd,f.cwd);
 assert.deepEqual(b.args.slice(0,6),["exec","--sandbox","read-only","-C",f.cwd,"resume"]);
 assert.deepEqual(b.args.slice(-2),[ID,"-"]);assert.equal(b.prompt,"what was it?");
 for(const r of [a,b]){assert.ok(!r.args.includes(r.prompt)&&!r.args.includes("--last")&&!r.args.includes("--all"));assert.ok(r.args.includes('approval_policy="never"'));}
 await f.con.close();assert.equal(f.con.state,"new");assert.equal((await f.make("clean")).summary,"Accepted clean");
});
test("wrong UUID fails before text output and leaves the thread blocked until reset",POSIX,async t=>{
 const f=await setup(t);await f.make("start");const events=[];
 const r=await f.make("mismatch",{onEvent:e=>events.push(e)});
 assert.equal(r.ok,false);assert.match(r.reason,/unexpected native thread/);assert.ok(!events.some(e=>e.type==="text"||e.type==="session"));
 assert.equal(f.con.state,"blocked");assert.equal((await f.make("must not spawn")).ok,false);assert.equal((await f.log()).length,2);
});
test("refuses unbound/resupplied threads, no-save persistence, and model or workspace swaps",POSIX,async t=>{
 const f=await setup(t);
 for(const extra of [{sessionId:ID},{effort:"high"},{expectedBinding:undefined},{save:false}])await assert.rejects(()=>f.make("bad",extra));
 assert.equal((await f.make("start")).ok,true);
 const other=path.join(f.root,"other");await mkdir(other);const otherStore=await ExternalStore.open(other,path.join(f.root,"other-state"));await otherStore.setExecutable("codex",f.exe);
 const b=await otherStore.managedBinding("codex",f.exe);
 assert.equal((await f.make("different workspace",{cwd:other,store:otherStore,expectedBinding:b})).ok,false);assert.equal(f.con.state,"blocked");
 await f.con.close();await f.make("restart");assert.equal((await f.make("different model",{model:"other"})).ok,false);
 assert.equal((await f.log()).length,2);
});
test("cancellation and overlapping turns never send an automatic second prompt",POSIX,async t=>{
 const f=await setup(t);const ctl=new AbortController();let ready;const started=new Promise(r=>ready=r);
 const active=f.make("stall",{signal:ctl.signal,onEvent:e=>{if(e.type==="session")ready();}});
 await Promise.race([started,active.then(()=>{throw Error("fixture stopped before session");})]);assert.equal(f.con.state,"busy");
 const overlap=await f.make("overlap");assert.equal(overlap.ok,false);assert.match(overlap.reason,/pending/);
 ctl.abort();assert.equal((await active).cancelled,true);assert.equal(f.con.state,"blocked");assert.equal((await f.log()).length,1);
});
test("split credential is absent from visible stream, result and journal; interrupted prefix discarded",POSIX,async t=>{
 const f=await setup(t),old=process.env.VELL_FIXTURE_API_KEY;process.env.VELL_FIXTURE_API_KEY=secret;
 t.after(()=>{if(old===undefined)delete process.env.VELL_FIXTURE_API_KEY;else process.env.VELL_FIXTURE_API_KEY=old;});
 for(const prompt of ["secret","fail-secret"]){
  const events=[];const r=await f.make(prompt,{codexConversation:undefined,onEvent:e=>events.push(e)});
  const visible=events.filter(e=>e.type==="text").map(e=>e.text).join("");
  assert.equal(visible,prompt==="secret"?"Output: [REDACTED]":"Output: ");
  assert.equal(r.ok,prompt==="secret");if(r.ok)assert.equal(r.summary,visible);
  const data=await f.store.loadRun(r.runId);assert.ok(!JSON.stringify([data,r,events]).includes(secret.slice(0,11)));
  assert.ok(data.transcript.some(row=>row.kind==="assistant"&&row.text===visible));
 }
});
test("multi-key stream at every split, including exact environmental scope and UTF-16 splits",()=>{
 const keys=externalCredentials({ALPHA_API_KEY:"alphakey1234",BETA_ACCESS_TOKEN:"betakey5678",VELL_API_KEY:"alphakey1234",UNRELATED:"not-a-key",HF_TOKEN:"short"});
 assert.deepEqual(keys,["alphakey1234","betakey5678"]);
 const source="🍇alphakey1234 + betakey5678: ready";
 for(let i=0;i<=source.length;i++){const g=new ExternalPublicText(keys);assert.equal(g.push(source.slice(0,i))+g.push(source.slice(i))+g.finish(true),"🍇[REDACTED] + [REDACTED]: ready");}
 for(const success of [true,false]){const g=new ExternalPublicText(keys);assert.equal(g.push("OK beta")+g.finish(success),success?"OK beta":"OK ");}
});
test("invalidated executable review never silently continues previous native history",POSIX,async t=>{
 const f=await setup(t);await f.make("start");
 await assert.rejects(()=>f.make("changed",{expectedExecutable:f.exe+"-different"}),/changed/);
 assert.equal(f.con.state,"blocked");
 assert.equal((await f.make("try again")).ok,false);assert.equal((await f.log()).length,1);
});
