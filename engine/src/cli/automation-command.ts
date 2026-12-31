import type {Terminal} from "../ui/terminal.js";
import type {Workspace} from "../tools/workspace.js";
import {AutomationStore} from "../automation/store.js";
import {parseSchedule,describeSchedule,utcIso} from "../automation/schedule.js";
import {AUTOMATION_LIMITS as L,parseAction,type Job,type Run} from "../automation/types.js";
import {runDue} from "../automation/runner.js";

export type AutomationCommandOptions={save?:boolean;stateDir?:string;signal?:AbortSignal};
type AutomationUI=Pick<Terminal,"info"|"approve"|"interactive">;
export const AUTOMATION_HELP=[
  "vell automation list",
  "vell automation add <name> <schedule> inspect",
  "vell automation add <name> <schedule> verify <check> [check...]",
  "vell automation show <id>",
  "vell automation pause|resume|cancel <id>",
  "vell automation due",
  "vell automation run-due [id]",
  "vell automation recover",
  "Schedules: once:YYYY-MM-DDTHH:MM:SSZ, every:15m, daily:09:00, weekly:mon,wed@09:00",
  "Calendar times are UTC. No background worker; run-due requires interactive approval."
].join("\n");

function line(j:Job){
  return j.id+" · "+j.name+" · "+j.state+" · "+describeSchedule(j.schedule)+" · "+(j.nextAt===null?"no remaining occurrence":"next "+utcIso(j.nextAt));
}
function showRun(r:Run,detail=false){
  return r.id+" · "+utcIso(r.at)+" · "+r.status+" · "+r.missed+" missed coalesced"+
    (r.finishedAt===null?" · lease expires "+utcIso(r.expiresAt):" · finished "+utcIso(r.finishedAt))+
    (r.evidence?"\n  "+r.evidence.summary+(detail?"\n  "+JSON.stringify(r.evidence.facts):""):"");
}
function expectCount(values:string[],n:number){if(values.length!==n)throw Error(AUTOMATION_HELP);}
export async function runAutomationCommand(
  values:string[],ui:AutomationUI,workspace:Workspace,options:AutomationCommandOptions={}
):Promise<number>{
  const [verb="list",...args]=values;
  if(verb==="help"){expectCount(args,0);ui.info(AUTOMATION_HELP);return 0;}
  const readOnly=["list","show","due"].includes(verb);
  if(!readOnly&&!["add","pause","resume","cancel","run-due","recover"].includes(verb))throw Error(AUTOMATION_HELP);
  if(!readOnly&&options.save===false)throw Error("No-save mode refuses automation changes or execution");
  // Validate syntax and approval availability before opening writable state.
  if(["list","due","recover"].includes(verb))expectCount(args,0);
  if(["show","pause","resume","cancel"].includes(verb))expectCount(args,1);
  if(verb==="run-due"&&args.length>1)throw Error(AUTOMATION_HELP);
  if((verb==="run-due"||verb==="recover")&&!ui.interactive)throw Error("An interactive terminal is required for this automation action");
  const add=verb==="add"?(()=>{
    if(args.length<3)throw Error(AUTOMATION_HELP);
    return {name:args[0]!,schedule:parseSchedule(args[1]!,Date.now()),action:parseAction(args[2]!,args.slice(3))};
  })():null;
  await workspace.verifyRoot();
  const store=await AutomationStore.open(workspace.root,{readOnly,...(options.stateDir?{stateDir:options.stateDir}:{})});
  if(!store){ui.info("No automation ledger for this workspace.");return verb==="show"?1:0;}
  try{
    if(add){
      const created=store.add(add.name,add.schedule,add.action);
      ui.info("Saved locally · "+line(created)+"\nRun manually with vell automation run-due "+created.id.slice(0,8)+".");
      return 0;
    }
    if(verb==="list"){
      const jobs=store.list(),running=store.running(),byJob=new Map(running.map(r=>[r.jobId,r]));
      ui.info(jobs.length?jobs.map(j=>{
        const active=byJob.get(j.id);
        return line(j)+(active?" · active lease "+active.id.slice(0,8)+" until "+utcIso(active.expiresAt):"");
      }).join("\n"):"No automation jobs.");
      return 0;
    }
    if(verb==="show"){
      const {job,runs}=store.show(store.resolve(args[0]!));
      ui.info(line(job)+"\nAction: "+JSON.stringify(job.action)+"\n"+
        (runs.length?runs.map(r=>showRun(r,true)).join("\n"):"No recorded runs."));
      return 0;
    }
    if(verb==="due"||verb==="run-due"){
      const selected=args.length?store.resolve(args[0]!):undefined;
      const due=store.due().filter(x=>!selected||x.job.id===selected);
      if(!due.length){ui.info("No due unclaimed occurrences.");return 0;}
      if(verb==="due"){
        ui.info(due.map(d=>d.job.id.slice(0,8)+" · "+d.job.name+" · "+utcIso(d.at)+" · "+d.missed+" missed coalesced").join("\n"));
        return 0;
      }
      let code=0;
      if(due.length>L.dueBatch)ui.info("This invocation reviews at most "+L.dueBatch+" due jobs.");
      for(const d of due.slice(0,L.dueBatch)){
        if(options.signal?.aborted){code=2;break;}
        const result=await runDue(store,d,workspace,ui.approve,{...(options.signal?{signal:options.signal}:{}),onStatus:message=>ui.info(message)});
        if(result.kind==="finished"){
          ui.info(showRun(result.run));
          if(result.run.status!=="passed")code=Math.max(code,result.run.status==="failed"?1:2);
        }else{
          ui.info(d.job.name+" · "+(result.kind==="changed"?"Due occurrence changed; review again":result.kind==="denied"?"Not approved; remains due":"Cancelled before claim"));
          code=Math.max(code,2);
        }
      }
      return code;
    }
    if(verb==="recover"){
      const expired=store.expired();
      if(!expired.length){ui.info("No expired automation leases.");return 0;}
      const approved=await ui.approve({
        title:"Recover expired automation claims",
        detail:expired.map(r=>r.id+" · "+utcIso(r.at)+" · lease expired "+utcIso(r.expiresAt)).join("\n")+
          "\nMark the selected occurrences interrupted and pause their jobs. Work may have run already. No retry, termination or cleanup occurs. Inspect any surviving processes before resuming.",
        risk:"write"
      },options.signal);
      if(!approved||options.signal?.aborted){ui.info("Recovery cancelled; no changes.");return 2;}
      const recovered=store.recover(expired.map(r=>r.id));
      ui.info(recovered.length?recovered.map(r=>showRun(r)).join("\n"):"No matching expired claims remain.");
      return 0;
    }
    const job=store.resolve(args[0]!);
    if(verb==="resume"){
      // A recovered job can have unknown side effects. Resume is explicit,
      // never an implicit consequence of recovering the lease.
      const previous=store.show(job);
      if(previous.runs.some(r=>r.status==="interrupted")){
        if(!ui.interactive)throw Error("An interrupted job needs interactive resume approval");
        const yes=await ui.approve({title:"Resume interrupted automation",detail:line(previous.job)+"\nConfirm surviving processes and uncertain side effects have been inspected. Future due occurrences can run after their own review. Interrupted occurrences are never retried.",risk:"write"},options.signal);
        if(!yes||options.signal?.aborted)return 2;
      }
    }
    const changed=store.transition(job,verb==="pause"?"paused":verb==="resume"?"active":"cancelled");
    ui.info(line(changed));return 0;
  }finally{store.close();}
}
