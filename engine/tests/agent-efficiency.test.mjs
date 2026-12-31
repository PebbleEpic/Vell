import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {Registry,schemas} from "../dist/tools/registry.js";
import {Workspace} from "../dist/tools/workspace.js";
import {Agent} from "../dist/core/agent.js";
import {freshSession,validatedHistory} from "../dist/core/session.js";
import {probePolicyNamespace} from "../dist/policy/probe.js";
import {runPolicyCommand} from "../dist/cli/policy-command.js";
import {measureContext} from "../dist/core/token-context.js";
import {fitsContext} from "../dist/core/context.js";

function replaceEnv(t,key,value){
 const old=process.env[key];if(value===undefined)delete process.env[key];else process.env[key]=value;
 t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old;});
}
async function project(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),"vell-efficiency-"));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const dir=path.join(root,"workspace"),state=path.join(root,"state");
 await fs.mkdir(dir);await fs.writeFile(path.join(dir,"main.ts"),"export const answer = 42;\n");
 replaceEnv(t,"VELL_STATE_DIR",state);replaceEnv(t,"VELL_TOOL_SELECTION",undefined);
 return {root,state,dir,workspace:await Workspace.create(dir)};
}
const tool=(id,name,args)=>({id,name,arguments:JSON.stringify(args)});
const result=(...tools)=>({text:"",tools,finish:"tools"});
const done=(text="Verified")=>({text,tools:[],finish:"stop"});
const makePolicy=(workspace)=>async(...args)=>await runPolicyCommand(args,{interactive:true,info:()=>{},approve:async()=>true},workspace,true);

