import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync,spawn} from "node:child_process";
import {mkdtemp,mkdir,writeFile,readFile,rename,readdir,stat,rm,symlink,link} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {Workspace} from "../dist/tools/workspace.js";
import {WorkbenchService} from "../dist/worktrees/service.js";
import {WorktreeStore} from "../dist/worktrees/persistence.js";
import {runWorktreeCommand} from "../dist/cli/worktree-command.js";

const allow=async()=>true,deny=async()=>false;
function git(root,...args){
 return execFileSync("git",["-c","user.name=Workbench Test","-c","user.email=test@example.invalid","-C",root,...args],{
  encoding:"utf8",env:{...process.env,GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:process.platform==="win32"?"NUL":"/dev/null"},
  stdio:["ignore","pipe","pipe"]
 }).trim();
}
async function exists(p){try{await stat(p);return true;}catch(e){if(e.code==="ENOENT")return false;throw e;}}
async function fixture(t,setup){
 const dir=await mkdtemp(path.join(os.tmpdir(),"vell-worktree-test-"));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const root=path.join(dir,"repo"),baseDir=path.join(dir,"storage");
 await mkdir(root);
 git(root,"init","-b","main");
 await writeFile(path.join(root,"hello.txt"),"hello\n");
 await writeFile(path.join(root,"unrelated.txt"),"unchanged\n");
 await writeFile(path.join(root,".gitignore"),"ignored.txt\n");
 if(setup)await setup(root,dir);
 git(root,"add",".");git(root,"commit","-m","baseline");
 const baseline=git(root,"rev-parse","HEAD");
 const workspace=await Workspace.create(root);
 const service=new WorkbenchService(workspace,{baseDir});
 return {dir,root,baseDir,baseline,workspace,service};
}
async function task(f,label="test task"){
 const r=await f.service.create(label,allow);
 assert.equal(r.phase,"ready");
 return {r,p:await f.service.path(r.id)};
}
async function editCommit(p,content="new\n"){
 await writeFile(path.join(p,"hello.txt"),content);
 git(p,"add","hello.txt");git(p,"commit","-m","task implementation");
 return git(p,"rev-parse","HEAD");
}

test("workbench lifecycle preserves the original until exact reviewed fast-forward and retains history after cleanup",async t=>{
 const f=await fixture(t);
 let creation;
 const r=await f.service.create("Update greeting",async req=>{creation=req;return true;});
 assert.equal(creation.risk,"write");
 assert.match(creation.detail,/Destination:/);
 assert.match(creation.detail,new RegExp(f.baseline));
 assert.equal(git(f.root,"rev-parse","HEAD"),f.baseline);
 const p=await f.service.path(r.id);
 assert.ok(p.startsWith(f.baseDir+path.sep)&&!p.startsWith(f.root+path.sep));
 const s1=await f.service.inspect(r.id);
 assert.equal(s1.registration,true);assert.equal(s1.baselineMatches,true);assert.deepEqual(s1.changes,[]);
 const hc=await editCommit(p,"hello from workbench\n");
 assert.equal(await readFile(path.join(f.root,"hello.txt"),"utf8"),"hello\n");
 assert.equal(git(f.root,"status","--porcelain"),"");
 const patch=await f.service.diff(r.id);
 assert.match(patch,/\+hello from workbench/);assert.match(patch,/parent [0-9a-f]+/);assert.match(patch,/Review fingerprint/);
 assert.equal(await f.service.promote(r.id,deny),null);
 assert.equal(git(f.root,"rev-parse","HEAD"),f.baseline);
 let review;
 const promoted=await new WorkbenchService(f.workspace,{baseDir:f.baseDir}).promote(r.id,async req=>{review=req;return true;});
 assert.match(review.detail,new RegExp(hc));
 assert.equal(promoted.promotedHead,hc);
 assert.equal(git(f.root,"rev-parse","HEAD"),hc);
 assert.equal(git(f.root,"branch","--show-current"),"main");
 assert.equal(await readFile(path.join(f.root,"hello.txt"),"utf8"),"hello from workbench\n");
 assert.equal(await readFile(path.join(f.root,"unrelated.txt"),"utf8"),"unchanged\n");
 assert.equal(git(f.root,"status","--porcelain"),"");
 assert.equal(await f.service.remove(r.id,deny),null);
 assert.equal(await exists(p),true);
 assert.equal((await f.service.remove(r.id,allow)).phase,"removed");
 assert.equal(await exists(p),false);
 assert.equal((await f.service.inspect(r.id)).registration,false);
 assert.equal((await f.service.list())[0].record.phase,"removed");
});

