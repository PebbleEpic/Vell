import test from "node:test";
import assert from "node:assert/strict";
import {readConfig,providerKeyName,effortOptions} from "../dist/core/config.js";
import {makeProvider,testConnection} from "../dist/providers/index.js";

const catalog={data:[{id:"fixture-model",owned_by:"fixtures"}]};
const chat={choices:[{index:0,message:{content:"fixture reply"},finish_reason:"stop"}],usage:{prompt_tokens:3,completion_tokens:2}};
const json=v=>new Response(JSON.stringify(v),{headers:{"content-type":"application/json"}});
const models=[
 ["deepinfra","https://api.deepinfra.com/v1/openai","DEEPINFRA_API_KEY","unverified"],
 ["sambanova","https://api.sambanova.ai/v1","SAMBANOVA_API_KEY","unverified"],
 ["novita","https://api.novita.ai/openai/v1","NOVITA_API_KEY","verified"],
];
for(const [name,base,keyName,authentication] of models){
 test(name+" pinned GET catalogue, auth diagnostic, stream and nonstream standard chat",async t=>{
  const requests=[];
  t.mock.method(globalThis,"fetch",async(url,init)=>{
   requests.push({url,init});
   if(init.method==="GET")return json(catalog);
   if(JSON.parse(init.body).stream){
    return new Response('data: {"choices":[{"index":0,"delta":{"content":"fixture "},"finish_reason":null}]}\n\ndata: {"choices":[{"index":0,"delta":{"content":"reply"},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":2}}\n\ndata: [DONE]\n\n',{headers:{"content-type":"text/event-stream"}});
   }
   return json(chat);
  });
  assert.equal(providerKeyName(name),keyName);
  assert.throws(()=>readConfig({provider:name},{}),new RegExp(keyName));
  assert.throws(()=>readConfig({provider:name},{[keyName]:" fictional-key "}),/surrounding whitespace/);
  const c=readConfig({provider:name,model:"fixture-model",stream:false},{[keyName]:"fictional-key",VELL_BASE_URL:"https://wrong.invalid/v1"});
  assert.equal(c.endpoint.href,base);
  assert.deepEqual(effortOptions(c),["auto"]);
  assert.equal((await makeProvider(c).listModels())[0].id,"fixture-model");
  const r=await testConnection(c);
  assert.equal(r.ok,true);assert.equal(r.authentication,authentication);assert.equal(r.modelFound,true);
  assert.ok(requests.every(x=>x.init.method==="GET"));
  for(const stream of [false,true]){
   const emitted=[];
   const reply=await makeProvider({...c,stream}).complete([{role:"user",content:"fixture prompt"}],[],e=>emitted.push(e));
   assert.equal(reply.text,"fixture reply");assert.equal(reply.finish,"stop");
   assert.equal(reply.usage.input,3);assert.equal(reply.usage.output,2);
   assert.equal(emitted.filter(e=>e.type==="text").map(e=>e.text).join(""),"fixture reply");
  }
  assert.equal(requests[0].url,base+"/models");
  assert.equal(requests[1].url,base+"/models");
  for(const {url,init} of requests){
   assert.equal(init.headers.Authorization,"Bearer fictional-key");
   assert.equal(init.redirect,"error");
   if(init.method==="POST"){
    assert.equal(url,base+"/chat/completions");
    assert.equal(JSON.parse(init.body).model,"fixture-model");
    assert.equal(Object.hasOwn(JSON.parse(init.body),"reasoning_effort"),false);
   }
  }
 });
}
for(const [name,keyName,base,header] of [
 ["openai","OPENAI_API_KEY","https://api.openai.com/v1","Authorization"],
 ["anthropic","ANTHROPIC_API_KEY","https://api.anthropic.com/v1","x-api-key"],
]){
 test(name+" protected catalogue accepts credential but does not certify inference",async t=>{
  const seen=[];
  t.mock.method(globalThis,"fetch",async(url,init)=>{seen.push({url,init});return json(catalog)});
  const c=readConfig({provider:name,model:"fixture-model"},{[keyName]:"fictional-key"});
  const r=await testConnection(c);
  assert.equal(r.ok,true);assert.equal(r.authentication,"verified");assert.match(r.detail,/Inference access and quota not tested/);
  assert.equal(seen.length,1);assert.equal(seen[0].url,base+"/models");assert.equal(seen[0].init.method,"GET");
  assert.equal(seen[0].init.headers[header],name==="openai"?"Bearer fictional-key":"fictional-key");
  assert.doesNotMatch(JSON.stringify(r),/fictional-key/);
 });
}
test("connection diagnostic distinguishes credential failure, access denial, payment-required with no retry or key disclosure",async t=>{
 const c=readConfig({provider:"novita",model:"fixture"},{NOVITA_API_KEY:"private-fixture-token"});
 let status=401;const seen=[];
 t.mock.method(globalThis,"fetch",async(url,init)=>{seen.push({url,init});return new Response("private-fixture-token",{status})});
 for(const [code,reason] of [[401,/NOVITA_API_KEY/],[403,/account permissions and model access/],[402,/Review account billing/]]){
  status=code;
  const r=await testConnection(c);
  assert.equal(r.ok,false);assert.equal(r.status,code);assert.equal(r.authentication,"unverified");
  assert.match(r.detail,reason);assert.doesNotMatch(JSON.stringify(r),/private-fixture-token/);
 }
 assert.equal(seen.length,3);assert.ok(seen.every(x=>x.url==="https://api.novita.ai/openai/v1/models"&&x.init.method==="GET"));
});
