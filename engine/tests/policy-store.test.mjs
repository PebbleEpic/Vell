import test from "node:test";
import assert from "node:assert/strict";
import {performance} from "node:perf_hooks";
import {randomUUID} from "node:crypto";
import {mkdtemp,mkdir,rm,readFile,writeFile,lstat,link,unlink,symlink,rename,readdir,chmod} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {spawn} from "node:child_process";
import {Workspace} from "../dist/tools/workspace.js";
import {loadProjectPolicy} from "../dist/policy/index.js";
import {PolicyStore,auditFingerprint} from "../dist/policy/store.js";
import {POLICY_LIMITS,validateProfile,validateAudit,envelope,digest} from "../dist/policy/schema.js";

async function fixture(t){
  const root=await mkdtemp(path.join(os.tmpdir(),"vell-policy-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const project=path.join(root,"project"),base=path.join(root,"state");await mkdir(project);
  const workspace=await Workspace.create(project);
  const store=await PolicyStore.open(workspace,base,true);
  return {root,project,base,workspace,store,file:path.join(store.directory,"profile.json"),audit:path.join(store.directory,"audit.json")};
}
const write=(file,body)=>writeFile(file,body,{mode:0o600});
const modify=async(store,updates)=>{
  const old=await store.profile();
  if(!old)return store.replace({...store.proposeInitial(),...updates},null);
  return store.replace({...old,...updates,revision:old.revision+1,updated:new Date().toISOString()},old);
};
test("absent policy is baseline and read-only discovery creates no directories",async t=>{
  const root=await mkdtemp(path.join(os.tmpdir(),"vell-policy-absent-"));t.after(()=>rm(root,{recursive:true,force:true}));
  const workspace=await Workspace.create(root),base=path.join(root,"..",randomUUID());
  const policy=await loadProjectPolicy(workspace,base);
  assert.equal(policy.state,"absent");
  assert.deepEqual(policy.decide("read_file",{path:"src/main.ts"}),{action:"baseline",reason:"no-profile",profileRevision:0});
  assert.equal(await lstat(base).catch(e=>e.code),"ENOENT");
});
test("persistent profile state and canonical sorting are stable after reopen",async t=>{
  const {store,base,workspace,file}=await fixture(t);
  const profile=await modify(store,{rules:[{tool:"write_file",action:"deny"},{tool:"read_file",action:"review"}],audit:true});
  assert.equal(profile.revision,1);assert.deepEqual(profile.rules.map(r=>r.tool),["read_file","write_file"]);
  const reopened=await PolicyStore.open(workspace,base,false);
  assert.deepEqual(await reopened.profile(),profile);
  const policy=await loadProjectPolicy(workspace,base);
  assert.equal(policy.state,"active");assert.equal(policy.revision,1);assert.equal(policy.auditEnabled,true);
  assert.equal(policy.decide("write_file",{path:"src/main.ts"}).action,"deny");
  assert.equal(policy.decide("read_file",{path:"src/main.ts"}).action,"review");
  assert.equal(policy.decide("get_plan",{}).action,"baseline");
  const st=await lstat(file);if(process.platform!=="win32")assert.equal(st.mode&0o777,0o600);
});
test("policy restricts every tool type without modifying base mode or granting other calls",async t=>{
  const {store,workspace,base}=await fixture(t);
  const tools=["read_file","list_files","search_repository","get_plan","update_plan","run_command","write_file","mcp_call","mcp_list","lsp_query",
    "git_diff","git_status","git_commit","web_fetch","web_search","delegate","delegate_parallel","repository_dependencies"];
  await modify(store,{rules:tools.map(tool=>({tool,action:"deny"}))});
  const policy=await loadProjectPolicy(workspace,base);
  for(const tool of tools){
    assert.deepEqual(policy.decide(tool,{}),{action:"deny",reason:"rule-deny",profileRevision:1});
  }
  assert.equal(policy.decide("unknown_future_tool",{}).action,"baseline");
  assert.equal(policy.decide("../bad",{}).reason,"invalid-tool");
});
test("deny overrides review and default deny can never be weakened by a review rule",async t=>{
  const {store,workspace,base}=await fixture(t);
  await modify(store,{defaultAction:"deny",rules:[{tool:"read_file",action:"review"}]});
  let p=await loadProjectPolicy(workspace,base);
  assert.equal(p.decide("read_file",{path:"public/file"}).action,"deny");
  assert.equal(p.decide("web_fetch",{}).reason,"default-deny");
  await modify(store,{defaultAction:"review",rules:[{tool:"read_file",action:"deny",pathPrefix:"private"}]});
  p=await loadProjectPolicy(workspace,base);
  assert.equal(p.decide("read_file",{path:"public/file"}).action,"review");
  assert.equal(p.decide("read_file",{path:"private/file"}).action,"deny");
});
test("path restriction matches segments, case conservatively and broad ancestor scans",async t=>{
  const {store,workspace,base}=await fixture(t);
  const rules=["read_file","list_files","search_repository","git_diff"].map(tool=>({tool,action:"deny",pathPrefix:"src/private"}));
  await modify(store,{rules});
  const p=await loadProjectPolicy(workspace,base);
  for(const name of ["src/private","src/private/file","SRC/PRIVATE/FILE"])assert.equal(p.decide("read_file",JSON.stringify({path:name})).action,"deny");
  for(const name of ["src/public","src/privateSuffix","src"])assert.equal(p.decide("read_file",{path:name}).action,"baseline");
  for(const name of [".","src","src/private","src/private/nested"])assert.equal(p.decide("list_files",{path:name}).action,"deny");
  assert.equal(p.decide("list_files",{path:"src/public"}).action,"baseline");
  assert.equal(p.decide("search_repository",{directory:"src"}).action,"deny");
  assert.equal(p.decide("git_diff",{}).action,"deny"); // unspecified path scans whole repository.
  for(const args of [null,{},[],{path:"../src/private"},{path:"src\\private"},{path:42},"not json"]){
    assert.equal(p.decide("read_file",args).reason,"invalid-path");
  }
});
test("unverified path fields, allow rules, duplicate rules and unknown schema fields rejected",async t=>{
  const {store}=await fixture(t),blank=store.proposeInitial();
  for(const rules of [
    [{tool:"run_command",action:"deny",pathPrefix:"src/private"}],
    [{tool:"read_file",action:"allow"}],
    [{tool:"read_file",action:"baseline"}],
    [{tool:"read_file",action:"review"},{tool:"read_file",action:"deny"}],
    [{tool:"read_file",action:"review",pathPrefix:"../src"}],
    [{tool:"read_file",action:"review",pathPrefix:"."}],
    [{tool:"read_file",action:"review",pathPrefix:"src\u202e"}],
    [{tool:"read_file",action:"review",reason:"inject"}],
    Array.from({length:POLICY_LIMITS.rules+1},(_,i)=>({tool:"tool_"+i,action:"deny"})),
  ])await assert.rejects(store.replace({...blank,rules},null));
  await assert.rejects(store.replace({...blank,arbitrary:true},null));
  assert.equal(await store.profile(),null);
});
test("explicit disable/remove preserves baseline; revised profile snapshot prevents stale approval",async t=>{
  const {store,workspace,base}=await fixture(t);
  const old=await modify(store,{defaultAction:"deny"});
  const changed=await modify(store,{enabled:false});
  assert.equal((await loadProjectPolicy(workspace,base)).state,"disabled");
  assert.equal((await loadProjectPolicy(workspace,base)).decide("read_file",{}).reason,"disabled");
  await assert.rejects(store.replace({...old,revision:2,enabled:true},old),/changed since approval/);
  assert.deepEqual(await store.profile(),changed);
  await store.replace(null,changed);
  assert.equal((await loadProjectPolicy(workspace,base)).state,"absent");
  const recreated=await modify(store,{defaultAction:"review"});
  assert.equal(recreated.revision,1);
  // ABA: revision alone matches, content fingerprint does not.
  await assert.rejects(store.replace({...old,revision:2,enabled:false},old),/changed since approval/);
});
test("workspace identity and copied profile fail closed",async t=>{
  const {root,project,workspace,store,file,base}=await fixture(t);
  await modify(store,{defaultAction:"deny"});
  const otherPath=path.join(root,"other");await mkdir(otherPath);
  const other=await Workspace.create(otherPath),otherStore=await PolicyStore.open(other,base,true);
  assert.equal((await loadProjectPolicy(other,base)).state,"absent");
  await write(path.join(otherStore.directory,"profile.json"),await readFile(file));
  assert.equal((await loadProjectPolicy(other,base)).state,"blocked");
  await rename(project,path.join(root,"project-old"));await mkdir(project);
  assert.equal((await loadProjectPolicy(workspace,base)).state,"blocked");
  const replaced=await Workspace.create(project);
  assert.equal((await loadProjectPolicy(replaced,base)).decide("web_search").action,"deny");
});
test("tampered, corrupt, oversized, duplicate JSON and foreign policy state deny every native tool",async t=>{
  const {store,file,workspace,base}=await fixture(t);await modify(store,{defaultAction:"deny"});
  const good=await readFile(file),parsed=JSON.parse(good);
  const payload={...parsed.payload,defaultAction:"allow"};
  const invalid=[
    good.toString().replace('"defaultAction":"deny"','"defaultAction":"baseline"'),
    good.toString().replace('"version":1','"version":1,"version":1'),
    good.toString()+"\n",
    "bad JSON",
    Buffer.from([0xc0,0xaf]),
    JSON.stringify({format:"vell-policy-v1",sha256:digest(JSON.stringify(payload)),payload}),
    Buffer.alloc(POLICY_LIMITS.profileBytes+1),
  ];
  for(const bytes of invalid){
    await write(file,bytes);const p=await loadProjectPolicy(workspace,base);
    assert.equal(p.state,"blocked");
    for(const name of ["read_file","get_plan","run_command","web_fetch","git_status","mcp_list"])assert.deepEqual(p.decide(name,{}),
      {action:"deny",reason:"invalid-profile",profileRevision:0});
  }
  await write(file,good);assert.equal((await loadProjectPolicy(workspace,base)).state,"active");
});
test("unsafe filesystem state fails closed without reading or altering linked files",async t=>{
  if(process.platform==="win32"){t.skip("POSIX filesystem fixture");return;}
  const {store,file,root,workspace,base}=await fixture(t);
  const outside=path.join(root,"outside");await write(outside,"SECRET");
  await symlink(outside,file);
  assert.equal((await loadProjectPolicy(workspace,base)).state,"blocked");
  assert.equal(await readFile(outside,"utf8"),"SECRET");
  await unlink(file);await link(outside,file);
  assert.equal((await loadProjectPolicy(workspace,base)).state,"blocked");
  await unlink(file);await modify(store,{defaultAction:"deny"});await chmod(file,0o644);
  assert.equal((await loadProjectPolicy(workspace,base)).state,"blocked");
});
test("unsafe directory replacement and project-local state are fail-closed",async t=>{
  if(process.platform==="win32"){t.skip("POSIX fixture");return;}
  const {store,workspace,base,root}=await fixture(t);
  await modify(store,{defaultAction:"deny"});
  const moved=path.join(root,"moved"),outside=path.join(root,"outside");await mkdir(outside,{mode:0o700});
  await rename(store.directory,moved);await symlink(outside,store.directory);
  assert.equal((await loadProjectPolicy(workspace,base)).state,"blocked");
  await assert.rejects(store.profile(),/replaced/);
  const inside=path.join(workspace.root,"policy");
  assert.equal((await loadProjectPolicy(workspace,inside)).state,"absent");
  await assert.rejects(PolicyStore.open(workspace,inside,true),/outside the workspace/);
  assert.equal(await lstat(inside).catch(e=>e.code),"ENOENT");
});
test("concurrent profile writers cannot both accept old revision",async t=>{
  const {store,workspace,base}=await fixture(t),old=await modify(store,{defaultAction:"review"});
  const other=await PolicyStore.open(workspace,base,false);
  const next={...old,revision:2,defaultAction:"deny"},next2={...old,revision:2,enabled:false};
  const outcomes=await Promise.allSettled([store.replace(next,old),other.replace(next2,old)]);
  assert.equal(outcomes.filter(x=>x.status==="fulfilled").length,1);
  assert.equal((await store.profile()).revision,2);
});
test("audit contains bounded decision metadata, no arguments or arbitrary labels",async t=>{
  const {store,workspace,base,audit}=await fixture(t);
  await modify(store,{audit:true,rules:[{tool:"read_file",action:"deny",pathPrefix:"private"}]});
  const p=await loadProjectPolicy(workspace,base),args={path:"private/secret_api_12345",token:"PROMPT_SECRET"};
  const decision=p.decide("read_file",args);
  assert.equal(await p.recordDecision("read_file",decision,"not-executed"),true);
  assert.equal(await p.recordDecision("secret_api_12345",p.decide("secret_api_12345"),"unknown"),true);
  const log=await store.audit(),body=await readFile(audit,"utf8");
  assert.equal(log.records.length,2);
  assert.deepEqual([log.records[0].action,log.records[0].reason,log.records[0].outcome],["deny","rule-deny","not-executed"]);
  assert.equal(log.records[1].tool,"unknown_tool");
  for(const token of ["secret_api_12345","PROMPT_SECRET","private/secret","arguments"])assert.ok(!body.includes(token));
  assert.equal(await p.recordDecision("read_file",{...decision,reason:"ARBITRARY_SECRET"}),false);
  assert.equal(await p.recordDecision("read_file",{...decision,profileRevision:99}),false);
  assert.equal((await store.audit()).records.length,2);
});
test("audit off means no log; malformed or locked audit does not relax policy",async t=>{
  const {store,workspace,base,audit}=await fixture(t);
  await modify(store,{defaultAction:"deny"});
  let p=await loadProjectPolicy(workspace,base);
  assert.equal(await p.recordDecision("run_command",p.decide("run_command"),"not-executed"),true);
  assert.equal(await lstat(audit).catch(e=>e.code),"ENOENT");
  await modify(store,{audit:true});
  p=await loadProjectPolicy(workspace,base);
  await write(audit,"corrupt audit");
  assert.equal(p.decide("run_command").action,"deny");
  assert.equal(await p.recordDecision("run_command",p.decide("run_command"),"not-executed"),false);
  assert.equal((await loadProjectPolicy(workspace,base)).decide("run_command").action,"deny");
});
test("audit ring rotates actual old events and tracks omissions; clear uses content CAS",async t=>{
  const {store,workspace,base}=await fixture(t);
  await modify(store,{audit:true,defaultAction:"review"});
  const data={version:1,binding:store.binding,dropped:3,records:Array.from({length:POLICY_LIMITS.auditRecords},()=>({
    version:1,id:randomUUID(),at:new Date().toISOString(),tool:"read_file",action:"review",reason:"default-review",revision:1,outcome:"ok",
  }))};
  await store.files.transaction("audit",()=>store.files.publish("audit",envelope("vell-policy-audit-v1",validateAudit(data,store.binding),POLICY_LIMITS.auditBytes),null,POLICY_LIMITS.auditBytes));
  const p=await loadProjectPolicy(workspace,base),before=await store.audit();
  assert.equal(await p.recordDecision("write_file",p.decide("write_file"),"review-requested"),true);
  const updated=await store.audit();
  assert.equal(updated.records.length,POLICY_LIMITS.auditRecords);assert.equal(updated.dropped,4);
  assert.notEqual(updated.records[0].id,before.records[0].id);
  assert.equal(updated.records.at(-1).tool,"write_file");
  await assert.rejects(store.clearAudit(auditFingerprint(before)),/changed since approval/);
  await store.clearAudit(auditFingerprint(updated));
  assert.equal((await store.audit()).records.length,0);
  assert.equal((await store.profile()).revision,1);
});
test("recovery refuses live owner and wrong lease token, removes stopped owner only",async t=>{
  const {store}=await fixture(t);
  const lock=path.join(store.directory,"profile.lock"),token=randomUUID();
  const lease={version:1,pid:process.pid,token,at:new Date().toISOString()};
  await write(lock,JSON.stringify(lease));
  await assert.rejects(store.recover("profile",randomUUID()),/changed/);
  await assert.rejects(store.recover("profile",token),/alive/);
  await assert.rejects(store.replace(store.proposeInitial(),null),/writer lease/);
  await unlink(lock);
  const child=spawn(process.execPath,["-e","process.exit(0)"],{stdio:"ignore"});
  await new Promise((resolve,reject)=>{child.once("error",reject);child.once("exit",resolve);});
  await write(lock,JSON.stringify({...lease,pid:child.pid}));
  await store.recover("profile",token);
  assert.equal(await lstat(lock).catch(e=>e.code),"ENOENT");
});
test("real filesystem policy reload and decision timing with maximum rule count",async t=>{
  const {store,workspace,base}=await fixture(t);
  const rules=Array.from({length:POLICY_LIMITS.rules},(_,i)=>({tool:"read_file",action:i%2===0?"deny":"review",pathPrefix:"module"+i}));
  await modify(store,{rules});const times=[];
  for(let i=0;i<100;i++){
    const start=performance.now(),policy=await loadProjectPolicy(workspace,base),decision=policy.decide("read_file",{path:"module"+i+"/index.ts"});
    times.push(performance.now()-start);
    assert.equal(decision.action,i%2===0?"deny":"review");
  }
  times.sort((a,b)=>a-b);
  t.diagnostic(JSON.stringify({rules:rules.length,reads:times.length,medianMs:+times[50].toFixed(3),p95Ms:+times[95].toFixed(3)}));
});
