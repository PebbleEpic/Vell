import type {Terminal} from "../ui/terminal.js";
import type {Workspace} from "../tools/workspace.js";
import {ChangeJournal} from "../changes/journal.js";
import {observe} from "../changes/snapshot.js";
import type {ChangeRecord,ObservedState} from "../changes/model.js";
export type ChangesCommandOptions={save?:boolean;stateDir?:string;signal?:AbortSignal};
type UI=Pick<Terminal,"info"|"approve"|"interactive">;
const HELP="vell changes list | show <id> | plan <id> | reconcile <id>\nReconcile observes exact hashes and releases an unresolved journal only after review; it never modifies project files.";
function line(r:ChangeRecord){return r.id+" · "+r.state+" · "+r.files.length+" files · "+new Date(r.startedAt).toISOString();}
function format(r:ChangeRecord,live?:ObservedState[]){
  return line(r)+"\n"+r.files.map((f,i)=>"  "+f.path+" · "+f.state+
    (f.observation?" · recorded "+f.observation:"")+(live?" · observed now "+live[i]?.observation:"")+
    "\n    before "+f.beforeHash+"\n    after  "+f.afterHash+(f.observedHash?"\n    recorded "+f.observedHash:"")+(live?.[i]?.observedHash?"\n    current  "+live[i]!.observedHash:"")).join("\n");
}
async function observations(workspace:Workspace,r:ChangeRecord):Promise<ObservedState[]>{
  const out:ObservedState[]=[];for(const f of r.files)out.push(await observe(workspace,f));return out;
}
export async function runChangesCommand(values:string[],ui:UI,workspace:Workspace,options:ChangesCommandOptions={}):Promise<number>{
  const [verb="list",...args]=values;
  if(verb==="help"&&args.length===0){ui.info(HELP);return 0;}
  if(verb==="plan"&&args.length===1)return await (await import("./change-plan-command.js")).runChangePlanCommand(values,ui,workspace,options);
  if(!["list","show","reconcile"].includes(verb)||args.length!==(verb==="list"?0:1))throw Error(HELP);
  if(verb==="reconcile"&&options.save===false)throw Error("No-save mode refuses journal reconciliation");
  if(verb==="reconcile"&&!ui.interactive)throw Error("Interactive terminal required to reconcile a change set");
  // Read-only inspection never creates a ledger. Reconciliation only opens
  // writable state after the initial record exists.
  const read=await ChangeJournal.open(workspace,{readOnly:true,...(options.stateDir?{stateDir:options.stateDir}:{})});
  if(!read){ui.info("No multi-file change-set ledger for this workspace.");return verb==="list"?0:1;}
  let expected:ChangeRecord|undefined;
  try{
    if(verb==="list"){
      const records=read.list();ui.info(records.length?records.map(line).join("\n"):"No change sets recorded.");return 0;
    }
    expected=read.get(read.resolve(args[0]!));
    if(verb==="show"){
      ui.info(format(expected,await observations(workspace,expected)));return 0;
    }
    if(!read.canReconcile(expected))throw Error("Record is resolved, or its original process is still alive; reconciliation refused");
  }finally{read.close();}
  if(!expected)throw Error("Missing change-set record");
  const seen=await observations(workspace,expected);
  if(options.signal?.aborted)return 2;
  const allow=await ui.approve({title:"Reconcile change-set journal",
    detail:format(expected,seen)+"\nOnly acknowledge the observed file hashes and unblock future multi-file changes. No project files will be rewritten. The historical effects remain uncertain; inspect source changes manually before proceeding.",risk:"write"},options.signal);
  if(!allow||options.signal?.aborted)return 2;
  const store=await ChangeJournal.open(workspace,{...(options.stateDir?{stateDir:options.stateDir}:{})});
  if(!store)throw Error("Change-set ledger missing");
  try{
    const current=await observations(workspace,expected);
    if(JSON.stringify(current)!==JSON.stringify(seen)||options.signal?.aborted)throw Error("Observed file state changed during review; reconcile again");
    const final=store.reconcile(expected,current);
    ui.info(format(final));return 0;
  }finally{store.close();}
}
