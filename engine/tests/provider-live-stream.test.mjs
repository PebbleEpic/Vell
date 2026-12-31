import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {once} from "node:events";
import {readConfig} from "../dist/core/config.js";
import {makeProvider} from "../dist/providers/index.js";
const j=(o,name)=>((name?"event: "+name+"\r\n":"")+"data: "+JSON.stringify(o)+"\r\n\r\n");
const open=(delta,finish_reason=null,usage)=>j({choices:[{index:0,delta,finish_reason}],...(usage?{usage}:{})});
const anthropic=(o)=>j(o,o.type);
const msg=[{role:"user",content:"fixture request"}];
const usage={prompt_tokens:9,completion_tokens:2};
const aUsage={input_tokens:9,output_tokens:2};
const asst="visible café 🧪";
const tool={name:"read_file",description:"read",parameters:{type:"object",properties:{}}};
function deferred(){let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve};}
async function fixture(t,handle,protocol="openai",stream=true){
 const server=http.createServer((req,res)=>{
  const pieces=[];req.on("data",b=>pieces.push(b));req.on("end",()=>handle(req,res,JSON.parse(Buffer.concat(pieces).toString())));
 });
 server.listen(0,"127.0.0.1");await once(server,"listening");
 t.after(()=>{server.closeAllConnections();return new Promise(r=>server.close(r))});
 return readConfig({provider:protocol==="anthropic"?"anthropic-custom":"custom",model:"fixture",stream},{VELL_BASE_URL:"http://127.0.0.1:"+server.address().port+"/v1"});
}
function splitWrite(res,s){
 const bytes=Buffer.from(s);
 // Write every byte, including split UTF-8 and CR/LF boundaries.
 for(const b of bytes)res.write(Buffer.from([b]));
}
function sseHeaders(res){res.writeHead(200,{"Content-Type":"Text/Event-Stream; charset=utf-8"});res.flushHeaders();}
for(const protocol of ["openai","anthropic"]){
 test(protocol+" actual loopback streaming delivers visible text before server completion",{timeout:5000},async t=>{
  const seen=deferred(),release=deferred(),events=[];
  const cfg=await fixture(t,(_req,res,body)=>{
    assert.equal(body.stream,true);sseHeaders(res);
    if(protocol==="openai"){
      res.write(": heartbeat\r\n\r\n"+open({reasoning_content:"PRIVATE_CHAIN_NEVER_RENDER"}));
      splitWrite(res,open({content:asst}));
    }else{
      const event=(o)=>anthropic(o);
      res.write(event({type:"message_start",message:{usage:{input_tokens:9,output_tokens:0}}}));
      res.write(event({type:"content_block_start",index:0,content_block:{type:"thinking",thinking:"PRIVATE_CHAIN_NEVER_RENDER"}}));
      res.write(event({type:"content_block_delta",index:0,delta:{type:"signature_delta",signature:"PRIVATE_SIGNATURE"}}));
      res.write(event({type:"content_block_stop",index:0}));
      res.write(event({type:"content_block_start",index:1,content_block:{type:"text",text:""}}));
      splitWrite(res,event({type:"content_block_delta",index:1,delta:{type:"text_delta",text:asst}}));
    }
    void release.promise.then(()=>{
      if(protocol==="openai")res.end(open({content:" done"},"stop")+j({choices:[],usage})+"data: [DONE]\r\n\r\n");
      else res.end(anthropic({type:"content_block_delta",index:1,delta:{type:"text_delta",text:" done"}})+anthropic({type:"content_block_stop",index:1})+anthropic({type:"message_delta",delta:{stop_reason:"end_turn"},usage:{output_tokens:2}})+anthropic({type:"message_stop"}));
    });
  },protocol);
  let finished=false;
  const task=makeProvider(cfg).complete(msg,[],e=>{events.push(e);if(e.type==="text")seen.resolve();}).finally(()=>{finished=true;});
  try{
    await Promise.race([seen.promise,task.then(()=>assert.fail("completed before first delta"))]);
    assert.equal(finished,false);assert.equal(events.filter(e=>e.type==="text").map(e=>e.text).join(""),asst);
    assert.deepEqual(events.filter(e=>e.type==="stream").map(e=>e.phase),["connected","reasoning"]);
    assert.doesNotMatch(JSON.stringify(events),/PRIVATE_CHAIN|PRIVATE_SIGNATURE/);
  }finally{release.resolve();}
  const result=await task;
  assert.equal(result.finish,"stop");assert.equal(result.text,asst+" done");assert.deepEqual(result.usage,{input:9,output:2});
  assert.deepEqual(events.filter(e=>e.type==="stream").map(e=>e.phase),["connected","reasoning","awaiting_finish"]);
  assert.ok(!events.some(e=>e.type==="usage"),"final usage is emitted by Agent, not twice by adapter");
 });
 test(protocol+" tool generation progress arrives early but does not expose partial tool material or authorize execution",{timeout:5000},async t=>{
  const seen=deferred(),release=deferred(),events=[];
  const cfg=await fixture(t,(_req,res,body)=>{
    assert.ok(body.tools.length);sseHeaders(res);
    if(protocol==="openai")res.write(open({tool_calls:[{index:0,id:"call-1",type:"function",function:{name:"read_file",arguments:'{"path":"PRIVATE_TOOL_ARG'}}]}));
    else res.write(anthropic({type:"message_start",message:{usage:{input_tokens:9,output_tokens:0}}})+
      anthropic({type:"content_block_start",index:0,content_block:{type:"tool_use",id:"call-1",name:"read_file",input:{}}})+
      anthropic({type:"content_block_delta",index:0,delta:{type:"input_json_delta",partial_json:'{"path":"PRIVATE_TOOL_ARG'}}));
    void release.promise.then(()=>{
      if(protocol==="openai")res.end(open({tool_calls:[{index:0,function:{arguments:'"}'}}]},"tool_calls")+"data: [DONE]\r\n\r\n");
      else res.end(anthropic({type:"content_block_delta",index:0,delta:{type:"input_json_delta",partial_json:'"}'}})+anthropic({type:"content_block_stop",index:0})+anthropic({type:"message_delta",delta:{stop_reason:"tool_use"},usage:{output_tokens:2}})+anthropic({type:"message_stop"}));
    });
  },protocol);
  let finished=false;
  const task=makeProvider(cfg).complete(msg,[tool],e=>{events.push(e);if(e.type==="stream"&&e.phase==="tool_arguments")seen.resolve();}).finally(()=>{finished=true;});
  try{
    await Promise.race([seen.promise,task.then(()=>assert.fail("completed before argument event"))]);
    assert.equal(finished,false);
    assert.deepEqual(events.filter(e=>e.type==="stream"&&e.phase==="tool_arguments"),[{type:"stream",phase:"tool_arguments",toolCount:1}]);
    assert.doesNotMatch(JSON.stringify(events),/PRIVATE_TOOL_ARG|read_file|call-1/);
    assert.ok(!events.some(e=>e.type==="tool"),"actual lifecycle belongs to validated Agent");
  }finally{release.resolve();}
  const result=await task;assert.equal(result.finish,"tools");assert.equal(result.tools[0].name,"read_file");assert.deepEqual(JSON.parse(result.tools[0].arguments),{path:"PRIVATE_TOOL_ARG"});
 });
}
for(const stream of [true,false]){
 test("JSON "+(stream?"fallback":"nonstream request")+" is reported buffered, not simulated token deltas",{timeout:5000},async t=>{
  const seen=deferred(),release=deferred(),events=[];
  const cfg=await fixture(t,(_req,res,body)=>{
    assert.equal(body.stream,stream);res.writeHead(200,{"content-type":"application/json"});res.flushHeaders();
    res.write('{"choices":[{"message":{"content":"buffer');
    void release.promise.then(()=>res.end('ed"},"finish_reason":"stop"}],"usage":{"prompt_tokens":9,"completion_tokens":2}}'));
  },"openai",stream);
  const task=makeProvider(cfg).complete(msg,[],e=>{events.push(e);if(e.type==="stream"&&e.phase==="buffered")seen.resolve();});
  try{await Promise.race([seen.promise,task.then(()=>assert.fail("buffered response finished early"))]);assert.deepEqual(events,[{type:"stream",phase:"buffered"}]);}
  finally{release.resolve();}
  assert.equal((await task).text,"buffered");assert.deepEqual(events,[{type:"stream",phase:"buffered"},{type:"text",text:"buffered"}]);
 });
}
test("actual stalled loopback stream aborts, does not finalize tools, no subsequent partial events",{timeout:5000},async t=>{
 const closed=deferred(),controller=new AbortController(),events=[];
 const cfg=await fixture(t,(_req,res)=>{
  res.on("close",()=>closed.resolve());sseHeaders(res);
  res.write(open({content:"partial"}));
  // Never send finalization; client cancellation must tear down body.
 });
 const task=makeProvider(cfg).complete(msg,[],e=>{events.push(e);if(e.type==="text")controller.abort();},controller.signal);
 await assert.rejects(task,/cancelled or timed out/);
 await closed.promise;
 assert.deepEqual(events,[{type:"stream",phase:"connected"},{type:"text",text:"partial"}]);
});
test("network deadline also cancels a stalled body after SSE headers",{timeout:5000},async t=>{
 const closed=deferred();
 const cfg=await fixture(t,(_req,res)=>{res.on("close",()=>closed.resolve());sseHeaders(res);});
 await assert.rejects(makeProvider({...cfg,timeout:150}).complete(msg,[],()=>{}),/cancelled or timed out/);
 await closed.promise;
});
test("OpenRouter documented repeated final finish accounting frame works; other late content fails closed",async t=>{
 const c=readConfig({provider:"openrouter",model:"fixture",stream:true},{OPENROUTER_API_KEY:"fictional"});
 const final=j({choices:[{index:0,delta:{content:"visible",role:"assistant"},finish_reason:"stop",native_finish_reason:"stop"}]});
 const acc=(delta={content:"",role:"assistant"},finish_reason="stop",measured=usage)=>j({choices:[{index:0,delta,finish_reason,native_finish_reason:"stop"}],usage:measured});
 const end="data: [DONE]\r\n\r\n";
 let body=final+acc()+end;
 t.mock.method(globalThis,"fetch",async()=>new Response(body,{headers:{"Content-Type":"text/event-stream"}}));
 const events=[];
 const reply=await makeProvider(c).complete(msg,[],e=>events.push(e));
 assert.equal(reply.text,"visible");assert.equal(reply.finish,"stop");assert.deepEqual(reply.usage,{input:9,output:2});
 assert.equal(events.filter(e=>e.type==="stream"&&e.phase==="awaiting_finish").length,1);
 for(const late of [acc({content:"malicious"}),acc({tool_calls:[]}),acc({reasoning_content:"raw"}),acc({},"length"),acc({}, "stop",{}),acc()+acc()]){
  body=final+late+end;
  await assert.rejects(makeProvider(c).complete(msg,[],()=>{}),/after finalization/);
 }
 body=final+acc();assert.equal((await makeProvider(c).complete(msg,[],()=>{})).finish,"incomplete");
 body=final+acc()+end;
 await assert.rejects(makeProvider({...c,name:"custom"}).complete(msg,[],()=>{}),/after finalization/);
});
test("Anthropic hidden thinking + tool replay is unsupported and fails closed",async t=>{
 const c=readConfig({provider:"anthropic-custom",model:"fixture",stream:false},{VELL_BASE_URL:"http://127.0.0.1:1234/v1"});
 t.mock.method(globalThis,"fetch",async()=>Response.json({content:[{type:"thinking",thinking:"PRIVATE"},{type:"tool_use",id:"call",name:"read_file",input:{}}],stop_reason:"tool_use"}));
 const events=[];
 await assert.rejects(makeProvider(c).complete(msg,[tool],e=>events.push(e)),/unsupported reasoning metadata/);
 assert.doesNotMatch(JSON.stringify(events),/PRIVATE/);
});
