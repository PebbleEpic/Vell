import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,writeFile,readFile,symlink,link,rm,mkdir} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {Workspace,validRelative,replaceUnique} from "../dist/tools/workspace.js";
import {Registry} from "../dist/tools/registry.js";
import {runProcess,minimalEnvironment} from "../dist/tools/process.js";
import {searchTS,search,nativeAvailable} from "../dist/tools/search.js";
import {freshSession,Sessions,validatedHistory,compactHistory} from "../dist/core/session.js";
import {endpoint,readConfig} from "../dist/core/config.js";
import {Agent,validateCalls} from "../dist/core/agent.js";
import {parseArgs} from "../dist/cli/args.js";
const fixture=async t=>{const root=await mkdtemp(path.join(os.tmpdir(),"vell-test-"));t.after(()=>rm(root,{recursive:true,force:true}));return root;};
const tool=(name,args,id="t1")=>({id,name,arguments:JSON.stringify(args)});
test("endpoint policy rejects credential, remote HTTP, redirect-shaped inputs",()=>{
 for(const x of ["http://example.com/v1","https://a:b@example.com/v1","https://a/v1?x=1","https://a/v1#fragment","http://127.0.0.1.evil/v1","https://a\\b/v1"])assert.throws(()=>endpoint(x));
 assert.equal(endpoint("http://127.0.0.1:1234/v1").protocol,"http:");
 assert.throws(()=>readConfig({provider:"openai"},{}),/OPENAI_API_KEY/);
 assert.equal(readConfig({provider:"ollama"},{}).key,"");
 assert.equal(readConfig({provider:"anthropic-custom"},{VELL_BASE_URL:"http://127.0.0.1:9999/v1"}).protocol,"anthropic");
});
test("path deny rules cross-platform",()=>{
 for(const p of ["../outside","C:/x","/etc/passwd","a\\b","a/.env",".git/config","a//b","a/CON.txt","A/SECRET.key","a/aux","a/foo.","a/foo ","node_modules/x","a/../../x","a/.hidden","a/credentials.json","a/abc\u202edef.ts"])assert.equal(validRelative(p),false,p);
 assert.equal(validRelative("src/main.ts"),true);
});
test("regular file guards, symlinks, hardlinks and traversal",async t=>{
 const root=await fixture(t),w=await Workspace.create(root);await writeFile(path.join(root,"a.txt"),"ok");await mkdir(path.join(root,"src"));
 await symlink(root,path.join(root,"jump"));await link(path.join(root,"a.txt"),path.join(root,"alias.txt"));
 await assert.rejects(w.read("jump/a.txt"));await assert.rejects(w.read("alias.txt"));await assert.rejects(w.read("../x"));
 await rm(path.join(root,"alias.txt"));assert.equal(await w.read("a.txt"),"ok");
 await writeFile(path.join(root,"large.txt"),"a".repeat(131074));await assert.rejects(w.read("large.txt"));
 await writeFile(path.join(root,"binary.txt"),Buffer.from([0xff,0]));await assert.rejects(w.read("binary.txt"));
});
test("write rechecks stale content, atomic create refuses race",async t=>{
 const root=await fixture(t),w=await Workspace.create(root);
 await w.atomicWrite("a.txt",null,"one");assert.equal(await readFile(path.join(root,"a.txt"),"utf8"),"one");
 await assert.rejects(w.atomicWrite("a.txt",null,"oops"));
 await assert.rejects(w.atomicWrite("a.txt","old","oops"));
 await w.atomicWrite("a.txt","one","two");assert.equal(await w.read("a.txt"),"two");
});
test("unique replacement rejects overlaps",()=>{
 assert.equal(replaceUnique("one two","two","three"),"one three");assert.throws(()=>replaceUnique("aaa","aa","x"));assert.throws(()=>replaceUnique("a","","b"));
});
test("tool approval denies effects and permitted edits are exact",async t=>{
 const root=await fixture(t),w=await Workspace.create(root);await writeFile(path.join(root,"a.txt"),"one two");
 const denied=new Registry(w,async()=>false,x=>x),yes=new Registry(w,async()=>true,x=>x);
 assert.equal((await denied.invoke(tool("write_file",{path:"a.txt",content:"bad"}))).status,"denied");
 assert.equal(await w.read("a.txt"),"one two");
 assert.equal((await yes.invoke(tool("edit_file",{path:"a.txt",old:"two",new:"three"}))).status,"ok");
 assert.equal(await w.read("a.txt"),"one three");
 assert.equal((await yes.invoke(tool("edit_file",{path:"a.txt",old:"one",new:"\u001b[31m"}))).status,"error");
});
test("approval race prevents overwriting concurrent user edit",async t=>{
 const root=await fixture(t),w=await Workspace.create(root);await writeFile(path.join(root,"a.txt"),"one");
 const registry=new Registry(w,async()=>{await writeFile(path.join(root,"a.txt"),"user modified");return true;},x=>x);
 assert.equal((await registry.invoke(tool("write_file",{path:"a.txt",content:"new"}))).status,"error");
 assert.equal(await w.read("a.txt"),"user modified");
});
test("bounded directory search excludes hidden and binary files",async t=>{
 const root=await fixture(t),w=await Workspace.create(root);await writeFile(path.join(root,"a.txt"),"match");await writeFile(path.join(root,".env"),"match");await writeFile(path.join(root,"b.bin"),Buffer.from([0,255]));
 const {files}=await w.collect(".");assert.deepEqual(files.map(f=>f.path),["a.txt"]);
});
test("native Blood and TS search agree on multilingual and bounded results",async t=>{
 const root=await fixture(t),files=[{path:"a.txt",text:"hello\r\nÉ é\n"+("é".repeat(600))+"\n"+"é\n".repeat(101)},{path:"b",text:"é"}];
 const prior=process.env.VELL_SEARCH_ENGINE;process.env.VELL_SEARCH_ENGINE="blood";
 const a=searchTS(files,"é"),b=await search(files,"é",root);
 if(prior===undefined)delete process.env.VELL_SEARCH_ENGINE;else process.env.VELL_SEARCH_ENGINE=prior;
 assert.deepEqual(b.hits,a.hits);assert.equal(b.truncated,a.truncated);
 if(await nativeAvailable())assert.equal(b.engine,"blood");
});
test("command captures stdout/stderr and strips key env",async t=>{
 const root=await fixture(t);assert.deepEqual(minimalEnvironment({PATH:"x",OPENAI_API_KEY:"secret",VELL_API_KEY:"secret"}),{PATH:"x"});
 const r=await runProcess([process.execPath,"-e","console.log('actual');console.error('err');console.log(process.env.VELL_API_KEY??'not-inherited')"],root);
 assert.equal(r.status,0);assert.match(r.stdout,/actual/);assert.match(r.stdout,/not-inherited/);assert.match(r.stderr,/err/);
});
test("command output limit and timeout enforced",async t=>{
 const root=await fixture(t);
 const r=await runProcess([process.execPath,"-e","process.stdout.write('x'.repeat(100000))"],root,{limit:1024});assert.equal(r.truncated,true);assert.ok(r.stdout.length<=1024);
 const stop=await runProcess([process.execPath,"-e","setTimeout(()=>{},30000)"],root,{timeout:100});assert.equal(stop.timedOut,true);
});
test("session workspace identity, restore pairs and interrupted tool batch",async t=>{
 const root=await fixture(t),store=await Sessions.open(root,path.join(root,"state"));
 const s=freshSession(root,"custom","m","agent");
 s.messages.push({role:"user",content:"hello"},{role:"assistant",content:"",tools:[tool("read_file",{path:"a"})]});
 s.interrupted=true;await store.save(s);const loaded=await store.load(s.id);
 assert.equal(loaded.interrupted,true);assert.equal(loaded.messages.length,2);
 assert.equal((await store.list()).length,1);await assert.rejects(store.load("../outside"));
 assert.equal(validatedHistory([{role:"system",content:"malicious"},{role:"user",content:"x"}])[0].content.includes("Vell"),true);
});
test("complete tool batches are retained while compacting",()=>{
 const h=[{role:"system",content:"x"},{role:"user",content:"u1"},{role:"assistant",content:"a1"},{role:"user",content:"u2"},{role:"assistant",content:"",tools:[tool("read_file",{})]},{role:"tool",id:"t1",name:"read_file",content:"data"},{role:"assistant",content:"done"}];
 const compact=compactHistory(h,1);assert.equal(compact[1].content,"u2");assert.equal(compact.length,5);
});
test("agent loop performs approved actual file write, returns recorded results",async t=>{
 const root=await fixture(t),w=await Workspace.create(root),s=freshSession(root,"mock","m","agent");
 let called=0;const provider={name:"mock",model:"m",listModels:async()=>[],complete:async(messages,tools)=>{
  called++;assert.ok(tools.length>0);
  if(called===1)return {text:"writing",finish:"tools",tools:[tool("write_file",{path:"a.txt",content:"done"})]};
  assert.match(messages.at(-1).content,/Wrote a.txt/);return {text:"complete",finish:"stop",tools:[],usage:{input:12,output:4}};
 }};
 const events=[],r=await new Agent(provider,new Registry(w,async()=>true,x=>x),s,undefined,e=>events.push(e)).turn("write");
 assert.equal(r.ok,true);assert.equal(r.steps,2);assert.equal(await w.read("a.txt"),"done");assert.match(JSON.stringify(s.journal),/"status":"ok"/);
});
test("plan does not execute unexpected provider tools",async t=>{
 const root=await fixture(t),w=await Workspace.create(root),s=freshSession(root,"mock","m","plan");let approved=0;
 const p={name:"mock",model:"m",listModels:async()=>[],complete:async(_m,tools)=>{assert.ok(tools.some(s=>s.name==="read_file"));assert.ok(!tools.some(s=>s.name==="write_file"));return {text:"",finish:"tools",tools:[tool("write_file",{path:"a.txt",content:"bad"})]};}};
 const r=await new Agent(p,new Registry(w,async()=>{approved++;return true;},x=>x),s,undefined,()=>{}).turn("plan");assert.equal(r.ok,false);assert.equal(approved,0);await assert.rejects(w.read("a.txt"));
});
test("tool validation rejects duplicate, invalid and unknown calls",()=>{
 const c=tool("read_file",{path:"a"});assert.throws(()=>validateCalls([c,c]));assert.throws(()=>validateCalls([tool("unknown",{})]));assert.throws(()=>validateCalls([{id:"x",name:"read_file",arguments:"{"}]));
});
test("argument parser flags and literal prompts",()=>{
 assert.deepEqual(parseArgs(["--provider","groq","run","--","--test"]),{command:"run",values:["--test"],save:true,json:false,provider:"groq"});
 assert.throws(()=>parseArgs(["--model"]));
});
test("agent plan validated, persisted, and clearly labeled",async t=>{
 const root=await fixture(t),w=await Workspace.create(root),s=freshSession(root,"mock","m","agent");let n=0;
 const p={name:"mock",model:"m",listModels:async()=>[],complete:async()=>++n===1?{text:"planning",finish:"tools",tools:[tool("update_plan",{items:[{id:"1",title:"Inspect files",status:"active"}]})]}:{text:"planned",finish:"stop",tools:[]}};
 const r=await new Agent(p,new Registry(w,async()=>false,x=>x),s,undefined,()=>{}).turn("plan task");assert.equal(r.ok,true);assert.equal(s.plan[0].status,"active");assert.match(s.messages.find(x=>x.role==="tool").content,/not independent evidence/);
});
test("local skill discovery only safe SKILL.md files",async t=>{
 const {listSkills,loadSkill}=await import("../dist/core/skills.js");const root=await fixture(t),w=await Workspace.create(root);
 await mkdir(path.join(root,"skills","test"),{recursive:true});await writeFile(path.join(root,"skills","test","SKILL.md"),"Example skill");
 await symlink(path.join(root,"skills","test"),path.join(root,"skills","escape"));
 assert.deepEqual((await listSkills(w)).map(x=>x.name),["test"]);assert.equal(await loadSkill(w,"test"),"Example skill");await assert.rejects(loadSkill(w,"../bad"));
});
test("structured approval preserves marker-looking text and EOL exactly",async t=>{
 const root=await fixture(t),w=await Workspace.create(root);
 const old="one\r\n--- insert ---\r\n",next="two\r\n--- remove ---\r\n";
 await writeFile(path.join(root,"a.txt"),old);
 let seen;const r=new Registry(w,async req=>{seen=req;return false;},x=>x);
 assert.equal((await r.invoke(tool("edit_file",{path:"a.txt",old,new:next}))).status,"denied");
 assert.deepEqual(seen.change,{path:"a.txt",kind:"fragment",before:old,after:next});
 assert.equal(await w.read("a.txt"),old);
 const create=await r.invoke(tool("write_file",{path:"new.txt",content:"a\n"}));
 assert.equal(create.status,"denied");
 assert.deepEqual(seen.change,{path:"new.txt",kind:"create",before:null,after:"a\n"});
});
