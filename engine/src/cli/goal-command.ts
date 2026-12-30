import type {Config} from "../core/config.js";
import {readConfig,redactor} from "../core/config.js";
import type {Approve,Emit} from "../core/types.js";
import {makeProvider} from "../providers/index.js";
import type {Workspace} from "../tools/workspace.js";
import {GoalStore,goalTotals,type GoalRecord} from "../core/goal-store.js";
import {runGoal,requestGoalControl,retryGoalStage} from "../core/goal-runtime.js";
import {builtinWorkflow,BUILTIN_WORKFLOWS,validateWorkflow} from "../core/workflow.js";
import {safeTerminal} from "../core/limits.js";
export interface GoalUI{interactive:boolean;info(text:string):void;approve:Approve;event:Emit;setAbort?(controller:AbortController|undefined):void}
const HELP="vell goals list|create OBJECTIVE|start OBJECTIVE|import PROJECT_RELATIVE_JSON|show ID|run ID|resume ID|pause ID|cancel ID|retry ID STAGE|recover ID|export ID\nUse an 8+ hexadecimal unique prefix or the full goal ID. JSON workflows are reviewed and saved, never automatically executed. See goals templates for built-in workflows.\ncreate only saves; start creates then requests approval to run.";
const short=(id:string)=>id.slice(0,8);
function uniquePrefix(id:string,rows:GoalRecord[]):string{const compact=id.replaceAll("-","");for(let n=8;n<=compact.length;n++)if(rows.filter(r=>r.id.replaceAll("-","").startsWith(compact.slice(0,n))).length===1)return compact.slice(0,n);return id;}
const requiresTerminal=(ui:GoalUI)=>{if(!ui.interactive)throw Error("This action requires an interactive approval terminal");};
function describe(g:GoalRecord):string{
 const t=goalTotals(g),lines=[g.workflow.title+" · "+short(g.id)+" · "+g.status,g.workflow.objective,
  "Budget reservations: "+t.attempts+"/"+g.workflow.budget.maxStageRuns+" attempts · "+t.reservedTokens+"/"+g.workflow.budget.maxReportedTokens+" tokens · "+Math.round(t.reservedWallMs/1000)+"/"+Math.round(g.workflow.budget.maxWallMs/1000)+" seconds",
  "Reported provider usage: "+t.reportedInput+" input / "+t.reportedOutput+" output tokens; missing provider usage is not inferred.",
  "Acceptance: "+g.workflow.acceptance.join("; "),...(g.reason?["Status: "+g.reason]:[])];
 for(const stage of g.stages){
  const spec=g.workflow.stages.find(x=>x.id===stage.id)!,a=stage.attempts.at(-1);
  lines.push("  "+stage.id+" · "+stage.status+" · "+spec.mode+" · "+stage.attempts.length+" attempt(s)"+(spec.dependsOn.length?" · after "+spec.dependsOn.join(", "):""));
  if(a?.summary)lines.push("    Model report (not independent proof): "+a.summary);
  if(a?.changedPaths.length)lines.push("    Recorded approved edits: "+a.changedPaths.join(", ")+" (other effects may exist)");
  for(const c of a?.checks??[])lines.push("    Verification "+c.status+" · "+JSON.stringify(c.argv)+(c.exitCode!==undefined?" · exit "+String(c.exitCode):""));
  if(a?.status==="completed"&&!a.checks.length)lines.push("    Turn completed; no declared independent executable check.");
  if(stage.reason)lines.push("    "+stage.reason);
 }
 return safeTerminal(lines.join("\n"));
}
export async function runGoalCommand(values:string[],ui:GoalUI,workspace:Workspace,config?:Config,save=true):Promise<number>{
 const [action,...args]=values;
 if(!action||action==="help"){ui.info(HELP);return 0;}
 if(action==="templates"){if(args.length)throw Error(HELP);ui.info(BUILTIN_WORKFLOWS.map(w=>w.id+" · "+w.label).join("\n"));return 0;}
 if(!save)throw Error("Persistent goals are unavailable with --no-save");
 const store=await GoalStore.open(workspace.root);
 if(action==="list"){if(args.length)throw Error(HELP);const rows=await store.list();ui.info(rows.length?rows.map(g=>uniquePrefix(g.id,rows)+" · "+g.status+" · "+g.stages.filter(s=>s.status==="completed").length+"/"+g.stages.length+" turns · "+g.workflow.title).join("\n"):"No saved goals.");return 0;}
 let goalId:string|undefined,selected=config;
 if(action==="create"||action==="start"){
  if(action==="start"){requiresTerminal(ui);selected??=readConfig();if(!selected.model)throw Error("Choose an exact provider model first");}
  const objective=args.join(" ").trim();if(!objective)throw Error("Provide an objective");
  const g=await store.create(builtinWorkflow(selected?redactor(selected.key)(objective):objective));ui.info("Goal created · "+short(g.id)+" · "+g.workflow.title);
  if(action==="create"){ui.info("Saved only; run "+short(g.id)+" to review and execute.");return 0;}goalId=g.id;
 }else if(action==="template"){
  if(args.length<2)throw Error("Use vell goals template TEMPLATE OBJECTIVE");
  const g=await store.create(builtinWorkflow(args.slice(1).join(" "),args[0]!));ui.info("Goal created · "+short(g.id));return 0;
 }else if(action==="import"){
  requiresTerminal(ui);if(args.length!==1)throw Error("Use vell goals import PROJECT_RELATIVE_JSON");
  const workflow=validateWorkflow(JSON.parse(await workspace.read(args[0]!,48*1024)));
  if(!await ui.approve({title:"Save imported workflow",detail:JSON.stringify(workflow,null,2)+"\nUntrusted imported configuration. Saving does not execute it. Every stage and consequential tool/check requires review.",risk:"read"}))return 1;
  const g=await store.create(workflow);ui.info("Workflow saved · "+short(g.id)+" · no actions executed");return 0;
 }else{
  if(!args[0]||args.length!==(action==="retry"?2:1))throw Error(HELP);
  goalId=await store.resolve(args[0]);
  if(action==="show"||action==="progress"){ui.info(describe(await store.load(goalId)));return 0;}
  if(action==="export"){ui.info(JSON.stringify((await store.load(goalId)).workflow,null,2));return 0;}
  if(action==="pause"||action==="cancel"){ui.info(await requestGoalControl(store,goalId,action));return 0;}
  if(action==="retry"){requiresTerminal(ui);const g=await retryGoalStage(store,goalId,args[1]!,ui.approve);ui.info(g.reason??"Stage requeued.");return 0;}
  if(action==="recover"){
    requiresTerminal(ui);if(!await ui.approve({title:"Recover interrupted goal",detail:"Only a confirmed stopped process's stale lease can be removed. Unfinished effects are unknown and will never be replayed automatically. Inspect the workspace and explicitly retry affected stages.",risk:"write"}))return 1;
    ui.info(describe(await store.recover(goalId)));return 0;
  }
  if(action!=="run"&&action!=="resume")throw Error(HELP);
 }
 requiresTerminal(ui);selected??=readConfig();if(!selected.model)throw Error("Choose an exact provider model first");
 const controller=new AbortController(),cancel=()=>controller.abort();process.once("SIGINT",cancel);ui.setAbort?.(controller);
 try{
  const r=await runGoal({store,workspace,goalId:goalId!,provider:makeProvider(selected),approve:ui.approve,emit:ui.event,signal:controller.signal,redact:redactor(selected.key),onProgress:e=>ui.info((e.stageId?e.stageId+" · ":"")+e.detail)});
  ui.info(describe(r.goal));return r.ok?0:1;
 }finally{ui.setAbort?.(undefined);process.removeListener("SIGINT",cancel);}
}
