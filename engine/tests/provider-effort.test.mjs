import test from "node:test";
import assert from "node:assert/strict";
import {readConfig,effortOptions,withEffort,providerKeyName} from "../dist/core/config.js";
import {makeProvider,testConnection} from "../dist/providers/index.js";
const json=v=>new Response(JSON.stringify(v),{headers:{"content-type":"application/json"}});
const reply={choices:[{message:{content:"fixture"},finish_reason:"stop"}]};
const msg=[{role:"user",content:"fixture"}];
const complete=p=>p.complete(msg,[],()=>{});

for(const [name,base,key,modelPath,data,model] of [
 ["together","https://api.together.ai/v1","TOGETHER_API_KEY","https://api.together.ai/v1/models",[{id:"fixture"}],"fixture"],
 ["fireworks","https://api.fireworks.ai/inference/v1","FIREWORKS_API_KEY","https://api.fireworks.ai/v1/accounts/fireworks/models",{models:[{name:"accounts/fireworks/models/fixture",displayName:"Fixture"}]},"accounts/fireworks/models/fixture"],
 ["cerebras","https://api.cerebras.ai/v1","CEREBRAS_API_KEY","https://api.cerebras.ai/v1/models",{data:[{id:"fixture"}]},"fixture"],
 ["huggingface","https://router.huggingface.co/v1","HF_TOKEN","https://router.huggingface.co/v1/models",{data:[{id:"fixture"}]},"fixture"]
]){
 test(name+" exact pinned catalogue, chat and credential wire shape",async t=>{
  const seen=[];
  t.mock.method(globalThis,"fetch",async (url,init)=>{seen.push({url,init});return json(init.method==="GET"?data:reply)});
  const c=readConfig({provider:name,model,stream:false},{[key]:"fictional-key",VELL_BASE_URL:"https://evil.invalid"});
  assert.equal(providerKeyName(name),key);
  assert.equal(c.endpoint.href,base);
  assert.throws(()=>readConfig({provider:name},{}),new RegExp(key));
  assert.equal((await makeProvider(c).listModels())[0].id,model);
  assert.equal((await complete(makeProvider(c))).text,"fixture");
  assert.equal(seen[0].url,modelPath);
  assert.equal(seen[1].url,base+"/chat/completions");
  assert.ok(seen.every(x=>x.init.headers.Authorization==="Bearer fictional-key"&&x.init.redirect==="error"));
  assert.deepEqual(effortOptions(c),["auto"]);
 });
}
test("native OpenAI effort is exact-model, validated, and serialized; unsupported requests do not reach network",async t=>{
 const seen=[];t.mock.method(globalThis,"fetch",async (_,init)=>{seen.push(JSON.parse(init.body));return json(reply)});
 const c=readConfig({provider:"openai",model:"gpt-5.2",stream:false},{OPENAI_API_KEY:"fictional-key"});
 assert.deepEqual(effortOptions(c),["auto","none","low","medium","high","xhigh"]);
 await complete(makeProvider(withEffort(c,"high")));
 await complete(makeProvider(withEffort(c,"auto")));
 assert.equal(seen[0].reasoning_effort,"high");
 assert.equal(Object.hasOwn(seen[1],"reasoning_effort"),false);
 assert.throws(()=>withEffort(c,"max"),/Invalid reasoning effort/);
 const unsupported={...c,model:"unverified-model",effort:"high"};
 await assert.rejects(()=>complete(makeProvider(unsupported)),/unavailable/);
 assert.equal(seen.length,2);
});
test("Anthropic rejects unimplemented effort instead of silently ignoring it",async t=>{
 t.mock.method(globalThis,"fetch",async()=>{assert.fail("unexpected network")});
 const c=readConfig({provider:"anthropic",model:"fixture",effort:"high"},{ANTHROPIC_API_KEY:"fictional-key"});
 await assert.rejects(()=>complete(makeProvider(c)),/unavailable/);
});
test("OpenRouter selector uses current credential-scoped advertised per-model effort",async t=>{
 const seen=[];
 t.mock.method(globalThis,"fetch",async (url,init)=>{
   seen.push({url,init});
   return json(init.method==="GET"?{data:[
     {id:"fixture",reasoning:{supported_efforts:["high","low","none"],mandatory:false}},
     {id:"mandatory",reasoning:{supported_efforts:null,mandatory:true}},
     {id:"unknown"},
   ]}:reply);
 });
 const c=readConfig({provider:"openrouter",model:"fixture",stream:false},{OPENROUTER_API_KEY:"effort-key-a"});
 assert.deepEqual(effortOptions(c),["auto"]);
 await makeProvider(c).listModels();
 assert.deepEqual(effortOptions(c),["auto","none","low","high"]);
 assert.deepEqual(effortOptions({...c,model:"mandatory"}),["auto","minimal","low","medium","high","xhigh"]);
 assert.deepEqual(effortOptions({...c,key:"effort-key-b"}),["auto"]);
 assert.deepEqual(effortOptions({...c,model:"unknown"}),["auto"]);
 await complete(makeProvider(withEffort(c,"low")));
 assert.deepEqual(JSON.parse(seen[1].init.body).reasoning,{effort:"low",exclude:true});
 await assert.rejects(()=>complete(makeProvider({...c,effort:"xhigh"})),/unavailable/);
 assert.equal(seen.length,2);
});
test("OpenRouter explicitly requested effort discovers capabilities before POST, refuses unsupported effort",async t=>{
 const seen=[];t.mock.method(globalThis,"fetch",async (_,init)=>{seen.push(init.method);return json({data:[{id:"fixture"}]})});
 const c=readConfig({provider:"openrouter",model:"fixture",effort:"high"},{OPENROUTER_API_KEY:"effort-key-c"});
 await assert.rejects(()=>complete(makeProvider(c)),/unavailable/);
 assert.deepEqual(seen,["GET"]);
});
test("connection test is GET-only; catalogue access is not authentication proof for a custom endpoint",async t=>{
 const seen=[];t.mock.method(globalThis,"fetch",async (url,init)=>{seen.push({url,init});return json({data:[{id:"different"}]})});
 const c=readConfig({provider:"custom",model:"fixture"},{VELL_BASE_URL:"http://127.0.0.1:1234/v1"});
 const r=await testConnection(c);
 assert.equal(r.ok,true);assert.equal(r.authentication,"unverified");assert.equal(r.modelFound,false);
 assert.equal(r.modelCount,1);assert.deepEqual(seen.map(x=>x.init.method),["GET"]);assert.match(r.detail,/not tested/);
});
test("OpenRouter credential check verifies auth without inference or exposing account data",async t=>{
 const seen=[];t.mock.method(globalThis,"fetch",async (url,init)=>{seen.push({url,init});return json(String(url).endsWith("/key")?{data:{label:"private account label"}}:{data:[{id:"fixture"}]})});
 const c=readConfig({provider:"openrouter",model:"fixture"},{OPENROUTER_API_KEY:"explicit-test-key"});
 const r=await testConnection(c);
 assert.equal(r.authentication,"verified");assert.equal(r.ok,true);assert.equal(r.modelFound,true);
 assert.deepEqual(seen.map(x=>[x.url,x.init.method]),[["https://openrouter.ai/api/v1/key","GET"],["https://openrouter.ai/api/v1/models","GET"]]);
 assert.doesNotMatch(JSON.stringify(r),/private account label|explicit-test-key/);
});
test("401 auth diagnostic is actionable and redacted; no fallback or inference",async t=>{
 const seen=[];t.mock.method(globalThis,"fetch",async(url,init)=>{seen.push({url,init});return new Response("secret-fixture-key echoed",{status:401})});
 const c=readConfig({provider:"openrouter"},{OPENROUTER_API_KEY:"secret-fixture-key"});
 const r=await testConnection(c);
 assert.equal(r.ok,false);assert.equal(r.authentication,"unverified");assert.equal(r.status,401);
 assert.match(r.detail,/OPENROUTER_API_KEY/);assert.doesNotMatch(r.detail,/secret-fixture-key/);
 assert.equal(seen.length,1);assert.equal(seen[0].init.method,"GET");
});
test("OpenRouter never executes tool calls requiring discarded opaque reasoning metadata",async t=>{
 const call={id:"fixture-call",type:"function",function:{name:"fixture",arguments:"{}"}};
 t.mock.method(globalThis,"fetch",async()=>json({choices:[{message:{reasoning_details:[{type:"reasoning.encrypted",data:"opaque"}],tool_calls:[call]},finish_reason:"tool_calls"}]}));
 const c=readConfig({provider:"openrouter",model:"fixture",stream:false},{OPENROUTER_API_KEY:"opaque-fixture-key"});
 await assert.rejects(()=>complete(makeProvider(c)),/unsupported reasoning metadata/);
});
