import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {mkdtemp,mkdir,writeFile,readFile,stat,access,rm,symlink,chmod} from "node:fs/promises";
import {createHash} from "node:crypto";
import {Workspace} from "../dist/tools/workspace.js";
import {verifyProject,latestVerification,formatVerification,reviewProject,formatReview} from "../dist/core/verification.js";
import {runVerifyCommand,runReviewCommand} from "../dist/cli/verify-command.js";
const allow=async()=>true,deny=async()=>false;
const file=(root,name)=>path.join(root,name);
const script=command=>"node -e "+JSON.stringify(command);
async function fixture(t,scripts={}){
  const root=await mkdtemp(path.join(os.tmpdir(),"vell-verify-")),repo=file(root,"repo"),state=file(root,"state");
  await mkdir(repo);t.after(()=>rm(root,{recursive:true,force:true,maxRetries:6,retryDelay:50}));
  const manifest=()=>JSON.stringify({name:"vell-verification-fixture",version:"1.0.0",scripts},null,2);
  await writeFile(file(repo,"package.json"),manifest());
  return {root,repo,state,workspace:await Workspace.create(repo),setScripts:async v=>writeFile(file(repo,"package.json"),JSON.stringify({name:"vell-verification-fixture",version:"1.0.0",scripts:v}))};
}
function git(root,...args){return execFileSync("git",["-c","user.name=Fixture","-c","user.email=fixture@example.com","-c","commit.gpgsign=false",...args],{cwd:root,encoding:"utf8",stdio:["ignore","pipe","pipe"]});}
function stateFile(f){return path.join(f.state,createHash("sha256").update(f.workspace.root).digest("hex").slice(0,32),"verification.latest");}

