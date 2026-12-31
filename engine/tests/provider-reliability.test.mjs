import test from "node:test";
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {performance} from "node:perf_hooks";
import {once} from "node:events";
import {readConfig} from "../dist/core/config.js";
import {makeProvider,testConnection,lastCompletedTransport} from "../dist/providers/index.js";
import {response,jsonBody,sse,transportReport,parseRetryAfter,HTTP_RETRY_POLICY,ProviderError} from "../dist/providers/http.js";
const key="fixture-provider-secret-123";
const message=[{role:"user",content:"fixture prompt"}];
const model="fixture-model";
const ok=()=>({model,id:"reply",choices:[{message:{role:"assistant",content:"okay"},finish_reason:"stop"}],usage:{prompt_tokens:8,completion_tokens:2}});
function json(res,status,value,headers={}){
 res.writeHead(status,{"content-type":"application/json",...headers});res.end(JSON.stringify(value));
}
async function fixture(t,handler,protocol="openai",stream=false){
 const seen=[];
 const server=createServer((req,res)=>{
  const chunks=[];
  req.on("data",b=>chunks.push(b));
  req.on("end",()=>{
   const record={method:req.method,path:req.url,authorization:req.headers.authorization,xApiKey:req.headers["x-api-key"],at:performance.now(),body:Buffer.concat(chunks).toString()};
   seen.push(record);handler(req,res,seen.length,record);
  });
 });
 server.listen(0,"127.0.0.1");await once(server,"listening");
 t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
 const cfg=readConfig({provider:protocol==="anthropic"?"anthropic-custom":"custom",model,stream},
  {VELL_BASE_URL:"http://127.0.0.1:"+server.address().port+"/v1",VELL_API_KEY:key});
 return {cfg,seen,server};
}
const completion=(cfg,emit=()=>{},signal)=>makeProvider(cfg).complete(message,[],emit,signal);
async function failure(task,kind,extra={}){
 await assert.rejects(task,error=>{
  assert.ok(error instanceof ProviderError);assert.equal(error.failure.kind,kind);
  for(const [k,v] of Object.entries(extra))assert.equal(error.failure[k],v,k);
  assert.ok(error.failure.elapsedMs>=0);
  assert.doesNotMatch(JSON.stringify(error)+error.message,/fixture-provider-secret|fixture prompt|reflected-secret/);
  return true;
 });
}
test("Retry-After supports integer seconds and strict HTTP date; refuses lowering huge delay",()=>{
 const now=Date.UTC(2026,0,1,0,0,0);
 assert.equal(parseRetryAfter("0",now),0);
 assert.equal(parseRetryAfter("2",now),2000);
 assert.equal(parseRetryAfter("Thu, 01 Jan 2026 00:00:01 GMT",now),1000);
 assert.equal(parseRetryAfter("Wed, 31 Dec 2025 23:59:59 GMT",now),0);
 assert.equal(parseRetryAfter("9999999999999999999999999",now),Number.MAX_SAFE_INTEGER);
 for(const invalid of [null,"1.5","-1","0x10","soon","Wed, 31 Feb 2026 00:00:00 GMT","Fri, 01 Jan 2026 00:00:01 GMT","x".repeat(200)])
  assert.equal(parseRetryAfter(invalid,now),undefined);
});
test("real catalogue GET recovers once after 503, measured retry delay and safe diagnostics",async t=>{
 const f=await fixture(t,(_req,res,i)=>i===1?json(res,503,{secret:"reflected-secret"}):json(res,200,{data:[{id:model}]}));
 const result=await testConnection(f.cfg);
 assert.equal(result.ok,true);assert.equal(result.modelFound,true);assert.equal(result.authentication,"unverified");
 assert.match(result.detail,/bounded GET retry/);
 assert.equal(result.transport.attempts,2);assert.equal(result.transport.status,200);
 assert.equal(result.transport.completion,"body_complete");assert.ok(result.transport.bodyBytes>0);
 assert.ok(result.transport.retryWaitMs>=100);
 assert.equal(f.seen.length,2);assert.equal(f.seen[0].method,"GET");
 assert.ok(f.seen[1].at-f.seen[0].at>=100);
 assert.ok(f.seen.every(r=>r.authorization==="Bearer "+key&&r.path==="/v1/models"&&r.body===""));
});
test("429 catalogue honors Retry-After 0 then succeeds, but missing delay is not retried",async t=>{
 const f=await fixture(t,(_req,res,i)=>i===1?json(res,429,{},{"retry-after":"0"}):json(res,200,{data:[{id:model}]}));
 assert.equal((await makeProvider(f.cfg).listModels()).length,1);assert.equal(f.seen.length,2);
 const g=await fixture(t,(_req,res)=>json(res,429,{}));
 await failure(makeProvider(g.cfg).listModels(),"rate_limit",{attempts:1,automaticRetry:"not_applicable"});
 assert.equal(g.seen.length,1);
});
test("long declared retry delay and too-small global deadline do not get compressed",async t=>{
 const f=await fixture(t,(_req,res)=>json(res,503,{},{"retry-after":"30"}));
 await failure(makeProvider(f.cfg).listModels(),"unavailable",{attempts:1,retryAfterMs:30000,automaticRetry:"delay_exceeds_limit"});
 assert.equal(f.seen.length,1);
 const g=await fixture(t,(_req,res)=>json(res,503,{}));
 await failure(makeProvider({...g.cfg,timeout:100}).listModels(),"unavailable",{attempts:1,automaticRetry:"delay_exceeds_limit"});
 assert.equal(g.seen.length,1);
});
test("bounded catalogue attempts exhaust exactly once; no auth or key-check retry",async t=>{
 const f=await fixture(t,(_req,res)=>json(res,502,{},{"retry-after":"0"}));
 await failure(makeProvider(f.cfg).listModels(),"unavailable",{attempts:2,automaticRetry:"exhausted"});
 assert.equal(f.seen.length,2);
 const g=await fixture(t,(_req,res)=>json(res,401,{}));
 await failure(makeProvider(g.cfg).listModels(),"authentication",{attempts:1});
 assert.equal(g.seen.length,1);
 const h=await fixture(t,(_req,res)=>json(res,503,{},{"retry-after":"0"}));
 await failure(response(h.cfg,"/key","GET",undefined),"unavailable",{attempts:1,automaticRetry:"not_permitted"});
 assert.equal(h.seen.length,1);
});
for(const [status,kind] of [[400,"http_rejected"],[401,"authentication"],[402,"billing"],[403,"access"],[404,"http_rejected"],[408,"unavailable"],[429,"rate_limit"],[500,"unavailable"],[502,"unavailable"],[503,"unavailable"],[504,"unavailable"]]){
 test("POST HTTP "+status+" is classified and never automatically replayed",async t=>{
  const f=await fixture(t,(_req,res)=>json(res,status,{message:"reflected-secret "+key},{"retry-after":"0"}));
  await failure(completion(f.cfg),kind,{phase:"headers",attempts:1,method:"POST",requestMayHaveBeenSent:true,automaticRetry:"not_permitted",retryAfterMs:0});
  assert.equal(f.seen.length,1);assert.equal(f.seen[0].method,"POST");
 });
}
test("pre-aborted request sends nothing and does not leak caller reason",async t=>{
 const f=await fixture(t,(_req,res)=>json(res,200,ok()));
 const controller=new AbortController();controller.abort("reflected-secret");
 await failure(completion(f.cfg,()=>{},controller.signal),"cancelled",{attempts:0,requestMayHaveBeenSent:false,phase:"before_request"});
 assert.equal(f.seen.length,0);
});
test("real cancellation in catalogue retry wait prevents second request",async t=>{
 const controller=new AbortController();
 const f=await fixture(t,(_req,res)=>{
  json(res,503,{},{"retry-after":"1"});
  setTimeout(()=>controller.abort("reflected-secret"),70);
 });
 await failure(makeProvider(f.cfg).listModels(controller.signal),"cancelled",{attempts:1,phase:"retry_wait",requestMayHaveBeenSent:true});
 assert.equal(f.seen.length,1);
});
test("deadline before headers marks possible POST effect, single request",async t=>{
 const f=await fixture(t,(_req,res)=>{res.on("close",()=>{});});
 await failure(completion({...f.cfg,timeout:200}),"deadline",{phase:"headers",attempts:1,method:"POST",requestMayHaveBeenSent:true});
 assert.equal(f.seen.length,1);
});
test("body deadline after headers does not retry catalogue or inference",async t=>{
 const f=await fixture(t,(_req,res)=>{res.writeHead(200,{"content-type":"application/json"});res.flushHeaders();res.write('{"data":');});
 await failure(makeProvider({...f.cfg,timeout:200}).listModels(),"deadline",{phase:"body",attempts:1,method:"GET"});
 assert.equal(f.seen.length,1);
});
test("redirect never follows credential-bearing POST to another origin",async t=>{
 const target=await fixture(t,(_req,res)=>json(res,200,ok()));
 const source=await fixture(t,(_req,res)=>{
  res.writeHead(302,{location:target.cfg.endpoint.href+"/chat/completions"});res.end();
 });
 await failure(completion(source.cfg),"connection",{attempts:1,method:"POST",automaticRetry:"not_permitted"});
 assert.equal(source.seen.length,1);assert.equal(target.seen.length,0);
});
test("preset destination drift rejected and configured adapter captures immutable identity",async t=>{
 const original=readConfig({provider:"openai",model:"fixture-model",stream:false},{OPENAI_API_KEY:key});
 const adapter=makeProvider(original),requests=[];
 original.endpoint.hostname="evil.invalid";original.key="changed-key";original.model="other";
 assert.equal(adapter.endpoint,"https://api.openai.com/v1");assert.equal(adapter.model,model);
 assert.throws(()=>makeProvider(original),/credential scope/);
 t.mock.method(globalThis,"fetch",async(url,init)=>{
  requests.push({url,headers:init.headers,body:JSON.parse(init.body)});return Response.json(ok());
 });
 await adapter.complete(message,[],()=>{});
 assert.equal(requests[0].url,"https://api.openai.com/v1/chat/completions");
 assert.equal(requests[0].headers.Authorization,"Bearer "+key);assert.equal(requests[0].body.model,model);
});
test("invalid resource and GET-body validation fail before fetch",async t=>{
 const f=await fixture(t,(_req,res)=>json(res,200,ok()));
 for(const p of ["//evil.invalid","/../models","/models#frag","/m%2fodels","/models\nx","models"])
  await failure(response(f.cfg,p,"GET",undefined),"invalid_request",{attempts:0,requestMayHaveBeenSent:false});
 await failure(response(f.cfg,"/models","GET",{}),"invalid_request",{attempts:0});
 assert.equal(f.seen.length,0);
});
test("invalid UTF-8 and malformed JSON are distinct and never replayed",async t=>{
 const f=await fixture(t,(_req,res,i)=>{
  res.writeHead(200,{"content-type":"application/json"});
  res.end(i===1?Buffer.from([0xc3,0x28]):"{invalid");
 });
 await failure(makeProvider(f.cfg).listModels(),"invalid_encoding",{attempts:1,phase:"body"});
 await failure(makeProvider(f.cfg).listModels(),"invalid_json",{attempts:1,phase:"body"});
 assert.equal(f.seen.length,2);
});
test("oversized declared body rejected before decode; response diagnostics carry no content",async t=>{
 const f=await fixture(t,(_req,res)=>{
  res.writeHead(200,{"content-type":"application/json","content-length":3*1024*1024});res.flushHeaders();
 });
 await failure(completion(f.cfg),"response_size",{phase:"headers",attempts:1});
 assert.equal(f.seen.length,1);
});
test("body byte cap applies to actual streamed bytes without Content-Length",async t=>{
 const f=await fixture(t,(_req,res)=>{
  res.writeHead(200,{"content-type":"application/json"});res.write("x".repeat(1024*1024));res.write("y".repeat(1024*1024));res.end("z");
 });
 await failure(makeProvider(f.cfg).listModels(),"response_size",{phase:"body",attempts:1});
 assert.equal(f.seen.length,1);
});
test("successful raw body timing is measured and does not include request or response content",async t=>{
 const f=await fixture(t,(_req,res)=>json(res,200,{data:[{id:model}]}));
 const r=await response(f.cfg,"/models","GET",undefined);
 assert.equal(transportReport(r).completion,"headers");
 const result=await jsonBody(r),report=transportReport(r);
 assert.equal(result.data[0].id,model);assert.equal(report.completion,"body_complete");assert.equal(report.attempts,1);
 assert.ok(report.headerElapsedMs>0);assert.ok(report.bodyElapsedMs>=0);assert.ok(report.bodyBytes>0);
 assert.doesNotMatch(JSON.stringify(report),/fixture-model|fixture-provider-secret/);
});
test("raw fetch exception is not rendered or serialized, including possible credential contents",async t=>{
 const f=await fixture(t,(_req,res)=>json(res,200,ok()));
 t.mock.method(globalThis,"fetch",async()=>{throw Error("reflected-secret "+key);});
 await failure(completion(f.cfg),"connection",{attempts:1});
});
test("live transport observer reports actual retries without payloads; callback failure cannot replay POST",async t=>{
 const f=await fixture(t,(_req,res,i)=>i===1?json(res,503,{},{"retry-after":"0"}):json(res,200,{data:[{id:model}]}));
 const observed=[],result=await testConnection(f.cfg,undefined,event=>observed.push(event));
 assert.equal(result.ok,true);
 assert.deepEqual(observed.map(e=>e.phase),["attempt","headers","retry_wait","attempt","headers","body_end"]);
 assert.equal(observed[2].delayMs,0);assert.equal(observed[3].attempt,2);
 assert.doesNotMatch(JSON.stringify(observed),/fixture-model|fixture-provider-secret/);
 const g=await fixture(t,(_req,res)=>json(res,200,ok()));
 const adapter=makeProvider(g.cfg,()=>{throw Error("observer failure");});
 assert.equal((await adapter.complete(message,[],()=>{})).text,"okay");
 assert.equal(g.seen.length,1);
});
test("observer-triggered cancellation before first fetch means possible-send is false",async t=>{
 const f=await fixture(t,(_req,res)=>json(res,200,ok())),controller=new AbortController();
 const adapter=makeProvider(f.cfg,e=>{if(e.phase==="attempt")controller.abort();});
 await failure(adapter.complete(message,[],()=>{},controller.signal),"cancelled",{attempts:0,requestMayHaveBeenSent:false});
 assert.equal(f.seen.length,0);
});
test("observer can cancel retry before waiting or sending again",async t=>{
 const f=await fixture(t,(_req,res)=>json(res,503,{},{"retry-after":"1"})),controller=new AbortController();
 const adapter=makeProvider(f.cfg,e=>{if(e.phase==="retry_wait")controller.abort();});
 await failure(adapter.listModels(controller.signal),"cancelled",{attempts:1,phase:"retry_wait"});
 assert.equal(f.seen.length,1);
});
