import type {Workspace} from "../tools/workspace.js";
import type {Approve,Emit} from "../core/types.js";
import {type OperatorName,validateOperatorArguments} from "./operator-grammar.js";
export type OperatorUI={interactive:boolean;info(text:string):void;approve:Approve;event:Emit;setAbort?(controller:AbortController|undefined):void};
export async function runOperatorCommand(command:OperatorName,values:string[],ui:OperatorUI,workspace:Workspace,save:boolean,signal?:AbortSignal):Promise<number>{
 validateOperatorArguments(command,values);
 if(signal?.aborted)throw Error("Operator command cancelled");
 switch(command){
  case "memory":return await (await import("./memory-command.js")).runMemoryCommand(values,ui,workspace,save);
  case "automation":return await (await import("./automation-command.js")).runAutomationCommand(values,ui,workspace,{save,...(signal?{signal}:{})});
  case "worktree":return await (await import("./worktree-command.js")).runWorktreeCommand(values,ui,workspace,save);
  case "route":return await (await import("./route-command.js")).runRouteCommand(values,ui,workspace,save);
  case "skillpack":return await (await import("./skillpack-command.js")).runSkillpackCommand(values,ui,workspace,save);
  case "eval":return await (await import("./eval-command.js")).runEvalCommand(values,ui,workspace,save,signal);
  case "policy":return await (await import("./policy-command.js")).runPolicyCommand(values,ui,workspace,save);
  case "changes":return await (await import("./changes-command.js")).runChangesCommand(values,ui,workspace,{save,...(signal?{signal}:{})});
  case "brief":return await (await import("./brief-command.js")).runBriefCommand(values,ui,workspace,signal);
 }
}