test("real package tests compile/build outcomes with explicit per-check approvals, lifecycle preview and streaming",async t=>{
  const f=await fixture(t,{
    pretest:script("console.log('PRETEST_FIXTURE')"),
    test:script("console.log('TEST_OK');require('node:fs').writeFileSync('test-ran.txt','yes')"),
    build:script("console.error('BUILD_FAILURE');process.exit(7)"),
    lint:script("require('node:fs').writeFileSync('lint-ran.txt','bad')"),
    setup:script("require('node:fs').writeFileSync('setup-ran.txt','bad')")
  });
  const approvals=[],events=[];
  const r=await verifyProject(f.workspace,async req=>{approvals.push(req);return !req.title.endsWith("lint");},{save:true,stateDir:f.state,onEvent:e=>events.push(e)});
  assert.equal(r.status,"failed",formatVerification(r));assert.equal(r.selectedCount,3);assert.deepEqual(r.checks.map(c=>[c.name,c.status]),[["test","passed"],["build","failed"],["lint","denied"]]);
  assert.equal(approvals.length,3);assert.ok(approvals.every(a=>a.risk==="execute"));assert.match(approvals[0].detail,/PRETEST_FIXTURE/);assert.match(approvals[0].detail,/TEST_OK/);assert.match(approvals[0].detail,/Exact argv/);
  assert.equal(await readFile(file(f.repo,"test-ran.txt"),"utf8"),"yes");
  await assert.rejects(access(file(f.repo,"lint-ran.txt")));await assert.rejects(access(file(f.repo,"setup-ran.txt")));
  assert.equal(r.checks[1].exitCode,7);assert.match(r.checks[1].stderr,/BUILD_FAILURE/);
  assert.ok(events.some(e=>e.type==="output"&&e.text.includes("TEST_OK")));
  assert.ok(events.some(e=>e.type==="check"&&e.phase==="running"&&e.check.name==="test"));
  assert.equal(r.persisted,true);assert.equal((await latestVerification(f.workspace,f.state)).id,r.id);
  if(process.platform!=="win32")assert.equal((await stat(stateFile(f))).mode&0o777,0o600);
});
test("no-save selection is transparent; unselected and unknown commands are not executed",async t=>{
  const f=await fixture(t,{test:script("console.log('ok')"),build:script("require('node:fs').writeFileSync('build-ran.txt','bad')")});
  const before=await latestVerification(f.workspace,f.state);assert.equal(before,null);await assert.rejects(access(f.state));let approvals=0;
  const r=await verifyProject(f.workspace,async()=>{approvals++;return true;},{save:false,stateDir:f.state,names:["test"]});
  assert.equal(r.status,"passed");assert.equal(r.candidateCount,2);assert.equal(r.selectedCount,1);assert.equal(r.persisted,false);assert.equal(approvals,1);
  assert.match(formatVerification(r),/1\/1 selected.*2 discovered/);
  await assert.rejects(access(f.state));await assert.rejects(access(file(f.repo,"build-ran.txt")));
  await assert.rejects(verifyProject(f.workspace,allow,{names:["setup"]}),/Unknown verification check/);
});
test("empty project and denied approval cannot be represented as passing",async t=>{
  const f=await fixture(t,{});
  const empty=await verifyProject(f.workspace,allow);assert.equal(empty.status,"no_candidates");assert.equal(empty.checks.length,0);assert.match(formatVerification(empty),/no commands were run/);
  await f.setScripts({test:script("require('node:fs').writeFileSync('danger.txt','x')")});
  const denied=await verifyProject(f.workspace,deny);assert.equal(denied.status,"incomplete");assert.equal(denied.checks[0].status,"denied");await assert.rejects(access(file(f.repo,"danger.txt")));
});
test("manifest revision changed during approval prevents stale script execution",async t=>{
  const f=await fixture(t,{test:script("require('node:fs').writeFileSync('danger.txt','old')")});
  const r=await verifyProject(f.workspace,async()=>{await f.setScripts({test:script("require('node:fs').writeFileSync('danger.txt','new')")});return true;});
  assert.equal(r.status,"incomplete");assert.equal(r.checks[0].status,"changed");await assert.rejects(access(file(f.repo,"danger.txt")));
});
test("timeout and output cap stop real processes and never count as passing",async t=>{
  const f=await fixture(t,{test:script("setTimeout(()=>console.log('late'),5000)")});
  const a=await verifyProject(f.workspace,allow,{timeoutMs:500});assert.equal(a.status,"failed");assert.equal(a.checks[0].status,"timeout");assert.equal(a.checks[0].timedOut,true);assert.equal(a.checks[0].exitCode,null);
  await f.setScripts({test:script("process.stdout.write('x'.repeat(100000));")});
  const b=await verifyProject(f.workspace,allow);assert.equal(b.status,"failed");assert.equal(b.checks[0].status,"output_limit");assert.equal(b.checks[0].truncated,true);assert.ok(Buffer.byteLength(b.checks[0].stdout)<=16*1024);
});
test("cancellation stops the active process and leaves remaining checks not run",async t=>{
  const f=await fixture(t,{test:script("console.log('started');setTimeout(()=>{},10000)"),build:script("require('node:fs').writeFileSync('bad.txt','x')")});
  const controller=new AbortController();let timer;
  try{
    const r=await verifyProject(f.workspace,allow,{signal:controller.signal,save:true,stateDir:f.state,onEvent:e=>{if(e.type==="output"&&e.text.includes("started")&&!timer)timer=setTimeout(()=>controller.abort(),20);}});
    assert.equal(r.status,"cancelled");assert.equal(r.checks[0].status,"cancelled");assert.equal(r.checks[1].status,"not_run");assert.match(r.checks[1].reason,/cancelled/);await assert.rejects(access(file(f.repo,"bad.txt")));
    assert.equal(r.checks[0].termination.reason,"cancelled");assert.equal(r.checks[0].termination.commandSpawnObserved,true);
    assert.equal(r.checks[0].cleanupUnconfirmed,process.platform==="win32");
    const persisted=await latestVerification(f.workspace,f.state);
    assert.deepEqual(persisted.checks[0].termination,r.checks[0].termination);

  }finally{clearTimeout(timer);}
});
test("streaming and persisted output redact model keys split across process chunks",async t=>{
  const f=await fixture(t,{test:"node checks.cjs"});
  await writeFile(file(f.repo,"checks.cjs"),"process.stdout.write('fixture-');setTimeout(()=>process.stdout.write('MODEL-KEY\\n'),20)");
  const streamed=[];
  const r=await verifyProject(f.workspace,allow,{save:true,stateDir:f.state,redact:s=>s.replaceAll("fixture-MODEL-KEY","[REDACTED]"),onEvent:e=>{if(e.type==="output")streamed.push(e.text);}});
  assert.equal(r.status,"passed");assert.match(r.checks[0].stdout,/\[REDACTED\]/);assert.match(streamed.join(""),/\[REDACTED\]/);assert.doesNotMatch(streamed.join(""),/fixture-MODEL-KEY/);assert.doesNotMatch(await readFile(stateFile(f),"utf8"),/fixture-MODEL-KEY/);
});
test("CLI verification redacts known configured credentials without a selected model",async t=>{
  const f=await fixture(t,{test:"node check.cjs"});await writeFile(file(f.repo,"check.cjs"),"console.log('fixture-SEARCH-KEY-123')");
  const previous=process.env.BRAVE_SEARCH_API_KEY;process.env.BRAVE_SEARCH_API_KEY="fixture-SEARCH-KEY-123";
  try{
    const events=[];const r=await verifyProject(f.workspace,allow,{save:true,stateDir:f.state,onEvent:e=>events.push(e)});
    assert.equal(r.status,"passed");assert.match(r.checks[0].stdout,/REDACTED/);assert.doesNotMatch(JSON.stringify(events),/fixture-SEARCH-KEY-123/);assert.doesNotMatch(await readFile(stateFile(f),"utf8"),/fixture-SEARCH-KEY-123/);
  }finally{if(previous===undefined)delete process.env.BRAVE_SEARCH_API_KEY;else process.env.BRAVE_SEARCH_API_KEY=previous;}
});
test("report persistence is workspace-scoped, validates schema, refuses symlink substitution",async t=>{
  const f=await fixture(t,{test:script("console.log('ok')")});
  const first=await verifyProject(f.workspace,allow,{save:true,stateDir:f.state});assert.equal(first.persisted,true);
  const other=file(f.root,"other");await mkdir(other);assert.equal(await latestVerification(await Workspace.create(other),f.state),null);
  const original=await readFile(stateFile(f),"utf8"),bad=JSON.parse(original);bad.checks[0].exitCode=8;
  await writeFile(stateFile(f),JSON.stringify(bad));await assert.rejects(latestVerification(f.workspace,f.state),/Invalid passing evidence/);
  await rm(stateFile(f));const canary=file(f.root,"canary");await writeFile(canary,"do not touch");await symlink(canary,stateFile(f));
  const second=await verifyProject(f.workspace,allow,{save:true,stateDir:f.state});assert.equal(second.status,"passed");assert.equal(second.persisted,false);assert.match(second.persistenceError,/could not be saved/);assert.equal(await readFile(canary,"utf8"),"do not touch");
});
test("world-readable POSIX verification file or directory is refused rather than exposed",async t=>{
  if(process.platform==="win32"){t.skip("POSIX privacy assertion");return;}
  const f=await fixture(t,{test:script("console.log('private evidence')")});
  const r=await verifyProject(f.workspace,allow,{save:true,stateDir:f.state});assert.equal(r.persisted,true);
  await chmod(stateFile(f),0o644);await assert.rejects(latestVerification(f.workspace,f.state),/Unsafe evidence record/);
  const blocked=await verifyProject(f.workspace,allow,{save:true,stateDir:f.state});assert.equal(blocked.persisted,false);
  await chmod(stateFile(f),0o600);await chmod(path.dirname(stateFile(f)),0o755);
  await assert.rejects(latestVerification(f.workspace,f.state),/non-private verification state directory/);
  await chmod(path.dirname(stateFile(f)),0o700);assert.equal((await latestVerification(f.workspace,f.state)).id,r.id);
});
test("independent same-provider reviewer receives actual approved Git snapshots and historical verification, then reads a real file",async t=>{
  const f=await fixture(t,{test:script("console.log('verified')")});
  await writeFile(file(f.repo,"app.ts"),"export const before = 1;\n");
  git(f.repo,"init","-q");git(f.repo,"add","app.ts","package.json");git(f.repo,"commit","-qm","initial");
  await writeFile(file(f.repo,"app.ts"),"export const before = 2;\n");
  const v=await verifyProject(f.workspace,allow,{save:true,stateDir:f.state});assert.equal(v.status,"passed");
  let calls=0,approvals=0,finalTask;
  const provider={name:"fixture",model:"reviewer-fixture",listModels:async()=>[],complete:async(messages,schemas)=>{
    calls++;assert.ok(schemas.every(s=>!["write_file","edit_file","run_command","delegate"].includes(s.name)));
    if(calls===1){finalTask=messages[1].content;assert.match(finalTask,/\+export const before = 2/);assert.match(finalTask,/Historical local verification/);assert.match(finalTask,/passed/);return {text:"Inspect source",tools:[{id:"read-app",name:"read_file",arguments:JSON.stringify({path:"app.ts"})}],finish:"tools",usage:{input:15,output:1}};}
    assert.match(messages.at(-1).content,/export const before = 2/);
    return {text:"Independent finding: app.ts exports before = 2. The fixture has no failing check.",tools:[],finish:"stop",usage:{input:20,output:6}};
  }};
  const r=await reviewProject(f.workspace,provider,async req=>{approvals++;assert.equal(req.risk,"read");if(req.title.includes("independent")){assert.equal(calls,0);assert.match(req.detail,/fixture \/ reviewer-fixture/);assert.match(req.detail,/export const before = 2/);}return true;},{save:true,stateDir:f.state});
  assert.equal(r.status,"completed",JSON.stringify(r));assert.equal(calls,2);assert.equal(approvals,2);assert.match(r.summary,/app.ts/);assert.equal(r.delegation.trace[0].name,"read_file");assert.equal(await readFile(file(f.repo,"app.ts"),"utf8"),"export const before = 2;\n");assert.match(formatReview(r),/No source changes/);
});
test("review denial, no-save history and malicious write-tool response fail closed",async t=>{
  const f=await fixture(t,{test:script("console.log('ok')")});await verifyProject(f.workspace,allow,{save:true,stateDir:f.state});
  let calls=0;const provider={name:"fixture",model:"review",listModels:async()=>[],complete:async(messages)=>{
    calls++;assert.match(messages[1].content,/No-save review/);return {text:"attempt",tools:[{id:"danger",name:"write_file",arguments:JSON.stringify({path:"danger.txt",content:"x"})}],finish:"tools"};
  }};
  const denied=await reviewProject(f.workspace,provider,deny,{save:false,stateDir:f.state});assert.equal(denied.status,"denied");assert.equal(calls,0);
  const blocked=await reviewProject(f.workspace,provider,allow,{save:false,stateDir:f.state});
  assert.equal(blocked.status,"failed",JSON.stringify(blocked));assert.equal(calls,1);await assert.rejects(access(file(f.repo,"danger.txt")));
});
test("CLI commands run verification, read historical report without rerunning, and execute the actual reviewer fixture",async t=>{
  const f=await fixture(t,{test:script("console.log('cli')")});const messages=[];let approvals=0;
  const ui={info:s=>messages.push(s),approve:async()=>{approvals++;return true;}};
  assert.equal(await runVerifyCommand(["test"],ui,f.workspace,{save:true,stateDir:f.state}),0);assert.equal(approvals,1);assert.ok(messages.some(s=>s.includes("cli")));
  assert.equal(await runVerifyCommand(["latest"],ui,f.workspace,{save:true,stateDir:f.state}),0);assert.equal(approvals,1);
  const provider={name:"fixture",model:"review",listModels:async()=>[],complete:async()=>({text:"Review returned.",tools:[],finish:"stop"})};
  assert.equal(await runReviewCommand(["Inspect current project"],ui,f.workspace,provider,{save:true,stateDir:f.state}),0);assert.equal(approvals,2);assert.ok(messages.some(s=>s.includes("Review returned.")));
});
