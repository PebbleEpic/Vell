import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm,writeFile,readdir,symlink,lstat,readFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {AutomationStore} from '../dist/automation/store.js';
import {parseSchedule,MINUTE} from '../dist/automation/schedule.js';
import {AUTOMATION_LIMITS as L} from '../dist/automation/types.js';
const now=Date.now(), action={kind:'inspect'};
const evidence={kind:'system',summary:'Fixture completed',facts:{}};
async function fixture(t){
  const tmp=await mkdtemp(path.join(os.tmpdir(),'vell-auto-'));
  const workspace=path.join(tmp,'workspace'),stateDir=path.join(tmp,'state');
  await mkdir(workspace);
  t.after(()=>rm(tmp,{recursive:true,force:true}));
  return {workspace,stateDir,tmp,open:async(readOnly=false)=>AutomationStore.open(workspace,{stateDir,readOnly})};
}
function once(at){return parseSchedule('once:'+new Date(at).toISOString(),now);}
test('read-only empty lookup creates nothing',async t=>{
  const f=await fixture(t);assert.equal(await f.open(true),null);
  assert.deepEqual(await readdir(f.tmp),['workspace']);
});
test('job persistence, exact consumption, review revision and completion',async t=>{
  const f=await fixture(t);
  let db=await f.open();
  const j=db.add('once',once(now-100),action,now);
  const due=db.due(now)[0];
  assert.equal(due.job.id,j.id);
  db.transition(j.id,'paused',now);
  db.transition(j.id,'active',now);
  assert.equal(db.claim(due,now),null);
  const claim=db.claim(db.due(now)[0],now);
  assert.equal(claim.run.status,'running');
  assert.equal(db.due(now).length,0);
  assert.throws(()=>db.transition(j.id,'cancelled',now),/active/);
  db.close();
  db=await f.open();
  assert.equal(db.show(j.id).runs[0].status,'running');
  assert.throws(()=>db.finish({...claim,fence:'bad'},'passed',evidence,now),/lease/);
  assert.equal(db.finish(claim,'passed',evidence,now+1).status,'passed');
  assert.equal(db.show(j.id).job.state,'completed');
  assert.equal(db.due(now+1000).length,0);
  assert.throws(()=>db.finish(claim,'passed',evidence,now+1),/lease/);
  assert.throws(()=>db.transition(j.id,'active',now),/Terminal/);
  db.close();
});
test('coalesces missed intervals, never duplicates across clock rollback',async t=>{
  const f=await fixture(t),db=await f.open();
  const job=db.add('check',parseSchedule('every:1m',now),action,now);
  const late=now+10*MINUTE;
  const due=db.due(late)[0];
  assert.equal(due.missed,9);
  const claim=db.claim(due,late);
  db.finish(claim,'passed',evidence,late);
  assert.equal(db.due(late-3*MINUTE).length,0);
  assert.equal(db.due(late).length,0);
  assert.equal(db.due(late+3*MINUTE)[0].missed,2);
  assert.equal(db.show(job.id).runs.length,1);
  db.close();
});
test('review cannot authorize a later occurrence when clock advances',async t=>{
  const f=await fixture(t),db=await f.open();
  db.add('check',parseSchedule('every:1m',now),action,now);
  const due=db.due(now+MINUTE)[0];
  assert.equal(db.claim(due,now+2*MINUTE),null);
  assert.equal(db.due(now+2*MINUTE)[0].missed,1);
  db.close();
});
test('recover expired claim without repeating it; old fence cannot complete',async t=>{
  const f=await fixture(t),db=await f.open();
  const job=db.add('interval',parseSchedule('every:1m',now),action,now);
  const at=now+MINUTE,claim=db.claim(db.due(at)[0],at);
  assert.deepEqual(db.expired(at+L.leaseMs-1),[]);
  assert.equal(db.expired(at+L.leaseMs).length,1);
  const recovered=db.recover([claim.run.id],at+L.leaseMs);
  assert.equal(recovered[0].status,'interrupted');
  assert.equal(db.show(job.id).job.state,'paused');
  assert.equal(db.due(at+L.leaseMs).length,0);
  assert.throws(()=>db.finish(claim,'passed',evidence,at+L.leaseMs),/lease/);
  db.transition(job.id,'active',at+L.leaseMs);
  const next=db.due(at+L.leaseMs)[0];
  assert.ok(next.at>claim.run.at);
  assert.equal(db.recover([claim.run.id],at+L.leaseMs).length,0);
  db.close();
});
test('one-shot recovery leaves no retry and allows cancel',async t=>{
  const f=await fixture(t),db=await f.open();
  const j=db.add('one',once(now),action,now);
  const c=db.claim(db.due(now)[0],now);
  db.recover([c.run.id],now+L.leaseMs);
  assert.throws(()=>db.transition(j.id,'active',now+L.leaseMs),/No remaining/);
  assert.equal(db.transition(j.id,'cancelled',now+L.leaseMs).state,'cancelled');
  db.close();
});
test('separate workspaces isolate ledgers; read-only connections cannot change them',async t=>{
  const f=await fixture(t);let db=await f.open();
  const j=db.add('local',once(now),action,now);db.close();
  const other=path.join(f.tmp,'other');await mkdir(other);
  assert.equal(await AutomationStore.open(other,{stateDir:f.stateDir,readOnly:true}),null);
  db=await f.open(true);
  assert.equal(db.show(j.id).job.name,'local');
  assert.throws(()=>db.add('no',once(now),action,now),/read-only/);
  db.close();
});
test('unsafe state file links rejected',async t=>{
  if(process.platform==='win32')return t.skip('symlink permissions differ on Windows');
  const f=await fixture(t),db=await f.open();
  const dir=db.directory;db.close();
  await rm(path.join(dir,'ledger.sqlite'));
  const out=path.join(f.tmp,'outside');await writeFile(out,'outside');
  await symlink(out,path.join(dir,'ledger.sqlite'));
  await assert.rejects(f.open(),/Unsafe/);
  assert.equal(await readFile(out,'utf8'),'outside');
});
const storeUrl=new URL('../dist/automation/store.js',import.meta.url).href;
function child(code,args){
  return new Promise((resolve,reject)=>{
    const p=spawn(process.execPath,['--input-type=module','-e',code,...args],{stdio:['ignore','pipe','pipe']});
    let out='',err='';p.stdout.on('data',x=>out+=x);p.stderr.on('data',x=>err+=x);
    p.on('error',reject);p.on('exit',status=>status===0?resolve(out.trim()):reject(Error('child '+status+': '+err)));
  });
}
test('independent concurrent process claims exactly once; abrupt exit preserves claim',async t=>{
  const f=await fixture(t),db=await f.open();
  const j=db.add('race',once(now),action,now),due=db.due(now)[0];
  const code=`import {AutomationStore} from ${JSON.stringify(storeUrl)};
    const [workspace,stateDir,record,at]=process.argv.slice(1);
    const s=await AutomationStore.open(workspace,{stateDir});const c=s.claim(JSON.parse(record),Number(at));
    console.log(c?'claimed':'lost');
    // Simulates process exit after committed claim, without finish.
    process.exit(0);`;
  const args=[f.workspace,f.stateDir,JSON.stringify(due),String(now)];
  const answers=await Promise.all(Array.from({length:8},()=>child(code,args)));
  assert.equal(answers.filter(x=>x==='claimed').length,1);
  assert.equal(answers.filter(x=>x==='lost').length,7);
  const result=db.show(j.id);
  assert.equal(result.runs.length,1);assert.equal(result.runs[0].status,'running');
  assert.equal(db.due(now+10*MINUTE).length,0);
  db.close();
});
test('job and evidence bounds reject malformed payloads',async t=>{
  const f=await fixture(t),db=await f.open();
  assert.throws(()=>db.add('bad\x1b',once(now),action,now),/job name/);
  assert.throws(()=>db.add('x'.repeat(121),once(now),action,now));
  assert.throws(()=>db.add('script',once(now),{kind:'verify',checks:['arbitrary']},now));
  assert.throws(()=>db.add('script',once(now),{kind:'inspect',command:'node'},now));
  const j=db.add('valid',once(now),action,now);
  const c=db.claim(db.due(now)[0],now);
  assert.throws(()=>db.finish(c,'passed',{kind:'system',summary:'large',facts:{x:'x'.repeat(L.evidenceBytes)}},now),/cap/);
  assert.equal(db.show(j.id).runs[0].status,'running');
  db.close();
});
