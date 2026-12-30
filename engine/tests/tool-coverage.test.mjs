import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,readFile,rm,rename,symlink,lstat,link} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {Registry,schemas} from "../dist/tools/registry.js";
import {Workspace,validRelative} from "../dist/tools/workspace.js";
import {runProcess} from "../dist/tools/process.js";
const call=(name,args={})=>({id:"audit",name,arguments:JSON.stringify(args)});
async function fixture(t){
 const root=await mkdtemp(path.join(os.tmpdir(),"vell-tools-audit-"));t.after(()=>rm(root,{recursive:true,force:true}));
 const project=path.join(root,"project");await mkdir(project);return {root,project,w:await Workspace.create(project)};
}
const exists=async file=>{try{await lstat(file);return true;}catch(e){if(e.code==="ENOENT")return false;throw e;}};
const wait=ms=>new Promise(r=>setTimeout(r,ms));
test("every registered schema rejects unknown arguments or a pre-aborted signal without approval",async t=>{
 const {w}=await fixture(t);let approvals=0;const registry=new Registry(w,async()=>{approvals++;return true},x=>x);
 assert.equal(new Set(schemas.map(s=>s.name)).size,schemas.length);
 const c=new AbortController();c.abort();
 for(const schema of schemas){
   assert.equal((await registry.invoke(call(schema.name,{unexpectedField:true}))).status,"error",schema.name);
   assert.equal((await registry.invoke(call(schema.name,{}),c.signal)).status,"cancelled",schema.name);
   if(schema.parameters.required?.length)assert.equal((await registry.invoke(call(schema.name))).status,"error",schema.name);
 }
 assert.equal(approvals,0);
});
test("root swapped to another real directory fails checked root/list/read/absent writes and mkdir",async t=>{
 const {root,project,w}=await fixture(t);await writeFile(path.join(project,"old.txt"),"original");
 await rename(project,path.join(root,"moved"));await mkdir(project);await writeFile(path.join(project,"secret.txt"),"replacement");
 await assert.rejects(w.list("."),/root changed/);await assert.rejects(w.read("secret.txt"),/root changed/);
 await assert.rejects(w.atomicWrite("new.txt",null,"no"),/root changed/);await assert.rejects(w.makeDirectory("new-dir"),/root changed/);
 assert.equal(await exists(path.join(project,"new.txt")),false);assert.equal(await exists(path.join(project,"new-dir")),false);
});
test("root symlink replacement during approval cannot redirect absent write or command", {skip:process.platform==="win32"}, async t=>{
 const {root,project,w}=await fixture(t),outside=path.join(root,"outside");await mkdir(outside);
 let reviewed=0;const registry=new Registry(w,async()=>{reviewed++;await rename(project,path.join(root,"moved"));await symlink(outside,project);return true;},x=>x);
 const r=await registry.invoke(call("write_file",{path:"new.txt",content:"bad"}));assert.equal(r.status,"error",r.content);assert.equal(reviewed,1);assert.equal(await exists(path.join(outside,"new.txt")),false);
 const r2=await registry.invoke(call("run_command",{argv:[process.execPath,"-e","require('fs').writeFileSync('new.txt','bad')"]}));assert.equal(r2.status,"error");assert.equal(await exists(path.join(outside,"new.txt")),false);
});
test("project listing excludes hardlinks and invisible path controls, redacts names before serialization",async t=>{
 const {project,w}=await fixture(t);await writeFile(path.join(project,"token-sentinel.txt"),"data");await writeFile(path.join(project,"hidden\u200b.txt"),"data");
 await writeFile(path.join(project,"linked.txt"),"data");await link(path.join(project,"linked.txt"),path.join(project,"alias.txt"));
 assert.equal(validRelative("bad\u200b.txt"),false);assert.equal(validRelative("bad\u2028.txt"),false);assert.equal(validRelative("emoji-😀.txt"),true);
 const r=await new Registry(w,async()=>true,s=>s.replaceAll("token-sentinel","[REDACTED]")).invoke(call("list_files",{path:"."}));
 assert.equal(r.status,"ok");assert.deepEqual(JSON.parse(r.content).files,["[REDACTED].txt"]);
});
test("large text reads are valid UTF-8 with a truthful marker and exact response byte cap",async t=>{
 const {project,w}=await fixture(t);await writeFile(path.join(project,"unicode.txt"),"🚀".repeat(30_000));
 const r=await new Registry(w,async()=>true,x=>x).invoke(call("read_file",{path:"unicode.txt"}));
 assert.equal(r.status,"ok");assert.ok(Buffer.byteLength(r.content)<=32*1024);assert.match(r.content,/\[output truncated\]/);assert.doesNotMatch(r.content,/\ufffd/u);
});
test("large escape-heavy search result remains valid JSON with complete prefix hits and redacts escaped credentials",async t=>{
 const {project,w}=await fixture(t),secret='sentinel"\\key';const line="needle "+secret+' "'.repeat(495);
 await writeFile(path.join(project,"many.txt"),Array.from({length:75},()=>line).join("\n"));
 const r=await new Registry(w,async()=>true,s=>s.replaceAll(secret,"[REDACTED]")).invoke(call("search_text",{path:".",query:"needle"}));
 assert.equal(r.status,"ok",r.content);assert.ok(Buffer.byteLength(r.content)<=32*1024);
 const parsed=JSON.parse(r.content);assert.equal(parsed.truncated,true);assert.ok(parsed.hits.length>0&&parsed.hits.length<75);
 for(const hit of parsed.hits){assert.match(hit.text,/needle \[REDACTED\]/);assert.ok(!hit.text.includes(secret));assert.equal(hit.path,"many.txt");}
});
test("argument structural redaction handles JSON-escaped values and keys without corrupting JSON",async t=>{
 const {w}=await fixture(t),secret='escaped"\\secret';const registry=new Registry(w,async()=>true,s=>s.replaceAll(secret,"[REDACTED]"));
 assert.deepEqual(JSON.parse(registry.redactArguments(JSON.stringify({[secret]:secret,nested:[secret]}))),{"[REDACTED]":"[REDACTED]",nested:["[REDACTED]"]});
 assert.match(registry.redactArguments("{bad"),/omitted/);
});
test("command result preserves true exit metadata when JSON escaping forces additional output clipping",async t=>{
 const {w}=await fixture(t),registry=new Registry(w,async()=>true,x=>x);
 const r=await registry.invoke(call("run_command",{argv:[process.execPath,"-e","process.stdout.write(JSON.stringify('\\\"'.repeat(12000)))"]}));
 assert.equal(r.status,"error");assert.ok(Buffer.byteLength(r.content)<=32*1024);const data=JSON.parse(r.content);
 // Raw output fits in 32KiB; escaping it again does not. Exit still really 0.
 assert.equal(data.status,0);assert.equal(data.truncated,true);assert.equal(data.timedOut,false);assert.ok(data.stdout.length>0);
});
test("post-approval phase cancellation prevents directory creation in Code and Bypass",async t=>{
 const {project,w}=await fixture(t);
 for(const mode of ["code","bypass"]){const c=new AbortController(),r=new Registry(w,async()=>true,x=>x);r.setMode(mode);
 const result=await r.invoke(call("make_directory",{path:"no-"+mode}),c.signal,phase=>{if(phase==="running")c.abort();});
 assert.equal(result.status,"cancelled");assert.equal(await exists(path.join(project,"no-"+mode)),false);}
});
test("approved process cancellation terminates active child and prevents delayed fixture effect",async t=>{
 const {project,w}=await fixture(t),c=new AbortController(),r=new Registry(w,async()=>true,x=>x);
 const result=await r.invoke(call("run_command",{argv:[process.execPath,"-e","console.log('child-ready');setTimeout(()=>require('fs').writeFileSync('late.txt','bad'),600)"]}),c.signal,(phase,detail)=>{if(phase==="running"&&detail.includes("child-ready"))c.abort();});
 assert.equal(result.status,"cancelled",result.content);assert.match(result.content,/effects|Started operations/);
 await wait(800);assert.equal(await exists(path.join(project,"late.txt")),false);
});
test("process resource options reject invalid bounds and timeout kills a real child",async t=>{
 const {project}=await fixture(t);
 for(const bad of [{timeout:0},{limit:NaN},{limit:0},{timeout:Infinity}])await assert.rejects(runProcess([process.execPath,"-e","throw Error('should not launch')"],project,bad),/bounds/);
 const r=await runProcess([process.execPath,"-e","setTimeout(()=>require('fs').writeFileSync('late.txt','bad'),450)"],project,{timeout:100});
 assert.equal(r.timedOut,true);assert.equal(r.status,null);await wait(550);assert.equal(await exists(path.join(project,"late.txt")),false);
});
test("manifest inspection reads declarative metadata, never performs discovered scripts",async t=>{
 const {project,w}=await fixture(t);await writeFile(path.join(project,"package.json"),JSON.stringify({scripts:{test:"node -e \"require('fs').writeFileSync('executed.txt','bad')\""},dependencies:{react:"^19.0.0"}}));
 const deny=new Registry(w,async()=>false,x=>x);assert.equal((await deny.invoke(call("inspect_project"))).status,"denied");
 const r=await new Registry(w,async()=>true,x=>x).invoke(call("inspect_project"));
 assert.equal(r.status,"ok");const data=JSON.parse(r.content);assert.deepEqual(data.declaredDependencies,[{name:"react",range:"^19.0.0",source:"package.json dependencies"}]);
 assert.equal(data.verificationCandidates[0].notExecuted,true);assert.equal(await exists(path.join(project,"executed.txt")),false);
});
test("missing MCP configuration is read-only and web registry denials do not enter execution",async t=>{
 const {root,w}=await fixture(t),missing=path.join(root,"missing-config"),previous=process.env.VELL_MCP_CONFIG_DIR;
 const prevProvider=process.env.VELL_WEB_SEARCH_PROVIDER,prevKey=process.env.BRAVE_SEARCH_API_KEY;
 process.env.VELL_MCP_CONFIG_DIR=missing;process.env.VELL_WEB_SEARCH_PROVIDER="brave";process.env.BRAVE_SEARCH_API_KEY="fixture-never-sent-key";
 t.after(()=>{for(const [k,v] of Object.entries({VELL_MCP_CONFIG_DIR:previous,VELL_WEB_SEARCH_PROVIDER:prevProvider,BRAVE_SEARCH_API_KEY:prevKey}))if(v===undefined)delete process.env[k];else process.env[k]=v;});
 let approvals=0;const r=new Registry(w,async()=>{approvals++;return false},x=>x),phases=[];
 assert.equal((await r.invoke(call("mcp_list",{server:"fixture"}))).status,"error");assert.equal(await exists(missing),false);
 assert.equal((await r.invoke(call("web_fetch",{url:"https://127.0.0.1/private"}))).status,"error");
 assert.equal((await r.invoke(call("web_search",{query:"safe fixture"}),undefined,p=>phases.push(p))).status,"denied");
 assert.deepEqual(phases,["awaiting_approval"]);assert.equal(approvals,1);
});
test("make_directory performs exactly the approved effect, rejects deny/duplicate/traversal",async t=>{
 const {project,w}=await fixture(t),denied=new Registry(w,async()=>false,x=>x),approved=new Registry(w,async()=>true,x=>x);
 assert.equal((await denied.invoke(call("make_directory",{path:"new"}))).status,"denied");assert.equal(await exists(path.join(project,"new")),false);
 assert.equal((await approved.invoke(call("make_directory",{path:"new"}))).status,"ok");assert.equal((await lstat(path.join(project,"new"))).isDirectory(),true);
 assert.equal((await approved.invoke(call("make_directory",{path:"new"}))).status,"error");assert.equal((await approved.invoke(call("make_directory",{path:"../outside"}))).status,"error");
});
test("Agent plan interception actually updates and reads evidence, rather than fake tool success",async t=>{
 const {w}=await fixture(t),{Agent}=await import("../dist/core/agent.js"),{freshSession}=await import("../dist/core/session.js");
 let requests=0,approvals=0;const events=[],r=new Registry(w,async()=>{approvals++;return true},x=>x),s=freshSession(w.root,"mock","fixture","plan");
 const provider={name:"mock",model:"fixture",listModels:async()=>[],complete:async messages=>{
  requests++;
  if(requests===1)return {text:"Planning",tools:[{...call("update_plan",{items:[{id:"1",title:"Inspect actual file",status:"active"}]}),id:"update"}],finish:"tools"};
  if(requests===2)return {text:"Read plan",tools:[{...call("get_plan"),id:"read"}],finish:"tools"};
  assert.match(messages.at(-1).content,/Inspect actual file/);return {text:"Done",tools:[],finish:"stop"};
 }};
 const result=await new Agent(provider,r,s,undefined,e=>events.push(e)).turn("plan");
 assert.equal(result.ok,true,JSON.stringify(result));assert.equal(requests,3);assert.equal(approvals,0);
 assert.equal(events.filter(e=>e.type==="tool"&&e.phase==="done").length,2);
});
test("registry dispatches real dependency graph and Git status through their reviewed handlers",async t=>{
 const {project,w}=await fixture(t);await writeFile(path.join(project,"a.ts"),"import './b';");await writeFile(path.join(project,"b.ts"),"export {};");
 const denied=new Registry(w,async()=>false,x=>x),approved=new Registry(w,async()=>true,x=>x);
 assert.equal((await denied.invoke(call("repository_dependencies",{path:"a.ts"}))).status,"denied");
 const dep=await approved.invoke(call("repository_dependencies",{path:"a.ts"}));assert.equal(dep.status,"ok");assert.equal(JSON.parse(dep.content).dependencies[0].to,"b.ts");
 const {execFileSync}=await import("node:child_process");
 try{execFileSync("git",["--version"],{stdio:"ignore"});}catch{return;}
 execFileSync("git",["-C",project,"init","-b","main"],{stdio:"ignore"});
 assert.equal((await denied.invoke(call("git_status"))).status,"denied");
 const status=await approved.invoke(call("git_status"));assert.equal(status.status,"ok");assert.equal(JSON.parse(status.content).branch,"main");
});
