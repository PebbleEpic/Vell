import {asObject,byteLength} from "./limits.js";
import type {TurnBudget} from "./budgets.js";
export type GoalMode="code"|"plan"|"read-only";
export type GoalBudget={maxStageRuns:number;maxReportedTokens:number;maxWallMs:number};
export type GoalStage={id:string;title:string;task:string;mode:GoalMode;dependsOn:string[];budget:TurnBudget;verify:string[][]};
export type Workflow={version:1;title:string;objective:string;acceptance:string[];budget:GoalBudget;stages:GoalStage[]};
const defaults:TurnBudget={maxSteps:16,maxCalls:32,maxReportedTokens:50000,maxWallMs:300000};
export const stageIdPattern=/^[a-z][a-z0-9_-]{0,47}$/u;
const controls=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;
function keys(o:Record<string,unknown>,allowed:string[],label:string){if(Object.keys(o).some(k=>!allowed.includes(k)))throw Error("Unknown "+label+" field");}
export function workflowText(value:unknown,max:number,label:string):string{
 if(typeof value!=="string"||!value.trim()||byteLength(value)>max||controls.test(value))throw Error("Invalid "+label);return value;
}
function integer(value:unknown,lo:number,hi:number,def:number,label:string):number{
 if(value===undefined)return def;if(typeof value!=="number"||!Number.isSafeInteger(value)||value<lo||value>hi)throw Error("Invalid "+label);return value;
}
function verifyArgv(raw:unknown):string[]{
 if(!Array.isArray(raw)||raw.length<1||raw.length>64)throw Error("Invalid verification argv");
 return raw.map((x,i)=>{const s=workflowText(x,4096,"verification argument");if(/[\r\n]/u.test(s)||(!i&&!s.trim()))throw Error("Invalid verification argv");return s;});
}
function stageBudget(raw:unknown):TurnBudget{
 const o=raw===undefined?{}:asObject(raw);keys(o,["maxSteps","maxCalls","maxReportedTokens","maxWallMs"],"stage budget");
 return {maxSteps:integer(o.maxSteps,1,32,defaults.maxSteps,"stage step budget"),
  maxCalls:integer(o.maxCalls,1,64,defaults.maxCalls,"stage tool budget"),
  maxReportedTokens:integer(o.maxReportedTokens,1,250000,defaults.maxReportedTokens,"stage token budget"),
  maxWallMs:integer(o.maxWallMs,1000,1800000,defaults.maxWallMs,"stage time budget")};
}
export function validateWorkflow(raw:unknown):Workflow{
 const o=asObject(raw);keys(o,["version","title","objective","acceptance","stages","budget"],"workflow");
 if(o.version!==1||!Array.isArray(o.stages)||o.stages.length<1||o.stages.length>16)throw Error("Workflow version or stage count invalid");
 if(byteLength(JSON.stringify(raw))>48*1024)throw Error("Workflow exceeds review size");
 const title=workflowText(o.title,160,"workflow title"),objective=workflowText(o.objective,8192,"objective");
 const acceptance=o.acceptance===undefined?[]:o.acceptance;if(!Array.isArray(acceptance)||acceptance.length>12)throw Error("Invalid acceptance checklist");
 const budgetRaw=o.budget===undefined?{}:asObject(o.budget);keys(budgetRaw,["maxStageRuns","maxReportedTokens","maxWallMs"],"goal budget");
 const budget={maxStageRuns:integer(budgetRaw.maxStageRuns,o.stages.length,32,Math.max(o.stages.length,24),"goal stage budget"),
  maxReportedTokens:integer(budgetRaw.maxReportedTokens,1,2000000,500000,"goal token budget"),
  maxWallMs:integer(budgetRaw.maxWallMs,1000,4*3600000,3600000,"goal time budget")};
 const ids=new Set<string>();
 const stages:GoalStage[]=o.stages.map(rawStage=>{
  const s=asObject(rawStage);keys(s,["id","title","task","mode","dependsOn","budget","verify"],"stage");
  if(typeof s.id!=="string"||!stageIdPattern.test(s.id)||ids.has(s.id))throw Error("Invalid/duplicate stage ID");ids.add(s.id);
  if(s.mode!=="code"&&s.mode!=="plan"&&s.mode!=="read-only")throw Error("Goal stages require code, plan or read-only mode; bypass disallowed");
  const deps=s.dependsOn===undefined?[]:s.dependsOn;
  if(!Array.isArray(deps)||deps.length>15||deps.some(d=>typeof d!=="string"||!stageIdPattern.test(d))||new Set(deps).size!==deps.length)throw Error("Invalid stage dependencies");
  const verify=s.verify===undefined?[]:s.verify;
  if(!Array.isArray(verify)||verify.length>4||(verify.length>0&&s.mode!=="code"))throw Error("Verification commands require code mode and at most four checks");
  return {id:s.id,title:workflowText(s.title,160,"stage title"),task:workflowText(s.task,8192,"stage task"),mode:s.mode,dependsOn:deps as string[],budget:stageBudget(s.budget),verify:verify.map(verifyArgv)};
 });
 for(const s of stages)for(const d of s.dependsOn)if(d===s.id||!ids.has(d))throw Error("Unknown or self dependency");
 // Verify the entire DAG before any run; choose deterministic declaration order.
 const checked=new Set<string>();while(checked.size<stages.length){const next=stages.find(s=>!checked.has(s.id)&&s.dependsOn.every(d=>checked.has(d)));if(!next)throw Error("Workflow dependency cycle");checked.add(next.id);}
 return {version:1,title,objective,acceptance:acceptance.map(a=>workflowText(a,1024,"acceptance criterion")),budget,stages};
}
export const BUILTIN_WORKFLOWS=[
 {id:"feature",label:"Feature development",inspect:"Inspect architecture, existing behavior and relevant constraints; cite paths and identify risks.",plan:"Propose a minimal implementation and concrete tests. Do not make changes.",implement:"Implement the approved objective incrementally. Review file changes and commands individually. Run appropriate reviewed tests when feasible and report actual results.",review:"Inspect actual code and verified evidence against the objective, identify unresolved failures and regressions."},
 {id:"bugfix",label:"Bug fix",inspect:"Reproduce or inspect evidence of the reported failure. Distinguish observed behavior from hypotheses.",plan:"Identify probable root cause and propose a minimal correction and regression case.",implement:"Repair the root cause, add a targeted regression test when appropriate, and request approval for relevant verification.",review:"Review the changes and actual test evidence; report gaps and unresolved errors."},
 {id:"review",label:"Code review",inspect:"Inspect the relevant implementation and diff; cite concrete paths.",plan:"Identify correctness, security, concurrency and regression risks and prioritize findings.",implement:null,review:"Produce a read-only evidence-backed review with actionable findings; do not claim tests ran."},
 {id:"explore",label:"Repository exploration",inspect:"Map relevant modules, dependencies, build entry points and conventions.",plan:"Organize findings around the objective and identify unanswered questions.",implement:null,review:"Summarize verified architecture, uncertainty and next steps without modifying files."},
 {id:"build",label:"Build repair",inspect:"Read actual build configuration, diagnostics and available logs; identify the earliest verified failure.",plan:"Propose a minimal root-cause fix and exact candidate build command. Do not execute.",implement:"Request approval for the minimal repair and actual build verification; do not hide compiler failures or disable checks.",review:"Inspect changed build files and real exit/log evidence; flag unverified platforms."},
 {id:"dependencies",label:"Dependency upgrade",inspect:"Identify declared and locked versions, project constraints and available version evidence; distinguish metadata from verified installed versions.",plan:"Plan narrowly scoped upgrades, compatibility checks and rollback. Do not invent versions.",implement:"Review each manifest/lockfile edit and package manager operation. Never silently install or run lifecycle scripts. Test approved changes.",review:"Check version consistency, lockfile diff, remaining compatibility risks and actual test output."},
 {id:"performance",label:"Performance optimization",inspect:"Locate hot paths and existing benchmark harnesses; report what baseline evidence exists.",plan:"Propose reproducible equivalent baseline/comparison measurements and bounded candidate optimizations.",implement:"Obtain approval to measure the baseline, make focused changes, and rerun the equivalent checks. Report actual measured values only.",review:"Evaluate measurement comparability, correctness, regressions and unmeasured costs."},
 {id:"ui",label:"UI implementation",inspect:"Inspect rendering entry points, design tokens, existing controls and accessibility behavior.",plan:"Propose responsive component changes and keyboard/reduced-motion verification.",implement:"Implement reviewed UI changes using existing rendering conventions. Use real tests or captures where available; do not fabricate screenshots.",review:"Inspect diff and actual interaction evidence; flag keyboard, resizing or platform gaps."},
 {id:"refactor",label:"Refactoring",inspect:"Map affected interfaces, callers, public behavior and tests.",plan:"Preserve behavioral contracts; propose a minimal refactor and regression checks.",implement:"Apply small reviewed edits preserving API and behavior; run approved regression checks.",review:"Compare contracts, caller compatibility, test evidence and unnecessary churn."},
 {id:"security",label:"Defensive security review",inspect:"Inspect locally authorized inputs, privilege boundaries, dependencies and existing defensive controls; no external targets.",plan:"Prioritize concrete evidence-backed defensive risks and safe remediation options; avoid exploiting real systems.",implement:null,review:"Report verified defensive findings, affected code and remediation/testing recommendations; no invented vulnerabilities."},
 {id:"tests",label:"Test generation",inspect:"Read behavior, existing test organization, edge cases and known regressions.",plan:"Define focused positive, negative and recovery cases with objective assertions.",implement:"Write reviewed deterministic tests using existing project conventions. Request approval to execute relevant tests and report actual outcomes.",review:"Inspect assertion quality, coverage of stated behavior and flaky or unverified cases."},
 {id:"documentation",label:"Documentation",inspect:"Read verified interfaces, commands and existing docs; identify outdated claims.",plan:"Plan accurate concise documentation and any examples to validate.",implement:"Edit reviewed documentation only unless the user explicitly requested related code changes. Verify examples when feasible.",review:"Cross-check docs against actual implementation and mark limitations accurately."},
 {id:"release",label:"Release preparation",inspect:"Inspect local changes, version metadata, packaging scripts, tests and previous changelog.",plan:"Prepare a bounded release checklist and candidate build/test commands.",implement:"Update reviewed release notes and package manifests and run only individually approved local build/check commands. Do not publish, push, deploy or contact release services.",review:"Review recorded local artifacts, actual verification output, remaining blockers and rollback considerations."},
] as const;
export function builtinWorkflow(objective:string,kind:string="feature"):Workflow{
 const w=BUILTIN_WORKFLOWS.find(x=>x.id===kind);if(!w)throw Error("Unknown built-in workflow");
 const clean=workflowText(objective,8192,"objective");
 const title=w.label+": "+clean.trim().replace(/\s+/gu," ").slice(0,110);
 const stages:Record<string,unknown>[]=[{id:"inspect",title:"Inspect",mode:"read-only",task:w.inspect},
  {id:"plan",title:"Plan",mode:"plan",task:w.plan,dependsOn:["inspect"]}];
 if(w.implement)stages.push({id:"implement",title:"Implement",mode:"code",task:w.implement,dependsOn:["plan"]});
 stages.push({id:"review",title:"Review",mode:"read-only",task:w.review,dependsOn:[w.implement?"implement":"plan"]});
 return validateWorkflow({version:1,title,objective:clean,stages,acceptance:["Address the original objective; distinguish any unverified acceptance criteria from actual evidence."]});
}
