import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import {mkdtemp,rm,writeFile,readFile} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {fileURLToPath} from "node:url";
import { readConfig } from "../dist/core/config.js";
import { makeProvider } from "../dist/providers/index.js";
import { schemas } from "../dist/tools/registry.js";
import { sse } from "../dist/providers/http.js";
const cli=fileURLToPath(new URL("../dist/cli/main.js",import.meta.url));
const tool=(name,args,id="call1")=>({id,type:"function",function:{name,arguments:JSON.stringify(args)}});
function json(res,obj,status=200){const data=JSON.stringify(obj);res.writeHead(status,{"Content-Type":"application/json","Content-Length":Buffer.byteLength(data)});res.end(data);}
async function stream(res,events){
 res.writeHead(200,{"Content-Type":"text/event-stream","Connection":"close"});
 for(const event of events){
  const data=Buffer.from(typeof event==="string"?event:"data: "+JSON.stringify(event)+"\r\n\r\n");
  for(let i=0;i<data.length;i+=7)res.write(data.subarray(i,i+7));
  await new Promise(r=>setTimeout(r,3));
 }
 res.end();
}
async function fixture(t){
 const requests=[];let failures=[];
 const server=http.createServer(async(req,res)=>{
  try{
   if(req.url==="/v1/models"){assert.ok(req.headers.authorization==="Bearer test-key"||req.headers["x-api-key"]==="test-key");json(res,{data:[{id:"fixture-vell",name:"Fixture"}]});return;}
   const chunks=[];for await(const c of req)chunks.push(c);const body=JSON.parse(Buffer.concat(chunks));requests.push({path:req.url,body,headers:req.headers});
   if(req.url==="/v1/chat/completions"){
    assert.equal(req.headers.authorization,"Bearer test-key");const m=body.messages.at(-1);
    if(m.content==="authentication"){json(res,{error:"test-key should not leak"},401);return;}
    if(m.content==="redirect"){res.writeHead(307,{Location:"http://127.0.0.1:1/"});res.end();return;}
    if(m.content==="rate"){json(res,{error:"quota"},429);return;}
    if(m.content==="partial"){
      await stream(res,[{choices:[{delta:{tool_calls:[{index:0,...tool("write_file",{path:"bad.txt",content:"bad"})}]},finish_reason:"tool_calls"}]}]);return;
    }
    if(m.content==="tool"){
      if(body.stream){
       await stream(res,[{choices:[{delta:{content:"Inspecting "},finish_reason:null}]},{choices:[{delta:{tool_calls:[{index:0,id:"t1",function:{name:"list_files",arguments:'{"path":'}}]},finish_reason:null}]},{choices:[{delta:{tool_calls:[{index:0,function:{arguments:'"."}'}}]},finish_reason:null}]},{choices:[{delta:{},finish_reason:"tool_calls"}]},"data: [DONE]\n\n"]);return;
      }
      json(res,{choices:[{finish_reason:"tool_calls",message:{content:null,tool_calls:[tool("list_files",{path:"."})]}}]});return;
    }
    if(m.content==="write"){json(res,{choices:[{finish_reason:"tool_calls",message:{content:null,tool_calls:[tool("write_file",{path:"new.txt",content:"hello"})]}}]});return;}
    if(m.role==="tool"){
      json(res,{choices:[{finish_reason:"stop",message:{content:"Received "+m.content}}],usage:{prompt_tokens:12,completion_tokens:4}});return;
    }
    if(body.stream){await stream(res,[{choices:[{delta:{content:"Hello "},finish_reason:null}]},{choices:[{delta:{content:"café 🧪"},finish_reason:null}]},{choices:[{delta:{},finish_reason:"stop"}],usage:{prompt_tokens:10,completion_tokens:3}},"data: [DONE]\n\n"]);return;}
    json(res,{choices:[{finish_reason:"stop",message:{content:"Echo "+m.content}}],usage:{prompt_tokens:8,completion_tokens:2}});return;
   }
   if(req.url==="/v1/messages"){
    assert.equal(req.headers["x-api-key"],"test-key");assert.equal(req.headers["anthropic-version"],"2023-06-01");
    assert.equal(typeof body.system,"string");const last=body.messages.at(-1);
    if(last.content[0]?.type==="tool_result"){json(res,{content:[{type:"text",text:"Anthropic received "+last.content[0].content}],stop_reason:"end_turn",usage:{input_tokens:7,output_tokens:3}});return;}
    if(body.stream){
     await stream(res,[{type:"message_start",message:{usage:{input_tokens:10}}},{type:"content_block_start",index:0,content_block:{type:"text",text:""}},{type:"content_block_delta",index:0,delta:{type:"text_delta",text:"Searching"}},{type:"content_block_stop",index:0},{type:"content_block_start",index:1,content_block:{type:"tool_use",id:"ant1",name:"list_files",input:{}}},{type:"content_block_delta",index:1,delta:{type:"input_json_delta",partial_json:'{"path":'}},{type:"content_block_delta",index:1,delta:{type:"input_json_delta",partial_json:'"."}'}},{type:"content_block_stop",index:1},{type:"message_delta",delta:{stop_reason:"tool_use"},usage:{output_tokens:3}},{type:"message_stop"}]);return;
    }
    json(res,{content:[{type:"text",text:"Searching"},{type:"tool_use",id:"ant1",name:"list_files",input:{path:"."}}],stop_reason:"tool_use",usage:{input_tokens:8,output_tokens:4}});return;
   }
   json(res,{error:"not found"},404);
  }catch(e){failures.push(e);if(!res.headersSent)json(res,{error:"fixture failure"},500);else res.end();}
 });
 await new Promise(r=>server.listen(0,"127.0.0.1",r));
 const base="http://127.0.0.1:"+server.address().port+"/v1";
 const root=await mkdtemp(path.join(os.tmpdir(),"vell-wire-"));await writeFile(path.join(root,"a.txt"),"fixture");
 t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));await rm(root,{recursive:true,force:true});assert.deepEqual(failures,[]);});
 const env={...process.env,VELL_PROVIDER:"custom",VELL_MODEL:"fixture-vell",VELL_BASE_URL:base,VELL_API_KEY:"test-key",VELL_STATE_DIR:path.join(root,".state")};
 const c=(protocol="custom",streaming=true)=>readConfig({provider:protocol,model:"fixture-vell",stream:streaming},env);
 const run=(...args)=>new Promise((resolve,reject)=>{const p=spawn(process.execPath,[cli,"--no-save","--cwd",root,...args],{env,stdio:["ignore","pipe","pipe"]});let stdout="",stderr="";p.stdout.on("data",b=>stdout+=b);p.stderr.on("data",b=>stderr+=b);const timer=setTimeout(()=>{p.kill("SIGKILL");reject(Error("CLI timeout"));},10000);p.on("close",code=>{clearTimeout(timer);resolve({code,stdout,stderr});});});
 return {root,env,c,run,requests};
}
test("OpenAI actual HTTP SSE preserving fragmented Unicode and usage",async t=>{
 const f=await fixture(t),p=makeProvider(f.c()),events=[];
 const r=await p.complete([{role:"user",content:"hello"}],schemas,e=>events.push(e));
 assert.equal(r.text,"Hello café 🧪");assert.equal(r.finish,"stop");assert.deepEqual(r.usage,{input:10,output:3});assert.equal(events.filter(e=>e.type==="text").map(e=>e.text).join(""),r.text);
});
test("OpenAI streamed fragmented tool args and actual CLI roundtrip",async t=>{
 const f=await fixture(t);const r=await f.run("run","tool");assert.equal(r.code,0,r.stderr+r.stdout);assert.match(r.stdout,/Received.*a\.txt/s);assert.ok(f.requests.some(x=>x.body.messages.at(-1).role==="tool"));
});
test("OpenAI complete response tool roundtrip",async t=>{
 const f=await fixture(t);const r=await f.run("--no-stream","run","tool");assert.equal(r.code,0,r.stderr+r.stdout);assert.match(r.stdout,/Received.*a\.txt/s);
});
test("Anthropic streamed and complete tool roundtrips via compiled CLI",async t=>{
 const f=await fixture(t);
 for(const extra of [[],["--no-stream"]]){const r=await f.run("--provider","anthropic-custom",...extra,"run","tool");assert.equal(r.code,0,r.stderr+r.stdout);assert.match(r.stdout,/Anthropic received.*a\.txt/s);}
 assert.ok(f.requests.some(x=>x.path==="/v1/messages"&&x.body.messages.at(-1).content[0]?.type==="tool_result"));
});
test("broken stream cannot cause a write",async t=>{
 const f=await fixture(t);const r=await f.run("run","partial");assert.notEqual(r.code,0);await assert.rejects(readFile(path.join(f.root,"bad.txt")));
});
test("noninteractive run does not approve writes",async t=>{
 const f=await fixture(t);const r=await f.run("run","write");assert.equal(r.code,0);assert.match(r.stdout,/denied/i);await assert.rejects(readFile(path.join(f.root,"new.txt")));
});
test("plan mode only sends local read-only planning schemas",async t=>{
 const f=await fixture(t);const r=await f.run("plan","plan something");assert.equal(r.code,0);const names=f.requests[0].body.tools.map(t=>t.function.name);assert.ok(names.includes("read_file"));assert.ok(names.every(n=>["list_files","read_file","search_text","search_repository","project_brief","inspect_project","repository_dependencies","get_plan","update_plan"].includes(n)));
});
test("auth/rate/redirect failures are safe and accurately nonzero",async t=>{
 const f=await fixture(t);
 for(const prompt of ["authentication","rate","redirect"]){const r=await f.run("run",prompt);assert.notEqual(r.code,0);assert.doesNotMatch(r.stdout+r.stderr,/test-key/);}
});
test("catalogue actual fetch and JSON events",async t=>{
 const f=await fixture(t);const models=await f.run("models");assert.equal(models.code,0);assert.match(models.stdout,/fixture-vell/);
 const r=await f.run("--json","plan","hello");assert.equal(r.code,0,r.stderr);const events=r.stdout.trim().split("\n").map(JSON.parse);assert.ok(events.some(x=>x.type==="text"));
});
test("SSE multiline data and keepalive",async()=>{
 const r=new Response(new TextEncoder().encode(": ping\r\nevent: update\r\ndata: one\r\ndata: two\r\n\r\n"));
 const events=[];for await(const e of sse(r))events.push(e);assert.deepEqual(events,[{type:"update",data:"one\ntwo"}]);
});
