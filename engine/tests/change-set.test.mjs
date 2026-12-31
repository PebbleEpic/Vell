import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {mkdtemp,mkdir,writeFile,readFile,rm,readdir,symlink} from 'node:fs/promises';
import {writeFileSync,renameSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {Workspace} from '../dist/tools/workspace.js';
import {applyChanges,changeSetSchema} from '../dist/tools/change-set.js';
import {ChangeJournal} from '../dist/changes/journal.js';
import {hashText} from '../dist/changes/model.js';
import {runChangesCommand} from '../dist/cli/changes-command.js';

const initialA='const oldName = 1;\n',initialB='use(oldName);\n';
const nextA='const newName = 1;\n',nextB='use(newName);\n';
function request(){return {files:[
  {path:'a.ts',hunks:[{old:'oldName',new:'newName'}]},
  {path:'b.ts',hunks:[{old:'oldName',new:'newName'}]}
]};}
async function fixture(t){
  const tmp=await mkdtemp(path.join(os.tmpdir(),'vell-changes-')),root=path.join(tmp,'project'),stateDir=path.join(tmp,'state');
  await mkdir(root);
  await writeFile(path.join(root,'a.ts'),initialA);await writeFile(path.join(root,'b.ts'),initialB);
  const workspace=await Workspace.create(root);
  t.after(()=>rm(tmp,{recursive:true,force:true}));
  return {tmp,root,stateDir,workspace,read:n=>readFile(path.join(root,n),'utf8'),write:(n,s)=>writeFile(path.join(root,n),s)};
}
const yes=async()=>true;
test('schema describes existing-file multi-patch batch',()=>{
  assert.equal(changeSetSchema.name,'apply_changes');
  assert.equal(changeSetSchema.parameters.properties.files.minItems,2);
  assert.equal(changeSetSchema.parameters.properties.files.maxItems,8);
});
test('every file receives exact approval before any write, actual changes and journal verified',async t=>{
  const f=await fixture(t),review=[];
  const result=await applyChanges(f.workspace,request(),async r=>{
    assert.equal(await f.read('a.ts'),initialA);
    assert.equal(await f.read('b.ts'),initialB);
    review.push(r);return true;
  },{stateDir:f.stateDir});
  assert.equal(review.length,2);
  assert.match(review[0].detail,/Remove "oldName"\nInsert "newName"/);
  assert.match(review[0].detail,/not one atomic transaction/);
  assert.equal(result.status,'applied',JSON.stringify(result));
  assert.equal(await f.read('a.ts'),nextA);assert.equal(await f.read('b.ts'),nextB);
  const journal=await ChangeJournal.open(f.workspace,{stateDir:f.stateDir,readOnly:true});
  const record=journal.get(result.id);journal.close();
  assert.equal(record.state,'applied');
  assert.equal(record.files[0].beforeHash,hashText(initialA));
  assert.equal(record.files[1].observedHash,hashText(nextB));
  assert.ok(!JSON.stringify(record).includes('const newName'));
});
test('denial of second approval leaves both files untouched and creates no journal',async t=>{
  const f=await fixture(t);let requests=0;
  const result=await applyChanges(f.workspace,request(),async()=>++requests===1,{stateDir:f.stateDir});
  assert.equal(result.status,'denied');
  assert.equal(await f.read('a.ts'),initialA);assert.equal(await f.read('b.ts'),initialB);
  assert.deepEqual(await readdir(f.tmp),['project']);
});
test('no-save, missing paths, duplicates and invalid hunks fail before review',async t=>{
  const f=await fixture(t),never=async()=>assert.fail('must not prompt');
  await assert.rejects(applyChanges(f.workspace,request(),never,{save:false,stateDir:f.stateDir}),/No-save/);
  const missing=request();missing.files[1].path='new.ts';
  await assert.rejects(applyChanges(f.workspace,missing,never,{stateDir:f.stateDir}));
  const dup=request();dup.files[1].path='A.ts';
  await assert.rejects(applyChanges(f.workspace,dup,never,{stateDir:f.stateDir}),/Duplicate/);
  const overlap=request();overlap.files[1].hunks.push({old:'oldName)',new:'other)'});
  await assert.rejects(applyChanges(f.workspace,overlap,never,{stateDir:f.stateDir}),/overlap/);
  const secret=request();
  await assert.rejects(applyChanges(f.workspace,secret,never,{stateDir:f.stateDir,redact:s=>s.replaceAll('oldName','[REDACTED]')}),/sensitive/);
  assert.deepEqual(await readdir(f.tmp),['project']);
});
test('all-before stale check stops every write, preserving user edit',async t=>{
  const f=await fixture(t);let count=0;
  const result=await applyChanges(f.workspace,request(),async()=>{
    if(++count===2)await f.write('b.ts','user content\n');return true;
  },{stateDir:f.stateDir});
  assert.equal(result.status,'unchanged');
  assert.equal(await f.read('a.ts'),initialA);assert.equal(await f.read('b.ts'),'user content\n');
  assert.deepEqual(await readdir(f.tmp),['project']);
});
test('failed second commit with original content causes verified compensating rollback',async t=>{
  const f=await fixture(t);
  const result=await applyChanges(f.workspace,request(),yes,{stateDir:f.stateDir,onStatus:(phase,detail)=>{
    if(phase==='running'&&detail==='Applying b.ts'){
      // Same text, different inode: commitPatch must reject its stale identity.
      writeFileSync(path.join(f.root,'swap.txt'),initialB);
      renameSync(path.join(f.root,'swap.txt'),path.join(f.root,'b.ts'));
    }
  }});
  assert.equal(result.status,'rolled_back',JSON.stringify(result));
  assert.equal(await f.read('a.ts'),initialA);assert.equal(await f.read('b.ts'),initialB);
  assert.equal(result.files[0].state,'rolled_back');assert.equal(result.files[1].state,'not_applied');
  const journal=await ChangeJournal.open(f.workspace,{stateDir:f.stateDir,readOnly:true});
  assert.equal(journal.get(result.id).state,'rolled_back');journal.close();
});
test('external edit after first replacement is never clobbered by rollback',async t=>{
  const f=await fixture(t);
  const result=await applyChanges(f.workspace,request(),yes,{stateDir:f.stateDir,onStatus:(phase,detail)=>{
    if(phase==='running'&&detail==='Applying b.ts'){
      writeFileSync(path.join(f.root,'a.ts'),'developer edit\n');
      writeFileSync(path.join(f.root,'b.ts'),'developer second edit\n');
    }
  }});
  assert.equal(result.status,'partial',JSON.stringify(result));
  assert.equal(await f.read('a.ts'),'developer edit\n');
  assert.equal(await f.read('b.ts'),'developer second edit\n');
  assert.equal(result.files[0].state,'conflict');
  assert.equal(result.files[0].observation,'other');
  assert.equal(result.files[0].observedHash,hashText('developer edit\n'));
  const next={files:[
    {path:'a.ts',hunks:[{old:'developer',new:'third'}]},
    {path:'b.ts',hunks:[{old:'developer',new:'third'}]}
  ]};
  await assert.rejects(applyChanges(f.workspace,next,yes,{stateDir:f.stateDir}),/Resolve an earlier/);
  const lines=[],ui={interactive:true,info:s=>lines.push(s),approve:yes};
  assert.equal(await runChangesCommand(['show',result.id],ui,f.workspace,{stateDir:f.stateDir,save:false}),0);
  assert.match(lines.at(-1),/observed now other/);
  assert.match(lines.at(-1),new RegExp(hashText('developer edit\n')));
  assert.equal(await runChangesCommand(['reconcile',result.id],ui,f.workspace,{stateDir:f.stateDir}),0);
  assert.equal(await f.read('a.ts'),'developer edit\n');assert.equal(await f.read('b.ts'),'developer second edit\n');
  assert.equal((await applyChanges(f.workspace,next,yes,{stateDir:f.stateDir})).status,'applied');
});
test('exact same-content rewrite of prior file still prevents compensating rollback',async t=>{
  const f=await fixture(t);
  const result=await applyChanges(f.workspace,request(),yes,{stateDir:f.stateDir,onStatus:(phase,detail)=>{
    if(phase==='running'&&detail==='Applying b.ts'){
      writeFileSync(path.join(f.root,'swap-a.txt'),nextA);
      renameSync(path.join(f.root,'swap-a.txt'),path.join(f.root,'a.ts'));
      writeFileSync(path.join(f.root,'swap-b.txt'),initialB);
      renameSync(path.join(f.root,'swap-b.txt'),path.join(f.root,'b.ts'));
    }
  }});
  assert.equal(result.status,'partial',JSON.stringify(result));
  assert.equal(await f.read('a.ts'),nextA);assert.equal(result.files[0].state,'conflict');
});
test('cancel after approved first commit triggers bounded compensation',async t=>{
  const f=await fixture(t),controller=new AbortController();
  // Abort only after the first write by intercepting the second preflight.
  // The onStatus second applying callback is before commitPatch.
  const result=await applyChanges(f.workspace,request(),yes,{stateDir:f.stateDir,signal:controller.signal,onStatus:(phase,detail)=>{
    if(phase==='running'&&detail==='Applying b.ts')controller.abort();
  }});
  assert.equal(result.status,'rolled_back',JSON.stringify(result));
  assert.equal(await f.read('a.ts'),initialA);assert.equal(await f.read('b.ts'),initialB);
});
test('link escape rejected and no files mutated',async t=>{
  if(process.platform==='win32')return t.skip('Windows symlink permissions');
  const f=await fixture(t),outside=path.join(f.tmp,'outside.ts');
  await writeFile(outside,'oldName\n');await rm(path.join(f.root,'b.ts'));await symlink(outside,path.join(f.root,'b.ts'));
  await assert.rejects(applyChanges(f.workspace,request(),async()=>assert.fail('unsafe path reviewed'),{stateDir:f.stateDir}));
  assert.equal(await readFile(outside,'utf8'),'oldName\n');
  assert.equal(await f.read('a.ts'),initialA);
});
test('journal persists unresolved record on process crash; metadata-only reconcile refuses live PID',async t=>{
  const f=await fixture(t);
  const rows=request().files.map((file,i)=>({path:file.path,beforeHash:hashText(i?initialB:initialA),afterHash:hashText(i?nextB:nextA),state:'pending'}));
  const moduleUrl=new URL('../dist/changes/journal.js',import.meta.url).href,workspaceUrl=new URL('../dist/tools/workspace.js',import.meta.url).href;
  const code=`import {ChangeJournal} from ${JSON.stringify(moduleUrl)};
    import {Workspace} from ${JSON.stringify(workspaceUrl)};
    const [root,stateDir,rows]=process.argv.slice(1);
    const w=await Workspace.create(root);
    const j=await ChangeJournal.open(w,{stateDir});
    const c=j.begin(JSON.parse(rows));
    console.log(c.record.id);
    setTimeout(()=>process.exit(0),400);`;
  const child=spawn(process.execPath,['--input-type=module','-e',code,f.root,f.stateDir,JSON.stringify(rows)],{stdio:['ignore','pipe','pipe']});
  const exited=new Promise(resolve=>child.on('exit',resolve));
  let out='';
  const id=await new Promise((resolve,reject)=>{
    child.stdout.on('data',chunk=>{out+=chunk;if(out.includes('\n'))resolve(out.trim());});
    child.on('error',reject);
    child.on('exit',status=>{if(!out)reject(Error('child exited '+status));});
  });
  const journal=await ChangeJournal.open(f.workspace,{stateDir:f.stateDir});
  const record=journal.get(id);
  assert.equal(record.state,'running');
  assert.equal(journal.canReconcile(record),false);
  assert.throws(()=>journal.begin(rows),/Resolve/);
  assert.equal(await exited,0);
  assert.equal(journal.canReconcile(record),true);
  journal.close();
  const ui={interactive:true,info:()=>{},approve:yes};
  assert.equal(await runChangesCommand(['reconcile',id],ui,f.workspace,{stateDir:f.stateDir}),0);
  const reopened=await ChangeJournal.open(f.workspace,{stateDir:f.stateDir,readOnly:true});
  assert.equal(reopened.get(id).state,'reconciled');reopened.close();
  assert.equal(await f.read('a.ts'),initialA);assert.equal(await f.read('b.ts'),initialB);
});
test('read-only empty list and no-save reconcile create no ledger',async t=>{
  const f=await fixture(t),ui={interactive:true,info:()=>{},approve:yes};
  assert.equal(await runChangesCommand(['list'],ui,f.workspace,{stateDir:f.stateDir,save:false}),0);
  await assert.rejects(runChangesCommand(['reconcile','12345678'],ui,f.workspace,{stateDir:f.stateDir,save:false}),/No-save/);
  assert.deepEqual(await readdir(f.tmp),['project']);
});

test('changing an already-other hash during reconciliation invalidates review',async t=>{
  const f=await fixture(t);
  const result=await applyChanges(f.workspace,request(),yes,{stateDir:f.stateDir,onStatus:(phase,detail)=>{
    if(phase==='running'&&detail==='Applying b.ts'){
      writeFileSync(path.join(f.root,'a.ts'),'external one\n');
      writeFileSync(path.join(f.root,'b.ts'),'external two\n');
    }
  }});
  assert.equal(result.status,'partial');
  const ui={interactive:true,info:()=>{},approve:async()=>{
    await f.write('a.ts','external three\n');return true;
  }};
  await assert.rejects(runChangesCommand(['reconcile',result.id],ui,f.workspace,{stateDir:f.stateDir}),/changed during review/);
  const journal=await ChangeJournal.open(f.workspace,{readOnly:true,stateDir:f.stateDir});
  assert.equal(journal.get(result.id).state,'partial');journal.close();
  assert.equal(await f.read('a.ts'),'external three\n');
});
test('independent processes cannot both acquire the unresolved-record gate',async t=>{
  const f=await fixture(t);
  const rows=request().files.map((file,i)=>({path:file.path,beforeHash:hashText(i?initialB:initialA),afterHash:hashText(i?nextB:nextA),state:'pending'}));
  const initialized=await ChangeJournal.open(f.workspace,{stateDir:f.stateDir});initialized.close();
  const code=`import {ChangeJournal} from ${JSON.stringify(new URL('../dist/changes/journal.js',import.meta.url).href)};
    import {Workspace} from ${JSON.stringify(new URL('../dist/tools/workspace.js',import.meta.url).href)};
    const [root,stateDir,rows]=process.argv.slice(1);
    const w=await Workspace.create(root),j=await ChangeJournal.open(w,{stateDir});
    try{j.begin(JSON.parse(rows));console.log('won');}
    catch(e){if(!String(e).includes('Resolve an earlier'))throw e;console.log('lost');}
    j.close();`;
  const run=()=>new Promise((resolve,reject)=>{
    const p=spawn(process.execPath,['--input-type=module','-e',code,f.root,f.stateDir,JSON.stringify(rows)],{stdio:['ignore','pipe','pipe']});
    let out='',err='';p.stdout.on('data',x=>out+=x);p.stderr.on('data',x=>err+=x);
    p.on('error',reject);p.on('exit',c=>c===0?resolve(out.trim()):reject(Error(err)));
  });
  const results=await Promise.all(Array.from({length:6},run));
  assert.equal(results.filter(x=>x==='won').length,1);
  assert.equal(results.filter(x=>x==='lost').length,5);
  const journal=await ChangeJournal.open(f.workspace,{readOnly:true,stateDir:f.stateDir});
  assert.equal(journal.list().length,1);journal.close();
});
test('journal durability failure after a write stops all further file writes',async t=>{
  if(process.platform==='win32')return t.skip('POSIX permission fixture');
  const f=await fixture(t),{chmodSync}=await import('node:fs');
  const initialized=await ChangeJournal.open(f.workspace,{stateDir:f.stateDir});
  const ledger=path.join(initialized.directory,'journal.sqlite');initialized.close();
  const result=await applyChanges(f.workspace,request(),yes,{stateDir:f.stateDir,onStatus:(phase,detail)=>{
    if(phase==='running'&&detail==='Applying a.ts')chmodSync(ledger,0o644);
  }});
  assert.equal(result.status,'uncertain',JSON.stringify(result));
  assert.equal(await f.read('a.ts'),nextA);
  assert.equal(await f.read('b.ts'),initialB);
  chmodSync(ledger,0o600);
  const journal=await ChangeJournal.open(f.workspace,{stateDir:f.stateDir,readOnly:true});
  const saved=journal.get(result.id);journal.close();
  assert.equal(saved.state,'running');
  assert.equal(saved.files[0].state,'applying');
  assert.equal(saved.files[1].state,'pending');
});
