import type {Approve} from "../core/types.js";
import type {Workspace} from "../tools/workspace.js";
import {safeTerminal} from "../core/limits.js";
import {WorkbenchService,type WorkbenchStatus} from "../worktrees/service.js";

export interface WorktreeUI{interactive:boolean;info(text:string):void;approve:Approve;setAbort?(controller:AbortController|undefined):void}
const help="vell worktree create [objective] | list | status ID | path ID | diff ID | promote ID | cancel ID | recover ID | remove ID\nPersistent detached Git task workbenches outside the original project. Mutations require interactive approval; only one clean reviewed text commit can be promoted. No remote push.";
function displayStatus(s:WorkbenchStatus):string{
 const r=s.record;
 return ["Workbench "+r.id+" · "+r.phase,r.objective||"(untitled)",s.directory,
  "Baseline: "+r.branch+" @ "+r.base, "Original: "+(s.originalBranch??"(detached)")+" @ "+s.originalHead+(s.baselineMatches?" · baseline unchanged":" · differs from baseline"),
  "Git registration: "+(s.registration?"present":"absent"),...(s.candidateHead?["Workbench HEAD: "+(s.candidateBranch??"(detached)")+" @ "+s.candidateHead]:[]),
  ...(s.changes?s.changes.length?["Local workbench changes (includes ignored files):",...s.changes.map(c=>"  "+c)]:["No local workbench changes."]:[]),
  ...(r.promotedHead?["Promotion recorded: "+r.promotedHead]:[]),...(s.problem?["Needs attention: "+s.problem]:[])].join("\n");
}
export async function runWorktreeCommand(values:string[],ui:WorktreeUI,workspace:Workspace,save=true):Promise<number>{
 const [action,...args]=values;
 if(!action||action==="help"||action==="--help"){ui.info(help);return 0;}
 if(!save)throw Error("Persistent workbenches are unavailable with --no-save");
 const mutations=new Set(["create","promote","cancel","recover","remove"]);
 if(action!=="create"&&action!=="list"&&args.length!==1||action==="list"&&args.length)throw Error(help);
 if(mutations.has(action)&&!ui.interactive)throw Error("Workbench mutations require an interactive approval terminal");
 const controller=new AbortController(),cancel=()=>controller.abort();
 process.once("SIGINT",cancel);ui.setAbort?.(controller);
 const service=new WorkbenchService(workspace,{signal:controller.signal});
 try{
  if(action==="list"){
   const rows=await service.list();
   ui.info(safeTerminal(rows.length?rows.map(row=>row.id+" · "+(row.record?.phase??"unreadable")+" · "+(row.record?.objective??row.error??"")).join("\n"):"No workbenches for this project."));
   return 0;
  }
  if(action==="status"){ui.info(safeTerminal(displayStatus(await service.inspect(args[0]!))));return 0;}
  if(action==="path"){ui.info(await service.path(args[0]!));return 0;}
  if(action==="diff"){ui.info(await service.diff(args[0]!));return 0;}
  if(!mutations.has(action))throw Error(help);
  const r=action==="create"?await service.create(args.join(" "),ui.approve):
   action==="promote"?await service.promote(args[0]!,ui.approve):
   action==="cancel"?await service.cancel(args[0]!,ui.approve):
   action==="recover"?await service.recover(args[0]!,ui.approve):
   await service.remove(args[0]!,ui.approve);
  if(!r){ui.info("Operation denied; workbench changes were not applied.");return 1;}
  ui.info("Workbench "+r.id+" · "+r.phase);
  if(r.phase==="ready")ui.info("Open the isolated directory in a new terminal and run vell there:\n"+await service.path(r.id)+"\nCommit task changes with local Git, then return to the original project and run vell worktree diff "+r.id);
  if(r.phase==="promoted")ui.info("Local commit promoted. Nothing was published remotely.");
  if(r.phase==="removed")ui.info("Clean checkout removed; ownership record retained.");
  if(r.phase==="cancelled")ui.info("All work preserved. Use recover to reactivate.");
  return 0;
 }finally{process.removeListener("SIGINT",cancel);ui.setAbort?.(undefined);}
}
