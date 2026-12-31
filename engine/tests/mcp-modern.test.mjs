import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, mkdir, readFile, writeFile, rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {withMcpServer, McpStore} from "../dist/protocol/mcp.js";
import {McpLineFramer} from "../dist/protocol/mcp-framer.js";
import {runMcpCommand} from "../dist/cli/mcp-command.js";

const modern="2026-07-28";
const source=String.raw`
import {appendFileSync} from "node:fs";
import {createInterface} from "node:readline";
const [mode,log]=process.argv.slice(2),v="2026-07-28",cache={resultType:"complete",cacheScope:"private",ttlMs:0};
const record=x=>appendFileSync(log,JSON.stringify(x)+"\n");
record({pid:process.pid});
const send=x=>process.stdout.write(JSON.stringify({jsonrpc:"2.0",...x})+"\n");
const discover={...cache,supportedVersions:[v],capabilities:{tools:{}},_meta:{"io.modelcontextprotocol/serverInfo":{name:"fixture",version:"1"}}};
let probe;
createInterface({input:process.stdin}).on("line",line=>{
 const x=JSON.parse(line);record(x);
 const ok=result=>send({id:x.id,result}),error=(code,id=x.id)=>send({id,error:{code,message:"private raw diagnostic"}});
 switch(x.method){
 case "server/discover":
  probe=x.id;
  if(mode==="silent"||mode==="late-error"||mode==="late-modern")return;
  if(mode.startsWith("error:"))return error(Number(mode.slice(6)));
  if(mode==="empty-discovery")return ok({});
  if(mode==="no-common")return ok({...discover,supportedVersions:["2031-01-01"]});
  if(mode==="wrong-scope")return ok({...discover,cacheScope:["private"]});
  if(mode==="no-tools")return ok({...discover,capabilities:{}});
  return ok(discover);
 case "initialize":
  if(mode==="late-modern")return send({id:probe,result:discover});
  if(mode==="late-error")error(-32602,probe);
  return ok({protocolVersion:"2025-11-25",capabilities:{tools:{}},serverInfo:{name:"fixture",version:"1"}});
 case "tools/list":{
  if(mode==="stall-list")return;
  if(mode==="forbidden-rpc")return send({id:"server-side",method:"ping"});
  const row=name=>({name,inputSchema:{type:"object"},annotations:{readOnlyHint:true,destructiveHint:false}});
  if(!x.params._meta)return ok({tools:[row("echo")]});
  if(mode==="bad-list")return ok({tools:[row("echo")]});
  return x.params.cursor?ok({...cache,tools:[row("second")]}):ok({...cache,tools:[row("echo")],nextCursor:"two"});
 }
 case "tools/call":
  if(mode==="stall-call")return;
  if(mode==="input")return ok({resultType:"input_required",inputRequests:{},requestState:"do-not-replay"});
  if(mode==="unknown-kind")return ok({resultType:"future"});
  return ok({resultType:"complete",content:[{type:"text",text:"done"}],structuredContent:x.params.arguments.value??0});
 }
});
`;
async function create(t,mode="modern"){
 const root=await mkdtemp(path.join(os.tmpdir(),"vell-mcp-wire-"));t.after(()=>rm(root,{recursive:true,force:true}));
 const cwd=path.join(root,"repo"),conf=path.join(root,"config"),file=path.join(root,"child.mjs"),log=path.join(root,"wire.jsonl");
 await mkdir(cwd);await writeFile(file,source);
 const config={name:"local",command:process.execPath,args:[file,mode,log]};
 const wire=async()=>JSON.parse("["+((await readFile(log,"utf8")).trim().split("\n").join(","))+"]");
 return {cwd,conf,config,wire,request:(cb,opts={timeoutMs:2500})=>withMcpServer(config,cwd,opts,cb)};
}
test("modern: real stateless discover, paginated list and call carry per-request metadata; no initialize",async t=>{
 const f=await create(t);
 await f.request(async c=>{
  assert.equal(c.protocolVersion,modern);
  await assert.rejects(c.callTool("echo",{}),/must be discovered/);
  assert.deepEqual((await c.listTools()).map(x=>x.name),["echo","second"]);
  assert.deepEqual((await c.callTool("second",{value:["São",2]})).structuredContent,["São",2]);
 });
 const wire=(await f.wire()).filter(x=>x.method);
 assert.deepEqual(wire.map(x=>x.method),["server/discover","tools/list","tools/list","tools/call"]);
 for(const x of wire){assert.equal(x.params._meta["io.modelcontextprotocol/protocolVersion"],modern);assert.deepEqual(x.params._meta["io.modelcontextprotocol/clientCapabilities"],{});}
 assert.equal(wire[2].params.cursor,"two");assert.deepEqual(wire[3].params.arguments,{value:["São",2]});
});
test("modern version errors, malformed discovery and absence of matching modern version never attempt legacy",async t=>{
 for(const mode of ["error:-32020","error:-32021","error:-32022","no-common","wrong-scope","empty-discovery"]){
  const f=await create(t,mode);await assert.rejects(f.request(c=>c.listTools()),err=>{assert.doesNotMatch(err.message,/private raw diagnostic/);return true;});
  assert.deepEqual((await f.wire()).filter(x=>x.method).map(x=>x.method),["server/discover"]);
 }
});
test("legacy fallback handles diverse unknown-method errors and quiet probes in the same child",async t=>{
 for(const mode of ["error:-32601","error:-32602","error:-32123","silent","late-error"]){
  const f=await create(t,mode);
  await f.request(async c=>{assert.equal(c.protocolVersion,"2025-11-25");assert.equal((await c.listTools())[0].name,"echo");},{timeoutMs:600});
  const wire=await f.wire();
  assert.equal(wire.filter(x=>x.pid).length,1);
  assert.deepEqual(wire.filter(x=>x.method).map(x=>x.method),["server/discover","initialize","notifications/initialized","tools/list"]);
  assert.equal(wire.at(-1).params._meta,undefined);
 }
});
test("late successful discovery after legacy fallback is rejected, no effect",async t=>{
 const f=await create(t,"late-modern");
 await assert.rejects(f.request(c=>c.listTools(),{timeoutMs:600}),/late discovery/);
 assert.ok(!(await f.wire()).some(x=>x.method==="tools/call"));
});
test("modern server RPC requests, malformed catalogues and missing capabilities do not trigger effects",async t=>{
 for(const [mode,err] of [["forbidden-rpc",/server request forbidden/],["bad-list",/result type/],["no-tools",/did not advertise tools/]]){
  const f=await create(t,mode);await assert.rejects(f.request(c=>c.listTools()),err);
  assert.ok(!(await f.wire()).some(x=>x.method==="tools/call"||x.id==="server-side"));
 }
});
test("input-required and future result types stop without rerunning tool",async t=>{
 for(const mode of ["input","unknown-kind"]){
  const f=await create(t,mode);await assert.rejects(f.request(async c=>{await c.listTools();return c.callTool("echo",{});}),/no input supplied|no call retried/);
  assert.equal((await f.wire()).filter(x=>x.method==="tools/call").length,1);
 }
});
test("bounded framer handles multi-byte splits, adjacent frames and exact byte cap",()=>{
 const framer=new McpLineFramer(4),input=Buffer.from("😀\n\na\n1234\n"),expected=["😀","","a","1234"];
 for(const stride of [1,2,3,input.length]){const seen=[];for(let i=0;i<input.length;i+=stride)framer.feed(input.subarray(i,i+stride),b=>seen.push(b.toString()));assert.deepEqual(seen,expected);}
 for(const chunks of [["12345\n"],["12","345"],["1234","5\n"]]){
  const f=new McpLineFramer(4);assert.throws(()=>{for(const c of chunks)f.feed(Buffer.from(c),()=>assert.fail("oversize frame delivered"));},/exceeds/);
 }
});
test("CLI call: noninteractive, invalid JSON and declined execution cannot spawn; approved call executes once",async t=>{
 const f=await create(t);const old=process.env.VELL_MCP_CONFIG_DIR;process.env.VELL_MCP_CONFIG_DIR=f.conf;
 t.after(()=>{if(old===undefined)delete process.env.VELL_MCP_CONFIG_DIR;else process.env.VELL_MCP_CONFIG_DIR=old;});
 await (await McpStore.open(f.cwd,f.conf)).add(f.config);
 const yes=[],out=[],ui={info:s=>out.push(s),interactive:true,approve:async req=>{yes.push(req);return true;}};
 const call=raw=>["call","local","echo",raw];
 assert.equal(await runMcpCommand(call("{}"),{...ui,interactive:false},f.cwd),2);
 for(const raw of ["[]","nope","null","   "])assert.equal(await runMcpCommand(call(raw),ui,f.cwd),2);
 assert.equal(await runMcpCommand(call("{}"),{...ui,approve:async()=>false},f.cwd),2);
 await assert.rejects(f.wire(),{code:"ENOENT"});assert.equal(yes.length,0);
 assert.equal(await runMcpCommand(call('{"value":42}'),ui,f.cwd),0);
 assert.equal(yes.length,1);assert.equal(yes[0].risk,"execute");assert.match(yes[0].detail,/"tool":"echo","arguments":\{"value":42\}/);
 assert.match(yes[0].detail,/displayed locally/);assert.doesNotMatch(yes[0].detail,/sent to your configured model/);
 assert.equal(JSON.parse(out.at(-1)).structuredContent,42);
 assert.equal((await f.wire()).filter(x=>x.method==="tools/call").length,1);
});
test("embedding cancellation: pre-abort never launches; active inspect or call dispatch cancellation once and stop",async t=>{
 const old=process.env.VELL_MCP_CONFIG_DIR;t.after(()=>{if(old===undefined)delete process.env.VELL_MCP_CONFIG_DIR;else process.env.VELL_MCP_CONFIG_DIR=old;});
 for(const [mode,argv,method] of [["stall-list",["inspect","local"],"tools/list"],["stall-call",["call","local","echo","{}"],"tools/call"]]){
  const f=await create(t,mode);process.env.VELL_MCP_CONFIG_DIR=f.conf;await (await McpStore.open(f.cwd,f.conf)).add(f.config);
  const ui={info:()=>{},interactive:true,approve:async()=>true};
  assert.equal(await runMcpCommand(argv,ui,f.cwd,AbortSignal.abort()),130);await assert.rejects(f.wire(),{code:"ENOENT"});
  const ctl=new AbortController();const pending=runMcpCommand(argv,ui,f.cwd,ctl.signal);
  try{
   let started=false;for(let i=0;i<250;i++){try{if((await f.wire()).some(x=>x.method===method)){started=true;break;}}catch{}await new Promise(r=>setTimeout(r,10));}
   assert.equal(started,true);
  }finally{ctl.abort();}
  assert.equal(await pending,130);const wire=await f.wire();assert.equal(wire.filter(x=>x.method===method).length,1);assert.equal(wire.filter(x=>x.method==="notifications/cancelled").length,1);
 }
});
