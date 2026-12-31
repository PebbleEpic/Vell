import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,rm,lstat,readdir} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {Workspace} from "../dist/tools/workspace.js";
import {PolicyStore} from "../dist/policy/store.js";
import {loadProjectPolicy} from "../dist/policy/index.js";
import {runPolicyCommand,validatePolicyArguments,POLICY_HELP} from "../dist/cli/policy-command.js";

async function fixture(t){
  const root=await mkdtemp(path.join(os.tmpdir(),"vell-policy-cli-")),project=path.join(root,"project"),base=path.join(root,"state");
  t.after(()=>rm(root,{recursive:true,force:true}));await mkdir(project);
  const workspace=await Workspace.create(project),previous=process.env.VELL_STATE_DIR;process.env.VELL_STATE_DIR=base;
  t.after(()=>{if(previous===undefined)delete process.env.VELL_STATE_DIR;else process.env.VELL_STATE_DIR=previous;});
  return {root,project,base,workspace};
}
function consoleUI(response=true){
  const output=[],reviews=[];
  return {output,reviews,interactive:true,info:s=>output.push(s),approve:async req=>{reviews.push(req);return response;}};
}
const command=(workspace,ui,...args)=>runPolicyCommand(args,ui,workspace,true);

test("policy commands validate before filesystem or approval access",()=>{
  const bad=[
    ["unknown"],["init","extra"],["set","not_real","deny"],["set","read_file","allow"],
    ["set","run_command","deny","src"],["set","read_file","deny","../src"],["unset","read_file","."],
    ["default","allow"],["audit","0"],["audit","101"],["test","get_plan","src"],["remove","extra"],
    ["recover","profile","invalid"],
  ];
  for(const values of bad)assert.throws(()=>validatePolicyArguments(values),values.join(" "));
});
test("interactive approval explicitly required for every policy mutation, including no-save",async t=>{
  const {workspace,base}=await fixture(t);
  const noUI={...consoleUI(),interactive:false};
  for(const args of [
    ["init"],["set","read_file","deny"],["unset","read_file"],["default","deny"],["enable"],["disable"],
    ["remove"],["audit-on"],["audit-off"],["audit-clear"],["recover","profile","00000000-0000-4000-8000-000000000001"],
  ]){
    await assert.rejects(runPolicyCommand(args,noUI,workspace,true),/interactive approval/);
    await assert.rejects(runPolicyCommand(args,consoleUI(),workspace,false),/no-save/);
  }
  assert.equal(await lstat(base).catch(e=>e.code),"ENOENT");
});
test("denied init and denied subsequent policy mutation do not make changes",async t=>{
  const {workspace,base}=await fixture(t);
  const denied=consoleUI(false),allowed=consoleUI(true);
  assert.equal(await command(workspace,denied,"init"),1);
  const empty=await PolicyStore.open(workspace,base,false);
  assert.equal(await empty.profile(),null);
  assert.equal(await command(workspace,allowed,"init"),0);
  const prior=await empty.profile();
  for(const args of [["disable"],["remove"],["set","read_file","deny"],["default","deny"],["audit-on"]]){
    assert.equal(await command(workspace,denied,...args),1);
    assert.deepEqual(await empty.profile(),prior);
  }
  assert.ok(denied.reviews.every(r=>r.detail.includes("Before:")&&r.detail.includes("After:")));
});
test("CLI approval shows exact before/after including policy rule and scope; test is inert",async t=>{
  const {workspace,base}=await fixture(t),ui=consoleUI();
  await command(workspace,ui,"init");
  await command(workspace,ui,"set","read_file","deny","src/internal");
  const last=ui.reviews.at(-1);
  assert.match(last.detail,/"tool": "read_file"/);
  assert.match(last.detail,/"pathPrefix": "src\/internal"/);
  assert.match(last.detail,/"action": "deny"/);
  const store=await PolicyStore.open(workspace,base,false),before=await store.profile(),reviewCount=ui.reviews.length;
  await command(workspace,ui,"test","read_file","src/internal/mock");
  assert.match(ui.output.at(-1),/Policy deny/);
  assert.match(ui.output.at(-1),/No tool executed/);
  assert.equal(ui.reviews.length,reviewCount);
  assert.deepEqual(await store.profile(),before);
});
test("stale approval race cannot overwrite concurrent restriction",async t=>{
  const {workspace,base}=await fixture(t),ui=consoleUI();
  await command(workspace,ui,"init");
  const store=await PolicyStore.open(workspace,base,false);
  const racing={...ui,approve:async req=>{
    const old=await store.profile();
    await store.replace({...old,revision:old.revision+1,defaultAction:"deny"},old);
    return true;
  }};
  await assert.rejects(command(workspace,racing,"set","read_file","review"),/changed since approval/);
  const p=await loadProjectPolicy(workspace,base);
  assert.equal(p.decide("read_file",{}).action,"deny");
});
test("full CLI lifecycle, audit listing and clear preserve profile restrictions",async t=>{
  const {workspace,base}=await fixture(t),ui=consoleUI();
  await command(workspace,ui,"init");
  await command(workspace,ui,"default","review");
  await command(workspace,ui,"set","run_command","deny");
  await command(workspace,ui,"audit-on");
  let p=await loadProjectPolicy(workspace,base);
  assert.equal(p.decide("read_file",{path:"src"}).action,"review");
  assert.equal(p.decide("run_command",{}).action,"deny");
  await p.recordDecision("run_command",p.decide("run_command"),"not-executed");
  const reviewCount=ui.reviews.length;
  await command(workspace,ui,"audit","20");
  assert.match(ui.output.at(-1),/run_command.*deny/);
  assert.equal(ui.reviews.length,reviewCount);
  const store=await PolicyStore.open(workspace,base,false);
  assert.equal((await store.audit()).records.length,1);
  assert.equal(await command(workspace,consoleUI(false),"audit-clear"),1);
  assert.equal((await store.audit()).records.length,1);
  await command(workspace,ui,"audit-clear");assert.equal((await store.audit()).records.length,0);
  assert.equal((await store.profile()).defaultAction,"review");
  await command(workspace,ui,"audit-off");
  await command(workspace,ui,"unset","run_command");
  p=await loadProjectPolicy(workspace,base);assert.equal(p.decide("run_command").action,"review");
  await command(workspace,ui,"disable");assert.equal((await loadProjectPolicy(workspace,base)).state,"disabled");
  await command(workspace,ui,"enable");assert.equal((await loadProjectPolicy(workspace,base)).state,"active");
  await command(workspace,ui,"show");assert.match(ui.output.at(-1),/enabled/);
  await command(workspace,ui,"status");assert.match(ui.output.at(-1),/revision/);
  await command(workspace,ui,"remove");assert.equal((await loadProjectPolicy(workspace,base)).state,"absent");
});
test("read-only command help, show, status and no-save policy test do not alter state",async t=>{
  const {workspace,base}=await fixture(t),ui={...consoleUI(),interactive:false};
  assert.equal(await runPolicyCommand(["help"],ui,workspace,false),0);
  assert.equal(ui.output.at(-1),POLICY_HELP);
  for(const args of [["show"],["status"],["audit"],["test","read_file","src/file"]]){
    assert.equal(await runPolicyCommand(args,ui,workspace,false),0);
  }
  assert.equal(await lstat(base).catch(e=>e.code),"ENOENT");
  assert.equal(ui.reviews.length,0);
});
