import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,readFile,rm,rename,symlink,link,stat,chmod,readdir} from "node:fs/promises";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import path from "node:path";
import os from "node:os";
import {ExternalStore,EXTERNAL_STORE_LIMITS} from "../dist/external/store.js";
const exec=promisify(execFile);
async function fixture(t){
 const root=await mkdtemp(path.join(os.tmpdir(),"vell-external-store-"));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=path.join(root,"project"),state=path.join(root,"private-state");
 await mkdir(workspace);
 const store=await ExternalStore.open(workspace,state);
 const executable=path.join(root,process.platform==="win32"?"official.exe":"official");
 await writeFile(executable,"#!/bin/sh\nprintf 'fixture executable'\n",{mode:0o700});
 return {root,workspace,state,store,executable};
}
const configPath=store=>path.join(store.directory,"executables.json");
async function recordFile(store,id){const dirs=await readdir(store.directory);const runs=dirs.find(d=>d.startsWith("runs-"));return path.join(store.directory,runs,"run-"+id+".json");}
test("explicit configuration is durable, executable path canonical, no automatic project config execution",async t=>{
 const {workspace,state,store,executable}=await fixture(t);
 await writeFile(path.join(workspace,"executables.json"),JSON.stringify({version:1,executables:[{provider:"codex",executable,configuredAt:new Date().toISOString()}]}));
 assert.deepEqual(await store.listExecutables(),[]);
 assert.equal(await store.getExecutable("codex"),undefined);
 const a=await store.setExecutable("codex",executable);
 assert.equal(a.executable,executable);assert.equal(a.provider,"codex");
 const other=await ExternalStore.open(workspace,state);assert.deepEqual(await other.getExecutable("codex"),a);
 if(process.platform!=="win32"){
   assert.equal((await stat(configPath(store))).mode&0o777,0o600);
   // Check this really is an executable shebang fixture, not a fabricated path.
   assert.equal((await exec(a.executable,[])).stdout,"fixture executable");
 }
 const persisted=JSON.parse(await readFile(configPath(store),"utf8"));
 assert.deepEqual(Object.keys(persisted).sort(),["executables","version"]);
 assert.deepEqual(Object.keys(persisted.executables[0]).sort(),["configuredAt","executable","provider"]);
 assert.equal(await other.removeExecutable("codex"),true);assert.equal(await store.getExecutable("codex"),undefined);
 assert.equal(await store.removeExecutable("codex"),false);
});
test("executable validation refuses relative path, unsupported provider, directory, and nonexecutable",async t=>{
 const {store,root,executable}=await fixture(t);
 await assert.rejects(store.setExecutable("acp",executable),/Unsupported/);
 await assert.rejects(store.setExecutable("codex","./official"),/absolute/);
 await assert.rejects(store.setExecutable("codex",root),/regular file/);
 await assert.rejects(store.setExecutable("codex",path.join(root,"missing-file")));
 if(process.platform!=="win32"){
  await chmod(executable,0o600);await assert.rejects(store.setExecutable("codex",executable));
 }
 assert.deepEqual(await store.listExecutables(),[]);
});
test("explicit symlink resolution is canonical and later substitution is refused",async t=>{
 if(process.platform==="win32")return t.skip("Native Windows symlink creation not verified");
 const {store,root,executable}=await fixture(t);
 const alias=path.join(root,"alias");await symlink(executable,alias);
 assert.equal((await store.setExecutable("codex",alias)).executable,executable);
 await rename(executable,path.join(root,"previous"));await symlink(path.join(root,"previous"),executable);
 await assert.rejects(store.getExecutable("codex"),/trusted canonical path/);
});
test("state paths are private and outside workspace, including symlinked ancestor",async t=>{
 const {root,workspace}=await fixture(t);
 const inside=path.join(workspace,"state");await assert.rejects(ExternalStore.open(workspace,inside),/outside/);
 assert.equal((await readdir(workspace)).includes("state"),false);
 if(process.platform!=="win32"){
   const alias=path.join(root,"repo-alias");await symlink(workspace,alias);
   await assert.rejects(ExternalStore.open(workspace,path.join(alias,"new-state")),/outside/);
   assert.equal((await readdir(workspace)).includes("new-state"),false);
   const publicDir=path.join(root,"nonprivate");await mkdir(publicDir,{mode:0o755});await chmod(publicDir,0o755);
   await assert.rejects(ExternalStore.open(workspace,publicDir),/private/);
 }
});
test("concurrent config adds share durable global config without losing providers",async t=>{
 const {workspace,state,store,executable,root}=await fixture(t);
 const second=path.join(root,process.platform==="win32"?"second.exe":"second");await writeFile(second,"#!/bin/sh\nexit 0\n",{mode:0o700});
 const other=await ExternalStore.open(workspace,state);
 await Promise.all([store.setExecutable("codex",executable),other.setExecutable("claude",second)]);
 assert.deepEqual((await store.listExecutables()).map(x=>x.provider),["claude","codex"]);
 const otherWorkspace=path.join(root,"different");await mkdir(otherWorkspace);
 const foreign=await ExternalStore.open(otherWorkspace,state);assert.equal((await foreign.getExecutable("codex")).executable,executable);
});
test("run lifecycle stores actual transcript and terminal status, with immutable terminal state",async t=>{
 const {workspace,state,store}=await fixture(t);
 const start=await store.startRun("codex");
 assert.equal(start.status,"running");assert.equal(start.workspace,workspace);assert.equal(start.provider,"codex");
 await store.appendRun(start.id,{kind:"user",text:"A user-supplied prompt"});
 await store.appendRun(start.id,{kind:"assistant",text:"A sanitized summary"});
 const finished=await store.finishRun(start.id,"completed",0);
 assert.equal(finished.status,"completed");assert.equal(finished.exitCode,0);assert.ok(finished.finishedAt);
 const other=await ExternalStore.open(workspace,state);
 assert.deepEqual(await other.loadRun(start.id),finished);
 assert.deepEqual(finished.transcript.map(e=>e.kind),["user","assistant"]);
 await assert.rejects(store.appendRun(start.id,{kind:"event",text:"not active"}),/not active/);
 await assert.rejects(store.finishRun(start.id,"failed",1),/not active/);
 assert.deepEqual(await store.listRuns(1),[finished]);
 if(process.platform!=="win32")assert.equal((await stat(await recordFile(store,start.id))).mode&0o777,0o600);
});
test("cancelled and failed statuses record supplied exit metadata; invalid complete status fails closed",async t=>{
 const {store}=await fixture(t);const r=await store.startRun("claude");
 await assert.rejects(store.finishRun(r.id,"completed",2),/Invalid terminal/);assert.equal((await store.loadRun(r.id)).status,"running");
 const cancelled=await store.finishRun(r.id,"cancelled",null);assert.equal(cancelled.exitCode,null);assert.equal(cancelled.status,"cancelled");
 const f=await store.startRun("claude");const failed=await store.finishRun(f.id,"failed",3);assert.equal(failed.status,"failed");assert.equal(failed.exitCode,3);
});
test("records cannot be loaded across workspaces even with known run ID",async t=>{
 const {root,state,store}=await fixture(t);const r=await store.startRun("codex");await store.finishRun(r.id,"completed",0);
 const other=path.join(root,"other");await mkdir(other);const foreign=await ExternalStore.open(other,state);
 await assert.rejects(foreign.loadRun(r.id),/not found in this workspace/);
 assert.deepEqual(await foreign.listRuns(),[]);
 await assert.rejects(store.loadRun("../outside"),/Invalid external run ID/);
 await assert.rejects(store.listRuns(201),/limit/);
});
test("real terminated process leaves interrupted record; opening never replays or modifies disk",async t=>{
 const {workspace,state,store}=await fixture(t);
 const url=new URL("../dist/external/store.js",import.meta.url).href;
 const source="import {ExternalStore} from "+JSON.stringify(url)+";const s=await ExternalStore.open("+JSON.stringify(workspace)+","+JSON.stringify(state)+");const r=await s.startRun('codex');await s.appendRun(r.id,{kind:'event',text:'started only'});console.log(r.id)";
 const {stdout}=await exec(process.execPath,["--input-type=module","-e",source]);const id=stdout.trim();
 const file=await recordFile(store,id),before=await readFile(file);
 const recovered=await store.loadRun(id);assert.equal(recovered.status,"interrupted");assert.equal(recovered.finishedAt,undefined);
 assert.equal(recovered.transcript[0].text,"started only");
 await assert.rejects(store.appendRun(id,{kind:"event",text:"replay"}),/not active/);
 await assert.rejects(store.finishRun(id,"completed",0),/not active/);
 assert.deepEqual(await readFile(file),before);
 assert.equal((await store.listRuns())[0].status,"interrupted");
});
test("concurrent append is serialized, bounded Unicode truncation and explicit counters",async t=>{
 const {store}=await fixture(t);const r=await store.startRun("codex");
 await Promise.all(Array.from({length:12},(_,i)=>store.appendRun(r.id,{kind:"event",text:String(i)})));
 assert.deepEqual((await store.loadRun(r.id)).transcript.map(e=>e.text),Array.from({length:12},(_,i)=>String(i)));
 await store.appendRun(r.id,{kind:"assistant",text:"🙂".repeat(5000)});
 let result=await store.loadRun(r.id);
 assert.equal(Buffer.byteLength(result.transcript.at(-1).text),EXTERNAL_STORE_LIMITS.entryBytes);
 assert.equal(result.transcript.at(-1).text.endsWith("🙂"),true);
 assert.equal(result.droppedBytes,20000-EXTERNAL_STORE_LIMITS.entryBytes);
 for(let i=0;i<20;i++)await store.appendRun(r.id,{kind:"assistant",text:"字".repeat(6000)});
 result=await store.loadRun(r.id);
 assert.ok(result.transcript.reduce((n,e)=>n+Buffer.byteLength(e.text),0)<=EXTERNAL_STORE_LIMITS.transcriptBytes);
 assert.equal(result.transcriptTruncated,true);assert.ok(result.droppedBytes>0);
 await assert.rejects(store.appendRun(r.id,{kind:"auth",text:"ignored"}),/Invalid external transcript/);
 await assert.rejects(store.appendRun(r.id,{kind:"event",text:"x",token:"test-value"}),/Invalid external transcript/);
 await store.finishRun(r.id,"cancelled");
});
test("symlink/hardlink and broad permission attacks are refused without touching target",async t=>{
 if(process.platform==="win32")return t.skip("Native Windows permission/symlink behavior not verified");
 const {store,root,executable}=await fixture(t);await store.setExecutable("codex",executable);
 const cfg=configPath(store),outside=path.join(root,"outside.json");await rename(cfg,outside);const before=await readFile(outside);
 await symlink(outside,cfg);await assert.rejects(store.listExecutables(),/external state file/);await assert.rejects(store.setExecutable("claude",executable),/external state file/);
 await rm(cfg);await link(outside,cfg);await assert.rejects(store.removeExecutable("codex"),/external state file/);await rm(cfg);
 await rename(outside,cfg);await chmod(cfg,0o644);await assert.rejects(store.listExecutables(),/non-private/);await chmod(cfg,0o600);assert.deepEqual(await readFile(cfg),before);
 const r=await store.startRun("codex");await store.finishRun(r.id,"completed",0);
 const file=await recordFile(store,r.id),moved=path.join(root,"outside-run.json");await rename(file,moved);const runBefore=await readFile(moved);await symlink(moved,file);
 await assert.rejects(store.loadRun(r.id),/external state file/);assert.deepEqual(await store.listRuns(),[]);assert.deepEqual(await readFile(moved),runBefore);
});
test("configuration does not admit unknown/auth data, and corrupted state rejects rather than launching",async t=>{
 const {store,executable}=await fixture(t);await store.setExecutable("codex",executable);
 const file=configPath(store),raw=JSON.parse(await readFile(file,"utf8"));
 raw.executables[0].token="test-only-unknown-metadata";await writeFile(file,JSON.stringify(raw));
 await assert.rejects(store.getExecutable("codex"),/Invalid executable entry/);await assert.rejects(store.setExecutable("claude",executable),/Invalid executable entry/);
});
test("launch trust is explicit, durable, workspace-specific, and invalidated by binary replacement",async t=>{
 const {workspace,root,state,store,executable}=await fixture(t);
 await store.setExecutable("opencode",executable);
 const binding=await store.managedBinding("opencode",executable);
 assert.equal(await store.launchTrusted(binding),false);
 assert.equal(await store.preferredManaged(),undefined);
 await store.grantLaunch(binding);
 const reopened=await ExternalStore.open(workspace,state);
 assert.equal(await reopened.launchTrusted(binding),true);
 assert.deepEqual(await reopened.preferredManaged(),binding);
 const other=path.join(root,"other");await mkdir(other);
 const isolated=await ExternalStore.open(other,state);
 assert.equal(await isolated.launchTrusted(await isolated.managedBinding("opencode",executable)),false);
 assert.equal(await isolated.preferredManaged(),undefined);
 await writeFile(executable,"#!/bin/sh\nprintf 'changed fixture executable'\n",{mode:0o700});
 const changed=await reopened.managedBinding("opencode",executable);
 assert.equal(await reopened.launchTrusted(changed),false);
 assert.equal(await reopened.preferredManaged(),undefined);
 await reopened.grantLaunch(changed);
 await reopened.revokeLaunch("opencode");
 assert.equal(await reopened.launchTrusted(changed),false);
 assert.equal(await reopened.preferredManaged(),undefined);
});
test("managed provider preference can be cleared independently of trust and scoped revoke preserves unrelated grants",async t=>{
 const {store,executable}=await fixture(t);
 await store.setExecutable("codex",executable);await store.setExecutable("claude",executable);
 const c=await store.managedBinding("codex",executable),a=await store.managedBinding("claude",executable);
 await store.grantLaunch(c);await store.grantLaunch(a);
 assert.equal((await store.preferredManaged()).app,"claude");
 await store.preferLaunch(c);assert.equal((await store.preferredManaged()).app,"codex");
 await store.clearPreferredManaged();assert.equal(await store.preferredManaged(),undefined);
 assert.equal(await store.launchTrusted(c),true);assert.equal(await store.launchTrusted(a),true);
 await store.revokeLaunch("codex");assert.equal(await store.launchTrusted(c),false);assert.equal(await store.launchTrusted(a),true);
 await store.revokeLaunch();assert.equal(await store.launchTrusted(a),false);
});
test("completed OpenCode checkpoints restore only verified records and enforce an exclusive turn lease",async t=>{
 const {store,workspace,state,executable}=await fixture(t);
 await store.setExecutable("opencode",executable);const binding=await store.managedBinding("opencode",executable);
 assert.equal(await store.recoverConversation(binding),undefined);
 const lease=await store.beginConversation(binding);
 const other=await ExternalStore.open(workspace,state);
 await assert.rejects(other.beginConversation(binding),/busy/);
 await assert.rejects(other.resetConversation(),/busy/);
 const run=await store.startRun("opencode");
 await store.appendRun(run.id,{kind:"user",text:"First prompt"});
 await store.appendRun(run.id,{kind:"assistant",text:"Actual response"});
 await store.finishRun(run.id,"completed",0);
 await store.finishConversation(lease,{sessionId:"session-abc",runId:run.id,model:"fake/large",effort:"high"});
 const recovered=await other.recoverConversation(binding);
 assert.equal(recovered.state,"ready");assert.equal(recovered.sessionId,"session-abc");
 assert.equal(recovered.model,"fake/large");assert.equal(recovered.effort,"high");
 assert.deepEqual(recovered.runs[0].transcript.map(x=>x.text),["First prompt","Actual response"]);
 await assert.rejects(other.beginConversation(binding),/session exists/);
 await assert.rejects(other.beginConversation(binding,"wrong-session"),/session changed/);
 const next=await other.beginConversation(binding,"session-abc");
 await other.finishConversation(next);
 const failed=await store.recoverConversation(binding);assert.equal(failed.state,"blocked");assert.equal(failed.sessionId,undefined);assert.equal(failed.runs.length,1);
 await assert.rejects(store.beginConversation(binding),/did not complete/);
 await store.resetConversation();assert.equal(await other.recoverConversation(binding),undefined);
 const fresh=await other.beginConversation(binding);await other.finishConversation(fresh);
});
test("dead process leaves blocked continuity and requires explicit fresh session; changed binary and other projects cannot recover",async t=>{
 const {store,workspace,state,executable,root}=await fixture(t);
 await store.setExecutable("opencode",executable);const binding=await store.managedBinding("opencode",executable);
 const moduleUrl=new URL("../dist/external/store.js",import.meta.url).href;
 const code=`import {ExternalStore} from ${JSON.stringify(moduleUrl)};const s=await ExternalStore.open(${JSON.stringify(workspace)},${JSON.stringify(state)});await s.beginConversation(${JSON.stringify(binding)});console.log("leased");`;
 const child=await exec(process.execPath,["--input-type=module","-e",code]);assert.match(child.stdout,/leased/);
 const recovered=await store.recoverConversation(binding);assert.equal(recovered.state,"blocked");
 await assert.rejects(store.beginConversation(binding),/did not complete/);
 const newProject=path.join(root,"other");await mkdir(newProject);const other=await ExternalStore.open(newProject,state);
 assert.equal(await other.recoverConversation(await other.managedBinding("opencode",executable)),undefined);
 await store.resetConversation();const lease=await store.beginConversation(binding);
 const run=await store.startRun("opencode");await store.finishRun(run.id,"completed",0);
 await store.finishConversation(lease,{sessionId:"last-session",runId:run.id});
 await writeFile(executable,"#!/bin/sh\nprintf 'UPDATED'\n",{mode:0o700});
 assert.equal(await store.recoverConversation(await store.managedBinding("opencode",executable)),undefined);
});
test("failed or mismatched run IDs never become resumable checkpoints",async t=>{
 const {store,executable}=await fixture(t);
 await store.setExecutable("opencode",executable);const binding=await store.managedBinding("opencode",executable);
 const lease=await store.beginConversation(binding);const run=await store.startRun("opencode");await store.finishRun(run.id,"failed",1);
 await assert.rejects(store.finishConversation(lease,{sessionId:"wrong",runId:run.id}),/unverified completion/);
 const blocked=await store.recoverConversation(binding);assert.equal(blocked.state,"blocked");assert.equal(blocked.sessionId,undefined);
 await store.resetConversation();
});
