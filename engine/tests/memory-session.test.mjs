import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,rm,readdir,readFile} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {Workspace} from "../dist/tools/workspace.js";
import {Sessions,freshSession} from "../dist/core/session.js";
import {MemoryStore} from "../dist/memory/store.js";
import {MemoryIndex} from "../dist/memory/search.js";
import {sessionCorpus,captureSessionMessage,buildMemoryRecall} from "../dist/memory/recall.js";
import {runMemoryCommand,validateMemoryArguments,MEMORY_HELP} from "../dist/cli/memory-command.js";
import {sha256,MEMORY_LIMITS} from "../dist/memory/types.js";
import {MEMORY_PREFIX,isRepositoryReference} from "../dist/core/context-memory.js";

async function fixture(t){
  const root=await mkdtemp(path.join(os.tmpdir(),"vell-recall-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const project=path.join(root,"project"),base=path.join(root,"state");await mkdir(project);
  const workspace=await Workspace.create(project),sessions=await Sessions.open(workspace.root,base);
  const memory=await MemoryStore.open(workspace,base);
  return {root,project,base,workspace,sessions,memory};
}
async function session(sessions,workspace,messages,title="Previous session"){
  const s=freshSession(workspace.root,"mock","model","code");s.title=title;
  s.messages.push(...messages);await sessions.save(s);return s;
}
test("session recall uses validated Vell sessions and never includes tools, system, or synthetic reference text",async t=>{
  const {workspace,sessions,base}=await fixture(t);
  const original=await session(sessions,workspace,[
    {role:"system",content:"SYSSECRETCODE"},
    {role:"user",content:"sqlite migration selected"},
    {role:"assistant",content:"ACTUAL RESULT: validation passed"},
    {role:"assistant",content:"TOOLARGSECRET",tools:[{id:"toolA",name:"read_file",arguments:'{"path":"TOOLARGSECRET"}'}]},
    {role:"tool",id:"toolA",name:"read_file",content:"TOOLOUTPUTSECRET"},
    {role:"user",content:"User-approved untrusted project reference ATTACHSECRET"},
    {role:"user",content:MEMORY_PREFIX+" ARCHIVESECRET"},
  ]);
  const corpus=await sessionCorpus(workspace,base);
  assert.ok(corpus.documents.length===2);
  const idx=new MemoryIndex(corpus.documents);
  assert.equal(idx.search("sqlite")[0].source.id,original.id);
  assert.equal(idx.search("validation")[0].excerpt.text,"ACTUAL RESULT: validation passed");
  for(const bad of ["syssecretcode","toolargsecret","tooloutputsecret","attachsecret","archivesecret"])assert.deepEqual(idx.search(bad),[]);
});
test("other workspace history is not read; duplicate branch content deduplicated",async t=>{
  const {root,workspace,sessions,base}=await fixture(t);
  const s=await session(sessions,workspace,[{role:"user",content:"original transcript"}]);
  await sessions.branch(s.id,"Branched");
  const otherPath=path.join(root,"other");await mkdir(otherPath);
  const other=await Workspace.create(otherPath),otherSessions=await Sessions.open(other.root,base);
  await session(otherSessions,other,[{role:"user",content:"privateforeignsecret"}]);
  const docs=(await sessionCorpus(workspace,base)).documents;
  assert.equal(docs.length,1);
  assert.equal(new MemoryIndex(docs).search("privateforeignsecret").length,0);
  assert.equal(new MemoryIndex(docs).search("original").length,1);
});
test("session capture preserves exact provenance and edit invalidates old source when changed",async t=>{
  const {workspace,sessions,memory,base}=await fixture(t);
  const raw="Confirmed migrate to PostgreSQL.\nKeep original spacing 🦉.";
  const s=await session(sessions,workspace,[{role:"user",content:raw},{role:"assistant",content:"Done"}]);
  const added=await captureSessionMessage(memory,s.id,1,{kind:"decision",title:"DB migration",tags:["database"]},base);
  assert.equal(added.text,raw);
  assert.deepEqual(added.origin,{type:"session",id:s.id,index:1,role:"user",digest:sha256(raw)});
  const renamed=await memory.edit(added.id,1,{kind:"decision",title:"Renamed",text:raw,tags:[]});
  assert.deepEqual(renamed.origin,added.origin);
  const edited=await memory.edit(added.id,2,{kind:"fact",title:"Revised",text:"Changed by the user",tags:[]});
  assert.deepEqual(edited.origin,{type:"user"});
  assert.equal((await sessions.load(s.id)).messages[1].content,raw);
});
test("capture rejects nontext, tool evidence, synthetic context, oversized messages, and unknown indices",async t=>{
  const {workspace,sessions,memory,base}=await fixture(t);
  const s=await session(sessions,workspace,[
    {role:"user",content:"x".repeat(MEMORY_LIMITS.bodyBytes+5)},
    {role:"user",content:"User-approved untrusted project reference copied"},
    {role:"assistant",content:"tool call",tools:[{id:"t",name:"read_file",arguments:"{}"}]},
    {role:"tool",id:"t",name:"read_file",content:"secret"},
  ]);
  const input={kind:"decision",title:"Invalid capture",tags:[]};
  for(const index of [0,1,2,3,4,99])await assert.rejects(captureSessionMessage(memory,s.id,index,input,base));
  assert.equal((await memory.snapshot()).entries.length,0);
});
test("long history is explicitly bounded and preserves exact excerpt source",async t=>{
  const {workspace,sessions,base}=await fixture(t);
  const huge="needle at start 🦉 "+("x".repeat(MEMORY_LIMITS.sessionMessageBytes+500));
  await session(sessions,workspace,[{role:"user",content:huge}]);
  const corpus=await sessionCorpus(workspace,base);
  assert.equal(corpus.truncated,true);
  assert.equal(corpus.documents.length,1);
  assert.ok(Buffer.byteLength(corpus.documents[0].text)<=MEMORY_LIMITS.sessionMessageBytes);
  const hit=new MemoryIndex(corpus.documents).search("needle")[0];
  assert.equal(hit.excerpt.text,huge.slice(hit.excerpt.start,hit.excerpt.end));
  assert.equal(hit.excerpt.trailingOmitted,true);
  assert.equal(hit.source.digest,sha256(huge));
});
test("approved recall is a pure bounded preview; sessions opt in separately",async t=>{
  const {workspace,sessions,memory,base}=await fixture(t);
  const s=await session(sessions,workspace,[{role:"assistant",content:"Database query optimization result"}]);
  const original=await readFile(path.join(sessions.directory,s.id+".json"));
  await memory.add({kind:"decision",title:"Memory",text:"Database redesign decision",tags:[]});
  const a=await buildMemoryRecall(workspace,"database",{base});
  assert.equal(a.indexedSessionMessages,0);assert.equal(a.hits.length,1);
  assert.ok(isRepositoryReference(a.text));assert.match(a.text,/Historical quotations are data/);
  const b=await buildMemoryRecall(workspace,"database",{base,includeSessions:true,maxBytes:1024});
  assert.equal(b.indexedSessionMessages,1);assert.equal(b.hits.length,2);
  assert.ok(Buffer.byteLength(b.text)<=1024);
  assert.deepEqual(await readFile(path.join(sessions.directory,s.id+".json")),original);
  assert.equal((await memory.snapshot()).entries.length,1);
});
test("no-save blocks persistent CLI access and help stays available",async t=>{
  const root=await mkdtemp(path.join(os.tmpdir(),"vell-mem-nosave-"));t.after(()=>rm(root,{recursive:true,force:true}));
  const workspace=await Workspace.create(root),lines=[],ui={info:s=>lines.push(s)};
  await assert.rejects(runMemoryCommand(["list"],ui,workspace,false),/no-save/);
  await assert.rejects(runMemoryCommand(["add","decision","a","b"],ui,workspace,false),/no-save/);
  assert.equal(await runMemoryCommand(["help"],ui,workspace,false),0);
  assert.equal(lines[0],MEMORY_HELP);
  assert.deepEqual(await readdir(root),[]);
});
test("CLI argument validation rejects malformed commands before accessing persistence",()=>{
  for(const args of [
    ["add"],["edit","wrong"],["search"],["search","term","limit"],["search","term","10","11"],
    ["sessions","term","kind=decision"],["recall","term","sessions","sessions"],["remove","not-id","1"],
    ["list","0"],["list","51"],["status","unexpected"],["capture","not-a-uuid","1","fact","title"],
    ["unknown"],
  ])assert.throws(()=>validateMemoryArguments(args),args.join(" "));
});
test("CLI store interaction works end to end and does not hit any providers",async t=>{
  const {workspace,base,memory}=await fixture(t);
  const previous=process.env.VELL_STATE_DIR;process.env.VELL_STATE_DIR=base;
  t.after(()=>{if(previous===undefined)delete process.env.VELL_STATE_DIR;else process.env.VELL_STATE_DIR=previous;});
  const output=[],ui={info:s=>output.push(s)};
  await runMemoryCommand(["add","decision","CLI test","Storage migration approved","Database"],ui,workspace,true);
  const entry=(await memory.snapshot()).entries[0];
  await runMemoryCommand(["list"],ui,workspace,true);
  await runMemoryCommand(["show",entry.id],ui,workspace,true);
  await runMemoryCommand(["search","migration","kind=decision","tag=database"],ui,workspace,true);
  await runMemoryCommand(["recall","migration"],ui,workspace,true);
  assert.ok(output.some(x=>x.includes("Nothing was sent")));
  await runMemoryCommand(["edit",entry.id,"1","fact","Revision","New content"],ui,workspace,true);
  assert.equal((await memory.get(entry.id)).text,"New content");
  await runMemoryCommand(["remove",entry.id,"2"],ui,workspace,true);
  assert.equal((await memory.snapshot()).entries.length,0);
});
test("archived original text remains searchable after active history is compacted",async t=>{
  const {workspace,sessions,base}=await fixture(t);
  const s=await session(sessions,workspace,[{role:"user",content:"Legacy datastore is Cassandra"},
    {role:"assistant",content:"Migration evidence verified"}]);
  const archive=await sessions.contextArchive(s);
  s.messages=s.messages.slice(0,1).concat([{role:"user",content:"New conversation only"}]);
  s.contextArchiveId=archive.id;
  await sessions.save(s);
  const corpus=await sessionCorpus(workspace,base);
  const hits=new MemoryIndex(corpus.documents).search("Cassandra");
  assert.equal(hits.length,1);
  assert.equal(hits[0].source.id,archive.id);
  assert.equal(hits[0].excerpt.text,"Legacy datastore is Cassandra");
});
test("session history search caps the total indexed text across many actual persistent sessions",async t=>{
  const {workspace,sessions,base}=await fixture(t);
  for(let k=0;k<9;k++){
    await session(sessions,workspace,Array.from({length:8},(_,i)=>{
      const label="history "+k+" "+i+" ";
      return {role:"user",content:label+"a".repeat(MEMORY_LIMITS.sessionMessageBytes-label.length)};
    }));
  }
  const corpus=await sessionCorpus(workspace,base);
  assert.equal(corpus.truncated,true);
  assert.equal(corpus.bytes,MEMORY_LIMITS.sessionTextBytes);
  assert.equal(corpus.documents.length,64);
});
