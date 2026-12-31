import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtemp,mkdir,readFile,readdir,realpath,rm,stat,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {Sessions,freshSession} from '../dist/core/session.js';
import {inspectSessionEvidence,EVIDENCE_LIMITS} from '../dist/core/session-evidence.js';
const launcher=fileURLToPath(new URL('../../launch.mjs',import.meta.url));
async function fixture(t){
  const tmp=await mkdtemp(path.join(os.tmpdir(),'vell-evidence-'));
  t.after(()=>rm(tmp,{recursive:true,force:true}));
  const project=path.join(tmp,'project'),state=path.join(tmp,'state');await mkdir(project);
  const root=await realpath(project),store=await Sessions.open(root,state),s=freshSession(root,'fixture','model','code','http://fixture.invalid');
  const add=async(text,name='read_file',callId=randomUUID(),session=s)=>{
    const r=await store.archiveToolResult(session,callId,name,text);(session.toolEvidence??=[]).push(r);return r;
  };
  const cli=(args,other={})=>spawnSync(process.execPath,[launcher,'--cwd',root,...args],{cwd:root,env:{...process.env,VELL_PROVIDER:'offline-no-provider',VELL_STATE_DIR:state,NO_COLOR:'1',...other},encoding:'utf8',timeout:12_000});
  return {root,state,store,s,add,cli,tmp};
}
function ok(r){assert.equal(r.status,0,[r.stderr,r.stdout,r.error?.message].filter(Boolean).join('\n'));return r.stdout;}

test('actual immutable archived payload is visible from a compacted session; overlapping refs have one stable number',async t=>{
  const {store,s,add}=await fixture(t);const first=await add('earlier full result');
  const archive=await store.contextArchive(s);s.contextArchiveId=archive.id;s.toolEvidence=[first];
  const second=await add('later full result');await store.save(s);
  const r=await inspectSessionEvidence(store,s.id);
  assert.equal(r.snapshots,2);assert.equal(r.referenceCount,2);assert.equal(r.olderHistoryNotScanned,false);
  assert.deepEqual(r.rows.map(x=>[x.index,x.id]),[[2,second.id],[1,first.id]]);
  assert.equal(JSON.stringify(r).includes('earlier full result'),false);
  assert.equal((await inspectSessionEvidence(store,s.id,'1')).text,'earlier full result');
  assert.equal((await inspectSessionEvidence(store,s.id,first.id)).record.index,1);
  await add('latest');await store.save(s);assert.equal((await inspectSessionEvidence(store,s.id,'1')).record.id,first.id);
  const branch=await store.branch(s.id);assert.equal((await inspectSessionEvidence(store,branch.id,second.id)).text,'later full result');
});

test('one listing page verifies at most sixteen bodies; older pages retain their original indices',async t=>{
  const {store,s,add}=await fixture(t);
  for(let i=1;i<=EVIDENCE_LIMITS.rows+3;i++)await add(`log ${i}`);
  await store.save(s);
  const one=await inspectSessionEvidence(store,s.id),two=await inspectSessionEvidence(store,s.id,'list','2');
  assert.equal(one.pages,2);assert.equal(one.rows.length,16);assert.deepEqual(two.rows.map(r=>r.index),[3,2,1]);
  assert.deepEqual(one.rows.concat(two.rows).map(r=>r.index),Array.from({length:19},(_,i)=>19-i));
  assert.equal((await inspectSessionEvidence(store,s.id,String(two.rows[0].index))).text,'log 3');
  await assert.rejects(inspectSessionEvidence(store,s.id,'list','3'),/index has 2 pages/);
});

test('selecting an ID outside the recorded chain never opens it, even within the same workspace and endpoint',async t=>{
  const {root,store,s,add}=await fixture(t);await store.save(s);
  const other=freshSession(root,s.provider,s.model,'code','http://fixture.invalid');const r=await add('private unrelated log','read_file','same_call',other);await store.save(other);
  let reads=0;const original=store.toolEvidence.bind(store);store.toolEvidence=(...a)=>{reads++;return original(...a);};
  for(const selector of [r.id,'../../other','1',randomUUID()])await assert.rejects(inspectSessionEvidence(store,s.id,selector),/No matching evidence/);
  assert.equal(reads,0);
});

