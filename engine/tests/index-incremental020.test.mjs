import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,rename,symlink,link,rm,readdir,utimes,stat} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {Workspace} from "../dist/tools/workspace.js";
import {RepositoryIndex,INDEX_LIMITS} from "../dist/tools/repository-index.js";
import {scanIndexDirectory,candidateCurrent,DirectoryScanError} from "../dist/tools/index-scan.js";
import {orderedBatch,INDEX_CONCURRENCY} from "../dist/tools/index-batch.js";
import {containsIndexSecret,sensitiveIndexPath} from "../dist/tools/index-privacy.js";
async function fixture(t){
 const root=await mkdtemp(path.join(os.tmpdir(),"vell-index020-")),project=path.join(root,"project");
 await mkdir(project);t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=await Workspace.create(project),index=new RepositoryIndex(workspace);
 const put=async(p,text)=>{const file=path.join(project,p);await mkdir(path.dirname(file),{recursive:true});await writeFile(file,text);return file;};
 return {root,project,workspace,index,put};
}
test("incremental scope changes retain bounded cache without returning other scope",async t=>{
 const {index,put}=await fixture(t);
 await put("src/a/a.ts","export function sharedAlpha() {}");
 await put("src/b/b.ts","export function sharedBravo() {}");
 let result=await index.search({query:"shared",directory:"src/a",kind:"symbol"});
 assert.deepEqual(result.hits.map(h=>h.path),["src/a/a.ts"]);assert.equal(result.stats.read,1);
 result=await index.search({query:"shared",directory:"src/b",kind:"symbol"});
 assert.deepEqual(result.hits.map(h=>h.path),["src/b/b.ts"]);assert.equal(result.stats.read,1);
 result=await index.search({query:"shared",directory:"src/a",kind:"symbol"});
 assert.equal(result.stats.reused,1);assert.equal(result.stats.read,0);
 result=await index.search({query:"shared",kind:"symbol"});
 assert.equal(result.stats.reused,2);assert.equal(result.stats.read,0);
 assert.deepEqual(result.hits.map(h=>h.path),["src/a/a.ts","src/b/b.ts"]);
});
test("literal matches outrank split case and underscore identifiers; explicit filenames are exact substring only",async t=>{
 const {index,put}=await fixture(t);
 await put("src/auth.ts","export function verifyCheckoutToken() {}\nexport function verify_checkout_token() {}");
 await put("src/auth.test.ts","export function unrelated() {}");
 await put("src/combined.ts","export function HTTPServer() {}");
 const r=await index.search({query:"verify checkout token",kind:"symbol"});
 assert.deepEqual(r.hits.map(h=>h.name),["verifyCheckoutToken","verify_checkout_token"]);
 const literal=await index.search({query:"verifyCheckoutToken",kind:"symbol"});
 assert.equal(literal.hits[0].name,"verifyCheckoutToken");
 assert.equal((await index.search({query:"HTTP server",kind:"symbol"})).hits[0].name,"HTTPServer");
 assert.deepEqual((await index.search({query:"auth.ts",kind:"file"})).hits.map(h=>h.path),["src/auth.ts"]);
});
test("sensitive names are never read and credential-bearing source never produces symbols",async t=>{
 const {workspace,index,put}=await fixture(t);
 const token="ghp_"+"a".repeat(32);
 await put("src/api-key.ts","function restrictedTarget() {}");
 await put("src/my-secret-folder/a.ts","function restrictedTarget() {}");
 await put("src/"+token+".ts","function restrictedTarget() {}");
 await put("src/opaque.ts","const secretValue = '"+token+"';\nfunction restrictedTarget() {}");
 await put("src/safe.ts","function restrictedTarget() {}");
 const files=[];const read=workspace.read.bind(workspace);
 workspace.read=async(...args)=>{files.push(args[0]);return read(...args);};
 const r=await index.search({query:"restrictedTarget",kind:"symbol"});
 assert.deepEqual(r.hits.map(h=>h.path),["src/safe.ts"]);
 assert.ok(!files.some(p=>sensitiveIndexPath(p)));
 const names=await index.search({query:"src",kind:"file"});
 assert.ok(!names.hits.some(h=>sensitiveIndexPath(h.path)));
 assert.doesNotMatch(JSON.stringify(r),new RegExp(token));
 assert.equal(containsIndexSecret(token),true);
});
test("failed directory scan counts consumed entries and rejects an changed pinned descriptor",async t=>{
 if(process.platform!=="linux"){t.skip("Linux procfd behavior");return;}
 const {workspace,project,put}=await fixture(t);
 await put("src/a.ts","function target() {}");
 const checked=workspace.checked.bind(workspace);let calls=0;
 workspace.checked=async(...args)=>{
  const value=await checked(...args);
  if(args[0]==="src"&&args[1]==="directory"&&++calls===2)await writeFile(path.join(project,"src","new.ts"),"x");
  return value;
 };
 await assert.rejects(scanIndexDirectory(workspace,"src",10),error=>{
  assert.ok(error instanceof DirectoryScanError);assert.equal(error.visited,1);
  assert.match(error.message,/changed/);return true;
 });
});
test("intermediate symlink swap after a workspace check cannot enumerate outside directory",async t=>{
 if(process.platform!=="linux"){t.skip("Linux procfd behavior");return;}
 const {root,workspace,project,put}=await fixture(t);
 await put("outer/src/a.ts","function target() {}");
 const outside=path.join(root,"outside");await mkdir(path.join(outside,"src"),{recursive:true});
 await writeFile(path.join(outside,"src","outsideSecret.ts"),"function outsideSecret() {}");
 const checked=workspace.checked.bind(workspace);let swapped=false;
 workspace.checked=async(...args)=>{
  const value=await checked(...args);
  if(!swapped&&args[0]==="outer/src"){
   swapped=true;await rename(path.join(project,"outer"),path.join(project,"old"));
   await symlink(outside,path.join(project,"outer"));
  }
  return value;
 };
 await assert.rejects(scanIndexDirectory(workspace,"outer/src",10),/Unverified directory descriptor/);
});
test("metadata snapshot and last-mile verification reject modified and hardlinked targets",async t=>{
 const {project,workspace,put}=await fixture(t);
 const name=await put("src/a.ts","function alpha() {}");
 const scan=await scanIndexDirectory(workspace,"src",10);
 assert.equal(scan.children.length,1);
 const candidate=scan.children[0];assert.equal(await candidateCurrent(workspace,candidate),true);
 const before=await stat(name);
 await writeFile(name,"function bravo() {}");await utimes(name,before.atime,before.mtime);
 assert.equal(await candidateCurrent(workspace,candidate),false);
 if(process.platform!=="win32"){
  const fresh=(await scanIndexDirectory(workspace,"src",10)).children[0];
  await link(name,path.join(project,"alias.ts"));
  assert.equal(await candidateCurrent(workspace,fresh),false);
 }
});
test("cold source changed after the safe read is not cached or returned",async t=>{
 const {workspace,index,put}=await fixture(t),file=await put("src/a.ts","function alpha() {}");
 const read=workspace.read.bind(workspace);let changed=false;
 workspace.read=async(...args)=>{
  const text=await read(...args);
  if(!changed&&args[0]==="src/a.ts"){changed=true;await writeFile(file,"function bravo() {}");}
  return text;
 };
 const first=await index.search({query:"alpha",kind:"symbol"});
 assert.equal(first.hits.length,0);assert.equal(first.truncated,true);
 const second=await index.search({query:"bravo",kind:"symbol"});
 assert.equal(second.hits[0].name,"bravo");assert.equal(second.stats.reused,0);
});
test("warm source changed after metadata inventory is not returned",async t=>{
 const {workspace,index,put}=await fixture(t),file=await put("src/a.ts","function alpha() {}");
 await index.search({query:"alpha",kind:"symbol"});
 const checked=workspace.checked.bind(workspace);let changed=false;
 workspace.checked=async(...args)=>{
  const value=await checked(...args);
  if(!changed&&args[0]==="src/a.ts"&&args[1]==="read"){changed=true;await writeFile(file,"function bravo() {}");}
  return value;
 };
 const warm=await index.search({query:"alpha",kind:"symbol"});
 assert.equal(warm.hits.length,0);assert.equal(warm.truncated,true);
 assert.equal((await index.search({query:"bravo",kind:"symbol"})).hits[0].name,"bravo");
});
test("ordered batches bound simultaneous work and drain cancelled work",async()=>{
 let active=0,maximum=0;
 const work=Array.from({length:60},(_,i)=>i);
 const result=await orderedBatch(work,async i=>{
  active++;maximum=Math.max(active,maximum);
  await new Promise(resolve=>setTimeout(resolve,(i%3)+1));
  active--;return i*i;
 });
 assert.deepEqual(result,work.map(i=>i*i));assert.ok(maximum<=INDEX_CONCURRENCY);assert.ok(maximum>1);
 const ac=new AbortController();
 await assert.rejects(orderedBatch(work,async i=>{
  active++;
  if(i===2)ac.abort();
  await new Promise(resolve=>setTimeout(resolve,3));active--;
  return i;
 },ac.signal),/cancelled/);
 assert.equal(active,0);
});
test("bounded scan never creates local cache files and honors entry limit",async t=>{
 const {workspace,index,project,put}=await fixture(t);
 for(let i=0;i<50;i++)await put("src/"+i+".ts","function target() {}");
 const before=await readdir(project),scan=await scanIndexDirectory(workspace,"src",17);
 assert.equal(scan.visited,17);assert.equal(scan.children.length,17);assert.equal(scan.truncated,true);
 const r=await index.search({query:"target",kind:"symbol",limit:3});
 assert.equal(r.hits.length,3);assert.ok(r.stats.bytesRead<=INDEX_LIMITS.readBytes);
 assert.deepEqual(await readdir(project),before);
});
