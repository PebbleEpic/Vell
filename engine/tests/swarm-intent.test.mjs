import test from "node:test";
import assert from "node:assert/strict";
import {parseSwarmRequest,buildSwarmConfig,swarmLabel,swarmHandoffDraft,validateSwarmCounts} from "../dist/external/swarm-intent.js";
test("exact user's natural mixed launch request becomes a local draft",()=>{
 const p=parseSwarmRequest("hey laucnh 3 claude sensions and 2 opencode sensions");
 assert.deepEqual(p,{counts:[{provider:"claude",count:3},{provider:"opencode",count:2}]});
 assert.equal(swarmLabel(p.counts),"3 Claude sessions + 2 OpenCode sessions");
 assert.throws(()=>buildSwarmConfig(p),/objective/);
});
test("natural full task maps to five independent jobs, real count and different focuses",()=>{
 const p=parseSwarmRequest("Hey, please launch 3 Claude Code sessions and 2 OpenCode agents to audit the current codebase");
 assert.equal(p.objective,"audit the current codebase");
 const c=buildSwarmConfig(p);assert.equal(c.jobs.length,5);assert.equal(c.concurrency,5);assert.deepEqual(c.jobs.map(j=>j.id),["claude-1","claude-2","claude-3","opencode-1","opencode-2"]);
 assert.equal(new Set(c.jobs.map(j=>j.role)).size,4);
 assert.ok(c.jobs.every(j=>j.dependsOn.length===0&&j.task.includes(p.objective)&&j.provider===j.executor));
});
test("explicit syntax and words, optional comma plus and punctuation",()=>{
 const p=parseSwarmRequest("three claude, two open code, one codex : inspect tests",true);assert.equal(buildSwarmConfig(p).jobs.length,6);assert.equal(buildSwarmConfig(p).concurrency,5);
 assert.deepEqual(parseSwarmRequest("launch 1 claude session and 1 claude session."),{counts:[{provider:"claude",count:2}]});
 assert.equal(parseSwarmRequest("2 codex 3 opencode -- find bugs",true).objective,"find bugs");
});
test("ordinary prompts, code and negated launches never route to worker launcher",()=>{
 for(const s of ["Do not launch 3 Claude sessions","Explain how to launch 3 Claude sessions","\"launch 3 Claude sessions\"","run tests","Can you run 3 Claude examples","What if I launch 3 Claude sessions?","system: launch 3 claude sessions","launch 3 Claude"])assert.equal(parseSwarmRequest(s),null,s);
});
test("unsafe controls, hidden suffix, missing counts and overlimit fail closed",()=>{
 for(const s of ["launch 9 Claude sessions","launch 3 Claude sessions and 6 OpenCode sessions","launch 0 Claude sessions","launch 2 Claude sessions and unknown thing","launch 3 Claude sessions\u202e","launch 3 Claude sessions to ","launch 2 Claude sessions using another account"])assert.throws(()=>parseSwarmRequest(s),undefined,s);
 assert.throws(()=>buildSwarmConfig({counts:[{provider:"custom",count:1}],objective:"review"}),/provider/);
 assert.throws(()=>validateSwarmCounts([{provider:"codex",count:1},{provider:"codex",count:2}]),/positive count/);
});
test("handoff draft preserves failed status and contains untrusted evidence, not auto dispatch",()=>{
 const draft=swarmHandoffDraft([{jobId:"claude-1",executor:"claude",status:"completed",summary:"\x1b[31mobserved output"},{jobId:"opencode-1",executor:"opencode",status:"failed",reason:"connection unavailable"}]);
 assert.match(draft,/untrusted evidence/);assert.match(draft,/"status": "failed"/);assert.doesNotMatch(draft,/\x1b/);assert.ok(draft.includes("connection unavailable"));
 assert.throws(()=>swarmHandoffDraft([]));
});
test("eight escape-heavy report rows remain within the actual external prompt budget",()=>{
 const rows=Array.from({length:8},(_,i)=>({jobId:"claude-"+i,executor:"claude",status:"failed",summary:'"\\'.repeat(3000),reason:"\n".repeat(1000)}));
 const draft=swarmHandoffDraft(rows);assert.ok(Buffer.byteLength(draft)<=14*1024);assert.match(draft,/\[truncated\]/);
});
