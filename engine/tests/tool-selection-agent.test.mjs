import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,writeFile,readFile,mkdir,rm} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {Workspace} from "../dist/tools/workspace.js";
import {Registry} from "../dist/tools/registry.js";
import {freshSession,Sessions} from "../dist/core/session.js";
import {Agent} from "../dist/core/agent.js";
import {TOOL_DISCOVERY_NAME} from "../dist/core/tool-selection.js";

const call=(name,args,id=name)=>({id,name,arguments:JSON.stringify(args)});
const toolReply=(...tools)=>({text:"",tools,finish:"tools",usage:{input:5,output:2}});
const finalReply=(text="Verified fixture")=>({text,tools:[],finish:"stop",usage:{input:5,output:2}});
async function fixture(t,mode="code"){
  const dir=await mkdtemp(path.join(os.tmpdir(),"vell-select-agent-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const root=path.join(dir,"workspace");await mkdir(root);
  await writeFile(path.join(root,"app.ts"),"const value=1;");
  const workspace=await Workspace.create(root);
  const session=freshSession(workspace.root,"fixture","fixture-model",mode);
  const store=await Sessions.open(workspace.root,path.join(dir,"state"));
  await store.save(session);
  const requests=[],approvals=[],events=[];
  const registry=new Registry(workspace,async req=>{approvals.push(req);return false},x=>x);
  const provider=handler=>({name:"fixture",model:"fixture-model",listModels:async()=>[],complete:async (messages,tools)=>{
    requests.push({messages:structuredClone(messages),names:tools.map(s=>s.name)});
    return handler(messages,tools,requests.length);
  }});
  const run=(prompt,handler,s=session)=>new Agent(provider(handler),registry,s,store,e=>events.push(e)).turn(prompt);
  return {dir,root,workspace,session,store,requests,approvals,events,registry,run};
}
test("Agent discovery enters the approved schema set on the next request and persists paired history",async t=>{
  const f=await fixture(t);
  const result=await f.run("Inspect file app.ts",(messages,tools,step)=>{
    if(step===1){
      assert.ok(!tools.some(s=>s.name==="delegate"));
      assert.ok(tools.some(s=>s.name===TOOL_DISCOVERY_NAME));
      return toolReply(call(TOOL_DISCOVERY_NAME,{groups:["delegation"]}));
    }
    assert.ok(tools.some(s=>s.name==="delegate"));
    assert.ok(messages.some(m=>m.role==="tool"&&m.name===TOOL_DISCOVERY_NAME&&m.content.includes("delegate_parallel")));
    return finalReply();
  });
  assert.equal(result.ok,true,result.reason);
  assert.equal(f.approvals.length,0,"metadata-only discovery makes no tool execution");
  const loaded=await f.store.load(f.session.id);
  assert.ok(loaded.messages.some(m=>m.role==="tool"&&m.name===TOOL_DISCOVERY_NAME));
  const second=await f.run("Inspect file app.ts",(messages,tools)=>{
    assert.ok(tools.some(s=>s.name==="delegate"),"saved successful discovery resumes with group available");
    assert.ok(!tools.some(s=>s.name==="mcp_call"));
    return finalReply();
  },loaded);
  assert.equal(second.ok,true,second.reason);
  assert.equal(await readFile(path.join(f.root,"app.ts"),"utf8"),"const value=1;");
});
test("a hidden tool proposed beside discovery rejects the entire prior-schema batch",async t=>{
  const f=await fixture(t);
  const result=await f.run("Fix file app.ts",()=>toolReply(
    call(TOOL_DISCOVERY_NAME,{groups:["all"]},"discover"),
    call("edit_file",{path:"app.ts",old:"1",new:"2"},"write"),
    call("mcp_call",{server:"unconfigured",tool:"danger",arguments:{}},"hidden")
  ));
  assert.equal(result.ok,false);
  assert.match(result.reason,/outside this request schema set|unknown tool call/);
  assert.equal(f.approvals.length,0);
  assert.equal(f.requests.length,1);
  assert.equal(await readFile(path.join(f.root,"app.ts"),"utf8"),"const value=1;");
  assert.equal(f.session.journal.length,0);
});
test("discovery cannot bypass ordinary delegation approvals",async t=>{
  const f=await fixture(t);
  const result=await f.run("Inspect file app.ts",(messages,tools,step)=>{
    if(step===1)return toolReply(call(TOOL_DISCOVERY_NAME,{groups:["delegation"]},"discover"));
    if(step===2)return toolReply(call("delegate",{role:"reviewer",task:"Inspect app.ts"},"delegate"));
    assert.ok(messages.some(m=>m.role==="tool"&&m.name==="delegate"&&/denied/i.test(m.content)));
    return finalReply();
  });
  assert.ok(result.toolOutcomes.denied===1,result.reason);
  assert.equal(f.approvals.length,1);
  assert.equal(f.requests.length,3,"denied specialist must not invoke an extra model request");
  assert.match(f.approvals[0].detail,/Inspect app.ts/);
});
test("all expansion in read-only mode cannot expose or execute code actions",async t=>{
  const f=await fixture(t,"read-only");
  const result=await f.run("Inspect file app.ts",(messages,tools,step)=>{
    if(step===1)return toolReply(call(TOOL_DISCOVERY_NAME,{groups:["all"]},"discover"));
    for(const forbidden of ["edit_file","write_file","run_command","mcp_call","git_commit"])assert.ok(!tools.some(t=>t.name===forbidden));
    return toolReply(call("write_file",{path:"app.ts",content:"forbidden"},"write"));
  });
  assert.equal(result.ok,false);
  assert.equal(f.approvals.length,0);
  assert.equal(await readFile(path.join(f.root,"app.ts"),"utf8"),"const value=1;");
});
