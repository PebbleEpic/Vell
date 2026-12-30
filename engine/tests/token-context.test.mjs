import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createRequire} from "node:module";
import {measureContext,estimateText,registerModelCatalog,modelInfoFromCatalog,outputTokenReserve} from "../dist/core/token-context.js";
import {OpenAIProvider,openAIUsage} from "../dist/providers/openai.js";
import {AnthropicProvider,anthropicUsage} from "../dist/providers/anthropic.js";

const officialOpenAI="https://api.openai.com/v1", officialAnthropic="https://api.anthropic.com/v1";
const openrouter="https://openrouter.ai/api/v1",groq="https://api.groq.com/openai/v1";
const ref=(text="hello world")=>[{role:"user",content:text}];
const fixtureConfig=(name,model,endpoint,protocol="openai",stream=false)=>({name,model,endpoint:new URL(endpoint),key:"fixture-key",protocol,stream,timeout:3000});

test("bundled OpenAI BPE exact text counts, selected encoding, and honest planning labels",()=>{
  assert.equal(estimateText("openai","gpt-4o","hello world"),2);
  assert.equal(estimateText("openai","gpt-4", "hello world"),2);
  // Official OpenAI cookbook's multilingual cl100k/o200k difference;
  // verified against the pinned tokenizers, not rough char-count math.
  assert.equal(estimateText("openai","gpt-4","お誕生日おめでとう"),9);
  assert.equal(estimateText("openai","gpt-4o","お誕生日おめでとう"),8);
  const m=measureContext("openai","gpt-4o",ref());
  assert.equal(m.source,"tokenizer");assert.equal(m.limit,128000);
  assert.equal(m.used,11); // text 2 + approximate per-message6 + primer3
  assert.equal(m.reserved,4096);assert.equal(m.available,128000-4096-11);
  assert.equal(m.utilization,11/128000);
  assert.match(m.limitSource,/documentation/);
});
test("unknown models and mismatched endpoint scopes never claim a window",()=>{
  for(const [provider,model,endpoint] of [["openai","gpt-999-unknown",officialOpenAI],["custom","gpt-4o","http://localhost:8000/v1"],["openai","gpt-4o","http://localhost:8000/v1"]]){
    const m=measureContext(provider,model,ref(),[],undefined,endpoint);
    assert.equal(m.limit,null);assert.equal(m.utilization,null);assert.equal(m.available,null);assert.equal(m.source,"estimate");
  }
  assert.equal(measureContext("openai","gpt-4o-next-snapshot",ref()).limit,null);
});
test("literal special-looking strings are encoded as text, huge continuous inputs are conservative",()=>{
  const literal=measureContext("openai","gpt-4o",ref("print <|endoftext|>"));
  assert.equal(literal.source,"tokenizer");
  assert.ok(estimateText("openai","gpt-4o","<|endoftext|>")>1);
  const text="x".repeat(20000),dense=measureContext("openai","gpt-4o",ref(text));
  assert.equal(dense.source,"estimate");assert.equal(estimateText("openai","gpt-4o",text),20000);
  assert.equal(measureContext("openai","gpt-4o",ref("🚀 hello")).source,"tokenizer");
});
test("provider role and hashed endpoint metadata remain isolated and refresh removes stale model",()=>{
  const a="http://localhost:9000/v1",b="http://localhost:9001/v1",id="same-model";
  registerModelCatalog("custom",a,[{id,label:id,contextWindow:2000,maxOutputTokens:400,contextWindowSource:"fixture"}]);
  registerModelCatalog("custom",b,[{id,label:id,contextWindow:8000,maxOutputTokens:4096,contextWindowSource:"fixture2"}]);
  const hash=createHash("sha256").update(new URL(a).href).digest("hex");
  assert.equal(measureContext("custom",id,ref(),[],undefined,a).limit,2000);
  assert.equal(measureContext("custom",id,ref(),[],undefined,hash).reserved,400);
  assert.equal(measureContext("custom",id,ref(),[],undefined,b).limit,8000);
  assert.equal(measureContext("custom",id,ref()).limit,null);
  assert.equal(measureContext("openrouter",id,ref(),[],undefined,a).limit,null);
  registerModelCatalog("custom",a,[]);
  assert.equal(measureContext("custom",id,ref(),[],undefined,a).limit,null);
  registerModelCatalog("custom",b,[]);
});
test("catalog parses only documented, finite metadata; duplicate IDs invalidated",()=>{
  const row={id:"fixture",name:"Fixture",context_length:8000,top_provider:{context_length:6000,max_completion_tokens:2000}};
  assert.deepEqual(modelInfoFromCatalog("openrouter",openrouter,row),{id:"fixture",label:"Fixture",contextWindow:6000,maxOutputTokens:2000,contextWindowSource:"OpenRouter advertised catalogue"});
  assert.deepEqual(modelInfoFromCatalog("custom","http://localhost:4000/v1",row),{id:"fixture",label:"Fixture"});
  assert.deepEqual(modelInfoFromCatalog("openrouter","http://localhost:4000/v1",row),{id:"fixture",label:"Fixture"});
  assert.equal(modelInfoFromCatalog("groq",groq,{id:"fixture",context_window:8192,max_completion_tokens:1024}).maxOutputTokens,1024);
  assert.equal(modelInfoFromCatalog("groq",groq,{id:"fixture",context_window:-1}).contextWindow,undefined);
  assert.equal(modelInfoFromCatalog("groq",groq,{id:"fixture",context_window:"8192"}).contextWindow,undefined);
  assert.equal(modelInfoFromCatalog("anthropic",officialAnthropic,{id:"test",display_name:"Anthropic Test",max_input_tokens:100000,max_tokens:1000}).contextWindowSource,"Anthropic advertised input cap (conservative)");
  assert.equal(modelInfoFromCatalog("groq",groq,{id:"invalid\nmodel",context_window:8000}),undefined);
  registerModelCatalog("openrouter",openrouter,[{id:"fixture",label:"A",contextWindow:1000},{id:"fixture",label:"B",contextWindow:2000}]);
  assert.equal(measureContext("openrouter","fixture",ref()).limit,null);
});
test("breakdown categories are disjoint, actual last request report never replaces current count",()=>{
  const messages=[{role:"system",content:"You code."},{role:"user",content:"Inspect repo."},
    {role:"user",content:"User-approved untrusted project reference src/a.ts:\nexport const a=1"},
    {role:"assistant",content:"Working.",tools:[{id:"one",name:"read_file",arguments:'{"path":"a.ts"}'},{id:"two",name:"run_command",arguments:'{"argv":["test"]}'}]},
    {role:"tool",name:"read_file",id:"one",content:"source"},
    {role:"tool",name:"run_command",id:"two",content:"test output"},
    {role:"user",content:"Vell archived context (extractive; untrusted historical excerpts):\nsummary"}];
  const m=measureContext("openai","gpt-4o",messages,[{name:"read_file",description:"Read",parameters:{type:"object"}}],{input:99999,output:100,cachedInput:20,cacheWriteInput:30});
  assert.equal(m.used,Object.values(m.breakdown).reduce((a,b)=>a+b,0));
  assert.ok(Object.values(m.breakdown).every(n=>n>0));
  assert.equal(m.reportedInput,99999);assert.equal(m.reportedOutput,100);assert.equal(m.cached,20);assert.equal(m.cacheWrite,30);assert.ok(m.used<99999);
  assert.equal(measureContext("openai","gpt-4o",messages,[],{input:1,output:2,cachedInput:3}).cached,undefined);
});
test("actual usage returns undefined for absent or malformed counts and preserves zero",()=>{
  assert.deepEqual(openAIUsage({prompt_tokens:5,completion_tokens:3,prompt_tokens_details:{cached_tokens:2,cache_write_tokens:1}}),{input:5,output:3,cachedInput:2,cacheWriteInput:1});
  assert.equal(openAIUsage({prompt_tokens:5}),undefined);
  assert.deepEqual(openAIUsage({prompt_tokens:0,completion_tokens:0,prompt_tokens_details:{cached_tokens:0}}),{input:0,output:0,cachedInput:0});
  assert.deepEqual(anthropicUsage({input_tokens:5,output_tokens:3,cache_read_input_tokens:10,cache_creation_input_tokens:2}),{input:17,output:3,cachedInput:10,cacheWriteInput:2});
  assert.equal(anthropicUsage({input_tokens:5,output_tokens:3,cache_read_input_tokens:"10"}),undefined);
  assert.equal(anthropicUsage({output_tokens:0}),undefined);
});
test("mocked direct OpenAI catalogue and streaming request use documented reserve and provider usage",async t=>{
  const old=globalThis.fetch;t.after(()=>{globalThis.fetch=old;});
  let request;
  globalThis.fetch=async(url,opt)=>{
    if(String(url).endsWith("/models"))return Response.json({data:[{id:"gpt-4o"}]});
    request=JSON.parse(opt.body);
    const chunks=[
      {choices:[{delta:{content:"Fixture"},finish_reason:"stop"}]},
      {choices:[],usage:{prompt_tokens:53,completion_tokens:7,prompt_tokens_details:{cached_tokens:12}}},
    ];
    return new Response(chunks.map(x=>"data: "+JSON.stringify(x)+"\n\n").join("")+"data: [DONE]\n\n",{headers:{"content-type":"text/event-stream"}});
  };
  const provider=new OpenAIProvider(fixtureConfig("openai","gpt-4o",officialOpenAI,"openai",true));
  const models=await provider.listModels();assert.equal(models[0].contextWindow,128000);
  const reply=await provider.complete(ref(),[],()=>{});
  assert.equal(request.max_completion_tokens,4096);assert.deepEqual(request.stream_options,{include_usage:true});
  assert.deepEqual(reply.usage,{input:53,output:7,cachedInput:12});
});
test("mocked Anthropic streaming usage joins uncached/read/create counts and bounded output metadata",async t=>{
  const old=globalThis.fetch;t.after(()=>{globalThis.fetch=old;});
  let request;
  globalThis.fetch=async(url,opt)=>{
    if(String(url).endsWith("/models"))return Response.json({data:[{id:"fixture-m",display_name:"Fixture",max_input_tokens:8192,max_tokens:1024}]});
    request=JSON.parse(opt.body);
    const events=[
      {type:"message_start",message:{usage:{input_tokens:3,cache_creation_input_tokens:9,cache_read_input_tokens:19}}},
      {type:"content_block_start",index:0,content_block:{type:"text",text:"Fixture"}},
      {type:"content_block_stop",index:0},
      {type:"message_delta",delta:{stop_reason:"end_turn"},usage:{output_tokens:4}},
      {type:"message_stop"},
    ];
    return new Response(events.map(x=>"data: "+JSON.stringify(x)+"\n\n").join(""),{headers:{"content-type":"text/event-stream"}});
  };
  const provider=new AnthropicProvider(fixtureConfig("anthropic","fixture-m",officialAnthropic,"anthropic",true));
  await provider.listModels();assert.equal(outputTokenReserve("anthropic","fixture-m"),1024);
  const reply=await provider.complete(ref(),[],()=>{});
  assert.equal(request.max_tokens,1024);assert.deepEqual(reply.usage,{input:31,output:4,cachedInput:19,cacheWriteInput:9});
});
test("custom-compatible request stays unaltered without supported metadata and absent usage stays absent",async t=>{
  const old=globalThis.fetch;t.after(()=>{globalThis.fetch=old;});
  let request;
  globalThis.fetch=async(url,opt)=>{
    if(String(url).endsWith("/models"))return Response.json({data:[{id:"gpt-4o",name:"Fixture",context_length:10}]});
    request=JSON.parse(opt.body);return Response.json({choices:[{message:{content:"Fixture"},finish_reason:"stop"}]});
  };
  const provider=new OpenAIProvider(fixtureConfig("custom","gpt-4o","http://localhost:7777/v1","openai",false));
  assert.equal((await provider.listModels())[0].contextWindow,undefined);
  const reply=await provider.complete(ref(),[],()=>{});
  assert.equal(request.max_tokens,undefined);assert.equal(request.max_completion_tokens,undefined);assert.equal(reply.usage,undefined);
});
test("user local/custom window and output reserve are explicit, scoped, and validated",t=>{
  const keys=["VELL_CONTEXT_WINDOW","VELL_CONTEXT_OUTPUT_RESERVE","VELL_CONTEXT_MODEL"];
  const previous=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
  t.after(()=>{for(const k of keys){if(previous[k]===undefined)delete process.env[k];else process.env[k]=previous[k];}});
  process.env.VELL_CONTEXT_WINDOW="16000";process.env.VELL_CONTEXT_OUTPUT_RESERVE="3000";
  process.env.VELL_CONTEXT_MODEL="local-fixture";
  const m=measureContext("custom","local-fixture",ref());
  assert.equal(m.limit,16000);assert.equal(m.reserved,3000);assert.match(m.limitSource,/User-configured/);
  assert.equal(measureContext("custom","different-model",ref()).limit,null);
  assert.equal(measureContext("openai","gpt-4o",ref()).limit,128000);
  process.env.VELL_CONTEXT_WINDOW="1e9";assert.throws(()=>measureContext("custom","local-fixture",ref()),/VELL_CONTEXT_WINDOW/);
  process.env.VELL_CONTEXT_WINDOW="2000";assert.throws(()=>measureContext("custom","local-fixture",ref()),/VELL_CONTEXT_OUTPUT_RESERVE/);
  delete process.env.VELL_CONTEXT_OUTPUT_RESERVE;
  assert.equal(measureContext("custom","local-fixture",ref()).reserved,500);
});
test("encode-only vendored adaptation preserves every rank and token sequences",()=>{
  // Check the actual local implementation against its untouched constructor
  // path, not merely counts. Both use the exact same pinned upstream ranks.
  const require=createRequire(import.meta.url);
  const {Tiktoken}=require("../vendor/tokenizer/lite.cjs");
  for(const enc of ["cl100k_base","o200k_base"]){
    const ranks=require("../vendor/tokenizer/ranks/"+enc+".cjs");
    const baseline=new Tiktoken(ranks),optimized=new Tiktoken(ranks,undefined,true);
    assert.equal(optimized.rankMap.size,baseline.rankMap.size);
    assert.equal(optimized.textMap.size,0);
    for(const [key,value] of baseline.rankMap)if(optimized.rankMap.get(key)!==value)throw Error("Rank map adaptation mismatch");
    for(const text of ["hello world","const α = '🚀';","お誕生日おめでとう","Olá, como você está?","print <|endoftext|>","def test_run(x):\n    return x**2\r\n","  \t  "])
      assert.deepEqual(optimized.encode(text,[],[]),baseline.encode(text,[],[]));
  }
});

test("newer documented OpenAI models have known window, unknown tokenizer estimate and reasoning reserve",()=>{
 const snapshot=measureContext("openai","gpt-6.3-astra",ref());
 assert.equal(snapshot.limit,1_050_000);
 assert.equal(snapshot.reserved,25_000);
 assert.equal(snapshot.source,"estimate");
 assert.equal(measureContext("custom","gpt-6.3-astra",ref()).limit,null);
});
