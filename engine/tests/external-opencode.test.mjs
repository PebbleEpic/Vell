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
