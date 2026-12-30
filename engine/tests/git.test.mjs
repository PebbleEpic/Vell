import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,readFile,rm,symlink,chmod} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {execFileSync} from "node:child_process";
import {Workspace} from "../dist/tools/workspace.js";
import {invokeGit,readGitStatus,gitSchemas} from "../dist/tools/git.js";
import {parseGitCommand,runGitCommand} from "../dist/cli/git-command.js";

const available=(()=>{try{execFileSync("git",["--version"],{stdio:"ignore"});return true;}catch{return false;}})();
const local=(dir,...args)=>execFileSync("git",["-C",dir,"-c","core.hooksPath="+(process.platform==="win32"?"NUL":"/dev/null"),...args],{
  encoding:"utf8",env:{...process.env,GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:process.platform==="win32"?"NUL":"/dev/null",GIT_TERMINAL_PROMPT:"0"},stdio:["ignore","pipe","pipe"]}).trim();
async function fixture(t,{init=true,commit=true}={}){
  const root=await mkdtemp(path.join(os.tmpdir(),"vell-git-test-"));t.after(()=>rm(root,{recursive:true,force:true}));
  if(init){local(root,"init","-b","main");local(root,"config","user.name","Vell Test");local(root,"config","user.email","fixture@example.invalid");}
  if(commit){await writeFile(path.join(root,"main file.txt"),"first\nsecond\nthird\n");await writeFile(path.join(root,"another.txt"),"initial\n");local(root,"add","--","main file.txt","another.txt");local(root,"commit","-m","initial fixture");}
  return {root,workspace:await Workspace.create(root)};
}
const invoke=(w,name,args={},approve=async()=>true,signal)=>invokeGit(w,{id:"git-test",name,arguments:JSON.stringify(args)},approve,x=>x,signal);
const ok=r=>{assert.equal(r.status,"ok",r.content);return r.content;};
const skip={skip:!available};