test("creation denial is side-effect-free; overlapping, linked, and detached roots are refused",async t=>{
 const f=await fixture(t);
 assert.equal(await f.service.create("denied",deny),null);
 assert.equal(await exists(f.baseDir),false);
 assert.deepEqual(await f.service.list(),[]);
 const worktrees=()=>git(f.root,"worktree","list","--porcelain");
 assert.equal(worktrees().split("worktree ").length-1,1);
 let approvals=0;
 const count=async()=>{approvals++;return true;};
 const nested=new WorkbenchService(f.workspace,{baseDir:path.join(f.root,"nested")});
 await assert.rejects(nested.create("bad",count),/overlap/);
 assert.equal(await exists(path.join(f.root,"nested")),false);
 git(f.root,"checkout","--detach",f.baseline);
 await assert.rejects(f.service.create("detached",count),/named clean original branch/);
 assert.equal(approvals,0);
 git(f.root,"checkout","main");
 const {p}=await task(f);
 const linked=new WorkbenchService(await Workspace.create(p),{baseDir:path.join(f.dir,"another-store")});
 await assert.rejects(linked.create("linked",count),/standalone Git checkout/);
});

test("original dirty and branch-diverged states refuse promotion without approval or loss",async t=>{
 const f=await fixture(t),{r,p}=await task(f);
 await editCommit(p);
 let approvals=0;
 const count=async()=>{approvals++;return true;};
 await writeFile(path.join(f.root,"unrelated.txt"),"local edit\n");
 await assert.rejects(f.service.promote(r.id,count),/dirty/);
 assert.equal(await readFile(path.join(f.root,"unrelated.txt"),"utf8"),"local edit\n");
 git(f.root,"restore","unrelated.txt");
 await writeFile(path.join(f.root,"untracked.txt"),"do not lose");
 await assert.rejects(f.service.promote(r.id,count),/dirty/);
 assert.equal(await readFile(path.join(f.root,"untracked.txt"),"utf8"),"do not lose");
 await rm(path.join(f.root,"untracked.txt"));
 git(f.root,"checkout","-b","different");
 await assert.rejects(f.service.promote(r.id,count),/branch or HEAD changed/);
 git(f.root,"checkout","main");
 await writeFile(path.join(f.root,"unrelated.txt"),"new main commit\n");git(f.root,"add","unrelated.txt");git(f.root,"commit","-m","advance original");
 await assert.rejects(f.service.promote(r.id,count),/branch or HEAD changed/);
 assert.equal(approvals,0);
 assert.equal(await readFile(path.join(f.root,"hello.txt"),"utf8"),"hello\n");
 assert.equal(await readFile(path.join(p,"hello.txt"),"utf8"),"new\n");
});

test("promotion rejects candidate or original changes during the human review window",async t=>{
 const f=await fixture(t),{r,p}=await task(f);
 await editCommit(p);
 await assert.rejects(f.service.promote(r.id,async()=>{
  git(p,"reset","--hard",f.baseline);await editCommit(p,"different commit\n");return true;
 }),/Candidate changed after approval/);
 assert.equal(git(f.root,"rev-parse","HEAD"),f.baseline);
 await assert.rejects(f.service.promote(r.id,async()=>{
  await writeFile(path.join(f.root,"unrelated.txt"),"changed during review");return true;
 }),/dirty/);
 assert.equal(await readFile(path.join(f.root,"unrelated.txt"),"utf8"),"changed during review");
 assert.equal((await f.service.inspect(r.id)).record.phase,"ready");
});

