import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,readFile,symlink,rm,lstat} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {McpStore,withMcpServer,validateMcpConfig} from "../dist/protocol/mcp.js";
import {runMcpCommand} from "../dist/cli/mcp-command.js";

const fixtureSource=String.raw`
import readline from "node:readline";
import fs from "node:fs";
const [mode,marker]=process.argv.slice(2);
const rl=readline.createInterface({input:process.stdin});
let ready=false,listed=false,ping=false,declined=false;
const send=(id,result)=>{const s=JSON.stringify({jsonrpc:"2.0",id,result})+"\n";
 if(mode==="fragmented"){const bytes=Buffer.from(s),at=bytes.indexOf(Buffer.from([0xc3,0xa9]));if(at>=0){process.stdout.write(bytes.subarray(0,at+1));setTimeout(()=>process.stdout.write(bytes.subarray(at+1)),5);return;}}
 process.stdout.write(s);
};
const notify=(method,params)=>process.stdout.write(JSON.stringify({jsonrpc:"2.0",method,params})+"\n");
fs.appendFileSync(marker,"spawned\n");
process.stderr.write("diagnostic unrelated to protocol\n");
rl.on("line",line=>{
 const x=JSON.parse(line);
 fs.appendFileSync(marker,(x.method??"response:"+x.id)+"\n");
 if(x.method==="server/discover"){process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:x.id,error:{code:-32601,message:"unknown"}})+"\n");}
 else if(x.method==="initialize"){
   if(mode==="invalid"){process.stdout.write("not-json\n");return;}
   if(mode==="huge"){process.stdout.write("a".repeat(300000));return;}
   if(mode==="stall")return;
   if(x.params.protocolVersion!=="2025-11-25"||Object.keys(x.params.capabilities).length)process.exit(23);
   send(x.id,{protocolVersion:mode==="unsupported"?"2030-01-01":mode==="legacy"?"2025-06-18":"2025-11-25",serverInfo:{name:"fixture",version:"1.0"},capabilities:{tools:{listChanged:true}}});
 } else if(x.method==="notifications/initialized"){ready=true;}
 else if(x.method==="tools/list"){
   if(!ready)process.exit(24);
   const tool={name:"echo",description:"café fixture",inputSchema:{type:"object",properties:{text:{type:"string"}},required:["text"]}};
   if(mode==="loop"){send(x.id,{tools:[],nextCursor:"repeat"});return;}
   if(mode==="duplicate"){send(x.id,{tools:[tool,tool]});return;}
   if(x.params.cursor==="page-two"){
     listed=true;
     send(x.id,{tools:[{name:"second",inputSchema:{type:"object"}}]});
   }else if(mode==="pagination"){send(x.id,{tools:[tool],nextCursor:"page-two"});}
   else{
     listed=true;
     if(mode==="server-request"){process.stdout.write(JSON.stringify({jsonrpc:"2.0",method:"ping",id:"ping"})+"\n");process.stdout.write(JSON.stringify({jsonrpc:"2.0",method:"sampling/createMessage",id:"sample",params:{}})+"\n");}
     send(x.id,{tools:[tool]});
     if(mode==="change")setTimeout(()=>notify("notifications/tools/list_changed",{}),10);
   }
 }else if(x.id==="ping"&&x.result){ping=true;}
 else if(x.id==="sample"&&x.error?.code===-32601){declined=true;}
 else if(x.method==="tools/call"){
   if(!listed)process.exit(25);
   if(mode==="server-request"&&!(ping&&declined))process.exit(26);
   if(mode==="call-stall")return;
   if(mode==="error"){process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:x.id,error:{code:-32603,message:"not for client display"}})+"\n");return;}
   send(x.id,{isError:mode==="tool-error",content:[{type:"text",text:x.params.arguments.text??"ok"},{type:"image",mimeType:"image/png",data:"pretend"}],structuredContent:{echo:x.params.arguments.text??"ok",keyInherited:Boolean(process.env.OPENAI_API_KEY)}});
 }
});
rl.on("close",()=>{fs.appendFileSync(marker,"closed\n");process.exit(0);});
`;
async function fixture(t,mode="standard") {
 const root=await mkdtemp(path.join(os.tmpdir(),"vell-mcp-"));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=path.join(root,"project"),configDir=path.join(root,"configuration"),server=path.join(root,"server.mjs"),marker=path.join(root,"record.txt");
 await mkdir(workspace);await writeFile(server,fixtureSource);
 const config={name:"fixture",command:process.execPath,args:[server,mode,marker]};
 const opts={timeoutMs:1000};
 return {root,workspace,configDir,config,opts,marker};
}
const rpc=(f,fn,opts=f.opts)=>withMcpServer(f.config,f.workspace,opts,fn);
const log=async f=>readFile(f.marker,"utf8");

