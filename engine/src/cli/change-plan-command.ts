import type {Workspace} from "../tools/workspace.js";
import type {Terminal} from "../ui/terminal.js";
import {safeTerminal} from "../core/limits.js";
import {formatRecoveryPlan,planRecovery} from "../changes/recovery.js";
type Options={save?:boolean;stateDir?:string;signal?:AbortSignal};
/** Read-only even with --no-save. No ledger is created and no content is shown. */
export async function runChangePlanCommand(values:string[],ui:Pick<Terminal,"info">,workspace:Workspace,options:Options={}):Promise<number>{
  if(values.length!==2||values[0]!=="plan")throw Error("vell changes plan <id>");
  const report=await planRecovery(workspace,values[1]!,options);
  if(!report){ui.info("No multi-file change-set ledger for this workspace.");return 1;}
  ui.info(safeTerminal(formatRecoveryPlan(report)));return 0;
}