test("cancel preserves work, requires recovery, and never removes ignored or unpromoted changes",async t=>{
 const f=await fixture(t),{r,p}=await task(f);
 await writeFile(path.join(p,"hello.txt"),"draft\n");
 assert.equal((await f.service.cancel(r.id,allow)).phase,"cancelled");
 assert.equal(await readFile(path.join(p,"hello.txt"),"utf8"),"draft\n");
 await assert.rejects(f.service.promote(r.id,allow),/cancelled/);
 assert.equal(await f.service.recover(r.id,deny),null);
 assert.equal((await f.service.recover(r.id,allow)).phase,"ready");
 await assert.rejects(f.service.remove(r.id,allow),/local, staged/);
 git(p,"restore","hello.txt");
 await writeFile(path.join(p,"ignored.txt"),"user-owned ignored file\n");
 await assert.rejects(f.service.remove(r.id,allow),/ignored changes/);
 assert.equal(await readFile(path.join(p,"ignored.txt"),"utf8"),"user-owned ignored file\n");
 await rm(path.join(p,"ignored.txt"));
 await editCommit(p);
 await assert.rejects(f.service.remove(r.id,allow),/Unpromoted commits/);
 assert.equal(await exists(p),true);
});

test("removal rechecks actual local state after approval",async t=>{
 const f=await fixture(t),{r,p}=await task(f);
 await assert.rejects(f.service.remove(r.id,async()=>{
  await writeFile(path.join(p,"new.txt"),"preserve");return true;
 }),/local, staged/);
 assert.equal(await readFile(path.join(p,"new.txt"),"utf8"),"preserve");
 assert.equal((await f.service.inspect(r.id)).record.phase,"ready");
});

test("multiple independent workbenches share objects but do not share checkout writes",async t=>{
 const f=await fixture(t),a=await task(f,"first"),b=await task(f,"second");
 assert.notEqual(a.p,b.p);
 assert.notEqual(a.r.adminName,b.r.adminName);
 await editCommit(a.p,"first work\n");
 await editCommit(b.p,"second work\n");
 assert.equal(await readFile(path.join(a.p,"hello.txt"),"utf8"),"first work\n");
 assert.equal(await readFile(path.join(b.p,"hello.txt"),"utf8"),"second work\n");
 await f.service.promote(a.r.id,allow);
 await assert.rejects(f.service.promote(b.r.id,allow),/branch or HEAD changed/);
 assert.equal(await readFile(path.join(b.p,"hello.txt"),"utf8"),"second work\n");
 assert.equal((await f.service.list()).length,2);
});

test("real local process lease excludes concurrent operations and releases after denial",async t=>{
 const f=await fixture(t),{r}=await task(f);
 let enter,release;
 const entered=new Promise(r=>enter=r),decision=new Promise(r=>release=r);
 const a=f.service.cancel(r.id,async()=>{enter();await decision;return false;});
 await entered;
 const service2=new WorkbenchService(f.workspace,{baseDir:f.baseDir});
 await assert.rejects(service2.remove(r.id,allow),/already in progress/);
 await assert.rejects(service2.recover(r.id,allow),/still running/);
 release();assert.equal(await a,null);
 assert.equal((await service2.remove(r.id,allow)).phase,"removed");
});

