import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,access,readFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {runProcess,ProcessError,minimalEnvironment} from '../dist/tools/process.js';
import {ProcessOutput} from '../dist/tools/process-output.js';
import {parseProcStat} from '../dist/tools/process-ownership.js';
const command=code=>[process.execPath,'-e',code];
async function fixture(t){
  const root=await mkdtemp(path.join(os.tmpdir(),'vell-process-reliability-'));
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:100}));
  return root;
}
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));

test('bounded raw and decoded output accounting across streams',()=>{
  const deliveries={stdout:[],stderr:[]};
  const capture=new ProcessOutput(7,(stream,text)=>deliveries[stream].push(text));
  assert.equal(capture.consume('stdout',Buffer.from([0xf0,0x9f])),false);
  assert.equal(capture.consume('stderr',Buffer.from('xy')),false);
  assert.equal(capture.consume('stdout',Buffer.from([0x98,0x80])),false);
  assert.equal(capture.consume('stderr',Buffer.from('zzz')),true);
  capture.end();
  assert.equal(capture.stdout,'😀');
  assert.equal(capture.stderr,'xyz');
  assert.deepEqual(capture.evidence(),{
    limitBytes:7,encoding:'utf8-with-replacement',
    stdout:{observedBytes:4,acceptedBytes:4,retainedUtf8Bytes:4},
    stderr:{observedBytes:5,acceptedBytes:3,retainedUtf8Bytes:3},
    rawLimitReached:true,decodedLimitReached:false
  });
  assert.equal(deliveries.stdout.join(''),capture.stdout);
  assert.equal(deliveries.stderr.join(''),capture.stderr);
});
test('invalid UTF8 expansion cannot exceed retained-byte budget',()=>{
  const capture=new ProcessOutput(8);
  assert.equal(capture.consume('stdout',Buffer.from([0xff,0xff,0xff,0xff])),true);
  capture.end();
  assert.equal(capture.stdout,'\uFFFD\uFFFD');
  assert.equal(capture.evidence().stdout.acceptedBytes,4);
  assert.equal(capture.evidence().stdout.retainedUtf8Bytes,6);
  assert.equal(capture.evidence().decodedLimitReached,true);
});
test('fragmented writes retain exact 128KiB bounded contents',()=>{
  const count=128*1024,capture=new ProcessOutput(count);
  const single=Buffer.from('x');
  for(let n=0;n<count;n++)assert.equal(capture.consume(n%2?'stdout':'stderr',single),false);
  capture.end();assert.equal(capture.stdout.length,count/2);assert.equal(capture.stderr.length,count/2);
  assert.equal(capture.truncated,false);
});
test('proc stat parser handles process names containing parentheses',()=>{
  assert.deepEqual(parseProcStat('100 (A ) unusual ) name) S 1 90 90 0 0'),{pid:100,group:90,session:90,state:'S'});
  assert.deepEqual(parseProcStat('20 (gone) Z 1 20 20 0 0'),{pid:20,group:20,session:20,state:'Z'});
  assert.equal(parseProcStat('bad'),null);
  assert.equal(parseProcStat('1 (name) S 1 xx 1'),null);
});
test('real nonzero exit metadata and stdout/stderr live output agree',async t=>{
  const root=await fixture(t),live={stdout:'',stderr:''};
  const result=await runProcess(command("process.stdout.write('first\\n');process.stderr.write('second\\n');process.exitCode=7"),root,{onOutput:(s,txt)=>live[s]+=txt});
  assert.equal(result.status,7);assert.equal(result.signal,null);
  assert.equal(result.stdout,'first\n');assert.equal(result.stderr,'second\n');
  assert.equal(result.stdout,live.stdout);assert.equal(result.stderr,live.stderr);
  const evidence=result.termination;
  assert.equal(evidence.reason,'completed');assert.equal(evidence.commandSpawnObserved,true);
  assert.equal(evidence.commandExitObserved,true);assert.equal(evidence.commandCloseObserved,true);
  assert.deepEqual(evidence.observedStatus,{status:7,signal:null});
  assert.equal(evidence.cleanup.strategy,'none');
  assert.equal(evidence.output.stdout.acceptedBytes,6);
});
test('explicit argv is not shell-evaluated and inherited credential is absent',async t=>{
  const root=await fixture(t);
  const previous=process.env.VELL_TEST_PRIVATE;
  process.env.VELL_TEST_PRIVATE='hidden-secret';
  try{
    const result=await runProcess([process.execPath,'-e',"console.log(JSON.stringify([process.argv[1],process.env.VELL_TEST_PRIVATE??null]))",'$(echo dangerous);&'],root);
    assert.deepEqual(JSON.parse(result.stdout),['$(echo dangerous);&',null]);
    assert.equal(minimalEnvironment({PATH:'/test',NODE_OPTIONS:'--require hidden',OPENAI_API_KEY:'secret'}).OPENAI_API_KEY,undefined);
  }finally{if(previous===undefined)delete process.env.VELL_TEST_PRIVATE;else process.env.VELL_TEST_PRIVATE=previous;}
});
test('real stdin forwarding is complete under backpressure',async t=>{
  const root=await fixture(t),stdin='ç😀\n'.repeat(100_000);
  const result=await runProcess(command("const h=require('node:crypto').createHash('sha256');process.stdin.on('data',c=>h.update(c));process.stdin.on('end',()=>console.log(h.digest('hex')))"),root,{stdin,timeout:5000});
  assert.equal(result.status,0);
  assert.equal(result.stdout.trim(),createHash('sha256').update(stdin).digest('hex'));
  assert.equal(result.termination.commandCloseObserved,true);
});
test('child closes stdin intentionally without supervisor failure',async t=>{
  const root=await fixture(t);
  const result=await runProcess(command("process.stdin.destroy();console.log('done')"),root,{stdin:'x'.repeat(2*1024*1024),timeout:5000});
  assert.equal(result.status,0);assert.equal(result.stdout,'done\n');
});
test('actual mixed multibyte and invalid output reports bounded text and raw evidence',async t=>{
  const root=await fixture(t);
  const result=await runProcess(command("process.stdout.write(Buffer.from([0x61,0xff,0xff,0xff,0xff]));setTimeout(()=>{},1000)"),root,{limit:6});
  assert.equal(result.truncated,true);
  assert.equal(result.termination.reason,'output-limit');
  assert.equal(Buffer.byteLength(result.stdout)<=6,true);
  assert.equal(result.termination.output.stdout.acceptedBytes,5);
  assert.equal(result.termination.output.decodedLimitReached,true);
});
test('combined output cap never doubles across stdout and stderr',async t=>{
  const root=await fixture(t),live={stdout:'',stderr:''};
  const result=await runProcess(command("process.stdout.write('a'.repeat(12000));process.stderr.write('b'.repeat(12000));setTimeout(()=>{},1000)"),root,
    {limit:16000,onOutput:(stream,text)=>live[stream]+=text});
  assert.equal(result.truncated,true);
  assert.equal(result.status,null);
  assert.equal(Buffer.byteLength(result.stdout)+Buffer.byteLength(result.stderr),16000);
  assert.equal(result.stdout,live.stdout);assert.equal(result.stderr,live.stderr);
  const o=result.termination.output;
  assert.equal(o.stdout.acceptedBytes+o.stderr.acceptedBytes,16000);
  assert.ok(o.stdout.observedBytes+o.stderr.observedBytes>16000);
});
test('pre-abort never starts the executable and spawn failures carry actual evidence',async t=>{
  const root=await fixture(t),controller=new AbortController();controller.abort();
  await assert.rejects(runProcess(command("require('node:fs').writeFileSync('late.txt','bad')"),root,{signal:controller.signal}),/cancelled/i);
  await assert.rejects(access(path.join(root,'late.txt')),e=>e.code==='ENOENT');
  await assert.rejects(runProcess(['vell-nonexistent-test-executable-f7b21'],root),e=>{
    assert.ok(e instanceof ProcessError);assert.match(e.message,/Cannot start command/);
    assert.equal(e.result.termination.reason,'spawn-error');
    assert.equal(e.result.termination.commandSpawnObserved,false);return true;
  });
});
test('callback abort race returns cancellation evidence rather than false completion',async t=>{
  const root=await fixture(t),controller=new AbortController();
  await assert.rejects(runProcess(command("console.log('READY');setTimeout(()=>require('node:fs').writeFileSync('late.txt','bad'),900)"),root,
    {signal:controller.signal,onOutput:(stream,text)=>{if(stream==='stdout'&&text.includes('READY'))controller.abort();}}),e=>{
      assert.ok(e instanceof ProcessError);assert.match(e.message,/Command cancelled/);
      assert.equal(e.result.termination.reason,'cancelled');
      assert.match(e.result.stdout,/READY/);
      if(process.platform==='win32')assert.equal(e.result.cleanupUnconfirmed,true);
      return true;
    });
  await wait(1000);await assert.rejects(access(path.join(root,'late.txt')),e=>e.code==='ENOENT');
});
test('nonzero signal observed on normal child lifecycle, not synthesized stop',async t=>{
  if(process.platform==='win32')return t.skip('POSIX signal semantics');
  const root=await fixture(t);
  const result=await runProcess(command("process.kill(process.pid,'SIGTERM')"),root);
  assert.equal(result.status,null);assert.equal(result.signal,'SIGTERM');
  assert.deepEqual(result.termination.observedStatus,{status:null,signal:'SIGTERM'});
  assert.equal(result.termination.cleanup.signalRequested,false);
});
test('supervisor anchors process group after command leader exits with inherited pipes',async t=>{
  if(process.platform==='win32')return t.skip('POSIX group supervision');
  const root=await fixture(t);
  const late="console.log('DESCENDANT_READY');setTimeout(()=>require('node:fs').writeFileSync('late.txt','bad'),1000)";
  const code="const {spawn}=require('node:child_process');const c=spawn(process.execPath,['-e',"+JSON.stringify(late)+"],{stdio:['ignore','inherit','inherit']});c.unref();process.exit(0)";
  const result=await runProcess(command(code),root,{timeout:500});
  assert.equal(result.timedOut,true);
  assert.match(result.stdout,/DESCENDANT_READY/);
  assert.equal(result.termination.commandExitObserved,true);
  assert.equal(result.termination.commandCloseObserved,false);
  assert.equal(result.termination.observedStatus.status,0);
  assert.equal(result.termination.cleanup.strategy,'posix-owned-group');
  assert.equal(result.termination.cleanup.signalAccepted,true);
  assert.equal(result.termination.cleanup.descendants,'same-group-only');
  await wait(1100);await assert.rejects(access(path.join(root,'late.txt')),e=>e.code==='ENOENT');
});
test('timeout never signals separately spawned, unrelated processes',async t=>{
  if(process.platform==='win32')return t.skip('POSIX process group boundary');
  const root=await fixture(t);
  const other=spawn(process.execPath,['-e',"setTimeout(()=>require('node:fs').writeFileSync('unrelated.txt','alive'),250)"],{cwd:root,stdio:'ignore'});
  const exited=new Promise(resolve=>other.once('exit',(status)=>resolve(status)));
  const result=await runProcess(command("setTimeout(()=>{},5000)"),root,{timeout:100});
  assert.equal(result.timedOut,true);
  assert.equal(await exited,0);
  assert.equal(await readFile(path.join(root,'unrelated.txt'),'utf8'),'alive');
});
test('parent IPC loss stops actual inherited descendants with no late effects',async t=>{
  if(process.platform==='win32')return t.skip('POSIX parent IPC supervisor');
  const root=await fixture(t);
  const moduleUrl=new URL('../dist/tools/process.js',import.meta.url).href;
  const commandCode="console.log('STARTED');setTimeout(()=>require('node:fs').writeFileSync('late.txt','bad'),950)";
  const parent=spawn(process.execPath,['--input-type=module','-e',`import {runProcess} from ${JSON.stringify(moduleUrl)};await runProcess([process.execPath,'-e',${JSON.stringify(commandCode)}],process.cwd(),{onOutput:(_s,x)=>{if(x.includes('STARTED')){console.log('ready');process.exit(0)}}});`],{cwd:root,stdio:['ignore','pipe','pipe']});
  let text='';parent.stdout.on('data',b=>text+=b);
  const status=await new Promise(resolve=>parent.once('exit',resolve));
  assert.equal(status,0);assert.match(text,/ready/);
  await wait(1000);await assert.rejects(access(path.join(root,'late.txt')),e=>e.code==='ENOENT');
});
test('normal completion does not claim or perform arbitrary background cleanup',async t=>{
  if(process.platform==='win32')return t.skip('POSIX group semantics');
  const root=await fixture(t);
  const code="const c=require('node:child_process').spawn(process.execPath,['-e',\"setTimeout(()=>require('node:fs').writeFileSync('background.txt','ok'),250)\"],{stdio:'ignore'});c.unref()";
  const result=await runProcess(command(code),root,{timeout:3000});
  assert.equal(result.status,0);assert.equal(result.termination.cleanup.descendants,'not-checked');
  await wait(350);assert.equal(await readFile(path.join(root,'background.txt'),'utf8'),'ok');
});
test('callback throwing does not interrupt captured execution',async t=>{
  const root=await fixture(t);
  const result=await runProcess(command("console.log('ok')"),root,{onOutput:()=>{throw Error('observer failed')}});
  assert.equal(result.stdout,'ok\n');assert.equal(result.status,0);
});
