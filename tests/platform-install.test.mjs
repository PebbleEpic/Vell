import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {verifyRuntime,stageRuntime,unixShim,installUnixShim,uninstallUnixShim} from '../scripts/platform-install.mjs';
function fixture(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'vell-install-fixture-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const runtime=path.join(dir,'runtime'),releases=path.join(dir,'releases');fs.mkdirSync(runtime);fs.mkdirSync(releases);
  const items={'engine/package.json':'{"version":"0.0.5"}','launch.mjs':'console.log("vell")','dist/vell.mjs':'// fixture','engine/dist/cli/args.js':'// fixture','scripts/install.mjs':'// fixture'};
  const manifest=[];
  for(const [name,text] of Object.entries(items)){
    const file=path.join(runtime,name);
    fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,text);
    manifest.push(createHash('sha256').update(text).digest('hex')+'  '+name);
  }
  fs.writeFileSync(path.join(runtime,'SHA256SUMS.txt'),manifest.join('\n')+'\n');
  return{dir,runtime,releases};
}
test('authenticated runtime manifest is checked, then staged transactionally and reusable',t=>{
  const {runtime,releases}=fixture(t);
  assert.equal(verifyRuntime(runtime).count,5);
  const first=stageRuntime(runtime,releases);
  assert.equal(first.version,'0.0.5');assert.equal(first.reused,false);
  assert.equal(verifyRuntime(first.dest).manifest,first.manifest);
  assert.equal(stageRuntime(runtime,releases).reused,true);
  assert.equal(fs.readdirSync(releases).length,1);
});
test('tampering, traversal, extra files and damaged installed releases fail closed',t=>{
  const {runtime,releases}=fixture(t);
  const installed=stageRuntime(runtime,releases);
  fs.appendFileSync(path.join(installed.dest,'launch.mjs'),'changed');
  assert.throws(()=>stageRuntime(runtime,releases),/checksum/);
  fs.writeFileSync(path.join(runtime,'unknown.txt'),'extra');
  assert.throws(()=>verifyRuntime(runtime),/Unexpected/);
  fs.rmSync(path.join(runtime,'unknown.txt'));
  fs.appendFileSync(path.join(runtime,'SHA256SUMS.txt'),'a'.repeat(64)+'  ../outside\n');
  assert.throws(()=>verifyRuntime(runtime),/Unsafe/);
});
test('Unix launcher safely quotes locations, refuses foreign files and removes only its own shim',t=>{
  const {dir}=fixture(t);
  const file=path.join(dir,'vell'),node='/path/Node with spaces/node',script="/path/me's/vell/launch.mjs";
  assert.match(unixShim(node,script), /"\$@"/);
  assert.match(unixShim(node,script), /'"'"'/);
  fs.writeFileSync(file,'foreign');assert.throws(()=>installUnixShim(file,node,script),/unowned/);
  assert.throws(()=>uninstallUnixShim(file),/unowned/);
  assert.equal(fs.readFileSync(file,'utf8'),'foreign');
  fs.rmSync(file);installUnixShim(file,node,script);
  assert.equal(fs.readFileSync(file,'utf8'),unixShim(node,script));
  uninstallUnixShim(file);assert.equal(fs.existsSync(file),false);
});
