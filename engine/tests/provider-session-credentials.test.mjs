import test from "node:test";
import assert from "node:assert/strict";
import {readConfig,providerKeyName,SessionCredentials} from "../dist/core/config.js";
import {makeProvider,testConnection} from "../dist/providers/index.js";

test("session edits override inherited environment without mutation or serialization; Forget blocks inherited key",()=>{
 const credentials=new SessionCredentials();
 const env={OPENAI_API_KEY:"inherited-fixture",GROQ_API_KEY:"other-fixture"};
 const openai=()=>readConfig({provider:"openai",model:"fixture",credentials},env);
 assert.deepEqual(credentials.status("openai",env),{source:"environment",state:"present",keyName:"OPENAI_API_KEY",required:true});
 assert.equal(credentials.status("novita",env).state,"missing");
 assert.equal(credentials.status("ollama",env).required,false);
 credentials.set("openai","session-fixture",env);
 assert.equal(openai().key,"session-fixture");
 assert.equal(env.OPENAI_API_KEY,"inherited-fixture");
 assert.equal(readConfig({provider:"groq",credentials},env).key,"other-fixture");
 assert.deepEqual(JSON.parse(JSON.stringify(credentials)),{});
 assert.doesNotMatch(JSON.stringify(credentials.status("openai",env)),/fixture/);
 credentials.forget("openai",env);
 assert.deepEqual(credentials.status("openai",env),{source:"removed",state:"missing",keyName:"OPENAI_API_KEY",required:true});
 assert.throws(openai,/Set OPENAI_API_KEY/);
 assert.equal(env.OPENAI_API_KEY,"inherited-fixture");
 credentials.useEnvironment("openai",env);
 assert.equal(openai().key,"inherited-fixture");
 credentials.clear();assert.equal(openai().key,"inherited-fixture");
});
test("state is credential and endpoint scoped, never transfers on a key replacement or provider switch",()=>{
 const credentials=new SessionCredentials(),env={VELL_BASE_URL:"https://one.invalid/v1",VELL_API_KEY:"env-fixture",ZAI_API_KEY:"shared-fixture"};
 credentials.set("custom","first-endpoint",env);
 credentials.set("custom","second-endpoint",env,"https://two.invalid/v1");
 const first=readConfig({provider:"custom",credentials},env);
 const second=readConfig({provider:"custom",credentials,customBase:"https://two.invalid/v1"},env);
 assert.equal(first.key,"first-endpoint");assert.equal(second.key,"second-endpoint");
 credentials.recordTest(first,{ok:true,authentication:"verified"});
 assert.equal(credentials.status("custom",env).state,"accepted");
 assert.equal(credentials.status("custom",env,"https://two.invalid/v1").state,"present");
 credentials.recordTest(second,{ok:false,authentication:"unverified",status:401});
 assert.equal(credentials.status("custom",env,"https://two.invalid/v1").state,"rejected");
 credentials.set("custom","replacement",env,"https://two.invalid/v1");
 // Late old-key result cannot change state of the replacement.
 credentials.recordTest(second,{ok:true,authentication:"verified"});
 assert.equal(credentials.status("custom",env,"https://two.invalid/v1").state,"present");
 credentials.forget("custom",env);
 assert.throws(()=>readConfig({provider:"custom",credentials},env),/Set VELL_API_KEY/);
 assert.equal(readConfig({provider:"custom",credentials,customBase:"https://two.invalid/v1"},env).key,"replacement");
 assert.equal(readConfig({provider:"anthropic-custom",credentials},env).key,"env-fixture");
 credentials.set("zai","different-fixture",env);
 assert.equal(readConfig({provider:"zai-coding",credentials},env).key,"shared-fixture");
});
test("malformed and empty inputs are rejected before sending; optional local token may be removed",()=>{
 const credentials=new SessionCredentials();
 assert.throws(()=>credentials.set("openai"," bad ",{}),/Invalid API key/);
 assert.throws(()=>credentials.set("openai","",{}),/Use Forget/);
 assert.throws(()=>credentials.set("openai","\r\n",{}),/Invalid API key/);
 assert.throws(()=>credentials.set("ollama","key",{}),/no configurable API key/);
 assert.throws(()=>credentials.set("custom","key",{VELL_BASE_URL:"http://example.com"}),/HTTPS/);
 assert.equal(credentials.status("custom",{}).state,"missing");
 assert.equal(credentials.status("openai",{OPENAI_API_KEY:"bad\nkey"}).state,"rejected");
 const env={LM_API_TOKEN:"optional-inherited"};
 assert.equal(credentials.status("lmstudio",env).required,false);
 credentials.forget("lmstudio",env);
 assert.equal(readConfig({provider:"lmstudio",credentials},env).key,"");
 credentials.useEnvironment("lmstudio",env);
 assert.equal(readConfig({provider:"lmstudio",credentials},env).key,"optional-inherited");
});
test("401 rejection is not accepted, and 403 is not evidence that a key is invalid",async t=>{
 const credentials=new SessionCredentials(),env={OPENAI_API_KEY:"inherited-fixture"};
 const config=readConfig({provider:"openai",model:"fixture",credentials},env);
 let status=401;
 t.mock.method(globalThis,"fetch",async()=>new Response("not disclosed",{status}));
 let r=await testConnection(config);credentials.recordTest(config,r);
 assert.equal(credentials.status("openai",env).state,"rejected");
 status=403;r=await testConnection(config);credentials.recordTest(config,r);
 assert.equal(credentials.status("openai",env).state,"present");
});
for(const [name,base,keyName,authentication] of [
 ["siliconflow","https://api.siliconflow.com/v1","SILICONFLOW_API_KEY","verified"],
 ["perplexity","https://api.perplexity.ai/orchestrator/v1","PERPLEXITY_API_KEY","verified"],
 ["vercel-gateway","https://ai-gateway.vercel.sh/v1","AI_GATEWAY_API_KEY","unverified"],
]){
 test(name+" exact API, bearer credential, model listing, basic chat + SSE, no hidden effort or project data in test",async t=>{
  const seen=[];
  t.mock.method(globalThis,"fetch",async(url,init)=>{
    seen.push({url,init});
    if(init.method==="GET")return Response.json({data:[{id:"fixture/model",owned_by:"fixture"}]});
    if(JSON.parse(init.body).stream)return new Response('data: {"choices":[{"index":0,"delta":{"content":"fixture"},"finish_reason":"stop"}],"usage":{"prompt_tokens":2,"completion_tokens":1}}\n\ndata: [DONE]\n\n',{headers:{"content-type":"text/event-stream"}});
    return Response.json({choices:[{index:0,message:{content:"fixture"},finish_reason:"stop"}],usage:{prompt_tokens:2,completion_tokens:1}});
  });
  assert.equal(providerKeyName(name),keyName);
  assert.throws(()=>readConfig({provider:name},{}),new RegExp(keyName));
  const credentials=new SessionCredentials();credentials.set(name,"fixture-key",{});
  const c=readConfig({provider:name,model:"fixture/model",stream:false,credentials},{VELL_BASE_URL:"https://wrong.invalid"});
  assert.equal(c.endpoint.href,base);
  const r=await testConnection(c);credentials.recordTest(c,r);
  assert.equal(r.authentication,authentication);assert.equal(r.modelFound,true);
  assert.equal(credentials.status(name,{}).state,authentication==="verified"?"accepted":"present");
  assert.equal(seen.length,1);assert.equal(seen[0].url,base+(name==="siliconflow"?"/models?sub_type=chat":"/models"));assert.equal(seen[0].init.method,"GET");assert.equal(seen[0].init.body,undefined);
  for(const stream of [false,true]){
    const ret=await makeProvider({...c,stream}).complete([{role:"user",content:"fixture"}],[],()=>{});
    assert.equal(ret.finish,"stop");assert.equal(ret.text,"fixture");
    assert.equal(ret.usage.output,1);
  }
  for(const req of seen){
    assert.equal(req.init.headers.Authorization,"Bearer fixture-key");assert.equal(req.init.redirect,"error");
    if(req.init.method==="POST"){
      assert.equal(req.url,base+"/chat/completions");
      const body=JSON.parse(req.init.body);assert.equal(body.model,"fixture/model");
      assert.equal(Object.hasOwn(body,"reasoning_effort"),false);assert.equal(Object.hasOwn(body,"fallback"),false);
    }
  }
 });
}
