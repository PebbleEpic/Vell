import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,copyFile,chmod,rm,readFile,access} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {runOpenCode,opencodeStatus} from "../dist/external/opencode.js";
import {runManaged} from "../dist/external/runtime.js";
import {ExternalStore} from "../dist/external/store.js";
const fixture=fileURLToPath(new URL("./fixtures/opencode-acp.cjs",import.meta.url));
async function setup(t){const root=await mkdtemp(path.join(os.tmpdir(),"vell-acp-"));t.after(()=>rm(root,{recursive:true,force:true}));const cwd=path.join(root,"project"),executable=path.join(root,"opencode");await mkdir(cwd);await copyFile(fixture,executable);await chmod(executable,0o700);return {root,cwd,executable};}
const posix={skip:process.platform==="win32"};
test("real ACP subprocess negotiates, selects advertised model and effort, reports usage without thoughts, resumes same session",posix,async t=>{
 const f=await setup(t),events=[];
 const status=await opencodeStatus(f.executable,f.cwd);assert.equal(status.available,true);assert.equal(status.authenticated,undefined);
 const result=await runOpenCode({...f,prompt:"first",model:"fixture/other",effort:"high",onEvent:e=>events.push(e)});
 assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.summary,"Fixture response · fixture/other · high");assert.equal(result.exitCode,0);assert.deepEqual(result.usage,{input:17,output:8});assert.equal(result.sessionId,"ses_fixture");assert.ok(events.some(e=>e.type==="models"&&e.models.some(m=>m.id==="fixture/other")));assert.doesNotMatch(JSON.stringify(events),/NEVER_DISPLAY/);
 const next=await runOpenCode({...f,prompt:"followup",sessionId:result.sessionId});assert.equal(next.ok,true);assert.equal(next.summary,"resumed first");
 const bad=await runOpenCode({...f,prompt:"no send",model:"not-advertised"});assert.equal(bad.ok,false);assert.match(bad.reason,/advertise requested model/);
});
test("ACP permission requests are reviewed once with exact operation metadata and default rejected; no remembered approval",posix,async t=>{
 const f=await setup(t),events=[],reviews=[];
 let denied=await runOpenCode({...f,prompt:"deny",onEvent:e=>events.push(e),approve:async req=>{reviews.push(req);return false;}});
 assert.equal(denied.ok,true);assert.equal(denied.summary,"Permission denied");await assert.rejects(access(path.join(f.cwd,"fixture.txt")));
 let allowed=await runOpenCode({...f,prompt:"approve",onEvent:e=>events.push(e),approve:async req=>{reviews.push(req);return true;}});
 assert.equal(allowed.ok,true,JSON.stringify(allowed));assert.equal(allowed.summary,"Permission allowed");assert.equal(await readFile(path.join(f.cwd,"fixture.txt"),"utf8"),"approved");
 assert.equal(reviews.length,2);assert.equal(reviews[0].risk,"write");assert.match(reviews[0].detail,/"path": "fixture.txt"/);assert.ok(events.some(e=>e.type==="tool"&&e.id==="one"&&e.status==="completed")); const meta=events.find(e=>e.type==="tool"&&e.id==="one"&&e.status==="completed");assert.equal(meta.target,"fixture.txt");assert.match(meta.detail,/Location: fixture.txt/);assert.match(meta.detail,/Raw input and output are not displayed/);assert.doesNotMatch(meta.detail,/"content"|rawInput|rawOutput/);
 await rm(path.join(f.cwd,"fixture.txt"));const noReview=await runOpenCode({...f,prompt:"deny"});assert.equal(noReview.summary,"Permission denied");await assert.rejects(access(path.join(f.cwd,"fixture.txt")));
});
test("ACP rejects unadvertised file callbacks, unrelated sessions, malformed and oversized frames; auth error actionable",posix,async t=>{
 const f=await setup(t),events=[];
 const callback=await runOpenCode({...f,prompt:"callback"});assert.equal(callback.summary,"Client callback denied");
 for(const [prompt,error] of [["foreign",/unrelated session/],["malformed",/Malformed/],["limit",/limit/],["auth fail",/auth login opencode/]]){
  const result=await runOpenCode({...f,prompt,timeoutMs:3000,onEvent:e=>events.push(e)});assert.equal(result.ok,false,JSON.stringify(result));assert.match(result.reason,error);
 }
 assert.doesNotMatch(JSON.stringify(events),/NEVER_DISPLAY/);
});
test("ACP cancellation and timeouts fail, journal is optional, external provider credentials never forwarded",posix,async t=>{
 const f=await setup(t),store=await ExternalStore.open(f.cwd,path.join(f.root,"state"));await store.setExecutable("opencode",f.executable);
 const timeout=await runOpenCode({...f,prompt:"timeout",timeoutMs:100});assert.equal(timeout.ok,false);assert.match(timeout.reason,/time limit/);
 const c=new AbortController();const result=await runOpenCode({...f,prompt:"cancel approval",signal:c.signal,approve:async(_req,signal)=>{c.abort();assert.ok(signal.aborted);return true;}});
 assert.equal(result.ok,false);assert.equal(result.cancelled,true);await assert.rejects(access(path.join(f.cwd,"fixture.txt")));
 await assert.rejects(runManaged({store,cwd:f.cwd,provider:"opencode",prompt:"first",save:false}),/interactive permission callback/);
 const old=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY="fixture-secret-not-forwarded";
 try{const result=await runManaged({store,cwd:f.cwd,provider:"opencode",prompt:"first",save:false,approve:async()=>false});assert.equal(result.ok,true,JSON.stringify(result));assert.equal((await store.listRuns()).length,0);}
 finally{if(old===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=old;}
});

test("persistent reviewed ACP reuses one child and handshake across turns; records protocol completion without an invented exit",posix,async t=>{
 const {OpenCodeConnection}=await import("../dist/external/runtime.js");
 const f=await setup(t),store=await ExternalStore.open(f.cwd,path.join(f.root,"state"));await store.setExecutable("opencode",f.executable);
 const binding=await store.managedBinding("opencode",f.executable),connection=new OpenCodeConnection(),events=[],reviews=[];
 t.after(()=>connection.close());
 const invoke=(prompt,sessionId,allow=false)=>runManaged({store,cwd:f.cwd,provider:"opencode",prompt,expectedBinding:binding,expectedExecutable:f.executable,connection,...(sessionId?{sessionId}:{}),approve:async r=>{reviews.push(r);return allow;},onEvent:e=>events.push(e)});
 const first=await invoke("first");assert.equal(first.ok,true,JSON.stringify(first));assert.equal(first.completion,"protocol");assert.equal(first.exitCode,null);
 const second=await invoke("followup",first.sessionId);assert.equal(second.ok,true,JSON.stringify(second));assert.equal(second.summary,"resumed first");
 const denied=await invoke("deny",first.sessionId);assert.equal(denied.summary,"Permission denied");
 const approved=await invoke("approve",first.sessionId,true);assert.equal(approved.summary,"Permission allowed");assert.equal(reviews.length,2);
 const log=async()=> (await readFile(path.join(f.cwd,".fixture-protocol-log"),"utf8")).trim().split("\n").map(JSON.parse);
 let records=await log();assert.equal(records.filter(x=>x.method==="spawn").length,1);assert.equal(records.filter(x=>x.method==="initialize").length,1);
 assert.equal(records.filter(x=>x.method==="session/new").length,1);assert.equal(records.filter(x=>x.method==="session/resume").length,0);
 assert.equal(records.filter(x=>x.method==="session/prompt").length,4);assert.equal(new Set(records.map(x=>x.pid)).size,1);
 // Control: the one-shot adapter must actually launch and negotiate again
 // for each explicitly submitted turn, unlike the reused process.
 const control=await setup(t);let sid;
 for(const prompt of ["first","followup","deny","approve"]){
  const r=await runOpenCode({...control,prompt,...(sid?{sessionId:sid}:{}),approve:async()=>prompt==="approve"});
  assert.ok(r.ok,JSON.stringify(r));sid=r.sessionId;
 }
 const controlLog=(await readFile(path.join(control.cwd,".fixture-protocol-log"),"utf8")).trim().split("\n").map(JSON.parse);
 assert.equal(controlLog.filter(x=>x.method==="spawn").length,4);
 assert.equal(controlLog.filter(x=>x.method==="initialize").length,4);
 assert.equal(controlLog.filter(x=>x.method==="session/resume").length,3);
 const journal=await store.loadRun(second.runId);assert.equal(journal.status,"completed");assert.equal(journal.completion,"protocol");assert.equal(journal.exitCode,null);
 assert.equal(events.filter(e=>e.type==="status"&&e.text.includes("Reusing")).length,3);
 await connection.close();records=await log();assert.equal(records.filter(x=>x.method==="close").length,1);
});
test("persistent ACP closes on idle/cancel and resumes only on next explicit prompt",posix,async t=>{
 const {OpenCodeConnection}=await import("../dist/external/runtime.js");
 const f=await setup(t),store=await ExternalStore.open(f.cwd,path.join(f.root,"state"));await store.setExecutable("opencode",f.executable);
 const binding=await store.managedBinding("opencode",f.executable),connection=new OpenCodeConnection(40);
 t.after(()=>connection.close());
 const invoke=(prompt,sessionId,signal,approve=async()=>false)=>runManaged({store,cwd:f.cwd,provider:"opencode",prompt,expectedBinding:binding,connection,...(sessionId?{sessionId}:{}),signal,approve});
 const first=await invoke("first");assert.equal(first.ok,true,JSON.stringify(first));await new Promise(r=>setTimeout(r,120));
 const second=await invoke("followup",first.sessionId);assert.equal(second.ok,true,JSON.stringify(second));assert.equal(second.summary,"resumed first");
 const c=new AbortController();const cancelled=await invoke("cancel approval",second.sessionId,c.signal,async()=>{c.abort();return true;});
 assert.equal(cancelled.ok,false);assert.equal(cancelled.cancelled,true);await assert.rejects(access(path.join(f.cwd,"fixture.txt")));
 const records=(await readFile(path.join(f.cwd,".fixture-protocol-log"),"utf8")).trim().split("\n").map(JSON.parse);
 assert.equal(records.filter(x=>x.method==="spawn").length,2);assert.equal(records.filter(x=>x.method==="initialize").length,2);
 assert.equal(records.filter(x=>x.method==="session/resume").length,1);assert.equal(records.filter(x=>x.method==="session/prompt").length,3);
 assert.ok(records.some(x=>x.method==="session/cancel"));assert.equal(records.filter(x=>x.method==="close").length,2);
});
test("persistent connection requires reviewed workspace binding; rejects replaced binary before sending another prompt",posix,async t=>{
 const {OpenCodeConnection}=await import("../dist/external/runtime.js");
 const {writeFile}=await import("node:fs/promises");
 const f=await setup(t),store=await ExternalStore.open(f.cwd,path.join(f.root,"state"));await store.setExecutable("opencode",f.executable);
 const binding=await store.managedBinding("opencode",f.executable),connection=new OpenCodeConnection();t.after(()=>connection.close());
 const options={store,cwd:f.cwd,provider:"opencode",prompt:"first",connection,approve:async()=>false,save:false};
 await assert.rejects(runManaged(options),/reviewed workspace binding/);
 const first=await runManaged({...options,expectedBinding:binding});assert.ok(first.ok);
 await writeFile(f.executable,(await readFile(f.executable,"utf8"))+"\n// replacement");
 const second=await runManaged({...options,expectedBinding:binding,sessionId:first.sessionId});assert.equal(second.ok,false);assert.match(second.reason,/changed/);
 const records=(await readFile(path.join(f.cwd,".fixture-protocol-log"),"utf8")).trim().split("\n").map(JSON.parse);
 assert.equal(records.filter(x=>x.method==="session/prompt").length,1);assert.equal(records.filter(x=>x.method==="spawn").length,1);assert.equal(records.filter(x=>x.method==="close").length,1);
});
test("ACP reports observed provider status and retry phases without private error payloads or raw skill contents",posix,async t=>{
 const f=await setup(t),events=[];
 for(const [status,pattern] of [[401,/authentication rejected/],[402,/payment required/],[403,/access forbidden/],[429,/rate or quota/],[503,/server failure/]]){
  const r=await runOpenCode({...f,prompt:"http "+status});assert.equal(r.ok,false);assert.match(r.reason,pattern);assert.doesNotMatch(JSON.stringify(r),/PRIVATE_PAYLOAD/);
 }
 const r=await runOpenCode({...f,prompt:"retry",onEvent:e=>events.push(e)});assert.ok(r.ok);
 assert.ok(events.some(e=>e.type==="status"&&e.text.includes("retry 2 scheduled")&&e.text.includes("429")));
 assert.ok(events.some(e=>e.type==="status"&&e.text.includes("retry starting")));
 assert.ok(events.some(e=>e.type==="status"&&e.text.includes("Prompt submitted")));
 const skill=await runOpenCode({...f,prompt:"skill",onEvent:e=>events.push(e)});assert.ok(skill.ok);
 assert.ok(events.some(e=>e.type==="tool"&&e.name==="Skill"&&e.target==="safe-skill"));
 assert.doesNotMatch(JSON.stringify(events),/PRIVATE_PAYLOAD/);
});

test("delayed ACP sends observed public text, plan, tool and context events before final completion",posix,async t=>{
 const f=await setup(t),events=[];let done=false;
 const pending=runOpenCode({...f,prompt:"delayed live",timeoutMs:2500,onEvent:e=>events.push({event:e,at:performance.now(),done})}).then(r=>{done=true;return r;});
 // Wait on an actual first output rather than a brittle wall-clock threshold.
 const deadline=performance.now()+2000;
 while(!events.some(x=>x.event.type==="text")&&!done&&performance.now()<deadline)await new Promise(r=>setTimeout(r,15));
 assert.equal(done,false,"first public delta must be delivered before final turn");
 assert.ok(events.some(x=>x.event.type==="text"&&x.event.text==="First public fragment"));
 assert.ok(events.some(x=>x.event.type==="status"&&x.event.text.includes("reasoning activity")));
 assert.ok(events.some(x=>x.event.type==="status"&&x.event.text.includes("0/2 completed")));
 assert.ok(events.some(x=>x.event.type==="tool"&&x.event.id==="live-read"&&x.event.state==="in_progress"));
 const result=await pending;assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.summary,"First public fragment plus final public fragment");
 assert.ok(events.some(x=>x.event.type==="tool"&&x.event.state==="completed"));
 assert.ok(events.some(x=>x.event.type==="status"&&x.event.text.includes("compaction completed")));
 assert.ok(events.some(x=>x.event.type==="status"&&x.event.text.includes("1200/32768 tokens")));
 assert.ok(events.every(x=>!x.done));assert.doesNotMatch(JSON.stringify(events),/PRIVATE_THOUGHT|PRIVATE_TOOL/);
});
test("managed generation timeout supports a long bounded default, explicit override and validated environment",async()=>{
 const {managedGenerationLimit}=await import("../dist/external/deadline.js"),old=process.env.VELL_MANAGED_TIMEOUT_MS;
 try{
  delete process.env.VELL_MANAGED_TIMEOUT_MS;assert.equal(managedGenerationLimit(),900000);
  process.env.VELL_MANAGED_TIMEOUT_MS="1800000";assert.equal(managedGenerationLimit(),1800000);assert.equal(managedGenerationLimit(75),75);
  process.env.VELL_MANAGED_TIMEOUT_MS="3600000";assert.equal(managedGenerationLimit(),3600000);
  for(const value of ["bad","0","999","3600001","Infinity","1e6"]){process.env.VELL_MANAGED_TIMEOUT_MS=value;assert.throws(()=>managedGenerationLimit(),/VELL_MANAGED_TIMEOUT_MS/);}
  assert.throws(()=>managedGenerationLimit(3600001),/Invalid managed turn timeout/);
 }finally{if(old===undefined)delete process.env.VELL_MANAGED_TIMEOUT_MS;else process.env.VELL_MANAGED_TIMEOUT_MS=old;}
});
test("actual delayed ACP generation stops only at the explicitly selected bounded deadline",posix,async t=>{
 const f=await setup(t),events=[];
 const r=await runOpenCode({...f,prompt:"delayed live",timeoutMs:160,onEvent:e=>events.push(e)});
 assert.equal(r.ok,false);assert.match(r.reason,/ACP time limit reached/);
 assert.ok(events.some(e=>e.type==="status"&&e.text.includes("plan")));assert.ok(!events.some(e=>e.type==="text"));
});