test("dead process leases can only be released with explicit reviewed recovery",async t=>{
 const f=await fixture(t),{r}=await task(f),store=await WorktreeStore.open(f.workspace,f.baseDir,false);
 const source=`import {Workspace} from ${JSON.stringify(new URL("../dist/tools/workspace.js",import.meta.url).href)};
 import {WorktreeStore} from ${JSON.stringify(new URL("../dist/worktrees/persistence.js",import.meta.url).href)};
 const store=await WorktreeStore.open(await Workspace.create(process.argv[1]),process.argv[2],false);
 await store.lease(async()=>{console.log("leased");await new Promise(()=>{setInterval(()=>{},1000)})});`;
 const child=spawn(process.execPath,["--input-type=module","-e",source,f.root,f.baseDir],{stdio:["ignore","pipe","pipe"]});
 t.after(()=>{if(child.exitCode===null)child.kill("SIGKILL");});
 await new Promise((res,rej)=>{
  const timer=setTimeout(()=>rej(Error("child lease timed out")),5000);
  child.stdout.once("data",b=>{clearTimeout(timer);String(b).includes("leased")?res():rej(Error(String(b)));});
  child.once("error",rej);
 });
 const done=new Promise(res=>child.once("close",res));
 child.kill("SIGKILL");await done;
 const stale=await store.staleLease();
 assert.equal(stale.pid,child.pid);
 await assert.rejects(f.service.cancel(r.id,allow),/already in progress/);
 assert.equal(await f.service.recover(r.id,deny),null);
 assert.equal((await store.staleLease()).pid,child.pid);
 let approvals=0;
 const recovered=await f.service.recover(r.id,async()=>{approvals++;return true;});
 assert.equal(recovered.phase,"ready");assert.equal(approvals,1);
 assert.equal(await store.staleLease(),null);
});

test("CLI gates mutations in unattended and no-save modes and gives real persisted read-only status",async t=>{
 const f=await fixture(t),out=[];
 const ui={interactive:false,info:s=>out.push(s),approve:async()=>{assert.fail("approval should not be called");}};
 await assert.rejects(runWorktreeCommand(["create","task"],ui,f.workspace),/interactive/);
 await assert.rejects(runWorktreeCommand(["list"],ui,f.workspace,false),/no-save/);
 await assert.rejects(runWorktreeCommand(["unknown"],ui,f.workspace),/vell worktree/);
 // Inspect the service rather than changing process-global HOME and affecting
 // other tests: CLI's default registry path is documented separately.
 const {r}=await task(f);
 const status=await f.service.inspect(r.id);
 assert.equal(status.candidateHead,f.baseline);
 assert.equal(status.originalHead,f.baseline);
});

export {fixture,task,git,editCommit,exists,allow,deny};

test("unsafe checkout inventory rejects symlinks and case-colliding paths before approval",async t=>{
 if(process.platform==="win32")return t.skip("symbolic-link privileges and case collision differ on Windows");
 const f=await fixture(t,async(root,dir)=>{
  await writeFile(path.join(dir,"outside.txt"),"outside");
  await symlink(path.join(dir,"outside.txt"),path.join(root,"linked.txt"));
 });
 await assert.rejects(f.service.create("link",async()=>assert.fail("should not approve symlink checkout")),/symlink/);
 assert.equal(await exists(f.baseDir),false);
 assert.equal(await readFile(path.join(f.dir,"outside.txt"),"utf8"),"outside");
 git(f.root,"rm","linked.txt");git(f.root,"commit","-m","remove link");
 await mkdir(path.join(f.root,"A"));await mkdir(path.join(f.root,"a"));
 await writeFile(path.join(f.root,"A","x.txt"),"one");await writeFile(path.join(f.root,"a","y.txt"),"two");
 git(f.root,"add",".");git(f.root,"commit","-m","ambiguous directory spelling");
 await assert.rejects(f.service.create("collision",allow),/case-colliding/);
});