test("global MCP store ignores repo config, adds/removes without process launch, checks executable", async t=>{
 const f=await fixture(t);
 await writeFile(path.join(f.workspace,".mcp.json"),JSON.stringify(f.config));
 const store=await McpStore.open(f.workspace,f.configDir);
 assert.deepEqual(await store.list(),[]);
 await store.add(f.config);
 assert.deepEqual(await store.get("fixture"),f.config);
 assert.deepEqual(await store.doctor(),[{name:"fixture",executableAvailable:true}]);
 await assert.rejects(lstat(f.marker),{code:"ENOENT"});
 await assert.rejects(store.add({...f.config,name:"FIXTURE"}),/already/);
 await store.remove("fixture");assert.deepEqual(await store.list(),[]);
 await assert.rejects(store.get("fixture"),/not configured/);
 await assert.rejects(lstat(f.marker),{code:"ENOENT"});
 if(process.platform!=="win32")assert.equal((await lstat(path.join(f.configDir,"mcp.json"))).mode&0o777,0o600);
});
test("configuration rejects repo directories, symlink escape, relative shell commands and unsafe names", async t=>{
 const f=await fixture(t);
 await assert.rejects(McpStore.open(f.workspace,path.join(f.workspace,"cfg")),/outside/);
 if(process.platform!=="win32"){
  const link=path.join(f.root,"directory-link");await symlink(f.workspace,link);
  await assert.rejects(McpStore.open(f.workspace,path.join(link,"cfg")),/outside/);
  await assert.rejects(lstat(path.join(f.workspace,"cfg")),{code:"ENOENT"});
 }
 for(const bad of [{...f.config,name:"../x"},{...f.config,command:"node"},{...f.config,args:["x\n"]},{...f.config,args:["x".repeat(4097)]},{...f.config,env:{TOKEN:"bad"}}])assert.throws(()=>validateMcpConfig(bad),/Invalid MCP/);
});
test("real subprocess initializes, lists, calls, filters image blocks, does not inherit provider key",async t=>{
 const f=await fixture(t,"fragmented");
 const previous=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY="test-only-sentinel";t.after(()=>{if(previous===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=previous;});
 const result=await rpc(f,async client=>{
  assert.equal(client.protocolVersion,"2025-11-25");
  await assert.rejects(client.callTool("echo",{}),/discovered/);
  assert.deepEqual((await client.listTools()).map(x=>x.description),["café fixture"]);
  await assert.rejects(client.callTool("missing",{}),/discovered/);
  return client.callTool("echo",{text:"actual text"});
 });
 assert.deepEqual(result,{isError:false,content:[{type:"text",text:"actual text"}],omittedContent:1,structuredContent:{echo:"actual text",keyInherited:false}});
 assert.match(await log(f),/initialize\nnotifications\/initialized\ntools\/list\ntools\/call\nclosed/);
});
test("legacy negotiated protocol and paginated discovery",async t=>{
 const f=await fixture(t,"legacy");
 await rpc(f,async c=>{assert.equal(c.protocolVersion,"2025-06-18");assert.equal((await c.listTools()).length,1);});
 const pages=await fixture(t,"pagination");
 await rpc(pages,async c=>{assert.deepEqual((await c.listTools()).map(x=>x.name),["echo","second"]);await c.callTool("second",{});});
});
test("server ping handled, sampling denied and no automatic effects",async t=>{
 const f=await fixture(t,"server-request");
 await rpc(f,async c=>{await c.listTools();const r=await c.callTool("echo",{});assert.equal(r.isError,false);});
 assert.match(await log(f),/response:ping\nresponse:sample/);
});
test("catalogue invalidates on list_changed and rejects duplicate, looping pagination",async t=>{
 const f=await fixture(t,"change");
 await rpc(f,async c=>{await c.listTools();await new Promise(r=>setTimeout(r,50));await assert.rejects(c.callTool("echo",{}),/discovered/);});
 assert.doesNotMatch(await log(f),/tools\/call/);
 for(const mode of ["loop","duplicate"]){
  const p=await fixture(t,mode);await assert.rejects(rpc(p,c=>c.listTools()),/MCP pagination|duplicate MCP/);
 }
});
test("malformed oversized wire and unsupported protocol rejected",async t=>{
 for(const [mode,error] of [["invalid",/Malformed MCP/],["huge",/frame exceeds/],["unsupported",/Unsupported MCP/]]){
  const f=await fixture(t,mode);await assert.rejects(rpc(f,c=>c.listTools()),error);
 }
});
test("RPC error is sanitized and isError result is labeled, never retried",async t=>{
 const error=await fixture(t,"error");
 await assert.rejects(rpc(error,async c=>{await c.listTools();return c.callTool("echo",{});}),/JSON-RPC error -32603/);
 assert.equal((await log(error)).match(/tools\/call/g)?.length,1);
 const failing=await fixture(t,"tool-error");
 await rpc(failing,async c=>{await c.listTools();assert.equal((await c.callTool("echo",{})).isError,true);});
});
test("request timeout sends cancellation and stops without retrying",async t=>{
 const f=await fixture(t,"call-stall");
 await assert.rejects(rpc(f,async c=>{await c.listTools();return c.callTool("echo",{});},{timeoutMs:200}),/timed out/);
 const records=await log(f);assert.match(records,/notifications\/cancelled/);assert.equal(records.match(/tools\/call/g)?.length,1);assert.match(records,/closed/);
});
test("external cancellation and stalled initialize are bounded",async t=>{
 const stall=await fixture(t,"stall");
 await assert.rejects(rpc(stall,c=>c.listTools(),{timeoutMs:200}),/timed out/);
 const f=await fixture(t,"call-stall"),ac=new AbortController();
 await assert.rejects(rpc(f,async c=>{await c.listTools();setTimeout(()=>ac.abort(),50);return c.callTool("echo",{});},{signal:ac.signal,timeoutMs:1000}),/cancelled/);
 assert.match(await log(f),/notifications\/cancelled/);
});
test("CLI list/add/remove/doctor run no process; explicit inspect executes real discovery",async t=>{
 const f=await fixture(t);
 const previous=process.env.VELL_MCP_CONFIG_DIR;process.env.VELL_MCP_CONFIG_DIR=f.configDir;t.after(()=>{if(previous===undefined)delete process.env.VELL_MCP_CONFIG_DIR;else process.env.VELL_MCP_CONFIG_DIR=previous;});
 const messages=[],ui={info:s=>messages.push(s)};
 assert.equal(await runMcpCommand(["add",f.config.name,f.config.command,...f.config.args],ui,f.workspace),0);
 assert.equal(await runMcpCommand(["list"],ui,f.workspace),0);
 assert.equal(await runMcpCommand(["doctor"],ui,f.workspace),0);
 await assert.rejects(lstat(f.marker),{code:"ENOENT"});
 assert.equal(await runMcpCommand(["inspect",f.config.name],ui,f.workspace),0);
 assert.match(messages.join("\n"),/2025-11-25 · 1 tools/);
 assert.equal(await runMcpCommand(["remove",f.config.name],ui,f.workspace),0);
 assert.match(await log(f),/closed/);
});

test("registry MCP discovery/call require review, execute real protocol child, redact structured data and close",async t=>{
 const {Registry}=await import("../dist/tools/registry.js");const {Workspace}=await import("../dist/tools/workspace.js");
 const f=await fixture(t),previous=process.env.VELL_MCP_CONFIG_DIR;process.env.VELL_MCP_CONFIG_DIR=f.configDir;
 t.after(()=>{if(previous===undefined)delete process.env.VELL_MCP_CONFIG_DIR;else process.env.VELL_MCP_CONFIG_DIR=previous;});
 const store=await McpStore.open(f.workspace,f.configDir);await store.add(f.config);
 const w=await Workspace.create(f.workspace),secret='mcp"\\secret',phases=[],requests=[];
 const tool=(name,args)=>({id:"registry-fixture",name,arguments:JSON.stringify(args)});
 const denied=new Registry(w,async()=>false,x=>x);denied.setMode("bypass");
 assert.equal((await denied.invoke(tool("mcp_list",{server:"fixture"}))).status,"denied");await assert.rejects(lstat(f.marker),{code:"ENOENT"});
 const r=new Registry(w,async a=>{requests.push(a);return true},s=>s.replaceAll(secret,"[REDACTED]"));
 assert.equal((await r.invoke(tool("mcp_call",{server:"fixture",tool:"bad name",arguments:{}}))).status,"error");assert.equal(requests.length,0);
 const listed=await r.invoke(tool("mcp_list",{server:"fixture"}),undefined,p=>phases.push(p));
 assert.equal(listed.status,"ok",listed.content);assert.deepEqual(JSON.parse(listed.content).tools.map(x=>x.name),["echo"]);
 const called=await r.invoke(tool("mcp_call",{server:"fixture",tool:"echo",arguments:{text:secret}}));
 assert.equal(called.status,"ok",called.content);const body=JSON.parse(called.content);
 assert.equal(body.structuredContent.echo,"[REDACTED]");assert.equal(body.content[0].text,"[REDACTED]");assert.equal(body.omittedContent,1);
 assert.deepEqual(phases,["awaiting_approval","running"]);assert.equal(requests.every(a=>a.risk==="execute"),true);
 const records=await log(f);assert.equal((records.match(/spawned/g)??[]).length,2);assert.equal((records.match(/closed/g)??[]).length,2);assert.equal((records.match(/tools\/call/g)??[]).length,1);
});
test("registry MCP tool error stays error; cancellation during actual child call closes without retry",async t=>{
 const {Registry}=await import("../dist/tools/registry.js");const {Workspace}=await import("../dist/tools/workspace.js");
 const previous=process.env.VELL_MCP_CONFIG_DIR;t.after(()=>{if(previous===undefined)delete process.env.VELL_MCP_CONFIG_DIR;else process.env.VELL_MCP_CONFIG_DIR=previous;});
 for(const mode of ["tool-error","call-stall"]){
   const f=await fixture(t,mode);process.env.VELL_MCP_CONFIG_DIR=f.configDir;await (await McpStore.open(f.workspace,f.configDir)).add(f.config);
   const r=new Registry(await Workspace.create(f.workspace),async()=>true,x=>x),c=new AbortController();
   const pending=r.invoke({id:"call",name:"mcp_call",arguments:JSON.stringify({server:"fixture",tool:"echo",arguments:{text:"real"}})},c.signal);
   if(mode==="call-stall"){
     let observed=false;for(let i=0;i<100;i++){try{if((await log(f)).includes("tools/call")){observed=true;break;}}catch{}await new Promise(resolve=>setTimeout(resolve,10));}
     assert.equal(observed,true);c.abort();
   }
   const result=await pending;assert.equal(result.status,mode==="call-stall"?"cancelled":"error",result.content);
   if(mode==="tool-error")assert.equal(JSON.parse(result.content).isError,true);
   const records=await log(f);assert.equal((records.match(/tools\/call/g)??[]).length,1);assert.match(records,/closed/);
 }
});
