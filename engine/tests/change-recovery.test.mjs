import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,readFile,readdir,rename,rm,chmod,lstat,symlink} from "node:fs/promises";
import {writeFileSync,renameSync,readdirSync} from "node:fs";
import {spawn} from "node:child_process";
import {DatabaseSync} from "node:sqlite";
import os from "node:os";
import path from "node:path";
import {Workspace} from "../dist/tools/workspace.js";
import {applyChanges} from "../dist/tools/change-set.js";
import {changeSetSchema} from "../dist/tools/change-set-schema.js";
import {CHANGE_LIMITS,hashText} from "../dist/changes/model.js";
import {ChangeJournal} from "../dist/changes/journal.js";
import {planRecovery,formatRecoveryPlan} from "../dist/changes/recovery.js";
import {runChangePlanCommand} from "../dist/cli/change-plan-command.js";
import {runChangesCommand} from "../dist/cli/changes-command.js";
import {snapshot} from "../dist/changes/snapshot.js";

const beforeA="const oldThing = 'original-a';\n",beforeB="const oldThing = 'original-b';\n";
const afterA=beforeA.replace("oldThing","newThing"),afterB=beforeB.replace("oldThing","newThing");
const input=()=>({files:[{path:"a.ts",hunks:[{old:"oldThing",new:"newThing"}]},{path:"b.ts",hunks:[{old:"oldThing",new:"newThing"}]}]});
const yes=async()=>true,never=async()=>assert.fail("review should not be requested");
async function fixture(t){
 const root=await mkdtemp(path.join(os.tmpdir(),"vell-change-recover-"));t.after(()=>rm(root,{recursive:true,force:true}));
 const project=path.join(root,"project"),stateDir=path.join(root,"state");
 await mkdir(project);await writeFile(path.join(project,"a.ts"),beforeA);await writeFile(path.join(project,"b.ts"),beforeB);
 const workspace=await Workspace.create(project);
 return {root,project,stateDir,workspace,
  read:name=>readFile(path.join(project,name),"utf8"),files:()=>readdir(project),
  opts:extra=>({stateDir,...extra}),
  ledger:async()=>{const j=await ChangeJournal.open(workspace,{stateDir,readOnly:true});const rows=j.list(),directory=j.directory;j.close();return {rows,directory};}
 };
}
function swap(f,name,text){
 const temp=path.join(f.project,"swap-"+name);
 writeFileSync(temp,text);renameSync(temp,path.join(f.project,name));
}
async function crashApply(f,event,exitCode=71){
 const args=[f.project,f.stateDir,event,String(exitCode)];
 const source=`import {Workspace} from ${JSON.stringify(new URL("../dist/tools/workspace.js",import.meta.url).href)};
 import {applyChanges} from ${JSON.stringify(new URL("../dist/tools/change-set.js",import.meta.url).href)};
 const [project,stateDir,phase,exitCode]=process.argv.slice(1);
 const w=await Workspace.create(project),request=${JSON.stringify(input())};
 await applyChanges(w,request,async()=>true,{stateDir,onStatus:(p,d)=>{
  if(p==="running"&&d===phase){process.stdout.write("crash now\\n");process.exit(Number(exitCode));}
 }});
 process.exit(1);`;
 return await new Promise((resolve,reject)=>{
  const proc=spawn(process.execPath,["--input-type=module","-e",source,...args],{stdio:["ignore","pipe","pipe"]});
  let out="",err="";
  const timer=setTimeout(()=>{proc.kill("SIGKILL");reject(Error("crash fixture timed out"));},5000);
  proc.stdout.on("data",v=>out+=v);proc.stderr.on("data",v=>err+=v);
  proc.once("error",e=>{clearTimeout(timer);reject(e);});
  proc.once("close",code=>{clearTimeout(timer);if(code!==exitCode||!out.includes("crash now"))reject(Error("Child "+code+" "+err+" "+out));else resolve(code);});
 });
}

