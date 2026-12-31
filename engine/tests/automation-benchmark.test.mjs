import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm,stat} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {performance} from 'node:perf_hooks';
import {AutomationStore} from '../dist/automation/store.js';
import {parseSchedule,MINUTE,occurrence} from '../dist/automation/schedule.js';
import {AUTOMATION_LIMITS as L} from '../dist/automation/types.js';

test('bounded durable ledger workload: real creation, discovery, claim and completion',async t=>{
  const temp=await mkdtemp(path.join(os.tmpdir(),'vell-auto-bench-'));
  t.after(()=>rm(temp,{recursive:true,force:true}));
  const workspace=path.join(temp,'workspace'),stateDir=path.join(temp,'state');
  await mkdir(workspace);
  const store=await AutomationStore.open(workspace,{stateDir});
  t.after(()=>store.close());
  const start=Date.now(),s=parseSchedule('every:1m',start);
  const times={};
  let p=performance.now();
  for(let i=0;i<L.jobs;i++)store.add('Job '+i,s,{kind:'inspect'},start);
  times.createMs=performance.now()-p;
  assert.throws(()=>store.add('over cap',s,{kind:'inspect'},start),/capacity/);
  let actualRuns=0;
  for(let cycle=1;cycle<=4;cycle++){
    const now=start+cycle*MINUTE;
    p=performance.now();const due=store.due(now);
    times.dueMs=(times.dueMs??0)+(performance.now()-p);
    assert.equal(due.length,L.jobs);
    for(const d of due){
      p=performance.now();const claim=store.claim(d,now);
      times.claimMs=(times.claimMs??0)+(performance.now()-p);
      assert.ok(claim);
      p=performance.now();const completed=store.finish(claim,'passed',{kind:'system',summary:'Local fixture',facts:{cycle}},now);
      times.finishMs=(times.finishMs??0)+(performance.now()-p);
      assert.equal(completed.status,'passed');actualRuns++;
    }
    assert.equal(store.due(now).length,0);
  }
  assert.equal(actualRuns,L.jobs*4);
  assert.equal(store.running().length,0);
  assert.equal(store.list().length,L.jobs);
  const dbBytes=(await stat(path.join(store.directory,'ledger.sqlite'))).size;
  // Diagnostic numbers describe this machine and local durable bookkeeping,
  // not LLM quality, network, command runtime or another machine.
  t.diagnostic(JSON.stringify({node:process.version,jobs:L.jobs,runs:actualRuns,databaseBytes:dbBytes,
    timings:Object.fromEntries(Object.entries(times).map(([k,v])=>[k,Math.round(v*100)/100]))}));
});
test('large missed interval arithmetic never enumerates the backlog',t=>{
  const start=Date.UTC(2026,0,1),s=parseSchedule('every:1m',start),first=start+MINUTE;
  const samples=25_000,p=performance.now();
  let totalMissed=0;
  for(let n=1;n<=samples;n++){
    const missed=n*100_000;
    const actual=occurrence(s,first,first+missed*MINUTE);
    assert.equal(actual.missed,missed);
    totalMissed+=actual.missed;
  }
  t.diagnostic(JSON.stringify({samples,totalMissed,elapsedMs:Math.round((performance.now()-p)*100)/100}));
});
