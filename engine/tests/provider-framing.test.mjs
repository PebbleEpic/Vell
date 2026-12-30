import test from "node:test";
import assert from "node:assert/strict";
import {sse} from "../dist/providers/http.js";
import {readConfig} from "../dist/core/config.js";
import {makeProvider} from "../dist/providers/index.js";
import {validateCalls} from "../dist/core/agent.js";

const event=v=>"data: "+JSON.stringify(v)+"\r\n\r\n";
const collect=async input=>{const out=[];for await(const e of sse(input))out.push(e);return out;};
const resp=s=>new Response(s,{headers:{"content-type":"text/event-stream"}});
const chunks=parts=>new Response(new ReadableStream({start(c){for(const p of parts)c.enqueue(new TextEncoder().encode(p));c.close();}}));
const call={index:0,id:"write1",function:{name:"write_file",arguments:'{"path":"a.txt","content":"a"}'}};
const openTool=event({choices:[{index:0,delta:{tool_calls:[call]},finish_reason:"tool_calls"}]});
const aStart={type:"message_start",message:{usage:{input_tokens:5}}};
const aTool={type:"content_block_start",index:0,content_block:{type:"tool_use",name:"write_file",id:"t1",input:{path:"a.txt",content:"a"}}};
const aEnd={type:"message_delta",delta:{stop_reason:"tool_use"},usage:{output_tokens:1}};
const aStop={type:"message_stop"};
const aClose={type:"content_block_stop",index:0};
const provider=(name="custom")=>makeProvider(readConfig({provider:name,model:"fixture",stream:true},{VELL_BASE_URL:"http://localhost:1234/v1",DEEPSEEK_API_KEY:"offline"}));
const complete=p=>p.complete([{role:"user",content:"Fixture"}],[],()=>{});
test("SSE recognizes CR, LF, split CRLF; discards unfinished data including final sentinel",async()=>{
 assert.deepEqual(await collect(chunks(["data: one\r","\n\r","\ndata: two\r","\rdata: [DONE]\n"])),[{type:"message",data:"one"},{type:"message",data:"two"}]);
});
test("OpenAI half-written completion sentinel cannot finalize tool calls",async t=>{
 t.mock.method(globalThis,"fetch",async()=>resp(openTool+"data: [DONE]\n"));
 assert.equal((await complete(provider())).finish,"incomplete");
});
test("OpenAI rejects late tool deltas and ambiguous multiple choices",async t=>{
 let body=openTool+event({choices:[{delta:{tool_calls:[call]}}]})+"data: [DONE]\n\n";
 t.mock.method(globalThis,"fetch",async()=>resp(body));
 await assert.rejects(complete(provider()),/after finalization/);
 body=event({choices:[{index:0,delta:{}},{index:1,delta:{}}]})+"data: [DONE]\n\n";
 await assert.rejects(complete(provider()),/Unexpected choices/);
});
test("Anthropic requires completed tool block before final message",async t=>{
 let body=[aStart,aTool,aEnd,aStop].map(event).join("");
 t.mock.method(globalThis,"fetch",async()=>resp(body));
 await assert.rejects(complete(provider("anthropic-custom")),/before content block closed/);
 body=[aStart,aTool,aClose,aEnd,aStop].map(event).join("");
 const r=await complete(provider("anthropic-custom"));assert.equal(r.finish,"tools");assert.deepEqual(JSON.parse(r.tools[0].arguments),aTool.content_block.input);
});
test("Anthropic duplicate blocks do not overwrite validated tool identity",async t=>{
 t.mock.method(globalThis,"fetch",async()=>resp([aStart,aTool,aTool,aClose,aEnd,aStop].map(event).join("")));
 await assert.rejects(complete(provider("anthropic-custom")),/Duplicate/);
});
test("direct DeepSeek requests documented non-thinking mode and rejects unexpected reasoning/tool payload",async t=>{
 let req;
 t.mock.method(globalThis,"fetch",async(_url,init)=>{req=JSON.parse(init.body);return resp(event({choices:[{delta:{reasoning_content:"unexpected",tool_calls:[call]},finish_reason:"tool_calls"}]})+"data: [DONE]\n\n");});
 await assert.rejects(complete(provider("deepseek")),/unsupported reasoning metadata/);assert.deepEqual(req.thinking,{type:"disabled"});
});
test("runtime validator rejects control-character call IDs, nonstring arguments and missing tool arrays",()=>{
 for(const c of [{id:"bad\x1b",name:"read_file",arguments:'{"path":"a"}'},{id:"bad",name:"read_file",arguments:{}},null])assert.throws(()=>validateCalls([c]),/Invalid/);
 assert.throws(()=>validateCalls(null));
});
