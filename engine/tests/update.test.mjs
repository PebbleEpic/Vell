import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compareStableVersions,parseRelease,checkForUpdate,downloadRelease,automaticUpdateEnabled,isManagedInstallation} from '../dist/update/client.js';
import {inspectSetupZip,extractSetupZip} from '../dist/update/zip.js';
import {installUpdate} from '../dist/update/install.js';
import {parseArgs} from '../dist/cli/args.js';
const hash=b=>createHash('sha256').update(b).digest('hex');
const release=(bytes=Buffer.from('zip'),version='0.0.8')=>({tag_name:'v'+version,draft:false,prerelease:false,assets:[{
 name:'Vell-'+version+'-User-Setup.zip',state:'uploaded',browser_download_url:'https://github.com/PebbleEpic/Vell/releases/download/v'+version+'/Vell-'+version+'-User-Setup.zip',size:bytes.length,digest:'sha256:'+hash(bytes)
}]});
test('stable version order, fixed asset identity, missing digest and downgrade rejected',()=>{
  assert.equal(compareStableVersions('0.10.0','0.9.9'),1);
  assert.throws(()=>compareStableVersions('0.8.0-beta','0.8.0'));
  assert.equal(parseRelease(release(),'0.0.7').status,'available');
  assert.equal(parseRelease(release(),'0.0.8').status,'current');
  assert.equal(parseRelease(release(),'1.0.0').status,'current');
  let r=release();r.assets[0].digest=null;assert.equal(parseRelease(r,'0.0.7').status,'unavailable');
  r=release();r.assets[0].browser_download_url='https://bad.invalid/a';assert.equal(parseRelease(r,'0.0.7').status,'unavailable');
  r=release();r.prerelease=true;assert.equal(parseRelease(r,'0.0.7').status,'unavailable');
  r=release();r.assets.push({...r.assets[0]});assert.equal(parseRelease(r,'0.0.7').status,'unavailable');
});
test('metadata checks fixed HTTPS origin and never send provider credentials',async()=>{
  let calls=0;
  const result=await checkForUpdate('0.0.7',undefined,async(url,options)=>{
    calls++;assert.equal(url,'https://api.github.com/repos/PebbleEpic/Vell/releases/latest');
    assert.equal(options.redirect,'error');assert.equal(options.headers.authorization,undefined);
    return Response.json(release());
  });
  assert.equal(calls,1);assert.equal(result.status,'available');
  assert.equal((await checkForUpdate('0.0.7',undefined,async()=>new Response('not json'))).status,'unavailable');
});
test('download follows only allowed GitHub storage redirects and verifies exact bytes',async()=>{
  const bytes=Buffer.from('fixture'),asset=parseRelease(release(bytes),'0.0.7').release;
  const urls=[];
  const got=await downloadRelease(asset,undefined,async (url,options)=>{
    urls.push(url);assert.equal(options.redirect,'manual');assert.equal(options.headers.authorization,undefined);
    return urls.length===1?new Response(null,{status:302,headers:{location:'https://release-assets.githubusercontent.com/github-production-release-asset/123/file?token=fixture'}}):new Response(bytes);
  });
  assert.deepEqual(got,bytes);assert.equal(urls.length,2);
  await assert.rejects(downloadRelease(asset,undefined,async()=>new Response(null,{status:302,headers:{location:'https://bad.invalid/asset'}})),/untrusted/);
  await assert.rejects(downloadRelease(asset,undefined,async()=>new Response(Buffer.from('xxxxxxx'))),/verification/);
  await assert.rejects(downloadRelease(asset,undefined,async()=>new Response(Buffer.alloc(100))),/limit/);
  const abort=new AbortController();abort.abort();await assert.rejects(downloadRelease(asset,abort.signal,async()=>new Response(bytes)));
});
test('opt-out, no-save and CLI command grammar',()=>{
  const prior=process.env.VELL_UPDATE_CHECK;
  try{delete process.env.VELL_UPDATE_CHECK;assert.equal(automaticUpdateEnabled(true),true);
    assert.equal(automaticUpdateEnabled(false),false);assert.equal(automaticUpdateEnabled(true,false),false);
    process.env.VELL_UPDATE_CHECK='0';assert.equal(automaticUpdateEnabled(true),false);
  }finally{if(prior===undefined)delete process.env.VELL_UPDATE_CHECK;else process.env.VELL_UPDATE_CHECK=prior;}
  assert.equal(parseArgs(['--no-update-check','chat']).checkUpdates,false);
  assert.throws(()=>parseArgs(['--no-save','update','install']),/no-save/);
  assert.throws(()=>parseArgs(['update','install','unexpected']),/Usage/);
});
// Independent tiny stored ZIP writer for safety and execution fixtures.
function crc32(b){let crc=0xffffffff;for(const byte of b){crc^=byte;for(let k=0;k<8;k++)crc=(crc&1)?0xedb88320^(crc>>>1):crc>>>1;}return (crc^0xffffffff)>>>0;}
function zip(files){
  let offset=0;const locals=[],central=[];
  for(const [name,value] of Object.entries(files)){
    const n=Buffer.from(name),b=Buffer.from(value),crc=crc32(b),l=Buffer.alloc(30),c=Buffer.alloc(46);
    l.writeUInt32LE(0x04034b50);l.writeUInt16LE(20,4);l.writeUInt32LE(crc,14);l.writeUInt32LE(b.length,18);l.writeUInt32LE(b.length,22);l.writeUInt16LE(n.length,26);
    c.writeUInt32LE(0x02014b50);c.writeUInt16LE(0x314,4);c.writeUInt16LE(20,6);c.writeUInt32LE(crc,16);c.writeUInt32LE(b.length,20);c.writeUInt32LE(b.length,24);c.writeUInt16LE(n.length,28);c.writeUInt32LE(0x81a40000,38);c.writeUInt32LE(offset,42);
    locals.push(l,n,b);central.push(c,n);offset+=l.length+n.length+b.length;
  }
  const end=Buffer.alloc(22),body=Buffer.concat(central);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(Object.keys(files).length,8);end.writeUInt16LE(Object.keys(files).length,10);end.writeUInt32LE(body.length,12);end.writeUInt32LE(offset,16);
  return Buffer.concat([...locals,body,end]);
}
function setupFiles(){
  const pkg='{"version":"0.0.8"}';
  return {'install-vell.mjs':'// fixture only','runtime/engine/package.json':pkg,'runtime/SHA256SUMS.txt':hash(pkg)+'  engine/package.json\n'};
}
test('ZIP reader rejects traversal, case aliases, hidden data, checksum and version mismatch',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'vell-update-zip-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const files=setupFiles();
  assert.equal(inspectSetupZip(zip(files)).length,3);
  assert.throws(()=>inspectSetupZip(zip({...files,'../outside':'x'})),/unsafe|invalid/i);
  assert.throws(()=>inspectSetupZip(zip({...files,'Runtime/ENGINE/package.json':'x'})),/colliding|collision/i);
  assert.throws(()=>inspectSetupZip(Buffer.concat([Buffer.from('x'),zip(files)])),/unsafe/i);
  const sub=join(dir,'ok');await mkdir(sub);
  await extractSetupZip(zip(files),sub,'0.0.8');
  const wrong=join(dir,'wrong');await mkdir(wrong);
  await assert.rejects(extractSetupZip(zip(files),wrong,'0.0.9'),/version differs/);
  const damaged=join(dir,'damaged');await mkdir(damaged);
  await assert.rejects(extractSetupZip(zip({...files,'runtime/engine/package.json':'{"version":"0.0.9"}'}),damaged,'0.0.9'),/hash mismatch/);
});
test('approved user-scope install runs verified setup, strips credentials, refuses stale/denied update',{skip:process.platform==='win32'},async t=>{
  const home=await mkdtemp(join(tmpdir(),'vell-update-home-'));t.after(()=>rm(home,{recursive:true,force:true}));
  const prior={HOME:process.env.HOME,OPENAI_API_KEY:process.env.OPENAI_API_KEY,entry:process.argv[1],fetch:globalThis.fetch};
  t.after(()=>{for(const key of ['HOME','OPENAI_API_KEY']){if(prior[key]===undefined)delete process.env[key];else process.env[key]=prior[key];}process.argv[1]=prior.entry;globalThis.fetch=prior.fetch;});
  process.env.HOME=home;process.env.OPENAI_API_KEY='fixture-not-for-child';
  const current=join(home,'.local','share','vell','releases','0.0.7');await mkdir(current,{recursive:true});await mkdir(join(home,'.local','bin'),{recursive:true});
  const entry=join(current,'launch.mjs');await writeFile(entry,'// fixture');process.argv[1]=entry;
  const q=s=>"'"+s.replaceAll("'","'\"'\"'")+"'";
  const shim=join(home,'.local','bin','vell'),node=await realpath(process.execPath);
  await writeFile(shim,'#!/bin/sh\n# Vell managed user launcher v1\nexec '+q(node)+' '+q(entry)+' "$@"\n');
  assert.equal(await isManagedInstallation('0.0.7'),true);
  const payload=zip({...setupFiles(),'install-vell.mjs': "import {writeFileSync} from 'node:fs';import {join} from 'node:path';if(process.env.OPENAI_API_KEY)process.exit(3);writeFileSync(join(process.env.HOME,'setup-proof'),'verified');"});
  const approved=parseRelease(release(payload),'0.0.7').release;let downloads=0;
  globalThis.fetch=async()=>{downloads++;return new Response(payload);};
  await assert.rejects(installUpdate('0.0.7',approved,false),/explicit approval/);assert.equal(downloads,0);
  await installUpdate('0.0.7',approved,true);assert.equal(downloads,1);
  assert.equal(await readFile(join(home,'setup-proof'),'utf8'),'verified');
  await writeFile(shim,'changed manually');
  await assert.rejects(installUpdate('0.0.7',approved,true),/current managed/);assert.equal(downloads,1);
});
