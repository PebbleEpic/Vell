import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,readFile,writeFile,rm,rename,link,symlink,stat} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {freshSession,Sessions,endpointIdentity} from "../dist/core/session.js";

async function fixture(t){
 const root=await mkdtemp(path.join(os.tmpdir(),"vell-sessions-"));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=path.join(root,"project"),state=path.join(root,"state");await mkdir(workspace);
 const store=await Sessions.open(workspace,state);return {workspace,state,store,root};
}
function session(workspace,title="Session title"){
 const s=freshSession(workspace,"mock","model","agent","https://api.example.test/v1");s.title=title;
 s.messages.push({role:"user",content:"Question"},{role:"assistant",content:"Answer"});return s;
}
const filename=(store,id)=>path.join(store.directory,id+".json");
test("session rename is durable, preserves identity and all conversation content",async t=>{
 const {workspace,state,store}=await fixture(t);const s=session(workspace);await store.save(s);
 const initial=JSON.parse(await readFile(filename(store,s.id),"utf8"));
 const renamed=await store.rename(s.id,"  Architecture review — 日本語  ");
 assert.equal(renamed.id,s.id);assert.equal(renamed.title,"Architecture review — 日本語");
 assert.deepEqual(renamed.messages,s.messages);
 const reopened=await Sessions.open(workspace,state);
 const saved=await reopened.load(s.id);assert.equal(saved.title,renamed.title);
 const after=JSON.parse(await readFile(filename(store,s.id),"utf8"));
 assert.deepEqual({...after,title:initial.title,updated:initial.updated},initial);
});
test("explicit title validation rejects blank, controls, hidden format and oversized values without update",async t=>{
 const {workspace,store}=await fixture(t);const s=session(workspace);await store.save(s);
 const file=filename(store,s.id),before=await readFile(file);
 for(const bad of ["   ","foo\nbar","\x1b[31mred","hello\u202e","hidden\u200b","\ud800","x".repeat(201),"日".repeat(180)]){
  await assert.rejects(store.rename(s.id,bad),/Session title/);
  await assert.rejects(store.branch(s.id,bad),/Session title/);
 }
 assert.deepEqual(await readFile(file),before);assert.equal((await store.list()).length,1);
});
test("branch is an independent durable ID, copies validated conversation only, original byte-identical",async t=>{
 const {workspace,state,store}=await fixture(t);const s=session(workspace,"Refactor");
 s.mode="read-only";
 s.messages.push({role:"assistant",content:"",tools:[{id:"old_call",name:"read_file",arguments:'{"path":"a.txt"}'}]},{role:"tool",name:"read_file",id:"old_call",content:"historic result"});
 s.journal.push({id:"old_call",name:"read_file",status:"ok",at:new Date().toISOString()});
 s.plan.push({id:"p",title:"An existing plan",status:"done"});
 await store.save(s);const original=await readFile(filename(store,s.id));
 const b=await store.branch(s.id);
 assert.notEqual(b.id,s.id);assert.equal(b.title,"Refactor (branch)");assert.equal(b.mode,"read-only");
 assert.equal(b.endpointIdentity,endpointIdentity("https://api.example.test/v1"));assert.deepEqual(b.messages,s.messages);assert.deepEqual(b.journal,[]);assert.deepEqual(b.plan,[]);
 assert.equal(b.interrupted,false);
 const reopened=await Sessions.open(workspace,state);
 assert.deepEqual((await reopened.load(b.id)).messages,s.messages);
 b.messages.push({role:"user",content:"Independent branch"});await reopened.save(b);
 assert.deepEqual(await readFile(filename(store,s.id)),original);
 assert.equal((await reopened.list()).length,2);
});
test("interrupted branch drops dangling historical requests and remains explicitly interrupted",async t=>{
 const {workspace,store}=await fixture(t);const s=session(workspace,"Interrupted");
 s.messages.push({role:"assistant",content:"working",tools:[{id:"pending",name:"write_file",arguments:'{"path":"never.txt","content":"test"}'}]});
 s.journal.push({id:"pending",name:"write_file",status:"proposed",at:new Date().toISOString()});
 s.interrupted=true;await store.save(s);
 const original=await readFile(filename(store,s.id));
 const b=await store.branch(s.id,"Recovery branch");
 assert.equal(b.interrupted,true);assert.equal(b.messages.length,3);assert.equal(b.messages.some(m=>m.role==="assistant"&&m.tools),false);
 assert.deepEqual(b.journal,[]);assert.deepEqual(await readFile(filename(store,s.id)),original);
 // Rename, unlike branch/recovery, is metadata-only.
 await store.rename(s.id,"Original recovery");
 const persisted=JSON.parse(await readFile(filename(store,s.id),"utf8"));assert.equal(persisted.messages.length,4);assert.equal(persisted.journal[0].status,"proposed");
});
test("search title is bounded, case-insensitive and scoped to workspace",async t=>{
 const {workspace,root,state,store}=await fixture(t);
 const other=path.join(root,"other");await mkdir(other);const foreign=await Sessions.open(other,state);
 const a=session(workspace,"Review API"),b=session(workspace,"REVIEW compiler"),c=session(workspace,"Unrelated");
 for(const s of [a,b,c])await store.save(s);
 await foreign.save(session(other,"Review elsewhere"));
 const r=await store.search("review");
 assert.deepEqual(new Set(r.map(s=>s.id)),new Set([a.id,b.id]));
 assert.equal((await store.search("review",1)).length,1);
 assert.equal((await store.search("doesn't exist")).length,0);
 assert.equal((await store.search("",2)).length,2);
 await assert.rejects(store.search("\x1b[1m"),/search/);await assert.rejects(store.search("",0),/limit/);await assert.rejects(store.search("",201),/limit/);
 await assert.rejects(foreign.branch(a.id),/not found/);
});
test("export emits valid v1 schema without provider configuration or unknown nested metadata",async t=>{
 const {workspace,store}=await fixture(t);const s=session(workspace);
 // Top-level unknown metadata is not written by the save method.
 s.apiKey="test-runtime-credential";s.config={credentials:"not persisted"};
 await store.save(s);const file=filename(store,s.id);
 assert.equal((await readFile(file,"utf8")).includes("test-runtime-credential"),false);
 // Simulate unknown legacy fields on disk; validated export excludes them.
 const raw=JSON.parse(await readFile(file,"utf8"));raw.accessToken="legacy-secret";raw.messages[1].providerConfig={apiKey:"nested-unknown-secret"};
 await writeFile(file,JSON.stringify(raw));const before=await readFile(file);
 const json=await store.exportJson(s.id),e=JSON.parse(json);
 assert.equal(e.version,1);assert.equal(e.id,s.id);assert.deepEqual(e.messages,s.messages);
 assert.equal(json.includes("legacy-secret"),false);assert.equal(json.includes("nested-unknown-secret"),false);
 assert.equal(json.includes("https://api.example.test"),false);
 assert.deepEqual(await readFile(file),before);
});
test("explicit export deliberately retains transcript text, even sensitive-looking strings",async t=>{
 const {workspace,store}=await fixture(t);const s=session(workspace);
 s.messages.push({role:"user",content:"A sensitive string intentionally stored in the conversation"});
 await store.save(s);const data=JSON.parse(await store.exportJson(s.id));assert.match(data.messages.at(-1).content,/sensitive string/);
});
test("symlink and hardlink attacks against session files are rejected for all operations",async t=>{
 const {workspace,root,store}=await fixture(t);const s=session(workspace);await store.save(s);
 const file=filename(store,s.id),outside=path.join(root,"outside.json");await rename(file,outside);
 await symlink(outside,file);
 await assert.rejects(store.load(s.id),/Invalid session file/);await assert.rejects(store.rename(s.id,"x"),/Invalid session file/);
 await assert.rejects(store.branch(s.id),/Invalid session file/);await assert.rejects(store.exportJson(s.id),/Invalid session file/);
 await assert.rejects(store.save(s),/Invalid session file/);
 const old=await readFile(outside);await rm(file);await link(outside,file);
 await assert.rejects(store.load(s.id),/Invalid session file/);await assert.rejects(store.save(s),/Invalid session file/);assert.equal((await store.search("")).length,0);
 assert.deepEqual(await readFile(outside),old);
});
test("state-directory substitution invalidates the existing store",async t=>{
 const {workspace,root,store}=await fixture(t);const s=session(workspace);await store.save(s);
 const moved=path.join(root,"other-state");await rename(store.directory,moved);await symlink(moved,store.directory);
 await assert.rejects(store.load(s.id),/directory changed/);await assert.rejects(store.save(s),/directory changed/);await assert.rejects(store.list(),/directory changed/);
});
test("creation is private on POSIX; invalid identity and concurrent mutation rejected",async t=>{
 const {workspace,store}=await fixture(t);const s=session(workspace);await store.save(s);const b=await store.branch(s.id,"branch");
 if(process.platform!=="win32")assert.equal((await stat(filename(store,b.id))).mode&0o777,0o600);
 await assert.rejects(store.rename("../other","x"),/Invalid session ID/);
 const results=await Promise.allSettled([store.rename(s.id,"First"),store.rename(s.id,"Second")]);
 assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
 assert.ok(["First","Second"].includes((await store.load(s.id)).title));
});
test("recovery marks a dangling incoming batch interrupted even without a journal",async t=>{
 const {workspace,store}=await fixture(t);const s=session(workspace);
 s.messages.push({role:"assistant",content:"",tools:[{id:"dangling",name:"read_file",arguments:"{}"}]});
 await store.save(s);assert.equal((await store.load(s.id)).interrupted,true);
 assert.equal((await store.branch(s.id)).interrupted,true);
});