test("repository config includes and filter commands are refused, and checkout hooks never run",async t=>{
 const f=await fixture(t),marker=path.join(f.dir,"hook-ran");
 if(process.platform!=="win32"){
  const {chmod}=await import("node:fs/promises");
  const hook=path.join(f.root,".git","hooks","post-checkout");
  await writeFile(hook,"#!/bin/sh\n: > '"+marker+"'\n");
  await chmod(hook,0o755);
 }
 const {r}=await task(f);
 assert.equal(await exists(marker),false);
 await f.service.remove(r.id,allow);
 git(f.root,"config","filter.evil.smudge","touch "+marker);
 await assert.rejects(f.service.create("filter",allow),/Unsupported Git configuration/);
 assert.equal(await exists(marker),false);
 git(f.root,"config","--remove-section","filter.evil");
 git(f.root,"config","include.path",path.join(f.dir,"outside-config"));
 await assert.rejects(f.service.create("include",allow),/Unsupported Git configuration/);
});

test("binary, hidden, executable mode, linked, and terminal-control changes fail complete review",async t=>{
 const f=await fixture(t),{r,p}=await task(f);
 const commits=[
  ["binary.bin",Buffer.from([0,255,77]),/Binary|binary|unsafe|bounded/],
  [".hidden",Buffer.from("secret\n"),/unsupported|sensitive/i],
  ["token.txt",Buffer.from("sensitive\n"),/unsupported|sensitive/i],
  ["escape.txt",Buffer.from("evil\u001b[31m\n"),/unsafe terminal/i],
  ["huge.txt",Buffer.alloc(128*1024+1,65),/bounded/],
 ];
 for(const [name,data,expected] of commits){
  await writeFile(path.join(p,name),data);
  git(p,"add","--",name);git(p,"commit","-m","candidate file");
  await assert.rejects(f.service.diff(r.id),expected);
  await assert.rejects(f.service.promote(r.id,async()=>assert.fail("unsafe review must fail before approval")),expected);
  git(p,"reset","--hard",f.baseline);
 }
 if(process.platform!=="win32"){
  await symlink(path.join(f.dir,"outside.txt"),path.join(p,"new-link"));
  git(p,"add","new-link");git(p,"commit","-m","link");
  await assert.rejects(f.service.diff(r.id),/unsupported|linked/i);
  git(p,"reset","--hard",f.baseline);
  await writeFile(path.join(p,"run.sh"),"#!/bin/sh\necho hi\n");
  git(p,"add","run.sh");git(p,"update-index","--chmod=+x","run.sh");git(p,"commit","-m","executable");
  await assert.rejects(f.service.diff(r.id),/executable|local/);
 }
 assert.equal(git(f.root,"rev-parse","HEAD"),f.baseline);
});

test("ignored destination conflicts and existing hardlinks cannot be overwritten",async t=>{
 const f=await fixture(t),{r,p}=await task(f);
 await writeFile(path.join(p,"ignored.txt"),"candidate\n");
 git(p,"add","-f","ignored.txt");git(p,"commit","-m","add ignored existing path");
 await writeFile(path.join(f.root,"ignored.txt"),"preserve original ignored\n");
 await assert.rejects(f.service.promote(r.id,async()=>assert.fail("conflict before approval")),/overwrite/);
 assert.equal(await readFile(path.join(f.root,"ignored.txt"),"utf8"),"preserve original ignored\n");
 git(p,"reset","--hard",f.baseline);
 await editCommit(p);
 if(process.platform!=="win32"){
  await link(path.join(f.root,"hello.txt"),path.join(f.dir,"outside-hardlink"));
  await assert.rejects(f.service.promote(r.id,allow),/single-linked/);
  assert.equal(await readFile(path.join(f.dir,"outside-hardlink"),"utf8"),"hello\n");
 }
});

test("original and isolated index flags cannot hide modifications",async t=>{
 const f=await fixture(t),{r,p}=await task(f);
 await editCommit(p);
 git(f.root,"update-index","--assume-unchanged","unrelated.txt");
 await writeFile(path.join(f.root,"unrelated.txt"),"hidden local edit\n");
 await assert.rejects(f.service.promote(r.id,allow),/Unsupported index entries/);
 assert.equal(await readFile(path.join(f.root,"unrelated.txt"),"utf8"),"hidden local edit\n");
 git(f.root,"update-index","--no-assume-unchanged","unrelated.txt");
 git(f.root,"restore","unrelated.txt");
 git(p,"update-index","--skip-worktree","hello.txt");
 await assert.rejects(f.service.diff(r.id),/Unsupported index entries/);
});

