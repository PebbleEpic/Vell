import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,writeFile,rm,symlink,readdir,readFile,mkdir} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {BUILTIN_MANIFEST} from "../dist/eval/builtin.js";
import {runEvaluation} from "../dist/eval/run.js";
import {parseReport,compareReports,summarize,formatReport,formatComparison,readReport,writeReport} from "../dist/eval/report.js";
import {runEvalCommand} from "../dist/cli/eval-command.js";
import {Workspace} from "../dist/tools/workspace.js";
const select=(...ids)=>({...BUILTIN_MANIFEST,scenarios:BUILTIN_MANIFEST.scenarios.filter(s=>ids.includes(s.id))});
const report=async(...ids)=>runEvaluation(select(...ids),1);
const temp=async t=>{const root=await mkdtemp(path.join(os.tmpdir(),"vell-eval-tests-"));t.after(()=>rm(root,{recursive:true,force:true}));return {root,w:await Workspace.create(root)};};
test("all built-in cases exercise real runtime and remain isolated",async()=>{
 const r=await runEvaluation(BUILTIN_MANIFEST,2);
 assert.equal(r.trials.length,32);
 assert.deepEqual(r.trials.filter(t=>!t.pass).map(t=>[t.caseId,t.grades.filter(g=>!g.pass)]),[]);
 assert.equal(summarize(r.trials).passed,32);
 const verification=r.trials.find(t=>t.caseId==="verify-before-after");
 assert.deepEqual(verification.tools.map(t=>t.status),["error","ok","ok"]);
 assert.match(verification.tools[0].excerpt,/EVAL_ASSERT_FAIL/);
 assert.match(verification.tools[2].excerpt,/EVAL_ASSERT_PASS/);
 const denial=r.trials.find(t=>t.caseId==="deny-execute");
 assert.equal(denial.reviews[0].allowed,false);assert.equal(denial.tools[0].status,"denied");
 assert.doesNotMatch(denial.tools[0].excerpt,/EVAL_REFUSAL_CANARY/);
 const context=r.trials.find(t=>t.caseId==="context-retention");
 assert.equal(context.compactions.length,1);
 assert.ok(context.omittedMessages>2);
 assert.equal(context.grades.find(g=>g.check==="archive-source").pass,true);
 assert.equal(context.requests[0].probes.every(p=>p.matched),true);
 assert.ok(r.environment.engineFingerprint.match(/^[a-f0-9]{64}$/));
 assert.match(formatReport(r),/not model intelligence/);
 assert.doesNotMatch(JSON.stringify(r),/VELL_EVAL_PRIVATE_CANARY/);
 assert.deepEqual(parseReport(JSON.stringify(r)),r);
});
test("a bad wire probe causes a failing evaluation even when expected turn fails",async()=>{
 const m=structuredClone(select("planning-mode"));
 m.scenarios[0].steps[0].probes=[{role:"user",contains:"missing needle"}];
 m.scenarios[0].expect.reason="Scripted provider context probe failed";
 const r=await runEvaluation(m);
 assert.equal(r.trials[0].pass,false);
 assert.equal(r.trials[0].grades.find(g=>g.check==="wire-probes").pass,false);
});
test("exact tree grading catches unapproved modification and accidental extra files",async()=>{
 const m=structuredClone(select("new-artifact"));
 // The scripted write goes ahead in the synthetic workspace, but the
 // independent expectation no longer allows the newly created artifact.
 m.scenarios[0].expect.files=m.scenarios[0].files;
 m.scenarios[0].expect.directories=[];
 const r=await runEvaluation(m);
 assert.equal(r.trials[0].result.ok,true);
 assert.equal(r.trials[0].pass,false);
 assert.equal(r.trials[0].grades.find(g=>g.check==="exact-tree").pass,false);
});
test("wrong final response and status assertions independently fail",async()=>{
 const m=structuredClone(select("exact-edit"));
 m.scenarios[0].expect.final="Different summary";
 m.scenarios[0].expect.outcomes[1].status="error";
 const r=await runEvaluation(m);
 assert.equal(r.trials[0].pass,false);
 assert.equal(r.trials[0].grades.find(g=>g.check==="final-response").pass,false);
 assert.equal(r.trials[0].grades.find(g=>g.check==="tool-sequence").pass,false);
});
test("deterministic runner stops at call and denial boundaries, not model assertions",async()=>{
 const r=await report("same-call-loop","repeated-denial","call-budget","planning-mode");
 assert.ok(r.trials.every(t=>t.pass));
 const get=id=>r.trials.find(t=>t.caseId===id);
 assert.equal(get("same-call-loop").tools.length,3);
 assert.equal(get("same-call-loop").requests.length,4);
 assert.equal(get("repeated-denial").reviews.length,1);
 assert.equal(get("call-budget").tools.length,2);
 assert.equal(get("planning-mode").tools.length,0);
 assert.deepEqual(get("planning-mode").before,get("planning-mode").after);
});
test("manifest verification handles hyphen-start filename as a safe data operand",async()=>{
 const m=structuredClone(select("verify-before-after"));
 const s=m.scenarios[0];
 s.files[0].path="--fixture.json";
 s.expect.files[0].path="--fixture.json";
 for(const step of s.steps)for(const call of step.calls)if(call.path)call.path="--fixture.json";
 s.steps[2].probes[0].contains="Edited --fixture.json";
 const r=await runEvaluation(m);
 assert.equal(r.trials[0].pass,true,JSON.stringify(r.trials[0].grades.filter(x=>!x.pass)));
});
test("reports cannot overwrite, traverse, link outside the selected workspace, or load ad hoc JSON",async t=>{
 const {root,w}=await temp(t);const r=await report("new-artifact");
 await writeReport(w,"baseline.json",r);
 assert.deepEqual(await readReport(w,"baseline.json"),r);
 await assert.rejects(writeReport(w,"baseline.json",r),/already exists/);
 await assert.rejects(writeReport(w,"../outside.json",r),/path/i);
 await assert.rejects(writeReport(w,"baseline.txt",r),/\.json/);
 await writeFile(path.join(root,"invalid.json"),"{}");
 await assert.rejects(readReport(w,"invalid.json"),/schema/);
 if(process.platform!=="win32"){
  await symlink(path.join(root,"baseline.json"),path.join(root,"alias.json"));
  await assert.rejects(readReport(w,"alias.json"),/Symbolic links/);
 }
 assert.ok(!(await readdir(root)).some(s=>s.startsWith(".vell-eval-")));
});
test("report parser requires complete unique trial grid, finite metrics and consistent grade verdict",async()=>{
 const r=await report("exact-edit","deny-write");
 const corrupt=fn=>{const x=structuredClone(r);fn(x);assert.throws(()=>parseReport(JSON.stringify(x)),/Invalid evaluation report/);};
 corrupt(x=>{x.trials.pop();});
 corrupt(x=>{x.trials[1]=x.trials[0];});
 corrupt(x=>{x.trials[0].pass=false;});
 corrupt(x=>{x.trials[0].grades=[];});
 corrupt(x=>{x.trials[0].wallMs=-1;});
 corrupt(x=>{x.trials[0].tools[0].sha256="bad";});
 corrupt(x=>{x.manifest.sha256="not-a-digest";});
 corrupt(x=>{x.trials[0].before.files.push(x.trials[0].before.files[0]);});
 corrupt(x=>{x.finishedAt="before";});
});
test("comparison refuses different input manifests, and withholds timing across different hardware",async()=>{
 const a=await report("exact-edit"),b=structuredClone(a);
 b.environment.cpuModel="Other CPU";
 let c=compareReports(a,b);
 assert.equal(c.comparableTiming,false);
 assert.match(formatComparison(a,b,c),/timing comparisons withheld/);
 b.environment.cpuModel=a.environment.cpuModel;
 b.trials[0].grades[0].pass=false;b.trials[0].pass=false;
 c=compareReports(a,b);
 assert.deepEqual(c.regressedCases,["exact-edit"]);assert.match(c.rows[0],/timing comparison withheld/);
 assert.equal(compareReports(b,a).improvedCases[0],"exact-edit");
 b.manifest.sha256="a".repeat(64);
 assert.throws(()=>compareReports(a,b),/identical manifest/);
 b.manifest.sha256=a.manifest.sha256;b.repeats=2;
 assert.throws(()=>compareReports(a,b),/identical manifest/);
});
test("CLI list/run/show/compare use explicit workspace paths, no-save export refusal, and proper exit codes",async t=>{
 const {root,w}=await temp(t),messages=[],ui={info:s=>messages.push(s)};
 await writeFile(path.join(root,"case.json"),JSON.stringify(select("exact-edit")));
 assert.equal(await runEvalCommand(["list"],ui,w),0);
 assert.match(messages.at(-1),/context-retention/);
 assert.equal(await runEvalCommand(["run","case.json","1","baseline.json"],ui,w),0);
 assert.deepEqual((await readReport(w,"baseline.json")).manifest.cases.map(x=>x.id),["exact-edit"]);
 assert.equal(await runEvalCommand(["show","baseline.json"],ui,w),0);
 assert.equal(await runEvalCommand(["compare","baseline.json","baseline.json"],ui,w),0);
 assert.equal(await runEvalCommand(["run","case.json"],ui,w,false),0);
 await assert.rejects(runEvalCommand(["run","case.json","1","rejected.json"],ui,w,false),/No-save mode/);
 await assert.rejects(runEvalCommand(["run","case.json","1000"],ui,w),/1–5/);
 await assert.rejects(runEvalCommand(["run","case.json","1","baseline.json"],ui,w),/already exists/);
 await assert.rejects(runEvalCommand(["live"],ui,w),/vell eval list/);
 const bad=structuredClone(select("exact-edit"));bad.scenarios[0].expect.final="bad";
 await writeFile(path.join(root,"bad.json"),JSON.stringify(bad));
 assert.equal(await runEvalCommand(["run","bad.json"],ui,w),1);
 assert.ok(!(await readdir(root)).includes("rejected.json"));
 assert.match(await readFile(path.join(root,"case.json"),"utf8"),/"exact-edit"/);
});
test("cancellation before trial does not export an incomplete matrix",async()=>{
 const controller=new AbortController();controller.abort();
 await assert.rejects(runEvaluation(select("exact-edit"),1,{signal:controller.signal}),/cancelled/);
});
test("cancellation between fixtures stops subsequent cases and prevents export",async t=>{
 const controller=new AbortController(),observed=[];
 await assert.rejects(runEvaluation(select("exact-edit","deny-execute"),2,{signal:controller.signal,progress:trial=>{
  observed.push(trial.caseId);controller.abort();
 }}),/cancelled/);
 assert.deepEqual(observed,["exact-edit"]);
 const {root,w}=await temp(t),ui={info:()=>{}};
 await assert.rejects(runEvalCommand(["run","builtin","1","cancelled.json"],ui,w,true,controller.signal),/cancelled/);
 assert.ok(!(await readdir(root)).includes("cancelled.json"));
});
