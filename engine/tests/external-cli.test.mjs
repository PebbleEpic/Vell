import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,copyFile,chmod,readFile,rm} from "node:fs/promises";
import os from "node:os";import path from "node:path";import {fileURLToPath} from "node:url";import {spawnSync} from "node:child_process";
const launch=fileURLToPath(new URL("../../launch.mjs",import.meta.url)),fixture=fileURLToPath(new URL("../../tests/fixtures/managed-codex.mjs",import.meta.url));
test("standalone managed CLI configures official-path fixture, probes auth without leakage, runs and persists actual results", {skip:process.platform==="win32"},async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),"vell06-cli-"));t.after(()=>rm(dir,{recursive:true,force:true}));
 const cwd=path.join(dir,"project"),exe=path.join(dir,"codex-fixture.mjs");await mkdir(cwd);await copyFile(fixture,exe);await chmod(exe,0o700);
 const env={...process.env,VELL_EXTERNAL_STATE_DIR:path.join(dir,"state")};
 const call=(...args)=>spawnSync(process.execPath,[launch,"--cwd",cwd,...args],{env,encoding:"utf8",timeout:10000});
 assert.equal(call("external","add","codex",exe).status,0);
 const status=call("auth","status","codex");assert.equal(status.status,0);assert.match(status.stdout,/authenticated/);assert.doesNotMatch(status.stdout+status.stderr,/fixture-auth-secret/);
 const run=call("external","run","codex","Map the repo");assert.equal(run.status,0,run.stderr);assert.match(run.stdout,/Managed fixture result/);assert.match(run.stdout,/External response complete/);
 const rec=JSON.parse((await readFile(path.join(dir,"fixture-prompts.jsonl"),"utf8")).trim());assert.equal(rec.prompt,"Map the repo");assert.ok(rec.args.includes("read-only"));
 const runs=call("external","runs");assert.equal(runs.status,0);assert.match(runs.stdout,/completed/);
 const hidden=call("--no-save","external","run","codex","Private request");assert.equal(hidden.status,0);assert.doesNotMatch(hidden.stdout,/Managed run/);
 assert.equal(call("external","remove","codex").status,0);assert.notEqual(call("external","run","codex","not configured").status,0);
});
