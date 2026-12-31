import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,readdir} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {AutomationStore} from '../dist/automation/store.js';
import {parseSchedule} from '../dist/automation/schedule.js';
import {runDue} from '../dist/automation/runner.js';
import {runAutomationCommand} from '../dist/cli/automation-command.js';
import {Workspace} from '../dist/tools/workspace.js';

async function fixture(t){
  const tmp=await mkdtemp(path.join(os.tmpdir(),'vell-auto-runner-'));
  const root=path.join(tmp,'workspace'),stateDir=path.join(tmp,'state');
  await mkdir(root);
  await writeFile(path.join(root,'package.json'),JSON.stringify({
    name:'automation-fixture',scripts:{test:"node check.cjs",lint:"node -e \"process.exit(7)\""}
  }));
  await writeFile(path.join(root,'check.cjs'),`require('node:fs').writeFileSync('fixture-ran.txt','ran');console.log('deliberate-fixture-output');`);
  const workspace=await Workspace.create(root);
  t.after(()=>rm(tmp,{recursive:true,force:true}));
  return {tmp,root,stateDir,workspace};
}
const dueSchedule=()=>parseSchedule('once:'+new Date(Date.now()-1000).toISOString(),Date.now());

test('inspection records actual manifest facts and never runs declared command',async t=>{
  const f=await fixture(t),store=await AutomationStore.open(f.root,{stateDir:f.stateDir});
  t.after(()=>store.close());
  store.add('inspect',dueSchedule(),{kind:'inspect'});
  const approvals=[];
  const result=await runDue(store,store.due()[0],f.workspace,async r=>{approvals.push(r);return true;});
  assert.equal(result.kind,'finished');assert.equal(result.run.status,'passed');
  assert.equal(approvals.length,1);assert.equal(approvals[0].risk,'read');
  assert.ok(result.run.evidence.facts.files.includes('package.json'));
  assert.ok(result.run.evidence.facts.verificationCandidates.some(c=>c.name==='test'&&c.notExecuted));
  await assert.rejects(readFile(path.join(f.root,'fixture-ran.txt')),/ENOENT/);
});
test('verification needs separate explicit command approval; actual subprocess evidence',async t=>{
  const f=await fixture(t),store=await AutomationStore.open(f.root,{stateDir:f.stateDir});
  t.after(()=>store.close());
  store.add('verify',dueSchedule(),{kind:'verify',checks:['test']});
  const approvals=[];
  const phases=[];
  const result=await runDue(store,store.due()[0],f.workspace,async r=>{approvals.push(r);return true;},{onStatus:s=>phases.push(s)});
  assert.equal(result.kind,'finished');
  assert.equal(result.run.status,'passed',JSON.stringify(result));
  assert.equal(approvals.length,2);
  assert.match(approvals[1].detail,/node check\.cjs/);
  assert.match(approvals[1].detail,/Exact argv/);
  assert.equal(await readFile(path.join(f.root,'fixture-ran.txt'),'utf8'),'ran');
  assert.equal(result.run.evidence.facts.checks[0].exitCode,0);
  assert.ok(result.run.evidence.facts.checks[0].stdoutBytes>0);
  assert.match(result.run.evidence.facts.checks[0].stdoutSha256,/^[a-f\d]{64}$/u);
  assert.ok(!JSON.stringify(result.run).includes('deliberate-fixture-output'));
  assert.ok(phases.some(x=>x.includes('test · passed')));
  assert.equal(store.due().length,0);
});
test('failure exit remains failed and missing checks remain incomplete',async t=>{
  const f=await fixture(t),store=await AutomationStore.open(f.root,{stateDir:f.stateDir});
  t.after(()=>store.close());
  const j=store.add('failed',dueSchedule(),{kind:'verify',checks:['lint']});
  const result=await runDue(store,store.due()[0],f.workspace,async()=>true);
  assert.equal(result.run.status,'failed');
  assert.equal(result.run.evidence.facts.checks[0].exitCode,7);
  assert.equal(store.show(j.id).job.state,'completed');
  store.add('missing',dueSchedule(),{kind:'verify',checks:['build']});
  const missing=await runDue(store,store.due()[0],f.workspace,async()=>true);
  assert.equal(missing.run.status,'incomplete');
  assert.deepEqual(missing.run.evidence.facts.missingChecks,['build']);
});
test('denied occurrence remains due; denied check consumes exact occurrence but does not execute',async t=>{
  const f=await fixture(t),store=await AutomationStore.open(f.root,{stateDir:f.stateDir});
  t.after(()=>store.close());
  const j=store.add('deny',dueSchedule(),{kind:'verify',checks:['test']});
  const deny=await runDue(store,store.due()[0],f.workspace,async()=>false);
  assert.equal(deny.kind,'denied');assert.equal(store.due().length,1);
  assert.equal(store.show(j.id).runs.length,0);
  let count=0;
  const verifyDenied=await runDue(store,store.due()[0],f.workspace,async()=>++count===1);
  assert.equal(verifyDenied.kind,'finished');assert.equal(verifyDenied.run.status,'incomplete');
  assert.equal(verifyDenied.run.evidence.facts.checks[0].status,'denied');
  await assert.rejects(readFile(path.join(f.root,'fixture-ran.txt')),/ENOENT/);
  assert.equal(store.due().length,0);
});
test('abort before claim and during approval preserve due job',async t=>{
  const f=await fixture(t),store=await AutomationStore.open(f.root,{stateDir:f.stateDir});
  t.after(()=>store.close());
  const j=store.add('cancel',dueSchedule(),{kind:'inspect'});
  const controller=new AbortController();controller.abort();
  assert.equal((await runDue(store,store.due()[0],f.workspace,async()=>assert.fail('should not approve'),{signal:controller.signal})).kind,'cancelled');
  const second=new AbortController();
  assert.equal((await runDue(store,store.due()[0],f.workspace,async()=>{second.abort();return true;},{signal:second.signal})).kind,'cancelled');
  assert.equal(store.show(j.id).runs.length,0);
});
test('CLI no-save and noninteractive refusal; real add, due, run and show',async t=>{
  const f=await fixture(t),lines=[];
  const ui={interactive:false,info:s=>lines.push(s),approve:async()=>assert.fail('No approval in read-only CLI')};
  const opts={stateDir:f.stateDir,save:false};
  assert.equal(await runAutomationCommand(['list'],ui,f.workspace,opts),0);
  await assert.rejects(runAutomationCommand(['add','x','every:1m','inspect'],ui,f.workspace,opts),/No-save/);
  await assert.rejects(runAutomationCommand(['run-due'],ui,f.workspace,{stateDir:f.stateDir}),/interactive/);
  assert.deepEqual(await readdir(f.tmp),['workspace']);
  const s='once:'+new Date(Date.now()-1000).toISOString();
  assert.equal(await runAutomationCommand(['add','inspect',s,'inspect'],ui,f.workspace,{stateDir:f.stateDir}),0);
  assert.equal(await runAutomationCommand(['due'],ui,f.workspace,opts),0);
  assert.match(lines.at(-1),/inspect/);
  const interactive={...ui,interactive:true,approve:async()=>true};
  assert.equal(await runAutomationCommand(['run-due'],interactive,f.workspace,{stateDir:f.stateDir}),0);
  assert.match(lines.at(-1),/Bounded manifest inspection completed/);
  assert.equal(await runAutomationCommand(['list'],ui,f.workspace,opts),0);
  assert.match(lines.at(-1),/completed/);
});

