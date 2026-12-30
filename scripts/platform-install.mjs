#!/usr/bin/env node
/** User-scoped installer, shipped beside an authenticated runtime/ tree.
 * Never downloads files, modifies shell profiles, or deletes saved histories.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const here=path.dirname(fileURLToPath(import.meta.url));
const MAX_FILE=32*1024*1024, MAX_TOTAL=512*1024*1024, MAX_FILES=20000;
const MARK='# Vell managed user launcher v1';
const hash=buf=>createHash('sha256').update(buf).digest('hex');

export function verifyRuntime(root) {
  const rootStat=fs.lstatSync(root);
  if(!rootStat.isDirectory()||rootStat.isSymbolicLink())throw Error('Invalid runtime directory.');
  const manifest=path.join(root,'SHA256SUMS.txt'),stat=fs.lstatSync(manifest);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>4*1024*1024)throw Error('Invalid runtime manifest.');
  const txt=fs.readFileSync(manifest,'utf8'),entries=new Map();
  for(const line of txt.trimEnd().split('\n')){
    const m=/^([a-f0-9]{64})  (.+)$/.exec(line);
    if(!m||entries.size>=MAX_FILES)throw Error('Invalid runtime manifest entry.');
    const name=m[2];
    if(name.split('/').some(p=>!p||p==='.'||p==='..'||/[\\:<>"|?*\x00-\x1f]/.test(p)||/[. ]$/.test(p)||/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(p))||
      name.toLowerCase()==='sha256sums.txt'||entries.has(name.toLowerCase()))throw Error('Unsafe runtime path.');
    entries.set(name.toLowerCase(),{name,hash:m[1]});
  }
  let count=0,total=0;
  function walk(dir,prefix=''){
    for(const item of fs.readdirSync(dir,{withFileTypes:true})){
      const name=prefix+item.name,file=path.join(dir,item.name),st=fs.lstatSync(file);
      if(st.isSymbolicLink())throw Error('Linked runtime entry.');
      if(st.isDirectory()){walk(file,name+'/');continue;}
      if(name==='SHA256SUMS.txt')continue;
      const e=entries.get(name.toLowerCase());
      if(!e||e.name!==name||!st.isFile()||st.nlink!==1||st.size>MAX_FILE)throw Error('Unexpected runtime file: '+name);
      total+=st.size;if(total>MAX_TOTAL)throw Error('Runtime exceeds installation limit.');
      if(hash(fs.readFileSync(file))!==e.hash)throw Error('Runtime checksum mismatch: '+name);
      entries.delete(name.toLowerCase());count++;
    }
  }
  walk(root);
  if(entries.size)throw Error('Missing runtime files.');
  const meta=JSON.parse(fs.readFileSync(path.join(root,'engine','package.json'),'utf8'));
  if(!/^\d+\.\d+\.\d+$/.test(meta.version))throw Error('Invalid Vell release version.');
  for(const file of ['launch.mjs','dist/vell.mjs','engine/dist/cli/args.js','scripts/install.mjs']){
    if(!fs.lstatSync(path.join(root,file)).isFile())throw Error('Incomplete runtime.');
  }
  return {version:meta.version,manifest:hash(Buffer.from(txt)),count};
}
function protectedDirectory(dir) {
  const st=fs.lstatSync(dir);
  if(!st.isDirectory()||st.isSymbolicLink())throw Error('Refusing linked or non-directory install path: '+dir);
}
function childDirectory(parent,child){
  protectedDirectory(parent);
  const dir=path.join(parent,child);
  if(!fs.existsSync(dir))fs.mkdirSync(dir,{mode:0o700});
  protectedDirectory(dir);
  return dir;
}
const shellQuote=s=>"'"+s.replaceAll("'","'\"'\"'")+"'";
export function unixShim(node,script){return '#!/bin/sh\n'+MARK+'\nexec '+shellQuote(node)+' '+shellQuote(script)+' "$@"\n';}
function recognizeShim(file){
  const st=fs.lstatSync(file,{throwIfNoEntry:false});
  if(!st)return false;
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>8192)throw Error('Refusing to alter a foreign launcher.');
  const text=fs.readFileSync(file,'utf8');
  if(!text.startsWith('#!/bin/sh\n'+MARK+'\nexec ')||text.split('\n').length!==4)
    throw Error('Refusing to alter an existing unowned vell command.');
  return true;
}
export function installUnixShim(file,node,script){
  recognizeShim(file);
  const temp=file+'.'+process.pid+'.tmp';
  fs.writeFileSync(temp,unixShim(node,script),{mode:0o755,flag:'wx'});
  try{fs.renameSync(temp,file);}finally{fs.rmSync(temp,{force:true});}
}
export function uninstallUnixShim(file){if(recognizeShim(file))fs.unlinkSync(file);}
export function stageRuntime(source,releases){
  const info=verifyRuntime(source),dest=path.join(releases,info.version);
  if(fs.existsSync(dest)){
    if(verifyRuntime(dest).manifest!==info.manifest)throw Error('This release version already exists with different files. Keep it as a backup and move it explicitly.');
    return {dest,...info,reused:true};
  }
  const temp=fs.mkdtempSync(path.join(releases,'.install-'));
  try{
    const payload=path.join(temp,'runtime');
    fs.cpSync(source,payload,{recursive:true,errorOnExist:true,force:false,verbatimSymlinks:true});
    if(verifyRuntime(payload).manifest!==info.manifest)throw Error('Staged runtime changed during installation.');
    fs.renameSync(payload,dest);
    return {dest,...info,reused:false};
  }finally{if(fs.existsSync(temp))fs.rmSync(temp,{recursive:true,force:true});}
}
function main(){
  const args=process.argv.slice(2);
  if(args.includes('--help')){console.log('node install-vell.mjs [--uninstall]\nInstalls verified bundled runtime into a per-user directory. Requires Node 22.18+.');return;}
  if(args.length>1||args.length===1&&args[0]!=='--uninstall')throw Error('Unknown option (use --help).');
  const [major,minor]=process.versions.node.split('.').map(Number);
  if(major<22||major===22&&minor<18)throw Error('Install official Node.js 22.18 or newer before running the installer.');
  if(!['win32','linux','darwin'].includes(process.platform))throw Error('Unsupported installer platform.');
  const windows=process.platform==='win32',home=fs.realpathSync(os.homedir());
  let base,releases,shim;
  if(windows){
    if(!process.env.LOCALAPPDATA||!path.isAbsolute(process.env.LOCALAPPDATA))throw Error('LOCALAPPDATA unavailable.');
    base=childDirectory(process.env.LOCALAPPDATA,'Vell');
    releases=childDirectory(base,'releases');
  }else{
    const local=childDirectory(home,'.local');
    base=childDirectory(childDirectory(local,'share'),'vell');
    releases=childDirectory(base,'releases');
    shim=path.join(childDirectory(local,'bin'),'vell');
  }
  if(args.includes('--uninstall')){
    if(windows){
      // Only execute the verified bundled uninstall helper.
      verifyRuntime(path.join(here,'runtime'));
      const result=spawnSync(process.execPath,[path.join(here,'runtime','scripts','install.mjs'),'--uninstall'],{stdio:'inherit',shell:false});
      if(result.status!==0)throw Error('Could not unregister Windows launcher.');
    }else uninstallUnixShim(shim);
    console.log('Removed launcher. Releases, project files and conversations were preserved.');
    return;
  }
  const result=stageRuntime(path.join(here,'runtime'),releases);
  if(windows){
    const launch=spawnSync(process.execPath,[path.join(result.dest,'scripts','install.mjs')],{stdio:'inherit',shell:false});
    if(launch.status!==0)throw Error('Runtime is installed, but Windows launcher registration failed. Run vell.cmd in '+result.dest);
  }else{
    installUnixShim(shim,fs.realpathSync(process.execPath),path.join(result.dest,'launch.mjs'));
    console.log('Installed launcher: '+shim);
    if(!(process.env.PATH||'').split(path.delimiter).includes(path.dirname(shim)))
      console.log('Use the full launcher path, or add '+path.dirname(shim)+' to your PATH. No shell profile was edited.');
  }
  console.log('Vell '+result.version+' — '+result.count+' files verified. Run vell doctor, then vell setup.');
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{main();}catch(e){console.error('Vell installer: '+e.message);process.exitCode=1;}
}
