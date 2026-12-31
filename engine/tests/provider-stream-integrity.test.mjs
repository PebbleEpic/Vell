import test from "node:test";
import assert from "node:assert/strict";
import {makeProvider,lastCompletedTransport} from "../dist/providers/index.js";
import {readConfig} from "../dist/core/config.js";
import {sse,SSE_LIMITS,ProviderError} from "../dist/providers/http.js";
const cfg=(protocol="openai",stream=true)=>readConfig({provider:protocol==="anthropic"?"anthropic-custom":"custom",model:"fixture-model",stream},
 {VELL_BASE_URL:"http://127.0.0.1:9876/v1",VELL_API_KEY:"offline-fixture-key"});
const messages=[{role:"user",content:"offline fixture"}];
const event=(v,type)=>((type?"event: "+type+"\n":"")+"data: "+JSON.stringify(v)+"\n\n");
const terminal="data: [DONE]\n\n";
const stream=body=>new Response(body,{headers:{"content-type":"text/event-stream"}});
const oa=(delta,reason=null,other={})=>({choices:[{index:0,delta,finish_reason:reason}],...other});
const usage=(input,output)=>({prompt_tokens:input,completion_tokens:output});
const toolDelta=(id="call",name="read_file",args='{"path":"fixture.txt"}')=>({index:0,id,type:"function",function:{name,arguments:args}});
const openTool=(delta=toolDelta(),other={})=>oa({tool_calls:[delta]},"tool_calls",other);
const start=(other={})=>({type:"message_start",message:{id:"msg-1",model:"fixture-model",usage:{input_tokens:8,output_tokens:0},...other}});
const aTool={type:"content_block_start",index:0,content_block:{type:"tool_use",id:"call",name:"read_file",input:{}}};
const aDelta=text=>({type:"content_block_delta",index:0,delta:{type:"input_json_delta",partial_json:text}});
const aClose={type:"content_block_stop",index:0};
const aFinish={type:"message_delta",delta:{stop_reason:"tool_use"},usage:{output_tokens:3}};
const aStop={type:"message_stop"};
const anthropicWire=values=>values.map(v=>event(v,v.type)).join("");
const complete=(c=cfg(),emit=()=>{})=>makeProvider(c).complete(messages,[],emit);
async function rejected(task,fragment,kind="protocol"){
 await assert.rejects(task,e=>{
  assert.ok(e instanceof ProviderError);assert.match(e.message,fragment);assert.equal(e.failure.kind,kind);
  assert.equal(e.failure.attempts,1);assert.equal(e.failure.method,"POST");
  assert.equal(e.failure.requestMayHaveBeenSent,true);
  return true;
 });
}
test("ordinary stream accepts a consistent resolved alias, rejects drift or malformed model",async t=>{
 let body=event(oa({content:"A"},null,{id:"same-id",model:"fixture-version"}))+event(oa({content:"B"},"stop",{id:"same-id",model:"fixture-version"}))+terminal;
 t.mock.method(globalThis,"fetch",async()=>stream(body));
 assert.equal((await complete()).text,"AB");
 body=event(oa({content:"A"},null,{model:"fixture-version"}))+event(openTool(toolDelta(),{model:"other-model"}))+terminal;
 await rejected(complete(),/model changed/,"identity");
 body=event(oa({content:"A"},"stop",{model:"bad\nmodel"}))+terminal;
 await rejected(complete(),/Invalid provider response model identity/,"identity");
});
test("response ID drift prevents completion even when exact model is stable",async t=>{
 const body=event(oa({content:"first"},null,{id:"one",model:"fixture-model"}))+event(openTool(toolDelta(),{id:"two",model:"fixture-model"}))+terminal;
 t.mock.method(globalThis,"fetch",async()=>stream(body));
 const events=[];
 await rejected(complete(cfg(),e=>events.push(e)),/response ID changed/,"identity");
 assert.equal(events.filter(e=>e.type==="text").map(e=>e.text).join(""),"first");
 assert.ok(!events.some(e=>e.type==="tool"));
});
test("exact matching route model is required; ordinary absent metadata remains compatible",async t=>{
 let body=event(oa({content:"yes"},"stop"))+terminal;
 t.mock.method(globalThis,"fetch",async()=>stream(body));
 assert.equal((await complete()).text,"yes");
 const c={...cfg(),routePolicy:{strictModel:true,outputParameter:"max_tokens",maxOutputTokens:100}};
 await rejected(complete(c),/exact requested model/,"identity");
 body=event(oa({content:"yes"},"stop",{model:"fixture-model",id:"one"}))+terminal;
 assert.equal((await complete(c)).text,"yes");
});
test("malformed assistant shapes cannot silently produce a tool-bearing completion",async t=>{
 let body="";
 t.mock.method(globalThis,"fetch",async()=>stream(body));
 for(const delta of [{...toolDelta(),index:99},{...toolDelta(),id:"bad\u202e"},{...toolDelta(),function:{name:"bad/name",arguments:"{}"}},{...toolDelta(),function:{name:"read_file",arguments:"[]"}},{...toolDelta(),function:{name:"read_file",arguments:"{\"x\":"}}]){
  body=event(openTool(delta))+terminal;await rejected(complete(),/Invalid|Malformed/);
 }
 for(const delta of [{content:{untrusted:"x"}},{role:"user"},{tool_calls:{name:"read_file"}}]){
  body=event(oa(delta,"stop"))+terminal;await rejected(complete(),/Invalid provider assistant delta/);
 }
});
test("duplicate index in one SSE frame and repeated identity fragment both fail",async t=>{
 const d=toolDelta();
 let body=event(oa({tool_calls:[d,d]},"tool_calls"))+terminal;
 t.mock.method(globalThis,"fetch",async()=>stream(body));
 await rejected(complete(),/Duplicate stream tool index/);
 body=event(oa({tool_calls:[d]}))+event(oa({tool_calls:[d]},"tool_calls"))+terminal;
 await rejected(complete(),/Duplicate stream tool identity/);
});
test("legitimate fragmented IDs, tool names, and JSON survive with no partial dispatch",async t=>{
 const parts=[{index:0,id:"call-",function:{name:"read_",arguments:'{"path":'}},{index:0,id:"number",function:{name:"file",arguments:'"fixture.txt"}'}}];
 const body=event(oa({tool_calls:[parts[0]]}))+event(oa({tool_calls:[parts[1]]},"tool_calls"))+terminal;
 t.mock.method(globalThis,"fetch",async()=>stream(body));
 const events=[],r=await complete(cfg(),e=>events.push(e));
 assert.deepEqual(r.tools,[{id:"call-number",name:"read_file",arguments:'{"path":"fixture.txt"}'}]);
 assert.equal(r.finish,"tools");assert.doesNotMatch(JSON.stringify(events),/fixture.txt|call-number/);
});
test("incomplete streams expose no executable tool payload even to lower-level caller",async t=>{
 let body=event(openTool())+"data: [DONE]\n";
 t.mock.method(globalThis,"fetch",async()=>stream(body));
 const result=await complete();assert.equal(result.finish,"incomplete");assert.deepEqual(result.tools,[]);
 body=event(oa({tool_calls:[toolDelta()]}))+terminal;
 const missingFinal=await complete();assert.equal(missingFinal.finish,"incomplete");assert.deepEqual(missingFinal.tools,[]);
 body=event(oa({tool_calls:[toolDelta()]},"length"))+terminal;
 const truncated=await complete();assert.equal(truncated.finish,"incomplete");assert.deepEqual(truncated.tools,[]);
});
test("empty or inconsistent tool completion is rejected before reply",async t=>{
 let body=event(oa({content:"no tool"},"tool_calls"))+terminal;
 t.mock.method(globalThis,"fetch",async()=>stream(body));
 await rejected(complete(),/Inconsistent provider tool completion/);
 body=event(oa({tool_calls:[toolDelta()]},"stop"))+terminal;
 await rejected(complete(),/Inconsistent provider tool completion/);
});
test("duplicate/reduced usage after terminal finish is refused; valid cumulative data preserved",async t=>{
 let body=event(oa({content:"a"},null,{usage:usage(8,1)}))+event(oa({content:"b"},"stop",{usage:usage(8,2)}))+event({choices:[],usage:usage(8,3)})+terminal;
 t.mock.method(globalThis,"fetch",async()=>stream(body));
 assert.deepEqual((await complete()).usage,{input:8,output:3});
 body=event(oa({content:"a"},null,{usage:usage(8,3)}))+event(oa({content:"b"},"stop",{usage:usage(8,2)}))+terminal;
 await rejected(complete(),/usage decreased/);
 body=event(oa({content:"a"},"stop"))+event({choices:[],usage:usage(8,3)})+event({choices:[],usage:usage(8,3)})+terminal;
 await rejected(complete(),/Duplicate stream accounting/);
 body=event(oa({content:"a"},"stop"))+event({choices:[],usage:{completion_tokens:"bad"}})+terminal;
 await rejected(complete(),/Invalid streaming usage accounting/);
});
test("named error event is not treated as terminal or assistant data",async t=>{
 let body=event(oa({content:"visible"},"stop"))+"event: error\ndata: [DONE]\n\n";
 t.mock.method(globalThis,"fetch",async()=>stream(body));
 await rejected(complete(),/stream reported an error/);
 body=event({error:{message:"private secret payload"}})+terminal;
 await assert.rejects(complete(),e=>e instanceof ProviderError&&!e.message.includes("private secret payload"));
});
test("SSE parser bounds an individual event, field count and event count",async()=>{
 for(const body of [
  "data: "+"x".repeat(SSE_LIMITS.eventBytes)+"\n\n",
  "data: x\n".repeat(SSE_LIMITS.fields+1)+"\n",
  "data: x\n\n".repeat(SSE_LIMITS.events+1),
  "event: "+"x".repeat(SSE_LIMITS.eventTypeBytes+1)+"\ndata: x\n\n"
 ]){
  await assert.rejects(async()=>{for await(const _ of sse(stream(body))){}},e=>e instanceof ProviderError&&/framing limit|event type/.test(e.message));
 }
});
test("Messages adapter prevents contradictory initial content and overlapping blocks",async t=>{
 let body=anthropicWire([start({content:[{type:"tool_use"}]}),aTool,aClose,aFinish,aStop]);
 t.mock.method(globalThis,"fetch",async()=>stream(body));
 await rejected(complete(cfg("anthropic")),/Unexpected initial Messages content/);
 body=anthropicWire([start(),aTool,{...aTool,index:1,content_block:{...aTool.content_block,id:"second"}},aClose,aFinish,aStop]);
 await rejected(complete(cfg("anthropic")),/Duplicate or late content block/);
});
test("Messages incompatible delta and oversized tool arguments fail without exposing payload",async t=>{
 let body=anthropicWire([start(),aTool,{type:"content_block_delta",index:0,delta:{type:"signature_delta",signature:"PRIVATE"}},aClose,aFinish,aStop]);
 t.mock.method(globalThis,"fetch",async()=>stream(body));
 const events=[];await rejected(complete(cfg("anthropic"),e=>events.push(e)),/Invalid reasoning delta/);
 assert.doesNotMatch(JSON.stringify(events),/PRIVATE/);
 body=anthropicWire([start(),aTool,aDelta('{"x":"'+("x".repeat(66000))),aClose,aFinish,aStop]);
 await rejected(complete(cfg("anthropic")),/arguments exceed limit/);
});
test("Messages cumulative usage cannot decrease; final event must be complete",async t=>{
 let body=anthropicWire([start({usage:{input_tokens:8,output_tokens:5}}),aTool,aDelta("{}"),aClose,aFinish,aStop]);
 t.mock.method(globalThis,"fetch",async()=>stream(body));
 await rejected(complete(cfg("anthropic")),/decreasing Messages cumulative usage/);
 body=anthropicWire([start(),aTool,aDelta("{}"),aClose,aFinish]);
 const result=await complete(cfg("anthropic"));
 assert.equal(result.finish,"incomplete");assert.deepEqual(result.tools,[]);assert.equal(result.usage,undefined);
});
test("Messages late content after usage-phase event is not accepted",async t=>{
 const body=anthropicWire([start(),{type:"message_delta",delta:{stop_reason:null},usage:{output_tokens:1}},aTool,aDelta("{}"),aClose,aFinish,aStop]);
 t.mock.method(globalThis,"fetch",async()=>stream(body));
 await rejected(complete(cfg("anthropic")),/late content block/);
});
test("buffered responses validate complete arguments, identity and stop consistency",async t=>{
 let result={id:"bad\n",choices:[{message:{content:"x"},finish_reason:"stop"}]};
 t.mock.method(globalThis,"fetch",async()=>Response.json(result));
 await rejected(complete(cfg("openai",false)),/Invalid provider response ID/,"identity");
 result={choices:[{message:{tool_calls:[{id:"one",type:"function",function:{name:"read_file",arguments:"{}{}"}}]},finish_reason:"tool_calls"}]};
 await rejected(complete(cfg("openai",false)),/Malformed tool call/);
 result={content:[{type:"text",text:"x"}],stop_reason:"tool_use"};
 await rejected(complete(cfg("anthropic",false)),/Inconsistent Messages tool completion/);
 result={content:[{type:"server_tool_use",id:"not-requested"}],stop_reason:"end_turn"};
 await rejected(complete(cfg("anthropic",false)),/Unsupported Messages content block/);
});
test("adapter timing report distinguishes deliberate terminal-consumer close from interrupted body",async t=>{
 const body=event(oa({content:"text"},"stop"))+terminal;
 t.mock.method(globalThis,"fetch",async()=>stream(body));
 const p=makeProvider(cfg());
 await p.complete(messages,[],()=>{});
 const report=lastCompletedTransport(p);
 assert.equal(report.completion,"consumer_stopped");
 assert.equal(report.attempts,1);assert.equal(report.method,"POST");assert.ok(report.bodyBytes>0);
});
