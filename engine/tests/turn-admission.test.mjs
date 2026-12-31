import test from "node:test";
import assert from "node:assert/strict";
import {TurnAdmission,addUsage,toolIdentity} from "../dist/core/turn-admission.js";
const c=(name,args,id)=>({call:{name,id,arguments:JSON.stringify(args)},args});
const budget={maxCalls:3,maxSteps:4,maxReportedTokens:100,maxWallMs:5000};
test("admission commits only a fully valid batch and reserves child/parent ordinals",()=>{
 const a=new TurnAdmission(budget);a.claimRequest();assert.throws(()=>a.reserveBatch([c("read_file",{path:"a"},"1"),c("read_file",{path:"a"},"2")]),/Duplicate/);assert.equal(a.callCount,0);
 const b=a.reserveBatch([c("list_files",{path:"."},"1"),c("get_plan",{},"2")]);assert.deepEqual(b.map(x=>x.ordinal),[1,2]);
 a.claimChildTool();assert.throws(()=>a.claimChildTool(),/budget/);assert.equal(a.callCount,3);
 a.claimRequest(true);a.claimRequest(true);assert.throws(()=>a.claimRequest(true),/budget/);a.claimRequest();assert.equal(a.requestCount,4);assert.throws(()=>a.claimRequest(),/budget/);
});
test("canonical identity cannot be evaded with different key order",()=>{
 assert.equal(toolIdentity("x",{b:{z:1,a:2},a:[]}),toolIdentity("x",{a:[],b:{a:2,z:1}}));
});
test("usage accounting rejects combined overflow and malformed reported totals",()=>{
 assert.deepEqual(addUsage({input:7,output:5},{input:8,output:2,cachedInput:3}),{input:15,output:7});
 for(const r of [{input:NaN,output:0},{input:-1,output:3},{input:Number.MAX_SAFE_INTEGER,output:1}])assert.throws(()=>addUsage({input:1,output:1},r),/Invalid provider usage/);
});
