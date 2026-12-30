#!/usr/bin/env node
// Independent quality gate: actual Node test-runner instrumented engine coverage
// and local process-start smoke, with no access to external provider accounts.
import {spawnSync} from "node:child_process";
import {readdirSync, mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {performance} from "node:perf_hooks";
import assert from "node:assert/strict";
const root=new URL("../", import.meta.url);
const tests=readdirSync(new URL("../engine/tests/",import.meta.url))
 .filter(x=>x.endsWith(".test.mjs")).sort().map(x=>"engine/tests/"+x);
if(tests.length<25)throw Error("Engine test suite unexpectedly small");
const gate={lines:85,branches:75,functions:85};
const result=spawnSync(process.execPath,["--experimental-test-coverage","--test",
 "--test-coverage-include=engine/dist/**/*.js",
 ...Object.entries(gate).map(([key,value])=>`--test-coverage-${key}=${value}`),...tests],
 {cwd:root,stdio:"inherit",timeout:240_000});
assert.equal(result.status,0,"Instrumented engine suite failed or coverage below threshold");
const home=mkdtempSync(join(tmpdir(),"vell-quality-"));
const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>[
 "PATH","SYSTEMROOT","WINDIR","COMSPEC","PATHEXT","TEMP","TMP","TMPDIR","LANG","LC_ALL"
].includes(name)));
Object.assign(env,{HOME:home,USERPROFILE:home,VELL_STATE_DIR:join(home,"state")});
try{
 const durations=[];
 for(let i=0;i<9;i++){
  const start=performance.now();
  const run=spawnSync(process.execPath,["launch.mjs","version"],{cwd:root,env,encoding:"utf8",timeout:10_000});
  const elapsed=performance.now()-start;
  assert.equal(run.status,0,"Version smoke failed");
  assert.match(run.stdout,/^vell\s+\d+\.\d+\.\d+/i);
  if(i>0)durations.push(elapsed);
 }
 durations.sort((a,b)=>a-b);
 const median=(durations[3]+durations[4])/2;
 // Deliberately coarse cross-platform regression guard, not a speed ranking.
 assert(median<=500,"Version startup median exceeded 500 ms");
 console.log(JSON.stringify({quality:"passed",coverageGate:gate,coverageScope:"loaded engine JS modules",
  engineTestFiles:tests.length,startup:{warmOSCacheMedianMs:Math.round(median*100)/100,trials:durations.length,thresholdMs:500},
  platform:process.platform,node:process.version}));
} finally {rmSync(home,{recursive:true,force:true});}