test("light discovery schema remains aligned with executor limits",()=>{
 assert.equal(changeSetSchema.parameters.properties.files.maxItems,CHANGE_LIMITS.files);
 assert.equal(changeSetSchema.parameters.properties.files.items.properties.hunks.maxItems,CHANGE_LIMITS.hunksPerFile);
 assert.equal(changeSetSchema.parameters.properties.files.minItems,2);
});
test("verified success persists actual stage and receipt without retaining source text",async t=>{
 const f=await fixture(t),result=await applyChanges(f.workspace,input(),yes,f.opts());
 assert.equal(result.status,"applied");
 assert.equal(result.files[0].afterIdentity,undefined,"internal proof is omitted from model-facing result");
 assert.deepEqual(await f.files(),["a.ts","b.ts"]);
 const {rows:[record],directory}=await f.ledger();
 for(const row of record.files){
  const actual=await snapshot(f.workspace,row.path);
  assert.equal(row.afterIdentity,actual.identity);assert.equal(row.observedIdentity,actual.identity);
  assert.equal(row.applyIntent.phase,"staged");assert.ok(row.applyIntent.stagedIdentity);
  assert.equal(row.applyIntent.expectedIdentity,row.beforeIdentity);
  assert.notEqual(row.beforeIdentity,row.afterIdentity);
  assert.equal(row.applyIntent.stagedIdentity.split(":").slice(0,6).join(":"),row.afterIdentity.split(":").slice(0,6).join(":"));
 }
 const db=await readFile(path.join(directory,"journal.sqlite"));
 for(const text of [beforeA,beforeB,afterA,afterB])assert.equal(db.includes(Buffer.from(text)),false);
 const plan=await planRecovery(f.workspace,result.id,f.opts());
 assert.equal(plan.undoSupported,false);assert.equal(plan.canReconcile,false);
 assert.deepEqual(plan.files.map(r=>r.evidence),["exact-applied","exact-applied"]);
 assert.ok(plan.files.every(r=>r.stages.every(s=>s.status==="absent")));
 assert.doesNotMatch(formatRecoveryPlan(plan),/original-a|newThing/);
});

test("post-rename same-content replacement is never mistaken for Vell ownership",async t=>{
 const f=await fixture(t);
 const result=await applyChanges(f.workspace,input(),yes,f.opts({
  onStatus:(phase,detail)=>{if(phase==="running"&&detail==="Verifying a.ts")swap(f,"a.ts",afterA);}
 }));
 assert.equal(result.status,"uncertain",JSON.stringify(result));
 assert.equal(await f.read("a.ts"),afterA);
 assert.equal(await f.read("b.ts"),beforeB);
 const {rows:[record]}=await f.ledger();
 assert.equal(record.files[0].state,"uncertain");assert.equal(record.files[0].afterIdentity,undefined);
 const plan=await planRecovery(f.workspace,result.id,f.opts());
 assert.deepEqual(plan.files.map(x=>x.evidence),["content-only","exact-original"]);
});

test("tampered staged inode is not dispatched or deleted even when its contents match",async t=>{
 const f=await fixture(t);let foreign;
 const result=await applyChanges(f.workspace,input(),yes,f.opts({onStatus:(phase,detail)=>{
  if(phase==="running"&&detail==="Applying a.ts"){
   foreign=readdirSync(f.project).find(x=>x.startsWith(".vell-change-"));
   assert.ok(foreign);swap(f,foreign,afterA);
  }
 }}));
 assert.equal(result.status,"uncertain",JSON.stringify(result));
 assert.equal(await f.read("a.ts"),beforeA);assert.equal(await f.read("b.ts"),beforeB);
 assert.equal(await f.read(foreign),afterA);
 const plan=await planRecovery(f.workspace,result.id,f.opts());
 assert.equal(plan.files[0].stages[0].status,"unverified");
});

test("crash immediately before rename retains reviewed stage, original and pending ledger",async t=>{
 const f=await fixture(t);await crashApply(f,"Applying a.ts");
 const {rows:[record]}=await f.ledger();
 assert.equal(record.state,"running");assert.equal(record.files[0].state,"applying");assert.equal(record.files[0].applyIntent.phase,"staged");
 assert.equal(await f.read("a.ts"),beforeA);assert.equal(await f.read(record.files[0].applyIntent.tempName),afterA);
 const plan=await planRecovery(f.workspace,record.id.slice(0,8),f.opts());
 assert.equal(plan.canReconcile,true);assert.equal(plan.files[0].evidence,"exact-original");
 assert.equal(plan.files[0].stages[0].status,"matching");
 const lines=[];
 assert.equal(await runChangePlanCommand(["plan",record.id],{info:s=>lines.push(s)},f.workspace,{...f.opts(),save:false}),0);
 assert.match(lines[0],/matching/);assert.match(lines[0],/No automatic undo/);
 assert.equal(await runChangesCommand(["reconcile",record.id],{interactive:true,approve:yes,info:()=>{}},f.workspace,f.opts()),0);
 assert.equal(await f.read("a.ts"),beforeA);assert.equal(await f.read(record.files[0].applyIntent.tempName),afterA);
 const reconciled=await planRecovery(f.workspace,record.id,f.opts());
 assert.equal(reconciled.record.state,"reconciled");
 assert.equal(reconciled.files[0].stages[0].status,"matching");
});

