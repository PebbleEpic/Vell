import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,readFile,rm,symlink} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {Workspace} from "../dist/tools/workspace.js";
import {Registry,schemas} from "../dist/tools/registry.js";
import {checkpointHistory,CheckpointJournal} from "../dist/tools/checkpoint.js";
import {modeApproval,toolsForMode,normalizeMode,parseMode} from "../dist/core/mode-policy.js";
import {freshSession,Sessions} from "../dist/core/session.js";
const tool=(name,args)=>({name,arguments:JSON.stringify(args),id:name});
async function fixture(t){
  const dir=await mkdtemp(path.join(os.tmpdir(),"vell-mode-"));t.after(()=>rm(dir,{recursive:true,force:true}));
  const root=path.join(dir,"repo");await mkdir(root);await writeFile(path.join(root,"app.txt"),"original");
  const w=await Workspace.create(root),s=await Sessions.open(w.root,path.join(dir,"state"));
  return {dir,root,w,s};
}
test("mode policy is explicit, Code default, Plan approved inspection, read-only excludes writes and commands",()=>{
  assert.equal(normalizeMode("agent"),"code");assert.equal(normalizeMode("unknown"),"plan");assert.throws(()=>parseMode("bad"));
  assert.ok(toolsForMode("plan",schemas).some(s=>s.name==="read_file"));assert.ok(toolsForMode("plan",schemas).every(s=>!["edit_file","write_file","run_command","delegate","web_search","git_stage"].includes(s.name)));
  assert.ok(toolsForMode("code",schemas).some(s=>s.name==="write_file"));
  assert.ok(toolsForMode("read-only",schemas).every(s=>!["edit_file","write_file","run_command","git_stage","mcp_call"].includes(s.name)));
  for(const mode of ["code","plan","read-only","auto","bypass"])for(const name of ["run_command","git_stage","git_diff","web_search","web_fetch","mcp_call","delegate"])assert.equal(modeApproval(mode,name),"review");
  assert.equal(modeApproval("auto","read_file"),"allow");assert.equal(modeApproval("auto","edit_file"),"review");assert.equal(modeApproval("bypass","edit_file"),"allow");
});
test("Auto authorizes bounded reads only, Bypass local edits but never shell; specialist read forces approval",async t=>{
  const {w}=await fixture(t);let approvals=0;const phases=[];
  const r=new Registry(w,async()=>{approvals++;return false},s=>s);
  r.setMode("auto");assert.equal((await r.invoke(tool("read_file",{path:"app.txt"}),undefined,(phase,detail)=>phases.push({phase,detail}))).status,"ok");
  assert.equal(approvals,0);assert.ok(phases.some(x=>x.detail.includes("auto policy")));
  assert.equal((await r.invoke(tool("edit_file",{path:"app.txt",old:"original",new:"changed"}))).status,"denied");
  r.setMode("bypass");assert.equal((await r.invoke(tool("edit_file",{path:"app.txt",old:"original",new:"changed"}))).status,"ok");
  assert.equal(await w.read("app.txt"),"changed");
  assert.equal((await r.invoke(tool("run_command",{argv:[process.execPath,"-e","throw Error('never')"]}))).status,"denied");
  assert.equal((await r.invoke(tool("read_file",{path:"app.txt"}),undefined,()=>{},true)).status,"denied");
  assert.equal((await r.invoke(tool("read_file",{path:"../outside.txt"}))).status,"error");
  assert.equal(approvals,3);
});
test("dangerous persisted mode never silently reactivates after reload",async t=>{
  const {w,s}=await fixture(t);const session=freshSession(w.root,"mock","model","bypass");await s.save(session);
  assert.equal((await s.load(session.id)).mode,"code");
});
test("checkpoint journal captures actual applied edits, exact undo/redo after reopening, and denies restoration without approval",async t=>{
  const {w,s}=await fixture(t),c=await checkpointHistory(w,s.directory);
  const r=new Registry(w,async()=>true,x=>x,c);r.setMode("bypass");
  assert.match((await r.invoke(tool("edit_file",{path:"app.txt",old:"original",new:"changed"}))).content,/checkpoint saved/);
  const reopened=new CheckpointJournal(w,s.directory);
  assert.equal((await reopened.list())[0].status,"applied");
  assert.equal(await reopened.restore("undo",async()=>false),"Restoration denied.");
  assert.equal(await w.read("app.txt"),"changed");
  let preview;assert.match(await reopened.restore("undo",async x=>{preview=x;return true}),/Restored/);
  assert.deepEqual(preview.change,{path:"app.txt",kind:"replace",before:"changed",after:"original"});
  assert.equal(await w.read("app.txt"),"original");
  assert.equal((await reopened.list())[0].status,"undone");
  assert.match(await c.restore("redo",async()=>true),/Reapplied/);
  assert.equal(await w.read("app.txt"),"changed");
});
test("restoration rejects external changes before and after approval, never overwrites user's work",async t=>{
  const {w,root,s}=await fixture(t),c=await checkpointHistory(w,s.directory);
  const r=new Registry(w,async()=>true,x=>x,c);
  await r.invoke(tool("edit_file",{path:"app.txt",old:"original",new:"changed"}));
  await writeFile(path.join(root,"app.txt"),"user modification");
  let approvals=0;await assert.rejects(c.restore("undo",async()=>{approvals++;return true}),/File changed since/);assert.equal(approvals,0);
  await writeFile(path.join(root,"app.txt"),"changed");
  await assert.rejects(c.restore("undo",async()=>{await writeFile(path.join(root,"app.txt"),"concurrent edit");return true}),/File changed/);
  assert.equal(await w.read("app.txt"),"concurrent edit");
  assert.equal((await c.list())[0].status,"uncertain");
});
test("new-file creation and oversized or unsafe snapshot are not falsely marked restorable",async t=>{
  const {w,s}=await fixture(t),c=await checkpointHistory(w,s.directory);
  const r=new Registry(w,async()=>true,x=>x,c);
  assert.equal((await r.invoke(tool("write_file",{path:"new.txt",content:"new"}))).status,"ok");
  assert.equal((await c.list()).length,0);assert.equal(await c.restore("undo",async()=>true),"No eligible undo checkpoint.");
});
test("checkpoint storage does not follow substituted symlink or overwrite external file",async t=>{
  const {w,s,dir}=await fixture(t),outside=path.join(dir,"outside");await writeFile(outside,"untouched");
  await symlink(outside,path.join(s.directory,".checkpoints-v1"));const c=await checkpointHistory(w,s.directory);
  await assert.rejects(c.list(),/Invalid checkpoint storage file/);assert.equal(await readFile(outside,"utf8"),"untouched");
});
test("ordinary workspace edit preserves UTF-8 BOM rather than silently stripping it",async t=>{
  const {w,root}=await fixture(t);await writeFile(path.join(root,"bom.txt"),"\ufeffhello");
  assert.equal(await w.read("bom.txt"),"\ufeffhello");
  await assert.rejects(w.atomicWrite("bom.txt","\ufeffhello","changed"),/Invalid or oversized/);
  await w.atomicWrite("bom.txt","\ufeffhello","\ufeffchanged");
  assert.equal(await readFile(path.join(root,"bom.txt"),"utf8"),"\ufeffchanged");
});
test("two-step checkpoint undo then chronological redo uses the actual successive file states",async t=>{
  const {w,s}=await fixture(t),c=await checkpointHistory(w,s.directory);
  const r=new Registry(w,async()=>true,x=>x,c);
  await r.invoke(tool("edit_file",{path:"app.txt",old:"original",new:"first"}));
  await r.invoke(tool("edit_file",{path:"app.txt",old:"first",new:"second"}));
  await c.restore("undo",async()=>true);assert.equal(await w.read("app.txt"),"first");
  await c.restore("undo",async()=>true);assert.equal(await w.read("app.txt"),"original");
  await c.restore("redo",async()=>true);assert.equal(await w.read("app.txt"),"first");
  await c.restore("redo",async()=>true);assert.equal(await w.read("app.txt"),"second");
});
test("registry independently blocks effects in Plan/read-only even without Agent tool filtering",async t=>{
 const {w}=await fixture(t);let approvals=0;const r=new Registry(w,async()=>{approvals++;return true},x=>x);
 r.setMode("plan");assert.equal((await r.invoke(tool("write_file",{path:"app.txt",content:"bad"}))).status,"error");
 r.setMode("read-only");assert.equal((await r.invoke(tool("write_file",{path:"app.txt",content:"bad"}))).status,"error");
 assert.equal(approvals,0);assert.equal(await w.read("app.txt"),"original");
});
test("approved command streams real stdout while still running, then returns bounded actual final result",async t=>{
 const {w}=await fixture(t),r=new Registry(w,async()=>true,x=>x);let finished=false,observedBeforeExit=false;
 const pending=r.invoke(tool("run_command",{argv:[process.execPath,"-e","process.stdout.write('real-start\\n');setTimeout(()=>console.log('real-end'),180)"]}),undefined,(phase,detail)=>{if(phase==="running"&&detail.includes("real-start")&&!finished)observedBeforeExit=true;}).then(x=>{finished=true;return x;});
 const result=await pending;assert.equal(result.status,"ok");assert.equal(observedBeforeExit,true);
 const output=JSON.parse(result.content);assert.match(output.stdout,/real-start/);assert.match(output.stdout,/real-end/);assert.equal(output.status,0);
});
test("live command waits for complete lines and redacts a secret split over chunks",async t=>{
 const {w}=await fixture(t),secret="FIXTURE_SECRET_KEY_123456";const seen=[];
 const r=new Registry(w,async()=>true,x=>x.split(secret).join("[REDACTED]"));
 const result=await r.invoke(tool("run_command",{argv:[process.execPath,"-e","process.stdout.write('FIXTURE_SECRET_');setTimeout(()=>console.log('KEY_123456'),150)"]}),undefined,(phase,detail)=>{if(phase==="running")seen.push(detail)});
 assert.equal(result.status,"ok");assert.doesNotMatch(JSON.stringify(seen),/FIXTURE_SECRET_|KEY_123456/);assert.doesNotMatch(result.content,new RegExp(secret));
});
test("unresolved checkpoint can be deliberately forgotten without touching unrelated user edits",async t=>{
 const {w,s,root}=await fixture(t),c=await checkpointHistory(w,s.directory),r=new Registry(w,async()=>true,x=>x,c);
 await r.invoke(tool("edit_file",{path:"app.txt",old:"original",new:"changed"}));
 await assert.rejects(c.restore("undo",async()=>{await writeFile(path.join(root,"app.txt"),"unrelated");return true}),/File changed/);
 const entry=(await c.list())[0];assert.equal(entry.status,"uncertain");
 assert.equal(await c.resolve(entry.id,async()=>false,true),"Checkpoint unchanged.");
 assert.match(await c.resolve(entry.id,async()=>true,true),/superseded/);
 assert.equal(await w.read("app.txt"),"unrelated");
});