test("Git schemas are unique and CLI translates only bounded explicit commands",skip,()=>{
  assert.equal(new Set(gitSchemas.map(s=>s.name)).size,gitSchemas.length);
  assert.deepEqual(parseGitCommand(["diff","--staged","main file.txt"]),{id:"git-cli",name:"git_diff",arguments:'{"staged":true,"path":"main file.txt"}'});
  assert.equal(parseGitCommand(["help"]),null);
  assert.throws(()=>parseGitCommand(["stage","a","b"]),/vell git/);
  assert.throws(()=>parseGitCommand(["history","lots"]),/vell git/);
});
test("non-repository and nested project don't climb into parent Git state",skip,async t=>{
  const {root,workspace}=await fixture(t,{init:false,commit:false});assert.equal((await readGitStatus(workspace)).repository,false);
  local(root,"init","-b","main");const nested=path.join(root,"nested");await mkdir(nested);
  assert.equal((await readGitStatus(await Workspace.create(nested))).repository,false);
  assert.equal(JSON.parse(ok(await invoke(workspace,"git_status"))).unborn,true);
});
test("Git status includes branch, staged, modified and untracked paths but hides unsafe names",skip,async t=>{
  const {root,workspace}=await fixture(t);
  await writeFile(path.join(root,"main file.txt"),"changed\n");local(root,"add","--","main file.txt");
  await writeFile(path.join(root,"another.txt"),"changed but unstaged\n");
  await writeFile(path.join(root,"new file.txt"),"new\n");await writeFile(path.join(root,".env"),"untracked secret");
  const s=JSON.parse(ok(await invoke(workspace,"git_status")));
  assert.equal(s.repository,true);assert.equal(s.branch,"main");assert.equal(s.hidden,1);
  assert.deepEqual(s.entries.map(e=>[e.path,e.index,e.worktree]).sort(),[["another.txt",".","M"],["main file.txt","M","."],["new file.txt","?","?"]]);
  assert.doesNotMatch(JSON.stringify(s),/\.env|untracked secret/);
  assert.equal((await invoke(workspace,"git_status",{},async()=>false)).status,"denied");
});
test("real Git diff excludes tracked hidden secret paths and honors path scope and denial",skip,async t=>{
  const {root,workspace}=await fixture(t);
  await writeFile(path.join(root,".env"),"old secret\n");local(root,"add",".env");local(root,"commit","-m","fixture adds hidden file");
  await writeFile(path.join(root,".env"),"NEW_TOP_SECRET\n");
  await writeFile(path.join(root,"main file.txt"),"first\nreplacement\nthird\n");
  await writeFile(path.join(root,"another.txt"),"unstaged unrelated\n");
  const d=ok(await invoke(workspace,"git_diff",{staged:false}));
  assert.match(d,/\+replacement/);assert.match(d,/unstaged unrelated/);assert.doesNotMatch(d,/NEW_TOP_SECRET|\.env/);
  const exact=ok(await invoke(workspace,"git_diff",{staged:false,path:"main file.txt"}));assert.match(exact,/replacement/);assert.doesNotMatch(exact,/unstaged unrelated/);
  assert.equal((await invoke(workspace,"git_diff",{staged:false,path:"../escape"})).status,"error");
  assert.equal((await invoke(workspace,"git_diff",{staged:false},async()=>false)).status,"denied");
});
test("real history, show, blame and branches return known local fixture evidence",skip,async t=>{
  const {root,workspace}=await fixture(t);const id=local(root,"rev-parse","HEAD");
  assert.match(ok(await invoke(workspace,"git_history",{limit:1})),/initial fixture/);
  assert.match(ok(await invoke(workspace,"git_show",{commit:id,path:"main file.txt"})),/\+first/);
  assert.match(ok(await invoke(workspace,"git_blame",{path:"main file.txt",start:2,end:2})),/second/);
  assert.match(ok(await invoke(workspace,"git_branches")),/main/);
  assert.equal((await invoke(workspace,"git_show",{commit:"--output=/tmp/x"})).status,"error");
  assert.equal((await invoke(workspace,"git_blame",{path:"main file.txt",start:1,end:41})).status,"error");
});
test("stage exact file and unstage without changing unrelated files; denied writes have zero effects",skip,async t=>{
  const {root,workspace}=await fixture(t);
  await writeFile(path.join(root,"main file.txt"),"one staged\n");await writeFile(path.join(root,"another.txt"),"untouched other\n");
  const before=local(root,"status","--porcelain");
  assert.equal((await invoke(workspace,"git_stage",{path:"main file.txt"},async()=>false)).status,"denied");
  assert.equal(local(root,"status","--porcelain"),before);
  assert.match(ok(await invoke(workspace,"git_stage",{path:"main file.txt"})),/Staged main file.txt/);
  assert.equal(local(root,"diff","--cached","--name-only"),"main file.txt");
  assert.match(ok(await invoke(workspace,"git_unstage",{path:"main file.txt"})),/Unstaged main file.txt/);
  assert.equal(local(root,"diff","--cached","--name-only"),"");
  assert.equal(await readFile(path.join(root,"main file.txt"),"utf8"),"one staged\n");
  assert.equal(await readFile(path.join(root,"another.txt"),"utf8"),"untouched other\n");
});
test("tracked deletion stages; unstage restores only index and deletion remains",skip,async t=>{
  const {root,workspace}=await fixture(t);await rm(path.join(root,"another.txt"));
  assert.match(ok(await invoke(workspace,"git_stage",{path:"another.txt"})),/Staged/);
  assert.equal(local(root,"diff","--cached","--name-status"),"D\tanother.txt");
  ok(await invoke(workspace,"git_unstage",{path:"another.txt"}));
  assert.equal(local(root,"diff","--cached","--name-only"),"");
  assert.equal(local(root,"diff","--name-status"),"D\tanother.txt");
});
test("stale file, index or repository config after user review is rejected",skip,async t=>{
  const {root,workspace}=await fixture(t);await writeFile(path.join(root,"main file.txt"),"first change\n");
  const r=await invoke(workspace,"git_stage",{path:"main file.txt"},async()=>{await writeFile(path.join(root,"main file.txt"),"changed after review\n");return true;});
  assert.equal(r.status,"error");assert.match(r.content,/changed while awaiting approval/);
  assert.equal(local(root,"diff","--cached","--name-only"),"");
  const r2=await invoke(workspace,"git_stage",{path:"main file.txt"},async()=>{local(root,"config","core.fsmonitor","evil");return true;});
  assert.equal(r2.status,"error");assert.match(r2.content,/configuration changed/);local(root,"config","--unset","core.fsmonitor");
  assert.equal(local(root,"diff","--cached","--name-only"),"");
});
test("branch creation and clean switch are actual local effects; refuse dirty branches and unsafe names",skip,async t=>{
  const {root,workspace}=await fixture(t);
  assert.equal((await invoke(workspace,"git_branch_create",{name:"--force"})).status,"error");
  ok(await invoke(workspace,"git_branch_create",{name:"feature/work"}));
  assert.equal(local(root,"branch","--show-current"),"main");
  ok(await invoke(workspace,"git_branch_switch",{name:"feature/work"}));assert.equal(local(root,"branch","--show-current"),"feature/work");
  await writeFile(path.join(root,"another.txt"),"user changes\n");
  assert.equal((await invoke(workspace,"git_branch_switch",{name:"main"})).status,"error");assert.equal(local(root,"branch","--show-current"),"feature/work");
});
test("branch switch applies safe differing files, rejects hidden changes and never executes checkout hooks",skip,async t=>{
  const {root,workspace}=await fixture(t);
  local(root,"switch","-c","feature");await writeFile(path.join(root,"another.txt"),"branch content\n");local(root,"add","another.txt");local(root,"commit","-m","feature code");local(root,"switch","main");
  const hooks=path.join(root,".git","hooks"),marker=path.join(root,"hook-ran.txt");
  await writeFile(path.join(hooks,"post-checkout"),"#!/bin/sh\nprintf ran > '"+marker+"'\n");await chmod(path.join(hooks,"post-checkout"),0o755);
  ok(await invoke(workspace,"git_branch_switch",{name:"feature"}));
  assert.equal(await readFile(path.join(root,"another.txt"),"utf8"),"branch content\n");await assert.rejects(readFile(marker));
  local(root,"switch","-c","unsafe");await writeFile(path.join(root,".env"),"hidden\n");local(root,"add",".env");local(root,"commit","-m","unsafe hidden");local(root,"switch","main");
  assert.equal((await invoke(workspace,"git_branch_switch",{name:"unsafe"})).status,"error");assert.equal(local(root,"branch","--show-current"),"main");
});
test("explicit commit creates one new local commit from approved index, preserves unstaged modifications, disables hooks",skip,async t=>{
  const {root,workspace}=await fixture(t);
  const old=local(root,"rev-parse","HEAD");
  await writeFile(path.join(root,"main file.txt"),"approved staged data\n");local(root,"add","main file.txt");
  await writeFile(path.join(root,"another.txt"),"unrelated unstaged\n");
  const marker=path.join(root,"hook-ran.txt");await writeFile(path.join(root,".git","hooks","post-commit"),"#!/bin/sh\nprintf ran > '"+marker+"'\n");await chmod(path.join(root,".git","hooks","post-commit"),0o755);
  assert.equal((await invoke(workspace,"git_commit",{message:"approved fixture"},async()=>false)).status,"denied");assert.equal(local(root,"rev-parse","HEAD"),old);
  ok(await invoke(workspace,"git_commit",{message:"approved fixture"}));assert.notEqual(local(root,"rev-parse","HEAD"),old);
  assert.equal(local(root,"log","-1","--format=%s"),"approved fixture");assert.equal(local(root,"show","HEAD:main file.txt"),"approved staged data");
  assert.equal(await readFile(path.join(root,"another.txt"),"utf8"),"unrelated unstaged\n");await assert.rejects(readFile(marker));
});
test("unsafe filter/includes and symbolic paths refuse without executing project-controlled commands",skip,async t=>{
  const {root,workspace}=await fixture(t);const marker=path.join(root,"marker.txt");
  local(root,"config","filter.evil.clean","sh -c 'touch "+marker+"; cat'");await writeFile(path.join(root,".gitattributes"),"*.txt filter=evil\n");
  assert.equal((await invoke(workspace,"git_status")).status,"error");await assert.rejects(readFile(marker));
  local(root,"config","--remove-section","filter.evil");
  local(root,"config","include.path","outside.config");assert.equal((await invoke(workspace,"git_status")).status,"error");local(root,"config","--unset","include.path");
  if(process.platform!=="win32"){await symlink(path.join(root,"another.txt"),path.join(root,"linked.txt"));assert.equal((await invoke(workspace,"git_stage",{path:"linked.txt"})).status,"error");}
});
test("remote inspection never returns credentials, URL paths or query tokens",skip,async t=>{
  const {root,workspace}=await fixture(t);
  local(root,"remote","add","Origin","https://user:THE_PASSWORD@example.invalid/private/repo?token=SECRET");
  local(root,"remote","set-url","--push","Origin","git@example.invalid:private/hidden");
  const summary=ok(await invoke(workspace,"git_remotes"));
  assert.match(summary,/Origin/);assert.match(summary,/example\.invalid/);assert.doesNotMatch(summary,/THE_PASSWORD|SECRET|private|user:/);
});
test("direct Git CLI local read works without terminal prompts; typed write requires interactive approval",skip,async t=>{
  const {workspace,root}=await fixture(t);let messages=[],approvals=0;
  const ui={info:s=>messages.push(s),approve:async()=>{approvals++;return false;}};
  assert.equal(await runGitCommand(["status"],ui,workspace),0);assert.equal(approvals,0);assert.match(messages.join(""),/"branch":"main"/);
  await writeFile(path.join(root,"another.txt"),"changed\n");
  assert.equal(await runGitCommand(["stage","another.txt"],ui,workspace),2);assert.equal(approvals,1);assert.equal(local(root,"diff","--cached","--name-only"),"");
});
test("branch switch refuses ignored-file overwrite and assume-unchanged index flags",skip,async t=>{
  const {root,workspace}=await fixture(t);
  local(root,"switch","-c","feature");
  await writeFile(path.join(root,"generated.txt"),"branch file\n");local(root,"add","generated.txt");local(root,"commit","-m","branch file");local(root,"switch","main");
  await writeFile(path.join(root,".git","info","exclude"),"generated.txt\n");
  await writeFile(path.join(root,"generated.txt"),"user ignored data\n");
  assert.equal((await invoke(workspace,"git_branch_switch",{name:"feature"})).status,"error");
  assert.equal(await readFile(path.join(root,"generated.txt"),"utf8"),"user ignored data\n");assert.equal(local(root,"branch","--show-current"),"main");
  await rm(path.join(root,"generated.txt"));
  local(root,"update-index","--assume-unchanged","another.txt");
  assert.equal((await invoke(workspace,"git_branch_switch",{name:"feature"})).status,"error");assert.equal(local(root,"branch","--show-current"),"main");
});
test("abort and Git environment overrides do not lead to mutations in another repository",skip,async t=>{
  const first=await fixture(t),second=await fixture(t);
  await writeFile(path.join(first.root,"another.txt"),"first change\n");await writeFile(path.join(second.root,"another.txt"),"second change\n");
  const saved=process.env.GIT_DIR;
  try{process.env.GIT_DIR=path.join(second.root,".git");ok(await invoke(first.workspace,"git_stage",{path:"another.txt"}));}
  finally{if(saved===undefined)delete process.env.GIT_DIR;else process.env.GIT_DIR=saved;}
  assert.equal(local(first.root,"diff","--cached","--name-only"),"another.txt");assert.equal(local(second.root,"diff","--cached","--name-only"),"");
  const cancel=new AbortController();
  const r=await invoke(first.workspace,"git_unstage",{path:"another.txt"},async()=>{cancel.abort();return true;},cancel.signal);
  assert.equal(r.status,"cancelled");assert.equal(local(first.root,"diff","--cached","--name-only"),"another.txt");
});