test('missing or foreign evidence references are not advertised as valid records; contents never leak',async t=>{
  const {root,store,s,add}=await fixture(t);
  const foreign=freshSession(root,s.provider,'other model','code','http://another-endpoint.invalid');
  const r=await add('private unrelated log','read_file','foreign',foreign);s.toolEvidence=[r,{...r,id:randomUUID()}];await store.save(s);
  const listing=await inspectSessionEvidence(store,s.id);assert.equal(listing.unavailableOnPage,2);assert.deepEqual(listing.rows,[]);
  for(const selector of [r.id,'2'])await assert.rejects(inspectSessionEvidence(store,s.id,selector),{message:'Evidence is unavailable or does not match this session'});
});

test('a live session cannot impersonate an immutable archive by its title; provider/endpoint mismatches fail closed',async t=>{
  const {root,store,s,add}=await fixture(t);
  const foreign=freshSession(root,'other',s.model,'code','http://other.invalid');const a=await store.contextArchive(foreign);
  s.contextArchiveId=a.id;await store.save(s);
  await assert.rejects(inspectSessionEvidence(store,s.id),/Incompatible context archive/);
  const named=freshSession(root,s.provider,s.model,'code','http://fixture.invalid');named.title='just a title (context archive)';await add('unrelated','read_file','call',named);await store.save(named);
  s.contextArchiveId=named.id;await store.save(s);await assert.rejects(inspectSessionEvidence(store,s.id),/Incompatible context archive/);
});

test('ancestor depth is bounded and reports omitted history rather than searching outside the scope',async t=>{
  const {store,s,add}=await fixture(t);const first=await add('oldest');
  for(let i=0;i<EVIDENCE_LIMITS.ancestors+1;i++){
    const old=await store.contextArchive(s);s.contextArchiveId=old.id;s.toolEvidence=[];await add(`item ${i}`);
  }
  await store.save(s);const index=await inspectSessionEvidence(store,s.id);
  assert.equal(index.snapshots,9);assert.equal(index.olderHistoryNotScanned,true);assert.ok(!index.rows.some(r=>r.id===first.id));
  await assert.rejects(inspectSessionEvidence(store,s.id,first.id),/No matching evidence/);
});

test('UTF-8 pages concatenate exactly: a very long line, emoji at cut, CRLF, blank lines and final unterminated text',async t=>{
  const {store,s,add}=await fixture(t);
  const text='a'.repeat(4095)+'😀'+'z'.repeat(4094)+'\r\n'+'\n'.repeat(89)+'終わり\n'+'é'.repeat(9999)+'\r\n'+'done';
  await add(text);await store.save(s);
  const pages=[await inspectSessionEvidence(store,s.id,'1')];
  for(let p=2;p<=pages[0].pages;p++)pages.push(await inspectSessionEvidence(store,s.id,'1',String(p)));
  assert.equal(pages.map(p=>p.text).join(''),text);let cursor=0;
  for(const p of pages){const data=Buffer.from(p.text);assert.equal(p.startByte,cursor);cursor+=data.length;assert.equal(p.endByteExclusive,cursor);assert.ok(data.length<=4096);
    assert.ok(p.text.split('\n').length-(p.text.endsWith('\n')?1:0)<=64);assert.equal(p.text.includes('\uFFFD'),false);
    const before=Buffer.from(text).subarray(0,p.startByte).toString('utf8');assert.equal(p.firstLine,before.split('\n').length);
    assert.equal(p.continuedFromPreviousLine,!!before.length&&!before.endsWith('\n'));assert.equal(p.continuesOnNextPage,p.endByteExclusive<Buffer.byteLength(text)&&!p.text.endsWith('\n'));
  }
  assert.equal(cursor,Buffer.byteLength(text));assert.ok(pages.some(p=>p.continuesOnNextPage));
  await assert.rejects(inspectSessionEvidence(store,s.id,'1',String(pages.length+1)),/Evidence has/);
  for(const p of ['-1','0','01','1.1','NaN','1e2','99999999999'])await assert.rejects(inspectSessionEvidence(store,s.id,'1',p),/positive whole/);
});

test('empty saved result has one explicitly empty page, not an invented content line',async t=>{
  const {store,s,add}=await fixture(t);await add('');await store.save(s);
  const p=await inspectSessionEvidence(store,s.id,'1');assert.equal(p.pages,1);assert.equal(p.text,'');assert.equal(p.firstLine,null);assert.equal(p.lastLine,null);assert.equal(p.record.bytes,0);
});