test('cancelled actual automated verification persists structured stop evidence',async t=>{
  if(process.platform==='win32')return t.skip('POSIX actual descendant cancellation; Windows cleanup is conservatively unconfirmed');
  const f=await fixture(t),store=await AutomationStore.open(f.root,{stateDir:f.stateDir});
  t.after(()=>store.close());
  await writeFile(path.join(f.root,'check.cjs'),"require('node:fs').writeFileSync('started.txt','yes');setTimeout(()=>require('node:fs').writeFileSync('late.txt','bad'),900);");
  const j=store.add('cancel actual verification',dueSchedule(),{kind:'verify',checks:['test']});
  const controller=new AbortController();
  const running=runDue(store,store.due()[0],f.workspace,async()=>true,{signal:controller.signal});
  let ready=false;
  for(let i=0;i<100;i++){
    try{if(await readFile(path.join(f.root,'started.txt'),'utf8')==='yes'){ready=true;break;}}catch{}
    await new Promise(resolve=>setTimeout(resolve,20));
  }
  controller.abort();
  const result=await running;
  assert.equal(ready,true);
  assert.equal(result.kind,'finished');assert.equal(result.run.status,'cancelled');
  const check=result.run.evidence.facts.checks[0];
  assert.equal(check.status,'cancelled');
  assert.equal(check.termination.reason,'cancelled');
  assert.equal(check.termination.commandSpawnObserved,true);
  assert.equal(check.cleanupUnconfirmed,false);
  assert.equal(store.show(j.id).runs[0].evidence.facts.checks[0].termination.reason,'cancelled');
  await new Promise(resolve=>setTimeout(resolve,950));
  await assert.rejects(readFile(path.join(f.root,'late.txt')),/ENOENT/);
});
test('unconfirmed cleanup classification pauses automation, including legacy marker',async()=>{
  const {verificationEvidence}=await import('../dist/automation/runner.js');
  const {checkCleanupUnconfirmed}=await import('../dist/core/verification.js');
  const {decodeTerminationEvidence}=await import('../dist/tools/process-evidence.js');
  const count={observedBytes:0,acceptedBytes:0,retainedUtf8Bytes:0};
  // Synthetic classifier fixture, not a claim Windows actually executed.
  const term=decodeTerminationEvidence({
    reason:'timeout',durationMs:100,commandSpawnObserved:true,commandExitObserved:true,commandCloseObserved:true,
    observedStatus:{status:null,signal:'SIGKILL'},
    output:{limitBytes:1024,stdout:count,stderr:count,rawLimitReached:false,decodedLimitReached:false,encoding:'utf8-with-replacement'},
    cleanup:{strategy:'windows-direct-child',signalRequested:true,signalAccepted:true,supervisorCloseObserved:true,supervisorExitSignal:'SIGKILL',descendants:'unconfirmed'}
  });
  assert.equal(checkCleanupUnconfirmed({reason:'Process-tree cleanup was not confirmed; inspect any remaining child processes.'}),true);
  assert.equal(checkCleanupUnconfirmed({reason:'Process-tree cleanup unconfirmed'}),true);
  assert.equal(checkCleanupUnconfirmed({termination:term}),true);
  assert.equal(checkCleanupUnconfirmed({cleanupUnconfirmed:false}),false);
  const check={id:'fixture',name:'test',status:'timeout',exitCode:null,signal:null,durationMs:100,timedOut:true,truncated:false,stdout:'',stderr:'',termination:term};
  const report={id:'fixture-report',status:'failed',candidateCount:1,selectedCount:1,durationMs:100,checks:[check]};
  const result=verificationEvidence(report);
  assert.equal(result.status,'interrupted');
  assert.match(result.evidence.summary,/paused/);
  assert.equal(result.evidence.facts.checks[0].cleanupUnconfirmed,true);
  assert.deepEqual(result.evidence.facts.checks[0].termination,term);
  delete check.termination;check.reason='Process-tree cleanup was not confirmed; inspect any remaining child processes.';
  assert.equal(verificationEvidence(report).status,'interrupted');
  assert.throws(()=>decodeTerminationEvidence({...term,output:{...term.output,stdout:{...count,acceptedBytes:5000}}}),/count/);
});
