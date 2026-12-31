import test from "node:test";
import assert from "node:assert/strict";
import {makeProvider} from "../dist/providers/index.js";
import {CredentialStreamRedactor} from "../dist/providers/completion-privacy.js";
import {readConfig} from "../dist/core/config.js";
const key="fixture-secret-934";
const prefix=key.slice(0,8);
const config=(p,stream=true,credential=key)=>readConfig({provider:p==="anthropic"?"anthropic-custom":"custom",model:"fixture",stream},
 {VELL_BASE_URL:"http://127.0.0.1:9876/v1",VELL_API_KEY:credential});
const msg=[{role:"user",content:"offline fixture"}];
const event=value=>"data: "+JSON.stringify(value)+"\n\n";
const done="data: [DONE]\n\n";
const open=(delta,reason=null)=>event({model:"fixture",choices:[{delta,finish_reason:reason}]});
const start=event({type:"message_start",message:{model:"fixture",usage:{input_tokens:8,output_tokens:0}}});
const textStart=event({type:"content_block_start",index:0,content_block:{type:"text",text:""}});
const aText=text=>event({type:"content_block_delta",index:0,delta:{type:"text_delta",text}});
const close=event({type:"content_block_stop",index:0});
const finish=(reason="end_turn")=>event({type:"message_delta",delta:{stop_reason:reason},usage:{output_tokens:4}});
const stop=event({type:"message_stop"});
const frames=(protocol,parts,complete=true)=>protocol==="openai"?
 parts.map((s,i)=>open({content:s},complete&&i===parts.length-1?"stop":null)).join("")+(complete?done:""):
 start+textStart+parts.map(aText).join("")+(complete?close+finish()+stop:"");
