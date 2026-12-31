import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,rm,readFile,writeFile,lstat,link,symlink,rename,chmod,readdir,unlink} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {spawn} from "node:child_process";
import {randomUUID} from "node:crypto";
import {Workspace} from "../dist/tools/workspace.js";
import {MemoryStore} from "../dist/memory/store.js";
import {MEMORY_LIMITS,encodeSnapshot,decodeSnapshot,sha256} from "../dist/memory/types.js";

const input=(text="Architecture uses small modules and bounded requests",title="Architecture",tags=["core"])=>({kind:"decision",title,text,tags});
async function fixture(t){
  const root=await mkdtemp(path.join(os.tmpdir(),"vell-memory-")),project=path.join(root,"project"),base=path.join(root,"state");
  t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(project);const workspace=await Workspace.create(project),store=await MemoryStore.open(workspace,base);
  return {root,project,base,workspace,store,file:path.join(store.directory,"memory.json"),lock:path.join(store.directory,"write.lock")};
}
const write=(file,text)=>writeFile(file,text,{mode:0o600});

test("persistent CRUD, normalization, provenance, monotonic revisions and exact text",async t=>{
  const {store,workspace,base,file}=await fixture(t);
  const s=await store.status();assert.deepEqual([s.entries,s.revision,s.storageBytes],[0,0,0]);
  const value=input("UTF-8: café 你好 日本語 🦉\n\tkeep exact space  ","Title",["Core","core","API"]);
  const first=await store.add(value);
  assert.deepEqual(first.tags,["api","core"]);assert.equal(first.text,value.text);
  assert.deepEqual(first.origin,{type:"user"});
  assert.equal(first.revision,1);assert.equal((await store.status()).revision,1);
  const reloaded=await MemoryStore.open(workspace,base);
  assert.deepEqual(await reloaded.get(first.id),first);
  const changed=await reloaded.edit(first.id,1,input("New decision"));
  assert.equal(changed.id,first.id);assert.equal(changed.created,first.created);assert.equal(changed.revision,2);
  assert.equal((await store.status()).revision,2);
  const removed=await store.remove(first.id,2);assert.deepEqual(removed,changed);
  assert.equal((await store.snapshot()).entries.length,0);assert.equal((await store.status()).revision,3);
  const st=await lstat(file);if(process.platform!=="win32")assert.equal(st.mode&0o777,0o600);
  assert.deepEqual(await readdir(store.directory),["memory.json"]);
});
test("entry compare-and-swap rejects stale edits and deletion without overwriting newer revision",async t=>{
  const {store,file}=await fixture(t),first=await store.add(input());
  await store.edit(first.id,1,input("new text"));
  const before=await readFile(file);
  await assert.rejects(store.edit(first.id,1,input("stale")),/changed/);
  await assert.rejects(store.remove(first.id,1),/changed/);
  assert.deepEqual(await readFile(file),before);
  assert.equal((await store.get(first.id)).text,"new text");
  assert.equal((await store.status()).lease,undefined);
});
test("invalid inputs are refused before creation or mutation",async t=>{
  const {store,file}=await fixture(t);
  const rows=[
    {...input(),kind:"system"},
    input("    "),
    input("hello\x1b[31m"),
    input("hello\u202eexe"),
    input("x\u0000y"),
    input("broken\ud800"),
    input("a".repeat(MEMORY_LIMITS.bodyBytes+1)),
    input("🦉".repeat(MEMORY_LIMITS.bodyBytes/4+1)),
    input("ok","line\nnew"),
    input("ok","a".repeat(MEMORY_LIMITS.titleBytes+1)),
    input("ok","title",["../secret"]),
    input("ok","title",["-malformed"]),
    input("ok","title",["a".repeat(33)]),
    input("ok","title",Array.from({length:13},(_,i)=>"k"+i)),
    {...input(),role:"system"},
  ];
  for(const row of rows)await assert.rejects(store.add(row));
  await assert.rejects(lstat(file),{code:"ENOENT"});
  assert.equal((await store.status()).revision,0);
});
test("workspace separation, copied snapshot and current root replacement rejection",async t=>{
  const {root,project,workspace,store,base,file}=await fixture(t);
  const entry=await store.add(input("Only for original project"));
  const otherPath=path.join(root,"other");
  await mkdir(otherPath);
  const other=await MemoryStore.open(await Workspace.create(otherPath),base);
  assert.equal((await other.snapshot()).entries.length,0);
  await assert.rejects(other.get(entry.id),/not found/);
  const bytes=await readFile(file);
  await write(path.join(other.directory,"memory.json"),bytes);
  await assert.rejects(other.snapshot(),/different workspace identity/);
  await rename(project,path.join(root,"project-old"));await mkdir(project);
  await assert.rejects(store.snapshot(),/workspace root changed/i);
  const reopened=await MemoryStore.open(await Workspace.create(project),base);
  await assert.rejects(reopened.snapshot(),/different workspace identity/);
  await assert.rejects(workspace.verifyRoot(),/root changed/);
});
test("private state cannot be placed inside the project",async t=>{
  const {workspace}=await fixture(t);
  const inside=path.join(workspace.root,"inside");
  await assert.rejects(MemoryStore.open(workspace,inside),/outside/);
  await assert.rejects(lstat(inside),{code:"ENOENT"});
});
test("byte checksum and canonical schema fail closed against tampering",async t=>{
  const {store,file}=await fixture(t);
  await store.add(input());
  const good=await readFile(file),env=JSON.parse(good);
  const corruptions=[
    "not JSON",
    Buffer.from([0xc0,0xaf]),
    good.toString().replace("Architecture uses","Maliciously uses"),
    JSON.stringify({...env,format:"vell-memory-v2"}),
    JSON.stringify({...env,payload:{...env.payload,version:2},sha256:sha256(JSON.stringify({...env.payload,version:2}))}),
    good.toString().replace('"version":1','"version":1,"version":1'),
    good.toString()+"\n",
    JSON.stringify({...env,extra:"not supported"}),
  ];
  for(const bad of corruptions){
    await write(file,bad);
    const before=await readFile(file);
    await assert.rejects(store.snapshot());
    await assert.rejects(store.add(input("must not repair automatically")));
    assert.deepEqual(await readFile(file),before);
    assert.equal(await lstat(path.join(store.directory,"write.lock")).catch(e=>e.code),"ENOENT");
  }
  await write(file,good);assert.equal((await store.snapshot()).entries.length,1);
});
test("hashed but invalid schema, duplicate IDs, mismatched origins or revisions still rejected",async t=>{
  const {store,file}=await fixture(t);
  const row=await store.add(input()),good=await store.snapshot();
  const origin={type:"session",id:randomUUID(),index:1,role:"user",digest:sha256("different")};
  const tampered=[
    {...good,entries:[row,row]},
    {...good,revision:0},
    {...good,entries:[{...row,extra:true}]},
    {...good,entries:[{...row,revision:1.1}]},
    {...good,entries:[{...row,updated:"2020-01-01T00:00:00.000Z"}]},
    {...good,entries:[{...row,origin}]},
  ];
  for(const payload of tampered){
    await write(file,JSON.stringify({format:"vell-memory-v1",sha256:sha256(JSON.stringify(payload)),payload}));
    await assert.rejects(store.snapshot());
  }
});
test("oversized file, oversized logical store and count bounds",async t=>{
  const {store,file}=await fixture(t),one=await store.add(input());
  const snap=await store.snapshot();
  const entries=Array.from({length:MEMORY_LIMITS.entries+1},()=>({...one,id:randomUUID()}));
  assert.throws(()=>encodeSnapshot({...snap,entries}),/count/);
  const many=entries.slice(0,700).map(e=>({...e,text:"a".repeat(MEMORY_LIMITS.bodyBytes)}));
  assert.throws(()=>encodeSnapshot({...snap,entries:many}),/full/);
  await write(file,Buffer.alloc(MEMORY_LIMITS.snapshotBytes+1));
  await assert.rejects(store.snapshot(),/oversized/);
});
test("symlink, hardlink, directories and permissive files are never read or overwritten",async t=>{
  if(process.platform==="win32"){t.skip("POSIX link and mode tests");return;}
  const {store,file,root}=await fixture(t);
  const victim=path.join(root,"victim");await write(victim,"outside");
  await symlink(victim,file);
  await assert.rejects(store.snapshot(),/Unsafe/);await assert.rejects(store.add(input()));
  assert.equal(await readFile(victim,"utf8"),"outside");
  await unlink(file);await link(victim,file);
  await assert.rejects(store.snapshot(),/Unsafe/);await unlink(file);
  await mkdir(file);
  await assert.rejects(store.snapshot(),/Unsafe/);await rm(file,{recursive:true});
  await store.add(input());await chmod(file,0o644);
  await assert.rejects(store.snapshot(),/Unsafe/);
  assert.equal(await readFile(victim,"utf8"),"outside");
});
test("namespace and project store directory replacement must fail closed",async t=>{
  if(process.platform==="win32"){t.skip("POSIX symlink fixture");return;}
  const {store,root,workspace,base}=await fixture(t);
  const moved=path.join(root,"moved"),outside=path.join(root,"outside");await mkdir(outside,{mode:0o700});
  await rename(store.directory,moved);await symlink(outside,store.directory);
  await assert.rejects(store.snapshot(),/replaced/);
  await assert.rejects(MemoryStore.open(workspace,base),/Unsafe/);
  assert.deepEqual(await readdir(outside),[]);
});
test("cancellation before write preserves existing revision",async t=>{
  const {store,file}=await fixture(t),first=await store.add(input()),before=await readFile(file),controller=new AbortController();
  controller.abort();
  await assert.rejects(store.edit(first.id,1,input("no change"),controller.signal),/cancelled/);
  await assert.rejects(store.add(input(),undefined,controller.signal),/cancelled/);
  assert.deepEqual(await readFile(file),before);
  assert.equal((await store.status()).lease,undefined);
});
test("parallel cooperative writers cannot lose updates",async t=>{
  const {store,workspace,base}=await fixture(t);
  const second=await MemoryStore.open(workspace,base);
  const outcomes=await Promise.allSettled([store.add(input("A")),second.add(input("B"))]);
  const succeeded=outcomes.filter(x=>x.status==="fulfilled");
  assert.ok(succeeded.length>=1);
  const saved=await store.snapshot();
  assert.equal(saved.entries.length,succeeded.length);
  for(const outcome of succeeded)assert.ok(saved.entries.some(e=>e.id===outcome.value.id));
  for(const failed of outcomes.filter(x=>x.status==="rejected"))assert.match(String(failed.reason),/locked/);
  assert.equal((await store.status()).lease,undefined);
});
test("explicit stale lock recovery refuses a live PID and incorrect recovery token",async t=>{
  const {store,lock}=await fixture(t);
  const token=randomUUID();
  await write(lock,JSON.stringify({version:1,pid:process.pid,token,at:new Date().toISOString()}));
  assert.equal((await store.status()).lease.token,token);
  await assert.rejects(store.recoverLock(randomUUID()),/token changed/);
  await assert.rejects(store.recoverLock(token),/running/);
  await assert.rejects(store.add(input()),/locked/);
  await unlink(lock);
  const child=spawn(process.execPath,["-e","process.exit(0)"],{stdio:"ignore"});
  await new Promise((resolve,reject)=>{child.once("error",reject);child.once("exit",resolve);});
  await write(lock,JSON.stringify({version:1,pid:child.pid,token,at:new Date().toISOString()}));
  await store.recoverLock(token);
  await store.add(input("after explicit recovery"));
  assert.equal((await store.snapshot()).entries.length,1);
});
test("malformed lock is never silently removed; interrupted temp file is inert",async t=>{
  const {store,lock}=await fixture(t);
  const temp=".memory-"+randomUUID()+".tmp";
  await write(path.join(store.directory,temp),"incomplete");
  await write(lock,"garbled");
  assert.deepEqual(await store.orphanedTempFiles(),[temp]);
  await assert.rejects(store.recoverLock(randomUUID()));
  await assert.rejects(store.add(input()),/locked/);
  assert.equal((await store.snapshot()).entries.length,0);
  assert.equal(await readFile(lock,"utf8"),"garbled");
});
test("canonical encoding roundtrip and byte-count integrity",async t=>{
  const {store}=await fixture(t);
  await store.add(input("Exact text 🦉"));
  const snapshot=await store.snapshot(),encoded=encodeSnapshot(snapshot);
  assert.deepEqual(decodeSnapshot(Buffer.from(encoded),snapshot.binding),snapshot);
  assert.equal((await store.status()).storageBytes,Buffer.byteLength(encoded));
});
