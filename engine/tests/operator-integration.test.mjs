import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {Workspace} from "../dist/tools/workspace.js";
import {Registry} from "../dist/tools/registry.js";
import {CheckpointJournal} from "../dist/tools/checkpoint.js";
import {runPolicyCommand} from "../dist/cli/policy-command.js";

async function fixture(t){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),"vell-operator-integration-"));
 const project=path.join(dir,"project"),state=path.join(dir,"state");
 await fs.mkdir(project);await fs.mkdir(state);
 await fs.writeFile(path.join(project,"a.txt"),"old A\n");await fs.writeFile(path.join(project,"b.txt"),"old B\n");
 const previous=process.env.VELL_STATE_DIR;process.env.VELL_STATE_DIR=state;
 t.after(async()=>{if(previous===undefined)delete process.env.VELL_STATE_DIR;else process.env.VELL_STATE_DIR=previous;await fs.rm(dir,{recursive:true,force:true});});
 const workspace=await Workspace.create(project);
 const ui={interactive:true,info:()=>{},approve:async()=>true};
 const policy=(...args)=>runPolicyCommand(args,ui,workspace,true);
 const registry=(approve,save=false)=>new Registry(workspace,approve,s=>s,save?new CheckpointJournal(workspace,state):undefined);
 const call=(name,args={})=>({id:"fixture",name,arguments:JSON.stringify(args)});
 return {workspace,project,policy,registry,call};
}
test("Registry applies restrictive policy even in bypass and without session persistence",async t=>{
 const {policy,registry,call}=await fixture(t);
 await policy("init");await policy("set","read_file","deny");await policy("set","list_files","review");await policy("set","mcp_call","deny");await policy("set","get_plan","deny");
 let reviewed=0;const r=registry(async()=>{reviewed++;return false;});r.setMode("bypass");
 assert.equal((await r.invoke(call("read_file",{path:"a.txt"}))).status,"denied");
 assert.equal((await r.invoke(call("mcp_call",{server:"example",tool:"sample",arguments:{}}))).status,"denied");
 assert.equal(reviewed,0);
 assert.equal((await r.invoke(call("list_files",{path:"."}))).status,"denied");assert.equal(reviewed,1);
 assert.equal((await r.reviewSpecialPolicy(call("get_plan"),new AbortController().signal,()=>{})).status,"denied");
 await policy("set","update_plan","review");
 assert.equal((await r.reviewSpecialPolicy(call("update_plan",{items:[]}),new AbortController().signal,()=>{})).status,"denied");assert.equal(reviewed,2);
 await policy("disable");assert.equal((await r.invoke(call("read_file",{path:"a.txt"}))).status,"ok");
});
test("change-set registry refuses no-save, preserves exact approved revisions, and cannot bypass approval",async t=>{
 const {registry,call,project}=await fixture(t);
 const change=call("apply_changes",{files:[{path:"a.txt",hunks:[{old:"old A",new:"new A"}]},{path:"b.txt",hunks:[{old:"old B",new:"new B"}]}]});
 let approvals=0;
 const noSave=registry(async()=>{approvals++;return true;});
 assert.equal((await noSave.invoke(change)).status,"error");assert.equal(approvals,0);
 const reject=registry(async()=>{approvals++;return false;},true);reject.setMode("bypass");
 assert.equal((await reject.invoke(change)).status,"denied");assert.ok(approvals>0);assert.equal(await fs.readFile(path.join(project,"a.txt"),"utf8"),"old A\n");
 const accept=registry(async()=>true,true);
 const result=await accept.invoke(change);assert.equal(result.status,"ok",result.content);
 assert.equal(await fs.readFile(path.join(project,"a.txt"),"utf8"),"new A\n");
 assert.equal(await fs.readFile(path.join(project,"b.txt"),"utf8"),"new B\n");
});
test("legacy workspace-local session state remains usable only when policy namespace is absent",async t=>{
 const {registry,call,project}=await fixture(t);
 const legacy=path.join(project,".state");process.env.VELL_STATE_DIR=legacy;
 const r=registry(async()=>true);
 assert.equal((await r.invoke(call("list_files",{path:"."}))).status,"ok");
 await fs.mkdir(legacy);
 assert.equal((await r.invoke(call("list_files",{path:"."}))).status,"ok");
 await fs.mkdir(path.join(legacy,"project-policy-v1"));
 assert.equal((await r.invoke(call("list_files",{path:"."}))).status,"denied");
});
test("policy never elevates plan mode or permits a direct execution",async t=>{
 const {policy,registry,call,project}=await fixture(t);
 await policy("init");await policy("default","baseline");
 const r=registry(async()=>{throw Error("Unexpected approval")});r.setMode("plan");
 assert.equal((await r.invoke(call("write_file",{path:"blocked.txt",content:"blocked"}))).status,"error");
 assert.equal((await r.invoke(call("run_command",{argv:["echo","blocked"]}))).status,"error");
 await assert.rejects(fs.stat(path.join(project,"blocked.txt")));
});