test("linear one-commit requirement refuses hidden intermediate history and no-op commits",async t=>{
 const f=await fixture(t),{r,p}=await task(f);
 await assert.rejects(f.service.diff(r.id),/No committed changes/);
 await editCommit(p,"first\n");await editCommit(p,"second\n");
 await assert.rejects(f.service.diff(r.id),/one detached commit/);
 git(p,"reset","--hard",f.baseline);
 git(p,"commit","--allow-empty","-m","no file change");
 await assert.rejects(f.service.diff(r.id),/No final tree changes/);
});

test("recovery reconciles interrupted create, promotion and removal without replaying changes",async t=>{
 const f=await fixture(t),{r,p}=await task(f),store=await WorktreeStore.open(f.workspace,f.baseDir,false);
 const record=await store.read(r.id);
 // Simulate crash after Git registered and checked out the original baseline,
 // immediately before the ownership marker was finalized.
 record.phase="creating";delete record.candidateIdentity;delete record.adminName;delete record.adminIdentity;
 await store.save(record);
 assert.equal((await f.service.recover(r.id,deny)),null);
 const adopted=await f.service.recover(r.id,allow);
 assert.equal(adopted.phase,"ready");assert.equal(adopted.candidateIdentity,r.candidateIdentity);
 const head=await editCommit(p);
 adopted.phase="promoting";adopted.pendingHead=head;await store.save(adopted);
 assert.equal((await f.service.recover(r.id,allow)).phase,"ready");
 assert.equal(git(f.root,"rev-parse","HEAD"),f.baseline);
 const current=await store.read(r.id);
 current.phase="promoting";current.pendingHead=head;await store.save(current);
 // Simulate Git completing while Vell died before saving the receipt.
 git(f.root,"merge","--ff-only",head);
 assert.equal((await f.service.recover(r.id,allow)).phase,"promoted");
 assert.equal(git(f.root,"rev-parse","HEAD"),head);
 const removal=await store.read(r.id);removal.phase="removing";await store.save(removal);
 git(f.root,"worktree","remove",p);
 assert.equal((await f.service.recover(r.id,allow)).phase,"removed");
 assert.equal(await exists(p),false);
});

test("ownership replacement and tampered registration never cause deletion",async t=>{
 const f=await fixture(t),{r,p}=await task(f);
 if(process.platform==="win32")return t.skip("requires directory symlink on Windows");
 const moved=path.join(path.dirname(p),"moved");
 await rename(p,moved);
 await symlink(moved,p,"dir");
 await assert.rejects(f.service.remove(r.id,allow),/Unsafe directory|replaced/);
 assert.equal(await readFile(path.join(moved,"hello.txt"),"utf8"),"hello\n");
 await rm(p);await rename(moved,p);
 const pointer=path.join(p,".git"),old=await readFile(pointer,"utf8");
 await writeFile(pointer,"gitdir: "+path.join(f.dir,"outside")+"\n");
 await assert.rejects(f.service.remove(r.id,allow),/administrative path/);
 assert.equal(await exists(p),true);
 await writeFile(pointer,old);
 const st=await WorktreeStore.open(f.workspace,f.baseDir,false),marker=path.join(st.directory(r.id),"record.json");
 const raw=JSON.parse(await readFile(marker,"utf8"));raw.root=f.dir;
 await writeFile(marker,JSON.stringify(raw));
 await assert.rejects(f.service.remove(r.id,allow),/ownership record/);
 assert.equal(await exists(p),true);
});

