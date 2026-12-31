import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {OPERATOR_NAMES} from "../dist/cli/operator-grammar.js";
const root=fileURLToPath(new URL("../../",import.meta.url)),entry=path.join(root,"launch.mjs");
async function fixture(t){
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),"vell-operator-cli-"));t.after(()=>fs.rm(temp,{recursive:true,force:true}));
 const cwd=path.join(temp,"project");await fs.mkdir(cwd);await fs.writeFile(path.join(cwd,"auth.ts"),"export function authSession(){return 'fixture evidence';}\n");
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith("VELL_")&&!k.includes("API_KEY")));
 Object.assign(env,{VELL_STATE_DIR:path.join(temp,"state"),VELL_UPDATE_CHECK:"0",NO_COLOR:"1"});
 const run=(args)=>spawnSync(process.execPath,[entry,"--cwd",cwd,...args],{env,encoding:"utf8",timeout:20000,maxBuffer:4*1024*1024});
 return {temp,cwd,run};
}
test("actual lazy launcher documents all operator modules without provider or state setup",async t=>{
 const {run,temp}=await fixture(t);
 for(const command of OPERATOR_NAMES){
  const r=run(["help",command]);assert.equal(r.status,0,r.stderr);assert.match(r.stdout,new RegExp("vell "+command));
  assert.equal(r.stderr,"");
 }
 await assert.rejects(fs.stat(path.join(temp,"state")));
});
test("local read-only operator commands work in credential-free actual entrypoint",async t=>{
 const {run}=await fixture(t);
 for(const args of [["brief","inventory"],["brief","search","authSession"],["memory","list"],["automation","list"],["worktree","list"],["route","list"],["skillpack","list"],["eval","list"],["policy","status"],["changes","list"]]){
  const r=run(["--json",...args]);
  assert.equal(r.status,0,args.join(" ")+": "+r.stderr+" "+r.stdout);
  const lines=r.stdout.trim().split("\n").filter(Boolean).map(JSON.parse);
  assert.ok(lines.length);assert.ok(lines.every(x=>x.type==="info"));
  assert.doesNotMatch(r.stdout,/API_KEY.*required|provider model not configured/);
 }
});
test("actual memory add and search preserve quoted shell argument and never infer",async t=>{
 const {run}=await fixture(t);
 const add=run(["memory","add","fact","Auth contract","The authSession behavior must be retained.","auth"]);
 assert.equal(add.status,0,add.stderr);assert.match(add.stdout,/Auth contract/);
 const search=run(["memory","search","authSession"]);
 assert.equal(search.status,0,search.stderr);assert.match(search.stdout,/Auth contract/);assert.match(search.stdout,/authSession/);
 const bad=run(["--no-save","memory","add","fact","Other","No persistence"]);
 assert.notEqual(bad.status,0);
});
test("no background execution or model request when listing scheduled jobs or routes",async t=>{
 const {run}=await fixture(t);
 const a=run(["automation","run-due"]);assert.notEqual(a.status,0);
 const route=run(["route","run","absent","task"]);assert.notEqual(route.status,0);
 assert.doesNotMatch(a.stdout+route.stdout,/Response complete/);
});