test('real launcher lists private scoped records, renders inert terminal output and streams exactly one lossless NDJSON event; no mutation or inference needed',async t=>{
  const {root,state,store,s,add,cli,tmp}=await fixture(t);
  const body='\u001b[31mfirst\u001b[0m\r\n\u202e second\u0085\n';const r=await add(body,'read_file','one');await store.save(s);
  const file=path.join(root,'tracked.txt');await writeFile(file,'unchanged');const names=await readdir(store.directory);
  const before=await Promise.all(names.map(async name=>{const file=path.join(store.directory,name);return [await readFile(file,'utf8'),(await stat(file,{bigint:true})).mtimeNs];}));
  const command=['--no-save','sessions','evidence',s.id];
  const listing=JSON.parse(ok(cli(['--json',...command])));assert.equal(listing.type,'session_evidence_list');assert.equal(listing.rows[0].id,r.id);assert.equal(JSON.stringify(listing).includes('first'),false);
  const plain=ok(cli([...command,'1']));assert.match(plain,/first/);assert.ok(!/[\x1b\u0085\u202e]/u.test(plain));assert.ok(plain.includes('\\u001b'));
  const json=ok(cli(['--json',...command,r.id,'1']));assert.equal(json.trim().split('\n').length,1);assert.ok(!/[\x1b\u0085\u202e]/u.test(json));assert.equal(JSON.parse(json).text,body);
  assert.ok(ok(cli(['help','sessions'])).includes('evidence ID'));assert.notEqual(cli([...command,r.id,'1','extra']).status,0);
  assert.equal(await readFile(file,'utf8'),'unchanged');assert.deepEqual(await readdir(root),['tracked.txt']);assert.deepEqual(await readdir(store.directory),names);
  for(const [i,n] of names.entries()){const f=path.join(store.directory,n);assert.equal(await readFile(f,'utf8'),before[i][0]);assert.equal((await stat(f,{bigint:true})).mtimeNs,before[i][1]);}
  const missing=path.join(tmp,'missing');const m=cli(command,{VELL_STATE_DIR:missing});assert.notEqual(m.status,0);assert.match(m.stderr,/No saved sessions for this project/);
  await assert.rejects(stat(missing),{code:'ENOENT'});assert.ok(!m.stderr.includes(state));
});

test('real file read clipped in a provider fixture can be inspected from the saved bytes after the working file changes',async t=>{
  const {root,store,s,cli}=await fixture(t),endpoint='http://fixture.invalid';
  const [{Agent},{Registry},{Workspace},{registerModelCatalog}]=await Promise.all([import('../dist/core/agent.js'),import('../dist/tools/registry.js'),import('../dist/tools/workspace.js'),import('../dist/core/token-context.js')]);
  registerModelCatalog(s.provider,endpoint,[{id:s.model,label:'Bounded fixture',contextWindow:12000,maxOutputTokens:2000}]);
  const marker='ORIGINAL_READ_FINAL_BYTES',file=path.join(root,'output.txt'),body='x'.repeat(30_000)+marker;
  await writeFile(file,body);let requests=0;
  const provider={name:s.provider,model:s.model,endpoint,listModels:async()=>[],complete:async messages=>{
    if(++requests===1)return {text:'',finish:'tools',tools:[{id:'read_once',name:'read_file',arguments:JSON.stringify({path:'output.txt'})}]};
    assert.match(messages.at(-1).content,/Tool output truncated/);assert.ok(!messages.at(-1).content.includes(marker));return {text:'Read complete.',tools:[],finish:'stop'};
  }};
  const agent=new Agent(provider,new Registry(await Workspace.create(root),async()=>true,t=>t),s,store,()=>{});
  const turn=await agent.turn('Read output.txt');assert.equal(turn.ok,true,turn.reason);assert.equal(requests,2);
  await writeFile(file,'Different current file contents.');
  const command=['--json','sessions','evidence',s.id];const index=JSON.parse(ok(cli(command)));
  assert.equal(index.rows.length,1);const record=index.rows[0];assert.equal(record.callId,'read_once');assert.equal(record.bytes,Buffer.byteLength(body));
  const first=JSON.parse(ok(cli([...command,record.id])));const last=JSON.parse(ok(cli([...command,record.id,String(first.pages)])));
  assert.ok(last.text.endsWith(marker));assert.equal(last.endByteExclusive,record.bytes);assert.equal(await readFile(file,'utf8'),'Different current file contents.');
});