const response=body=>new Response(body,{headers:{"content-type":"text/event-stream"}});
const textEvents=events=>events.filter(e=>e.type==="text").map(e=>e.text).join("");
test("exact redaction matches whole-string replacement for all split positions, overlap and repeated chunks",()=>{
 for(const secret of ["abcabc","aaaa","credential","café🔒"]){
  const original="unrelated "+secret+" suffix "+secret+" / "+secret.slice(0,-1);
  const expected=original.split(secret).join("[REDACTED]");
  for(let a=0;a<=original.length;a++){
   for(let b=a;b<=original.length;b++){
    const filter=new CredentialStreamRedactor(secret);
    const actual=filter.push(original.slice(0,a))+filter.push(original.slice(a,b))+filter.push(original.slice(b))+filter.finish(true);
    assert.equal(actual,expected);
    assert.ok(!actual.includes(secret));
   }
  }
 }
});
test("ordinary text emits immediately except a possible prefix; failure discards it",()=>{
 const r=new CredentialStreamRedactor(key);
 assert.equal(r.push("hello"),"hello");
 assert.equal(r.push(prefix),"");
 assert.equal(r.push(" unrelated"),prefix+" unrelated");
 assert.equal(r.push(prefix),"");
 assert.equal(r.finish(false),"");
 const ok=new CredentialStreamRedactor(key);
 assert.equal(ok.push(prefix),"");assert.equal(ok.finish(true),prefix);
});
test("unusual short keys cannot be recreated across placeholder boundaries",()=>{
 for(const secret of ["[","]","RED","[REDACTED]","█","a["]){
  const filter=new CredentialStreamRedactor(secret);
  const out=filter.push("before "+secret)+" "+filter.push(secret+" after")+filter.finish(true);
  assert.equal(out.includes(secret),false);
 }
});
for(const protocol of ["openai","anthropic"]){
 test(protocol+" split configured key redacted from public events AND returned text; ordinary chunks preserved",async t=>{
  const parts=["ordinary text ",key.slice(0,3),key.slice(3,11),key.slice(11)," safe ",prefix," mismatch ",key,prefix];
  t.mock.method(globalThis,"fetch",async()=>response(frames(protocol,parts)));
  const events=[];const r=await makeProvider(config(protocol)).complete(msg,[],e=>events.push(e));
  const expected=parts.join("").split(key).join("[REDACTED]");
  assert.equal(r.finish,"stop");assert.equal(r.text,expected);assert.equal(textEvents(events),expected);
  assert.equal(JSON.stringify(events).includes(key),false);
  assert.equal(events.find(e=>e.type==="text").text,"ordinary text ");
 });
 test(protocol+" truncated stream does not flush residual possible credential prefix",async t=>{
  t.mock.method(globalThis,"fetch",async()=>response(frames(protocol,["safe ",prefix],false)));
  const events=[];const r=await makeProvider(config(protocol)).complete(msg,[],e=>events.push(e));
  assert.equal(r.finish,"incomplete");assert.equal(r.text,"safe ");assert.equal(textEvents(events),"safe ");
  assert.equal(JSON.stringify(events).includes(prefix),false);
 });
 test(protocol+" actual error event after key prefix does not leak pending fragment",async t=>{
  const bad=frames(protocol,["safe ",prefix],false)+event(protocol==="openai"?{error:{message:key}}:{type:"error",error:{message:key}});
  t.mock.method(globalThis,"fetch",async()=>response(bad));
  const events=[];
  await assert.rejects(makeProvider(config(protocol)).complete(msg,[],e=>events.push(e)),e=>!e.message.includes(key));
  assert.equal(textEvents(events),"safe ");assert.equal(JSON.stringify(events).includes(prefix),false);
 });
 test(protocol+" buffered text redacts every complete key and retains normal incomplete prefix on valid stop",async t=>{
  const text="visible "+key+" "+prefix;
  const data=protocol==="openai"?{model:"fixture",choices:[{message:{content:text},finish_reason:"stop"}]}:
   {model:"fixture",content:[{type:"text",text}],stop_reason:"end_turn"};
  t.mock.method(globalThis,"fetch",async()=>Response.json(data));
  const events=[];const r=await makeProvider(config(protocol,false)).complete(msg,[],e=>events.push(e));
  assert.equal(r.text,"visible [REDACTED] "+prefix);assert.equal(textEvents(events),r.text);
  assert.equal(JSON.stringify(events).includes(key),false);
 });
 for(const stream of [false,true]){
  test(protocol+" "+(stream?"streaming":"buffered")+" batch rejects escaped credential arguments without modifying execution",async t=>{
   // The serialized OpenAI arguments intentionally contain no literal key.
   const escaped="\\u0066"+key.slice(1),args='{"nested":[{"text":"'+escaped+'"}]}';
   assert.equal(args.includes(key),false);assert.equal(JSON.parse(args).nested[0].text,key);
   const safe='{"path":"file.txt"}';
   let data;
   if(protocol==="openai"){
    const call=(id,argumentsText)=>({id,type:"function",function:{name:"read_file",arguments:argumentsText}});
    if(stream)data=response(open({tool_calls:[{...call("good",safe),index:0},{...call("bad",args),index:1}]},"tool_calls")+done);
    else data=Response.json({model:"fixture",choices:[{message:{tool_calls:[call("good",safe),call("bad",args)]},finish_reason:"tool_calls"}]});
   }else{
    if(stream){
     const openBlock=(index,id)=>event({type:"content_block_start",index,content_block:{type:"tool_use",id,name:"read_file",input:{}}});
     const delta=(index,partial_json)=>event({type:"content_block_delta",index,delta:{type:"input_json_delta",partial_json}});
     const end=index=>event({type:"content_block_stop",index});
     data=response(start+openBlock(0,"good")+delta(0,safe)+end(0)+openBlock(1,"bad")+delta(1,args.slice(0,9))+delta(1,args.slice(9))+end(1)+finish("tool_use")+stop);
    }else{
     // Buffer the provider's literal escaped JSON to prove decoded arguments
     // receive the same policy even if transport representation differs.
     const body='{"model":"fixture","content":[{"type":"tool_use","id":"good","name":"read_file","input":'+safe+'},{"type":"tool_use","id":"bad","name":"read_file","input":'+args+'}],"stop_reason":"tool_use"}';
     assert.equal(body.includes(key),false);data=new Response(body,{headers:{"content-type":"application/json"}});
    }
   }
   t.mock.method(globalThis,"fetch",async()=>data);
   const events=[];await assert.rejects(makeProvider(config(protocol,stream)).complete(msg,[],e=>events.push(e)),e=>/credential; no tools executed/.test(e.message)&&!e.message.includes(key));
   assert.equal(JSON.stringify(events).includes(key),false);
   assert.ok(!events.some(e=>e.type==="tool"));
  });
 }
}
test("nested decoded property names and tool identity are covered, ordinary arguments unchanged",async t=>{
 const keyEscaped="\\u0066"+key.slice(1);
 let args='{"'+keyEscaped+'":"value"}';
 t.mock.method(globalThis,"fetch",async()=>Response.json({model:"fixture",choices:[{message:{tool_calls:[{id:"tool-id",type:"function",function:{name:"read_file",arguments:args}}]},finish_reason:"tool_calls"}]}));
 await assert.rejects(makeProvider(config("openai",false)).complete(msg,[],()=>{}),/credential/);
 args='{"path":"ordinary.txt"}';
 const r=await makeProvider(config("openai",false)).complete(msg,[],()=>{});
 assert.deepEqual(r.tools,[{id:"tool-id",name:"read_file",arguments:args}]);
});