test("crash after rename but before ownership receipt is only stage-consistent evidence",async t=>{
 const f=await fixture(t);await crashApply(f,"Verifying a.ts",72);
 const {rows:[record]}=await f.ledger();
 assert.equal(record.state,"running");assert.equal(record.files[0].state,"applying");
 assert.equal(record.files[0].afterIdentity,undefined);
 assert.equal(await f.read("a.ts"),afterA);assert.equal(await f.read("b.ts"),beforeB);
 const plan=await planRecovery(f.workspace,record.id,f.opts());
 assert.equal(plan.canReconcile,true);assert.equal(plan.files[0].evidence,"stage-consistent");
 assert.equal(plan.files[0].stages[0].status,"absent");
 assert.equal(plan.undoSupported,false);
 assert.equal(await runChangesCommand(["reconcile",record.id],{interactive:true,approve:yes,info:()=>{}},f.workspace,f.opts()),0);
 assert.equal(await f.read("a.ts"),afterA);assert.equal(await f.read("b.ts"),beforeB);
});

test("restoration receipt refuses same-content replacement after restoration rename",async t=>{
 const f=await fixture(t);
 const result=await applyChanges(f.workspace,input(),yes,f.opts({onStatus:(phase,detail)=>{
  if(phase==="running"&&detail==="Applying b.ts")swap(f,"b.ts",beforeB);
  if(phase==="running"&&detail==="Verifying restoration a.ts")swap(f,"a.ts",beforeA);
 }}));
 assert.equal(result.status,"uncertain",JSON.stringify(result));
 assert.equal(await f.read("a.ts"),beforeA);assert.equal(await f.read("b.ts"),beforeB);
 const {rows:[record]}=await f.ledger();
 assert.ok(record.files[0].afterIdentity);assert.equal(record.files[0].restoredIdentity,undefined);
 assert.equal(record.files[0].rollbackIntent.phase,"staged");
 const plan=await planRecovery(f.workspace,record.id,f.opts());
 assert.equal(plan.files[0].evidence,"content-only");
});

test("same-content external edit during metadata reconciliation invalidates review",async t=>{
 const f=await fixture(t);
 const result=await applyChanges(f.workspace,input(),yes,f.opts({onStatus:(phase,detail)=>{
  if(phase==="running"&&detail==="Applying b.ts"){swap(f,"a.ts","external change");swap(f,"b.ts","other");}
 }}));
 assert.equal(result.status,"partial");
 await assert.rejects(runChangesCommand(["reconcile",result.id],{interactive:true,info:()=>{},approve:async()=>{swap(f,"a.ts","external change");return true;}},f.workspace,f.opts()),/changed during review/);
 assert.equal((await f.ledger()).rows[0].state,"partial");
});

test("BOM changes are observed as different bytes and preserved during compensation",async t=>{
 const f=await fixture(t);
 const result=await applyChanges(f.workspace,input(),yes,f.opts({onStatus:(phase,detail)=>{
  if(phase==="running"&&detail==="Applying b.ts"){swap(f,"a.ts","\ufeff"+afterA);swap(f,"b.ts",beforeB);}
 }}));
 assert.equal(result.status,"partial");assert.equal(await f.read("a.ts"),"\ufeff"+afterA);
 const r=(await f.ledger()).rows[0].files[0];
 assert.equal(r.observation,"other");assert.equal(r.observedHash,hashText("\ufeff"+afterA));
 assert.equal((await planRecovery(f.workspace,result.id,f.opts())).files[0].evidence,"externally-changed");
});

test("journal rejects impossible transitions, ownership rewrites, and stale revisions",async t=>{
 const f=await fixture(t),journal=await ChangeJournal.open(f.workspace,f.opts());
 try{
  const a=await snapshot(f.workspace,"a.ts"),b=await snapshot(f.workspace,"b.ts");
  const rows=[{path:"a.ts",beforeHash:a.hash,afterHash:hashText(afterA),beforeIdentity:a.identity,state:"pending"},{path:"b.ts",beforeHash:b.hash,afterHash:hashText(afterB),beforeIdentity:b.identity,state:"pending"}];
  assert.throws(()=>journal.begin([{...rows[0],state:"applied"},rows[1]]),/pending intent/);
  const {record,fence}=journal.begin(rows);
  assert.throws(()=>journal.save({...record,ownerPid:process.pid+1},fence),/transition/);
  assert.throws(()=>journal.save({...record,startedAt:0},fence),/transition/);
  assert.throws(()=>journal.save({...record,files:[{...record.files[0],beforeIdentity:b.identity},record.files[1]]},fence),/transition/);
  assert.throws(()=>journal.save({...record,files:[{...record.files[0],state:"rolled_back"},record.files[1]]},fence),/transition/);
  const next=journal.save({...record,files:[{...record.files[0],state:"not_applied",observation:"before",observedHash:a.hash,observedIdentity:a.identity},record.files[1]]},fence);
  assert.equal(next.revision,1);
  assert.throws(()=>journal.save(record,fence),/ownership changed/);
  assert.throws(()=>journal.save({...next,files:record.files},fence),/transition/);
 }finally{journal.close();}
});

