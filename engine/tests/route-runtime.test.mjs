import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {Workspace} from '../dist/tools/workspace.js';
import {importRouteSet,resolveRoute} from '../dist/routes/profiles.js';
import {runRoute,RouteGuard,routeCapabilities} from '../dist/routes/runtime.js';
import {makeProvider} from '../dist/providers/index.js';

function response(model='fixture-model',usage={prompt_tokens:180,completion_tokens:20},tools=[]){
 return {model,usage,choices:[{index:0,finish_reason:tools.length?'tool_calls':'stop',message:{role:'assistant',content:tools.length?null:'Test evidence.',...(tools.length?{tool_calls:tools}:{})}}]};
}
const call=(name,args,id='fixture-tool')=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}});
async function fixture(t,options={}){
 const requests=[],replies=options.replies??[response()];
 const server=createServer(async(req,res)=>{
  const data=[];for await(const c of req)data.push(c);
  const body=data.length?JSON.parse(Buffer.concat(data).toString('utf8')):null;
  requests.push({method:req.method,url:req.url,auth:req.headers.authorization,body});
  res.setHeader('content-type','application/json');
  if(req.url==='/v1/models'){res.end(JSON.stringify({data:options.models??[{id:'fixture-model'}]}));return;}
  if(req.url!=='/v1/chat/completions'){res.writeHead(404);res.end('{}');return;}
  const reply=replies.shift();
  if(reply?.status){res.writeHead(reply.status);res.end('{}');return;}
  if(reply?.sse){res.setHeader('content-type','text/event-stream');for(const e of reply.sse)res.write('data: '+(typeof e==='string'?e:JSON.stringify(e))+'\n\n');res.end();return;}
  res.end(JSON.stringify(reply??response()));
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
 const dir=await mkdtemp(path.join(os.tmpdir(),'route-runtime-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 await writeFile(path.join(dir,'example.txt'),'original fixture evidence');
 const env={VELL_BASE_URL:'http://127.0.0.1:'+server.address().port+'/v1',VELL_API_KEY:'fixture-runtime-key',VELL_STREAM:options.stream?'1':'0'};
 const p={name:'inspect',role:'reviewer',provider:'custom',model:'fixture-model',...options.profile};
 const profile=importRouteSet({version:1,profiles:[p]},env).profiles[0],workspace=await Workspace.create(dir);
 const approvals=[],events=[];
 const run=(approve=()=>true,objective='Inspect the example')=>runRoute({profile,workspace,objective,env,
  approve:async r=>{approvals.push(r);return await approve(r);},emit:e=>events.push(e)});
 return {dir,requests,env,profile,approvals,events,run,workspace};
}
test('denial at route disclosure starts no catalogue or inference',async t=>{
 const f=await fixture(t);
 const result=await f.run(()=>false);
 assert.equal(result,null);assert.deepEqual(f.requests,[]);
 assert.match(f.approvals[0].detail,/Destination: http:\/\/127\.0\.0\.1/);
 assert.match(f.approvals[0].detail,/No previous session is sent/);
});
test('route executes exact endpoint, model, output limit, and isolated context',async t=>{
 const f=await fixture(t);
 const result=await f.run();
 assert.equal(result.result.ok,true);assert.equal(result.requests,1);assert.equal(result.catalogueRequests,1);
 assert.equal(result.reportedInputTokens,180);assert.equal(result.reportedOutputTokens,20);assert.equal(result.estimatedCostMicrousd,null);
 assert.equal(f.requests.length,2);assert.equal(f.requests[0].method,'GET');assert.equal(f.requests[1].method,'POST');
 const r=f.requests[1];
 assert.equal(r.auth,'Bearer '+f.env.VELL_API_KEY);assert.equal(r.body.model,'fixture-model');
 assert.equal(r.body.max_tokens,f.profile.budget.maxOutputTokens);
 assert.equal(r.body.messages.length,2);
 assert.match(r.body.messages[1].content,/Inspect the example/);
 assert.equal(r.body.messages.some(m=>m.content?.includes('original fixture evidence')),false);
 assert.equal(r.body.tools.some(t=>['write_file','run_command','web_fetch','mcp_call','delegate'].includes(t.function.name)),false);
 assert.ok(f.events.some(e=>e.type==='text'&&e.text==='Test evidence.'));
});
test('read approval then actual file result enters only exact next provider request',async t=>{
 const f=await fixture(t,{replies:[response('fixture-model',{prompt_tokens:201,completion_tokens:12},[call('read_file',{path:'example.txt'})]),response()]});
 const result=await f.run();
 assert.equal(result.result.ok,true);
 assert.equal(result.requests,2);assert.equal(result.result.toolOutcomes.ok,1);
 assert.equal(f.approvals.length,2);assert.equal(f.requests[2].body.model,'fixture-model');
 assert.ok(f.requests[2].body.messages.some(m=>m.role==='tool'&&m.content.includes('original fixture evidence')));
});
test('denied read never enters subsequent request and no automatic retry',async t=>{
 const f=await fixture(t,{replies:[response('fixture-model',{prompt_tokens:100,completion_tokens:10},[call('read_file',{path:'example.txt'})]),response()]});
 const result=await f.run(r=>r.title==='Run isolated route');
 assert.equal(result.result.ok,false);assert.equal(result.denial,true);
 assert.equal(f.requests.length,2);assert.equal(result.result.toolOutcomes.denied,1);
});
test('unexpected write in read-only route rejected before effect or secondary approval',async t=>{
 const f=await fixture(t,{replies:[response('fixture-model',{prompt_tokens:100,completion_tokens:10},[call('write_file',{path:'example.txt',content:'unexpected'})])]});
 const result=await f.run();
 assert.equal(result.result.ok,false);assert.match(result.result.reason,/disallowed tools/);
 assert.equal(await readFile(path.join(f.dir,'example.txt'),'utf8'),'original fixture evidence');
 assert.equal(f.requests.length,2);assert.equal(f.approvals.length,1);
});
test('reviewed code route applies an approved actual edit then stops on provider failure, never retries',async t=>{
 const f=await fixture(t,{profile:{role:'coder',mode:'code'},replies:[
  response('fixture-model',{prompt_tokens:100,completion_tokens:10},[call('edit_file',{path:'example.txt',old:'original fixture evidence',new:'updated evidence'})]),{status:429},response()
 ]});
 const result=await f.run();
 assert.equal(result.result.ok,false);assert.equal(result.result.toolOutcomes.ok,1);
 assert.equal(await readFile(path.join(f.dir,'example.txt'),'utf8'),'updated evidence');
 assert.equal(f.requests.length,3);assert.equal(result.requests,2);assert.equal(result.usageComplete,false);
});
test('model omitted, wrong or ambiguous in catalogue blocks inference',async t=>{
 for(const models of [[],[{id:'not-the-model'}],[{id:'fixture-model'},{id:'fixture-model'}]]){
  const f=await fixture(t,{models});await assert.rejects(()=>f.run(),/absent or ambiguous/);assert.equal(f.requests.length,1);
 }
});
test('unsupported effort fails after approved catalogue and no inference',async t=>{
 const f=await fixture(t,{profile:{effort:'high'}});
 await assert.rejects(()=>f.run(),/effort is not supported/);
 assert.equal(f.requests.length,1);
});
test('response model mismatch and absent ID block all proposed effects',async t=>{
 for(const model of ['other-model',null]){
  const r=response('fixture-model',{prompt_tokens:100,completion_tokens:10},[call('write_file',{path:'example.txt',content:'forbidden'})]);
  if(model===null)delete r.model;else r.model=model;
  const f=await fixture(t,{profile:{role:'coder',mode:'code'},replies:[r]});
  const result=await f.run();
  assert.equal(result.result.ok,false);assert.match(result.result.reason,/exact requested model/);
  assert.equal(f.approvals.length,1);assert.equal(f.requests.length,2);
  assert.equal(await readFile(path.join(f.dir,'example.txt'),'utf8'),'original fixture evidence');
 }
});
test('usage omission permits completed text but never effects or repeat requests',async t=>{
 const plain=response();delete plain.usage;
 const f=await fixture(t,{replies:[plain]});
 const result=await f.run();
 assert.equal(result.result.ok,true);assert.equal(result.usageComplete,false);
 const withTool=response('fixture-model',undefined,[call('read_file',{path:'example.txt'})]);delete withTool.usage;
 const g=await fixture(t,{replies:[withTool]});
 const stopped=await g.run();
 assert.equal(stopped.result.ok,false);assert.match(stopped.result.reason,/omitted usage/);
 assert.equal(g.approvals.length,1);assert.equal(g.requests.length,2);
});
test('provider reported output above configured cap blocks effects',async t=>{
 const f=await fixture(t,{profile:{budget:{maxOutputTokens:64}},replies:[response('fixture-model',{prompt_tokens:100,completion_tokens:65},[call('read_file',{path:'example.txt'})])]});
 const result=await f.run();
 assert.equal(result.result.ok,false);assert.match(result.result.reason,/output exceeding/);
 assert.equal(f.approvals.length,1);assert.equal(result.reportedOutputTokens,65);
});
test('oversized tool batch refused as a whole, not truncated/executed partially',async t=>{
 const f=await fixture(t,{profile:{budget:{maxToolCalls:1}},replies:[response('fixture-model',{prompt_tokens:100,completion_tokens:10},[call('read_file',{path:'example.txt'},'r1'),call('list_files',{path:'.'},'r2')])]});
 const report=await f.run();assert.equal(report.result.ok,false);assert.match(report.result.reason,/tool-call budget/);
 assert.equal(f.approvals.length,1);
});
test('local context ceiling admits catalogue but never large inference request',async t=>{
 const f=await fixture(t,{profile:{budget:{maxContextTokens:512,maxOutputTokens:64}}});
 const result=await f.run(()=>true,'x '.repeat(5000));
 assert.equal(result.result.ok,false);assert.equal(result.requests,0);assert.equal(f.requests.length,1);
});
test('estimated cost budget refuses unaffordable request and reports unknown usage honestly',async t=>{
 const f=await fixture(t,{profile:{pricing:{inputMicrousdPerMillion:1000000,outputMicrousdPerMillion:1000000,source:'https://example.invalid/prices'},budget:{maxEstimatedCostMicrousd:1}}});
 const result=await f.run();
 assert.match(result.result.reason,/estimated cost ceiling/);assert.equal(result.requests,0);assert.equal(f.requests.length,1);
});
test('declared pricing produces integer estimate from actual reported tokens, not invoice',async t=>{
 const f=await fixture(t,{profile:{pricing:{inputMicrousdPerMillion:1000000,outputMicrousdPerMillion:2000000,source:'https://example.invalid/prices'}}});
 const result=await f.run();
 assert.equal(result.estimatedCostMicrousd,220);
 assert.equal(result.usageComplete,true);
});
test('objective containing current API credential is rejected before approval or request',async t=>{
 const f=await fixture(t);
 await assert.rejects(()=>f.run(()=>true,'oops '+f.env.VELL_API_KEY),/credential/);
 assert.equal(f.requests.length,0);assert.equal(f.approvals.length,0);
});
function sseChunk(model,delta,finish_reason=null){
 return {model,choices:[{index:0,delta,finish_reason}]};
}
test('route streaming verifies exact response identity and preserves real events',async t=>{
 const f=await fixture(t,{stream:true,replies:[{sse:[
  sseChunk('fixture-model',{content:'Real '}),
  sseChunk('fixture-model',{content:'stream'},'stop'),
  {model:'fixture-model',choices:[],usage:{prompt_tokens:77,completion_tokens:5}},'[DONE]'
 ]}]});
 const report=await f.run();assert.equal(report.result.ok,true);assert.equal(report.reportedInputTokens,77);
 assert.equal(f.events.filter(e=>e.type==='text').map(e=>e.text).join(''),'Real stream');
});
test('later stream identity drift prevents tool dispatch even after accepted text frame',async t=>{
 const f=await fixture(t,{stream:true,replies:[{sse:[
  sseChunk('fixture-model',{content:'initial'}),
  sseChunk('other-model',{tool_calls:[{index:0,id:'bad',type:'function',function:{name:'write_file',arguments:'{"path":"example.txt","content":"bad"}'}}]},'tool_calls'),
  '[DONE]'
 ]}]});
 const result=await f.run();assert.equal(result.result.ok,false);assert.match(result.result.reason,/exact requested model/);
 assert.equal(await readFile(path.join(f.dir,'example.txt'),'utf8'),'original fixture evidence');
});
test('ordinary native adapter still accepts alias responses (strictness route-only)',async t=>{
 const f=await fixture(t,{replies:[response('alias-version')]});
 const c=resolveRoute(f.profile,f.env),adapter=makeProvider(c);
 const result=await adapter.complete([{role:'user',content:'plain'}],[],()=>{});
 assert.equal(result.text,'Test evidence.');
 assert.equal(Object.hasOwn(f.requests[0].body,'max_tokens'),false);
});
test('explicit unsupported route adapter capability is not invented',()=>{
 const env={NVIDIA_API_KEY:'fixture-only'};
 const p=importRouteSet({version:1,profiles:[{name:'x',role:'general',provider:'nvidia',model:'x'}]},env).profiles[0];
 assert.throws(()=>routeCapabilities(p,resolveRoute(p,env)),/no verified route output-limit contract/);
});
test('path metadata receives specific route approval; denied batch has no subsequent filesystem effect',async t=>{
 const f=await fixture(t,{profile:{role:'coder',mode:'code'},replies:[
  response('fixture-model',{prompt_tokens:100,completion_tokens:10},[
   call('list_files',{path:'.'},'p1'),
   call('edit_file',{path:'example.txt',old:'original fixture evidence',new:'bad'},'p2')
  ])
 ]});
 const report=await f.run(r=>r.title==='Run isolated route');
 assert.equal(report.result.ok,false);
 assert.equal(f.approvals.length,2);assert.match(f.approvals[1].title,/List project paths/);
 assert.equal(await readFile(path.join(f.dir,'example.txt'),'utf8'),'original fixture evidence');
 assert.equal(f.requests.length,2);
});
test('strict Messages adapter validates exact response and requests route output cap (mocked official wire)',async t=>{
 const env={ANTHROPIC_API_KEY:'fixture-anthropic'};
 const p=importRouteSet({version:1,profiles:[{name:'review',role:'reviewer',provider:'anthropic',model:'exact-claude'}]},env).profiles[0];
 const c=resolveRoute(p,env),seen=[];
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  seen.push({url,options,body:JSON.parse(options.body)});
  const model=seen.length===1?'other-claude':'exact-claude';
  return new Response(JSON.stringify({model,stop_reason:'end_turn',content:[{type:'text',text:'actual reply'}],usage:{input_tokens:8,output_tokens:3}}),{headers:{'content-type':'application/json'}});
 });
 const adapter=makeProvider({...c,stream:false,routePolicy:{strictModel:true,maxOutputTokens:100,outputParameter:'max_tokens'}});
 await assert.rejects(()=>adapter.complete([{role:'user',content:'x'}],[],()=>{}),/exact requested model/);
 const result=await adapter.complete([{role:'user',content:'x'}],[],()=>{});
 assert.equal(result.text,'actual reply');assert.equal(seen[0].url,'https://api.anthropic.com/v1/messages');
 assert.equal(seen[0].body.max_tokens,100);assert.equal(seen[0].body.model,'exact-claude');
});
test('router and direct output policy never send alternative models (mocked official wire)',async t=>{
 const seen=[];
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  const body=JSON.parse(options.body);seen.push({url,body});
  return new Response(JSON.stringify(response(body.model)),{headers:{'content-type':'application/json'}});
 });
 for(const [provider,effort,param,key] of [
  ['openrouter','auto','max_tokens','OPENROUTER_API_KEY'],
  ['openai','high','max_completion_tokens','OPENAI_API_KEY'],
  ['groq','auto','max_completion_tokens','GROQ_API_KEY']
 ]){
  const env={[key]:'fixture-key-123'},model=provider==='openai'?'gpt-5.2':'vendor/exact-model';
  const p=importRouteSet({version:1,profiles:[{name:'review',role:'reviewer',provider,model,effort}]},env).profiles[0];
  const c=resolveRoute(p,env),adapter=makeProvider({...c,stream:false,routePolicy:{strictModel:true,maxOutputTokens:90,outputParameter:param}});
  await adapter.complete([{role:'user',content:'x'}],[],()=>{});
  const request=seen.at(-1).body;
  assert.equal(request.model,model);assert.equal(request[param],90);
  assert.equal(Object.hasOwn(request,'models'),false);
  if(provider==='openrouter')assert.deepEqual(request.provider,{allow_fallbacks:false,require_parameters:true});
  if(provider==='openai')assert.equal(request.reasoning_effort,'high');
 }
});