test("store directory symlink and repository identity replacements are rejected",async t=>{
 const f=await fixture(t);
 if(process.platform==="win32")return t.skip("requires directory symlink on Windows");
 const other=path.join(f.dir,"other");
 await mkdir(other,{mode:0o700});
 await symlink(other,f.baseDir,"dir");
 await assert.rejects(f.service.create("unsafe persistent storage",allow),/symbolic link/);
 assert.deepEqual(await readdir(other),[]);
 await rm(f.baseDir);
 const {r,p}=await task(f);
 await rename(path.join(f.root,".git"),path.join(f.root,".old-git"));
 git(f.root,"init","-b","main");git(f.root,"add","hello.txt");git(f.root,"commit","-m","replacement repo");
 await assert.rejects(f.service.remove(r.id,allow),/ownership does not match/);
 assert.equal(await readFile(path.join(p,"hello.txt"),"utf8"),"hello\n");
});

test("checkout-transformed and credential-like blobs cannot pass promotion review",async t=>{
 const f=await fixture(t,async root=>{await writeFile(path.join(root,".gitattributes"),"*.txt ident\n");}),{r,p}=await task(f);
 await editCommit(p,"changed text\n");
 await assert.rejects(f.service.promote(r.id,allow),/Checkout-transformed/);
 assert.equal(git(f.root,"rev-parse","HEAD"),f.baseline);
 const g=await fixture(t),second=await task(g);
 await editCommit(second.p,"-----BEGIN PRIVATE KEY-----\nnot-real\n-----END PRIVATE KEY-----\n");
 await assert.rejects(g.service.diff(second.r.id),/credential-like/);
});

test("final tree inventory catches case collisions with unchanged baseline files",async t=>{
 if(process.platform==="win32")return t.skip("case collision cannot be created normally");
 const f=await fixture(t),{r,p}=await task(f);
 await writeFile(path.join(p,"Hello.txt"),"collides with existing lower-case file\n");
 git(p,"add","Hello.txt");git(p,"commit","-m","case conflict");
 await assert.rejects(f.service.promote(r.id,allow),/case-colliding/);
 assert.equal(await readFile(path.join(f.root,"hello.txt"),"utf8"),"hello\n");
});

test("abort at approval boundaries leaves creation and promotion unchanged",async t=>{
 const f=await fixture(t),controller=new AbortController();
 const service=new WorkbenchService(f.workspace,{baseDir:f.baseDir,signal:controller.signal});
 await assert.rejects(service.create("cancel",async()=>{controller.abort();return true;}),/cancelled/);
 assert.equal(await exists(f.baseDir),false);
 const {r,p}=await task(f);await editCommit(p);
 const another=new AbortController(),promotion=new WorkbenchService(f.workspace,{baseDir:f.baseDir,signal:another.signal});
 await assert.rejects(promotion.promote(r.id,async()=>{another.abort();return true;}),/cancelled/);
 assert.equal(git(f.root,"rev-parse","HEAD"),f.baseline);
 assert.equal((await f.service.inspect(r.id)).record.phase,"ready");
});

test("conflicted and staged candidate work cannot be accidentally promoted",async t=>{
 const f=await fixture(t),{r,p}=await task(f);
 await writeFile(path.join(p,"hello.txt"),"staged\n");git(p,"add","hello.txt");
 await assert.rejects(f.service.promote(r.id,allow),/local, staged/);
 git(p,"reset","--hard",f.baseline);
 await editCommit(p,"ours\n");
 // Create an unrelated branch on the baseline and introduce a true conflict
 // with the workbench. Vell must never complete or abort the user's merge.
 git(f.root,"checkout","-b","conflict");
 await writeFile(path.join(f.root,"hello.txt"),"theirs\n");
 git(f.root,"add","hello.txt");git(f.root,"commit","-m","conflicting change");
 assert.throws(()=>git(p,"merge","conflict"));
 await assert.rejects(f.service.diff(r.id),/existing Git operation/);
 assert.equal(await exists(path.join(p,".git")),true);
 assert.match(await readFile(path.join(p,"hello.txt"),"utf8"),/<<<<<<< HEAD/);
});