test("policy probe skips absent storage without creating it; immediately sees newly created namespace and never trusts symlinks",async t=>{
 const {state,workspace,root}=await project(t);
 assert.equal(await probePolicyNamespace(state),"absent");await assert.rejects(fs.stat(state));
 await fs.mkdir(state);assert.equal(await probePolicyNamespace(state),"absent");
 const policy=makePolicy(workspace);await policy("init");assert.equal(await probePolicyNamespace(state),"inspect");
 await fs.rm(state,{recursive:true,force:true});assert.equal(await probePolicyNamespace(state),"absent");
 if(process.platform!=="win32"){
  await fs.symlink(path.join(root,"missing"),state);assert.equal(await probePolicyNamespace(state),"inspect");
  await fs.rm(state);await fs.mkdir(state);
  await fs.symlink(path.join(root,"missing"),path.join(state,"project-policy-v1"));
  assert.equal(await probePolicyNamespace(state),"inspect");
 }
});
test("new policy denial installed while a native write is awaiting approval wins before execution",async t=>{
 const {workspace}=await project(t),policy=makePolicy(workspace);
 const registry=new Registry(workspace,async()=>{await policy("init");await policy("set","edit_file","deny");return true;},s=>s);
 const r=await registry.invoke(tool("edit","edit_file",{path:"main.ts",old:"42",new:"99"}));
 assert.equal(r.status,"denied",r.content);assert.match(r.content,/Project policy denied/);
 assert.match(await workspace.read("main.ts"),/42/);
});
test("an active new policy denial applied while special plan approval is open prevents plan update",async t=>{
 const {workspace}=await project(t),policy=makePolicy(workspace);
 await policy("init");await policy("set","get_plan","review");
 const registry=new Registry(workspace,async()=>{await policy("set","get_plan","deny");return true;},s=>s);
 const actual=await registry.reviewSpecialPolicy(tool("plan","get_plan",{}),new AbortController().signal,()=>{});
 assert.equal(actual.status,"denied");
});
test("bounded directory metadata batches preserve exact hardlink and hidden exclusions and output cap",async t=>{
 const {workspace,dir}=await project(t);
 const entries=Array.from({length:100},(_,i)=>"file-"+String(i).padStart(3,"0")+".txt");
 await Promise.all(entries.map(name=>fs.writeFile(path.join(dir,name),name)));
 await fs.writeFile(path.join(dir,".hidden"),"hidden");
 await fs.mkdir(path.join(dir,"sub"));await fs.mkdir(path.join(dir,"node_modules"));
 if(process.platform!=="win32"){
  await fs.link(path.join(dir,entries[0]),path.join(dir,"hard.txt"));
  await fs.symlink(path.join(dir,entries[1]),path.join(dir,"sym.txt"));
 }
 const whole=await workspace.list(".",250);
 assert.equal(whole.truncated,false);assert.deepEqual(whole.files,[...whole.files].sort());
 assert.ok(whole.files.includes("sub/"));assert.ok(whole.files.includes("main.ts"));
 assert.ok(!whole.files.some(n=>[".hidden","node_modules/","hard.txt","sym.txt"].includes(n)));
 assert.equal(whole.files.length,process.platform==="win32"?102:101);
 const subset=await workspace.list(".",17);assert.equal(subset.files.length,17);assert.equal(subset.truncated,true);
 const abort=new AbortController();abort.abort();await assert.rejects(workspace.list(".",17,abort.signal),/cancelled/);
});
function scripted(steps){
 const calls=[];let i=0;return {calls,provider:{name:"fixture",model:"test",listModels:async()=>[],
 async complete(history,available,emit,signal){calls.push({history:structuredClone(history),names:available.map(s=>s.name),schemaBytes:Buffer.byteLength(JSON.stringify(available))});const s=steps[i++];if(!s)throw Error("Unexpected request");return typeof s==="function"?s(history,available,signal):s;}}};
}
test("real Agent dispatches discovery only in the next request, keeps paired evidence and ordinary rules",async t=>{
 const {workspace}=await project(t),events=[],approvals=[];
 const session=freshSession(workspace.root,"fixture","test","code");
 const {calls,provider}=scripted([
  result(tool("one","discover_tools",{groups:["git"]}),tool("two","list_files",{path:"."})),
  (history,available)=>{
   assert.ok(available.some(s=>s.name==="git_history"));assert.ok(available.some(s=>s.name==="discover_tools"));
   assert.match(history.find(m=>m.role==="tool"&&m.name==="discover_tools").content,/git_history/);
   assert.match(history.find(m=>m.role==="tool"&&m.name==="list_files").content,/main.ts/);return done();
  }
 ]);
 const registry=new Registry(workspace,async req=>{approvals.push(req);return false;},s=>s);
 const r=await new Agent(provider,registry,session,undefined,e=>events.push(e)).turn("List the files in the root directory.");
 assert.equal(r.ok,true,r.reason);assert.ok(calls[0].names.includes("discover_tools"));assert.ok(!calls[0].names.includes("git_history"));
 assert.ok(calls[0].schemaBytes<Buffer.byteLength(JSON.stringify(schemas)));assert.equal(approvals.length,0);
 assert.equal(validatedHistory(session.messages).filter(m=>m.role==="tool").length,2);
 assert.equal(r.toolOutcomes.ok,2);
});
test("same-batch request for a not-yet-advertised tool rejects everything before dispatch",async t=>{
 const {workspace}=await project(t);let approvals=0;
 const {provider}=scripted([result(tool("one","discover_tools",{groups:["git"]}),tool("two","git_history",{}))]);
 const session=freshSession(workspace.root,"fixture","test","code");
 const r=await new Agent(provider,new Registry(workspace,async()=>{approvals++;return true;},s=>s),session,undefined,()=>{}).turn("List the files in the root directory.");
 assert.equal(r.ok,false);assert.match(r.reason,/outside this request schema set/);
 assert.equal(approvals,0);assert.equal(session.journal.length,0);assert.equal(session.messages.some(m=>m.role==="tool"),false);
});
test("adversarial mutation of provider schema copy cannot enlarge current mode authority",async t=>{
 const {workspace}=await project(t);let approvals=0;
 const {provider}=scripted([(_history,advertised)=>{advertised.push({name:"write_file",parameters:{},description:"pretend"});return result(tool("bad","write_file",{path:"main.ts",content:"bad"}));}]);
 const s=freshSession(workspace.root,"fixture","test","plan");
 const r=await new Agent(provider,new Registry(workspace,async()=>{approvals++;return true;},s=>s),s,undefined,()=>{}).turn("Inspect main.ts.");
 assert.equal(r.ok,false);assert.equal(approvals,0);assert.match(await workspace.read("main.ts"),/42/);
});
test("tool discovery remains governed by project default denial and canonical restrictions",async t=>{
 const {workspace}=await project(t);const policy=makePolicy(workspace);
 await policy("init");await policy("set","discover_tools","deny");
 const {calls,provider}=scripted([result(tool("one","discover_tools",{groups:["git"]})),(history,available)=>{
  assert.equal(available.some(s=>s.name==="git_history"),false);
  assert.match(history.find(m=>m.role==="tool").content,/denied/);return done();
 }]);
 const r=await new Agent(provider,new Registry(workspace,async()=>false,s=>s),freshSession(workspace.root,"fixture","test","code"),undefined,()=>{}).turn("List the files in the root directory.");
 assert.equal(r.ok,true,r.reason);assert.equal(r.toolOutcomes.denied,1);assert.equal(calls.length,2);
});
test("explicit full schema opt-out keeps all canonical tools without implicit discovery",async t=>{
 const {workspace}=await project(t);replaceEnv(t,"VELL_TOOL_SELECTION","full");
 const {calls,provider}=scripted([done()]);
 const r=await new Agent(provider,new Registry(workspace,async()=>false,s=>s),freshSession(workspace.root,"fixture","test","code"),undefined,()=>{}).turn("List the files in the root directory.");
 assert.equal(r.ok,true);assert.deepEqual(calls[0].names,schemas.map(s=>s.name));
});
test("context measurement keeps exact provider usage separate and counts repository evidence correctly",async t=>{
 const {workspace}=await project(t);
 const s=freshSession(workspace.root,"fixture","test","code");
 s.messages.push({role:"tool",id:"1",name:"project_brief",content:"Evidence"},{role:"tool",id:"2",name:"repository_dependencies",content:"Dependencies"},{role:"tool",id:"3",name:"run_command",content:"Test result"});
 const m=measureContext(s.provider,s.model,s.messages,[],{input:900,output:20});
 assert.ok(m.breakdown.repository>0);assert.ok(m.breakdown.tools>0);
 assert.equal(m.reportedInput,900);assert.equal(m.reportedOutput,20);
 assert.equal(m.limit,null);assert.ok(m.used<900);assert.equal(fitsContext(s,schemas),true);
});
test("canonical schema count cache refuses shallowly frozen or mutable user-owned schemas",()=>{
 const mutable={name:"custom_fixture",description:"initial",parameters:{type:"object",properties:{name:{type:"string",description:"item"}}}};
 Object.freeze(mutable);
 const a=measureContext("fixture","model",[],[mutable]);
 mutable.parameters.properties.name.description="longer ".repeat(300);
 const b=measureContext("fixture","model",[],[mutable]);
 assert.ok(b.breakdown.schemas>a.breakdown.schemas+500);
 assert.ok(Object.isFrozen(schemas));assert.ok(schemas.every(s=>Object.isFrozen(s)&&Object.isFrozen(s.parameters)));
 const native=measureContext("fixture","model",[],schemas);
 assert.deepEqual(native,measureContext("fixture","model",[],structuredClone(schemas)));
 const actual=schemas.find(x=>x.name==="read_file");
 assert.throws(()=>{actual.parameters.properties.path.description="malicious";},TypeError);
});
test("Registry returns actual process cancellation evidence and never fabricates a successful status",async t=>{
 const {workspace}=await project(t),stop=new AbortController();
 const registry=new Registry(workspace,async()=>true,s=>s);
 const r=await registry.invoke(tool("x","run_command",{argv:[process.execPath,"-e",'console.log("fixture-ready");setInterval(()=>{},1000)']}),stop.signal,(phase,detail)=>{
  if(phase==="running"&&detail.includes("fixture-ready"))stop.abort();
 });
 assert.equal(r.status,"cancelled",r.content);
 const evidence=JSON.parse(r.content);
 assert.equal(evidence.termination.reason,"cancelled");
 assert.equal(evidence.termination.commandSpawnObserved,true);
 assert.match(evidence.stdout,/fixture-ready/);
 assert.notEqual(evidence.status,0);
});
test("policy probe never lexically normalizes a relative or dot-segment configured state path",async t=>{
 const {root}=await project(t);
 assert.equal(await probePolicyNamespace("relative-state"),"inspect");
 assert.equal(await probePolicyNamespace(root+"/ordinary/../state"),"inspect");
 assert.equal(await probePolicyNamespace(root+"/./state"),"inspect");
});
test("provider cannot mutate active conversation or tool definitions through shared references",async t=>{
 const {workspace}=await project(t),s=freshSession(workspace.root,"fixture","test","code");
 const {provider}=scripted([(history,available)=>{history[1].content="rewritten";available[0].description="rewritten";return done("Actual answer");}]);
 const r=await new Agent(provider,new Registry(workspace,async()=>false,s=>s),s,undefined,()=>{}).turn("List the files in the root directory.");
 assert.equal(r.ok,true,r.reason);assert.equal(s.messages[1].content,"List the files in the root directory.");
 assert.equal(s.messages.at(-1).content,"Actual answer");
});
test("Agent rejects a credential-containing tool batch without persisting or approving it",async t=>{
 const {workspace}=await project(t),s=freshSession(workspace.root,"fixture","test","code");
 const protectedText="fixture"+"-private-credential";
 const redact=value=>value.split(protectedText).join("[REDACTED]");
 let approvals=0;const {provider}=scripted([result(tool("list","list_files",{path:"."}),tool("write","write_file",{path:"hidden.txt",content:protectedText}))]);
 const r=await new Agent(provider,new Registry(workspace,async()=>{approvals++;return true;},redact),s,undefined,()=>{}).turn("Implement the local change.");
 assert.equal(r.ok,false,r.reason);assert.match(r.reason,/protected credential text/);
 assert.equal(approvals,0);assert.equal(s.journal.length,0);assert.ok(!JSON.stringify(s).includes(protectedText));await assert.rejects(workspace.read("hidden.txt"));
});