test("journal state cannot traverse symlinks or live within covered project",async t=>{
 const f=await fixture(t);
 const nested=path.join(f.project,"state");
 await assert.rejects(ChangeJournal.open(f.workspace,{stateDir:nested}),/outside/);
 assert.deepEqual(await f.files(),["a.ts","b.ts"]);
 if(process.platform!=="win32"){
  const outside=path.join(f.root,"outside");await mkdir(outside);
  await symlink(outside,f.stateDir);
  await assert.rejects(ChangeJournal.open(f.workspace,f.opts()),/symbolic link/);
  assert.deepEqual(await readdir(outside),[]);
 }
});

test("unexpected SQLite trigger and removed unresolved index are refused",async t=>{
 const f=await fixture(t),j=await ChangeJournal.open(f.workspace,f.opts()),dbFile=path.join(j.directory,"journal.sqlite");j.close();
 const db=new DatabaseSync(dbFile);
 db.exec("CREATE TRIGGER unexpected AFTER UPDATE ON records BEGIN DELETE FROM records; END;");
 db.close();
 await assert.rejects(ChangeJournal.open(f.workspace,f.opts()),/Unexpected change-set journal schema/);
 const second=new DatabaseSync(dbFile);second.exec("DROP TRIGGER unexpected;DROP INDEX one_unresolved;");second.close();
 await assert.rejects(ChangeJournal.open(f.workspace,{...f.opts(),readOnly:true}),/Unexpected change-set journal schema/);
 assert.equal(await f.read("a.ts"),beforeA);
});

test("POSIX permissions preserved explicitly, special mode edits refused before approval",async t=>{
 if(process.platform==="win32")return t.skip("POSIX file modes");
 const f=await fixture(t);await chmod(path.join(f.project,"a.ts"),0o640);
 const result=await applyChanges(f.workspace,input(),yes,f.opts());
 assert.equal(result.status,"applied");
 assert.equal((await lstat(path.join(f.project,"a.ts"))).mode&0o777,0o640);
 await chmod(path.join(f.project,"b.ts"),0o4640);
 const undo={files:[{path:"a.ts",hunks:[{old:"newThing",new:"oldThing"}]},{path:"b.ts",hunks:[{old:"newThing",new:"oldThing"}]}]};
 await assert.rejects(applyChanges(f.workspace,undo,never,f.opts()),/Special file modes/);
 assert.equal(await f.read("b.ts"),afterB);
});

test("crash after durable reservation but before stage file creation is read-only recoverable",async t=>{
 const f=await fixture(t);await crashApply(f,"Staging a.ts",73);
 const {rows:[record]}=await f.ledger();
 assert.equal(record.files[0].applyIntent.phase,"reserved");assert.equal(record.files[0].applyIntent.stagedIdentity,undefined);
 assert.deepEqual(await f.files(),["a.ts","b.ts"]);
 const plan=await planRecovery(f.workspace,record.id,f.opts());
 assert.equal(plan.files[0].evidence,"exact-original");assert.equal(plan.files[0].stages[0].status,"absent");
 assert.equal(plan.canReconcile,true);
 // Prevent burdening the user with approvals until the previous record is resolved.
 await assert.rejects(applyChanges(f.workspace,input(),never,f.opts()),/Resolve an earlier/);
});

test("legacy 0.1 hash-only success records remain readable without inventing ownership",async t=>{
 const f=await fixture(t),j=await ChangeJournal.open(f.workspace,f.opts());
 const {record}=j.begin([
  {path:"a.ts",beforeHash:hashText(beforeA),afterHash:hashText(afterA),state:"pending"},
  {path:"b.ts",beforeHash:hashText(beforeB),afterHash:hashText(afterB),state:"pending"}
 ]);
 const dbFile=path.join(j.directory,"journal.sqlite");j.close();
 // Reproduce the previous release's terminal row format (no identity fields).
 record.state="applied";record.revision=5;
 record.files=record.files.map(row=>({...row,state:"applied",observation:"after",observedHash:row.afterHash}));
 const db=new DatabaseSync(dbFile);
 db.prepare("UPDATE records SET status=?,revision=?,body=? WHERE id=?").run(record.state,record.revision,JSON.stringify(record),record.id);db.close();
 await writeFile(path.join(f.project,"a.ts"),afterA);await writeFile(path.join(f.project,"b.ts"),afterB);
 const report=await planRecovery(f.workspace,record.id,f.opts());
 assert.equal(report.record.state,"applied");assert.deepEqual(report.files.map(x=>x.evidence),["content-only","content-only"]);
 assert.equal(report.undoSupported,false);assert.equal(report.canReconcile,false);
});
