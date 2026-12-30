import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {safeWindowsPath, userPathWithLauncher, launcherText, changeInstallation, ownedNativeLauncher} from '../scripts/install.mjs';

const bin = 'C:\\Users\\Me\\AppData\\Local\\Vell\\bin';
const value = launcherText('C:\\Program Files\\nodejs\\node.exe', 'C:\\My Apps\\Vell\\launch.mjs');

test('PATH update prepends the stable bin, preserving unrelated and legacy entries', () => {
  const original = '%USERPROFILE%\\bin;C:\\Downloads\\Vell;C:\\Other Apps;;';
  const next = userPathWithLauncher(original, bin, true);
  assert.equal(next, bin + ';' + original);
  assert.equal(userPathWithLauncher(next, bin, true), next);
  assert.equal(userPathWithLauncher(next, bin, false), original);
  assert.equal(userPathWithLauncher('C:\\Other;'+bin.toUpperCase()+'\\;C:\\Another', bin, true),
    bin+';C:\\Other;C:\\Another');
});

test('launcher uses literal validated paths and disables delayed expansion', () => {
  assert.match(value, /setlocal DisableDelayedExpansion/);
  assert.ok(value.includes('"C:\\Program Files\\nodejs\\node.exe" "C:\\My Apps\\Vell\\launch.mjs" %*'));
  for(const input of ['C:\\bad%PATH%\\x','C:\\bad;path','C:\\bad"quote','C:\\bad\npath','\\\\server\\share','relative']) {
    assert.throws(()=>safeWindowsPath(input));
  }
  assert.throws(()=>launcherText('C:\\nöde.exe','C:\\app\\launch.mjs'), /ASCII/);
});

function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'vell-launcher-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  let current={kind:'ExpandString',value:'%USERPROFILE%\\bin'};
  const file=path.join(dir,'vell.cmd');
  const registry={read:()=>({...current}),write:(value,kind,old)=>{
    assert.equal(current.value,old); current={kind,value};
  }};
  const change=(install, extra={})=>changeInstallation({file,bin,value,registry,install,...extra});
  return {file,registry,change};
}

test('install/update/uninstall preserve registry kind and remaining PATH entries', t=>{
  const {file,registry,change}=fixture(t);
  change(true); assert.equal(fs.readFileSync(file,'utf8'),value);
  assert.equal(registry.read().value,bin+';%USERPROFILE%\\bin');
  assert.equal(registry.read().kind,'ExpandString');
  assert.equal(change(true).changed,false);
  const newer=launcherText('C:\\Program Files\\nodejs\\node.exe','C:\\Vell\\launch.mjs');
  change(true,{value:newer}); assert.equal(fs.readFileSync(file,'utf8'),newer);
  change(false); assert.equal(fs.existsSync(file),false);
  assert.equal(registry.read().value,'%USERPROFILE%\\bin');
});

test('registry failure rolls back a new launcher and rejects foreign existing launchers', t=>{
  const {file,change}=fixture(t);
  assert.throws(()=>change(true,{registry:{read:()=>({kind:'String',value:''}),write:()=>{throw Error('denied')}}}),/denied/);
  assert.equal(fs.existsSync(file),false);
  fs.writeFileSync(file,'@echo off\r\nrem foreign');
  assert.throws(()=>change(true),/non-Vell/);
  assert.throws(()=>change(false),/non-Vell/);
  assert.equal(fs.readFileSync(file,'utf8'),'@echo off\r\nrem foreign');
});

test('Windows launcher has no PowerShell script shadow or execution policy change',()=>{
  const root=new URL('../',import.meta.url);
  assert.equal(fs.existsSync(new URL('vell.ps1',root)),false);
  assert.match(fs.readFileSync(new URL('vell.cmd',root),'utf8'),/node\.exe "%~dp0launch\.mjs" %\*/);
  assert.doesNotMatch(fs.readFileSync(new URL('scripts/install.mjs',root),'utf8'),/Set-ExecutionPolicy|-ExecutionPolicy\s+Bypass/i);
});


// These are digest ownership fixtures, not executable Windows smoke tests.
test('native launcher ownership refuses foreign files or mismatched digest', t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'vell-native-owner-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'vell.exe'),owner=file+'.vell-owner';
  assert.equal(ownedNativeLauncher(dir),null);
  const bytes=Buffer.from('MZ harmless ownership fixture');
  fs.writeFileSync(file,bytes);
  assert.throws(()=>ownedNativeLauncher(dir),/unowned/);
  fs.writeFileSync(owner,'Vell managed native launcher v1\n'+createHash('sha256').update(bytes).digest('hex')+'\n');
  assert.deepEqual(ownedNativeLauncher(dir),{file,owner});
  fs.appendFileSync(file,'changed');
  assert.throws(()=>ownedNativeLauncher(dir),/altered/);
});
