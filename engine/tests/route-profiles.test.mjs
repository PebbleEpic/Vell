import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm,readFile,readdir,symlink,chmod,writeFile,link} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {decodeRouteSet,importRouteSet,parseRouteJson,selectRoute,resolveRoute,ROUTE_ROLES,routeName} from '../dist/routes/profiles.js';
import {RouteStore} from '../dist/routes/store.js';
import {routeCapabilities} from '../dist/routes/runtime.js';
const env={VELL_BASE_URL:'http://127.0.0.1:9876/v1',VELL_API_KEY:'fixture-secret-only',VELL_PROVIDER:'openai',VELL_MODEL:'wrong-model'};
const raw=(overrides={})=>({version:1,profiles:[{name:'review',role:'reviewer',provider:'custom',model:'fixture-1',...overrides}]});
const sample=(patch)=>importRouteSet(raw(patch),env);
const testDirectory=async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'vell-routes-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const project=path.join(root,'project'),state=path.join(root,'state'),other=path.join(root,'other');
 await Promise.all([mkdir(project),mkdir(other)]);
 return {root,project,state,other};
};
test('route import pins exact provider/model/endpoint and ignores unrelated defaults',()=>{
 const set=sample(),profile=selectRoute(set,'review'),config=resolveRoute(profile,env);
 assert.equal(config.name,'custom');assert.equal(config.model,'fixture-1');
 assert.equal(config.endpoint.href,env.VELL_BASE_URL);
 assert.equal(profile.mode,'read-only');assert.equal(profile.effort,'auto');
 assert.equal(JSON.stringify(set).includes(env.VELL_API_KEY),false);
 assert.equal(JSON.stringify(set).includes(env.VELL_BASE_URL),false);
 assert.equal(profile.identity.endpointIdentity.length,64);
 assert.deepEqual(decodeRouteSet(JSON.parse(JSON.stringify(set))),set);
});
test('custom endpoint drift is blocked, not silently redirected',()=>{
 const profile=sample().profiles[0];
 assert.throws(()=>resolveRoute(profile,{...env,VELL_BASE_URL:'http://127.0.0.1:9000/v1'}),/identity changed/);
 assert.equal(resolveRoute(profile,{...env,VELL_API_KEY:'different-session-key'}).key,'different-session-key');
});
test('preset provider ignores custom base and does not share credential',()=>{
 assert.throws(()=>sample({provider:'openai',model:'gpt-5.2'}),/OPENAI_API_KEY/);
 const nativeEnv={...env,OPENAI_API_KEY:'explicit-openai-fixture-key'};
 const set=importRouteSet(raw({provider:'openai',model:'gpt-5.2'}),nativeEnv);
 const c=resolveRoute(set.profiles[0],nativeEnv);
 assert.equal(c.endpoint.href,'https://api.openai.com/v1');
 assert.equal(c.key,nativeEnv.OPENAI_API_KEY);
 assert.notEqual(c.key,env.VELL_API_KEY);
});
test('all eight roles get real deterministic bounds and exact selection',()=>{
 const profiles=ROUTE_ROLES.map((role,i)=>({name:'role-'+i,role,provider:'custom',model:'m-'+i}));
 const set=importRouteSet({version:1,profiles:profiles.reverse()},env);
 assert.equal(set.profiles.length,8);
 assert.deepEqual(set.profiles.map(p=>p.name),ROUTE_ROLES.map((_,i)=>'role-'+i));
 for(const [i,role] of ROUTE_ROLES.entries()){
  const p=selectRoute(set,'role-'+i);assert.equal(p.role,role);assert.equal(p.identity.model,'m-'+i);
  assert.ok(p.budget.maxContextTokens>p.budget.maxOutputTokens);
  assert.ok(p.budget.maxReportedTokens>p.budget.maxOutputTokens);
  assert.equal(p.mode,'read-only');
 }
});
for(const [name,patch] of [
 ['invalid name',{name:'../other'}],['uppercase name',{name:'Review'}],['invalid role',{role:'admin'}],
 ['unknown provider',{provider:'dynamic'}],['blank model',{model:''}],['credential-like model',{model:'sk-proj-012345678901234567890123456789'}],
 ['raw credential',{model:env.VELL_API_KEY}],['raw key field',{apiKey:'forbidden'}],
 ['arbitrary endpoint',{base:'https://evil.invalid'}],['wildcard route',{provider:'auto'}],
 ['bypass mode',{mode:'bypass'}],['reviewer code mode',{mode:'code'}],
 ['invalid effort',{effort:'ultra'}],['float tokens',{budget:{maxRequests:1.4}}],
 ['zero wall',{budget:{maxWallMs:0}}],['excess requests',{budget:{maxRequests:1000}}],
 ['inconsistent budget',{budget:{maxContextTokens:512,maxOutputTokens:1024}}],
 ['unknown budget field',{budget:{cpuLimit:2}}],['cost cap without pricing',{budget:{maxEstimatedCostMicrousd:10}}],
 ['negative pricing',{pricing:{inputMicrousdPerMillion:-1,outputMicrousdPerMillion:1,source:'https://example.invalid/pricing'}}],
 ['price URL with credential',{pricing:{inputMicrousdPerMillion:1,outputMicrousdPerMillion:1,source:'https://user:pass@example.invalid/pricing'}}],
 ['price URL query',{pricing:{inputMicrousdPerMillion:1,outputMicrousdPerMillion:1,source:'https://example.invalid/pricing?key=secret'}}]
])test('reject '+name,()=>assert.throws(()=>sample(patch)));
test('reject automatic OpenRouter model even when provider credentials exist',()=>{
 assert.throws(()=>importRouteSet(raw({provider:'openrouter',model:'openrouter/free'}),{...env,OPENROUTER_API_KEY:'test-key'}),/specific model/);
});
test('route selection never falls back to a similarly named role/model',()=>{
 const s=sample();
 for(const bad of ['reviewer','review-1','rev','other'])assert.throws(()=>selectRoute(s,bad),/Unknown route/);
 assert.throws(()=>routeName('review\n'));
});
test('schema fails closed for duplicate names, unknown version or corrupt state',()=>{
 assert.throws(()=>importRouteSet({version:2,profiles:[]},env));
 assert.throws(()=>importRouteSet({version:1,profiles:[...raw().profiles,...raw().profiles]},env),/Duplicate/);
 assert.throws(()=>decodeRouteSet({version:1,profiles:sample().profiles,metadata:{}}));
 const saved=sample();saved.profiles[0].identity.endpointIdentity='abc';
 assert.throws(()=>decodeRouteSet(saved),/fingerprint/);
 assert.throws(()=>parseRouteJson('x'.repeat(65537)),/size/);
 assert.throws(()=>parseRouteJson('{'),/JSON/);
});
test('pricing explicit and unverified, no unknown capability claim',()=>{
 const profile=sample({pricing:{inputMicrousdPerMillion:2000000,outputMicrousdPerMillion:4000000,source:'https://example.invalid/pricing'},budget:{maxEstimatedCostMicrousd:50000}}).profiles[0];
 assert.equal(profile.pricing.inputMicrousdPerMillion,2000000);
 const caps=routeCapabilities(profile,resolveRoute(profile,env));
 assert.equal(caps.context.limit,null);
 assert.equal(caps.outputLimitKind,'requested-provider-limit');
 assert.equal(caps.executor,'native');
});
test('atomic replacement persists deterministic profiles, scoped by canonical workspace',async t=>{
 const {project,state,other}=await testDirectory(t);
 const s=await RouteStore.open(project,state),empty=await s.read();
 assert.equal(empty.revision,null);
 const loaded=await s.replace(sample(),empty.revision);
 assert.equal(loaded.revision.length,64);
 assert.deepEqual(await s.read(),loaded);
 assert.deepEqual((await (await RouteStore.open(other,state)).read()).set.profiles,[]);
 const dirs=await readdir(state),dir=dirs.find(d=>d.startsWith('route-'));
 const projectRecord=dirs.map(d=>path.join(state,d,'routes.v1.json'));
 const files=await Promise.all(projectRecord.map(f=>readFile(f,'utf8').catch(()=>null)));
 assert.equal(files.filter(Boolean).length,1);
 const data=files.find(Boolean);
 assert.ok(data.includes('fixture-1'));assert.equal(data.includes(env.VELL_API_KEY),false);
 assert.ok(dir);
});
test('stale revision refuses clobber and two competing writers cannot both win',async t=>{
 const {project,state}=await testDirectory(t);
 const a=await RouteStore.open(project,state),b=await RouteStore.open(project,state);
 const prior=await a.read();
 const one=sample(),two=sample({model:'fixture-2'});
 const results=await Promise.allSettled([a.replace(one,prior.revision),b.replace(two,prior.revision)]);
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
 const winner=await a.read();
 assert.throws(()=>assert.equal(winner.revision,null));
 await assert.rejects(()=>b.replace({version:1,profiles:[]},prior.revision),/changed/);
 assert.deepEqual(await b.read(),winner);
});
test('state inside project rejected and malformed state does not get replaced',async t=>{
 const {project,state}=await testDirectory(t);
 await assert.rejects(()=>RouteStore.open(project,path.join(project,'.vell')),/outside/);
 const store=await RouteStore.open(project,state);
 const dir=path.join(state,(await readdir(state))[0]);
 await writeFile(path.join(dir,'routes.v1.json'),'{',{mode:0o600});
 await assert.rejects(()=>store.read(),/JSON/);
 await assert.rejects(()=>store.replace(sample(),null),/JSON/);
 assert.equal(await readFile(path.join(dir,'routes.v1.json'),'utf8'),'{');
});
test('unsafe links, permission bits and oversized state rejected',async t=>{
 const {project,state,root}=await testDirectory(t);
 const store=await RouteStore.open(project,state);
 const dir=path.join(state,(await readdir(state))[0]),file=path.join(dir,'routes.v1.json'),foreign=path.join(root,'foreign.json');
 await writeFile(foreign,'{}',{mode:0o600});
 if(process.platform!=='win32'){
  await symlink(foreign,file);await assert.rejects(()=>store.read(),/Unsafe/);await rm(file);
 }
 await link(foreign,file);await assert.rejects(()=>store.read(),/Unsafe/);await rm(file);
 await writeFile(file,'x'.repeat(65537),{mode:0o600});await assert.rejects(()=>store.read(),/Unsafe/);
 if(process.platform!=='win32'){
  await writeFile(file,'{}');await chmod(file,0o644);await assert.rejects(()=>store.read(),/Unsafe/);
 }
});
