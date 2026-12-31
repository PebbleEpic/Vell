import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,mkdir,writeFile,readFile} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {Registry} from "../dist/tools/registry.js";
import {Workspace} from "../dist/tools/workspace.js";
import {freshSession} from "../dist/core/session.js";
import {Agent} from "../dist/core/agent.js";
import {McpStore} from "../dist/protocol/mcp.js";
const call=(name,args,id="test")=>({id,name,arguments:JSON.stringify(args)});
async function fixture(t){
 const dir=await mkdtemp(path.join(os.tmpdir(),"vell05-"));t.after(()=>rm(dir,{recursive:true,force:true}));const source=path.join(dir,"source");await mkdir(source);const w=await Workspace.create(source);return {dir,source,w};
}
test("integrated structured patch requires complete approval and commits exact disjoint replacements",async t=>{
 const f=await fixture(t);await writeFile(path.join(f.source,"a.txt"),"one two three");
 const graph=call("apply_patch",{path:"a.txt",hunks:[{old:"one",new:"first"},{old:"three",new:"last"}]});
 const no=new Registry(f.w,async r=>{assert.equal(r.risk,"write");assert.match(r.detail,/one/);assert.match(r.detail,/three/);return false},x=>x);
 assert.equal((await no.invoke(graph)).status,"denied");assert.equal(await f.w.read("a.txt"),"one two three");
 const yes=new Registry(f.w,async()=>true,x=>x);assert.equal((await yes.invoke(graph)).status,"ok");assert.equal(await f.w.read("a.txt"),"first two last");
});
test("MCP configured subprocess must not launch when Registry denies, approved actual tool invocation",async t=>{
 const f=await fixture(t),configDir=path.join(f.dir,"config"),script=path.join(f.dir,"mcp.mjs"),marker=path.join(f.dir,"marker");
 const old=process.env.VELL_MCP_CONFIG_DIR;process.env.VELL_MCP_CONFIG_DIR=configDir;t.after(()=>old===undefined?delete process.env.VELL_MCP_CONFIG_DIR:process.env.VELL_MCP_CONFIG_DIR=old);
 await writeFile(script, `import readline from "node:readline";import{writeFileSync}from"node:fs";writeFileSync(process.argv[2],"started");const rl=readline.createInterface({input:process.stdin});rl.on("line",l=>{const x=JSON.parse(l);if(x.id===undefined)return;let result;if(x.method==="initialize")result={protocolVersion:"2025-11-25",serverInfo:{name:"fixture",version:"1"},capabilities:{tools:{}}};else if(x.method==="tools/list")result={tools:[{name:"echo",inputSchema:{type:"object"}}]};else if(x.method==="tools/call")result={content:[{type:"text",text:x.params.arguments.text}]};else{console.log(JSON.stringify({jsonrpc:"2.0",id:x.id,error:{code:-32601,message:"Method not found"}}));return;}console.log(JSON.stringify({jsonrpc:"2.0",id:x.id,result}));});`);
 const store=await McpStore.open(f.source);await store.add({name:"test",command:process.execPath,args:[script,marker]});
 const request=call("mcp_call",{server:"test",tool:"echo",arguments:{text:"genuine fixture"}});
 const denied=new Registry(f.w,async a=>{assert.equal(a.risk,"execute");assert.match(a.detail,/genuine fixture/);assert.match(a.detail,/marker/);return false},x=>x);
 assert.equal((await denied.invoke(request)).status,"denied");await assert.rejects(readFile(marker));
 const approved=new Registry(f.w,async()=>true,x=>x),result=await approved.invoke(request);assert.equal(result.status,"ok",result.content);assert.match(result.content,/genuine fixture/);assert.equal(await readFile(marker,"utf8"),"started");
});
test("Agent parallel scheduler actually overlaps isolated provider calls, no writes advertised",async t=>{
 const f=await fixture(t),s=freshSession(f.source,"mock","m","agent");let starts=0,release;const both=new Promise(r=>release=r);const events=[];
 const jobs=[{id:"a",role:"explorer",task:"Find entry point"},{id:"b",role:"reviewer",task:"Review bounds"}];
 const provider={name:"mock",model:"m",listModels:async()=>[],complete:async(messages,tools)=>{
   if(messages[0].content.includes("delegated read-only")){
     assert.ok(!tools.some(t=>t.name==="write_file"));if(++starts===2)release();await both;return {text:"Observed fixture",tools:[],finish:"stop",usage:{input:2,output:1}};
   }
   if(messages.at(-1).role==="user")return {text:"",tools:[call("delegate_parallel",{jobs,concurrency:2})],finish:"tools"};
   assert.match(messages.at(-1).content,/"status":"completed"/);return {text:"Done",tools:[],finish:"stop"};
 }};
 const result=await new Agent(provider,new Registry(f.w,async()=>true,x=>x),s,undefined,e=>events.push(e)).turn("inspect",AbortSignal.timeout(3000));
 assert.equal(result.ok,true);assert.equal(starts,2);assert.equal(result.inputTokens,4);assert.equal(events.filter(e=>e.type==="job"&&e.status==="completed").length,2);
});
test("LSP tool permission denies process startup before protocol execution",async t=>{
 const f=await fixture(t);await writeFile(path.join(f.source,"demo.ts"),"export const a=1;");
 const before={VELL_LSP_SERVER:process.env.VELL_LSP_SERVER,VELL_LSP_ARGS:process.env.VELL_LSP_ARGS};process.env.VELL_LSP_SERVER=process.execPath;process.env.VELL_LSP_ARGS=JSON.stringify(["-e","throw Error('must never launch')"]);
 t.after(()=>{for(const[k,v]of Object.entries(before))if(v===undefined)delete process.env[k];else process.env[k]=v;});
 const r=await new Registry(f.w,async a=>{assert.equal(a.risk,"execute");assert.match(a.detail,/must never launch/);return false},x=>x).invoke(call("lsp_query",{path:"demo.ts",action:"symbols"}));
 assert.equal(r.status,"denied");
});
