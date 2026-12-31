/** Lightweight command shapes, imported by both lazy launcher and TUI.
 * Deeper validation occurs in the specific module before storage/effects.
 * No filesystem, SQLite or provider imports in this path. */
const operatorNames=["memory","automation","worktree","route","skillpack","eval","brief","policy","changes"] as const;
export type OperatorName=typeof operatorNames[number];
export const OPERATOR_NAMES:readonly OperatorName[]=operatorNames;
export function isOperatorName(value:string):value is OperatorName{
 return (OPERATOR_NAMES as readonly string[]).includes(value);
}
export const OPERATOR_USAGE:Record<OperatorName,{usage:string;detail:string}>={
 memory:{usage:"vell memory [list|add KIND TITLE TEXT [TAG ...]|show ID|edit ID REV KIND TITLE TEXT [TAG ...]|remove ID REV|search QUERY|sessions QUERY|recall QUERY|capture SESSION INDEX KIND TITLE|status|unlock TOKEN]",detail:"Explicit persistent project memory and lexical session recall. Local, no automatic model context, no cross-project search. Quote multiline records and multi-word queries as one shell argument."},
 automation:{usage:"vell automation [list|add NAME SCHEDULE inspect|add NAME SCHEDULE verify CHECK ...|show ID|pause ID|resume ID|cancel ID|due|run-due [ID]|recover]",detail:"Durable UTC schedule ledger and reviewed execution of local inspection or declared verification checks. No unattended background process. A cancelled or uncertain occurrence is never secretly replayed."},
 worktree:{usage:"vell worktree [create [OBJECTIVE]|list|status ID|path ID|diff ID|promote ID|cancel ID|recover ID|remove ID]",detail:"Reviewed isolated local Git worktrees. Only explicit safe fast-forward promotion; no automatic merge, force push, dirty baseline overwrite or unrelated cleanup."},
 route:{usage:"vell route [list|show PROFILE|import PROJECT_RELATIVE_JSON|remove PROFILE|run PROFILE OBJECTIVE]",detail:"Explicit provider/model profiles and reviewed independent native runs. Credentials remain outside profiles; no implicit handoff or fallback."},
 skillpack:{usage:"vell skillpack [list|search QUERY|show NAME[@VERSION]|validate PATH|evaluate NAME[@VERSION]|preview NAME[@VERSION] QUERY|import PATH|export NAME[@VERSION] NEW_JSON_PATH|uninstall NAME@VERSION|draft NAME DESCRIPTION WORKFLOW_MD|capture NAME DESCRIPTION SESSION_UUID]",detail:"Reviewed versioned local Markdown skill snapshots. No automatic execution, script hooks or instruction elevation."},
 eval:{usage:"vell eval [list|run [builtin|MANIFEST_JSON] [TRIALS] [NEW_REPORT_JSON]|show REPORT_JSON|compare BASELINE_JSON CANDIDATE_JSON]",detail:"Deterministic local evaluation cases and actual agent protocol/quality evidence. Not a live-model benchmark or a claim of superiority over another agent."},
 policy:{usage:"vell policy [status|show|init|set TOOL ACTION [PREFIX]|unset TOOL [PREFIX]|default ACTION|enable|disable|remove|test TOOL [PATH]|audit [LIMIT]|audit-on|audit-off|audit-clear|recover KIND TOKEN]",detail:"Additional restrictive native tool policies with optional metadata audit. Never grants access."},
 changes:{usage:"vell changes [list|show ID|plan ID|reconcile ID]",detail:"Durable multi-file change-set journal and reviewed metadata reconciliation."},
 brief:{usage:"vell brief [inventory|search QUERY]",detail:"Bounded local repository inventory and exact lexical evidence. No inference or execution. In chat /brief attach QUERY offers explicit attachment review."},
};
export function validateOperatorArguments(name:OperatorName,values:string[]):void{
 if(values.length>256||values.some(v=>typeof v!=="string"||Buffer.byteLength(v,"utf8")>64*1024||v.includes("\0")))throw Error("Operator arguments exceed the bounded input limit");
 const [verb,...args]=values,n=args.length;
 const exact=(x:number)=>n===x;
 const any=(x:number)=>n>=x&&args.slice(0,x).every(v=>v.trim());
 const fail=()=>{throw Error("Usage: "+OPERATOR_USAGE[name].usage);};
 if(!verb){if(n)fail();return;}
 if(verb==="help"){if(n)fail();return;}
 let valid=false;
 switch(name){
  case "memory":
   valid=verb==="list"&&n<=1||verb==="status"&&exact(0)||["show","unlock"].includes(verb)&&exact(1)||verb==="remove"&&exact(2)||verb==="add"&&any(3)||verb==="edit"&&any(5)||verb==="capture"&&any(4)||verb==="search"&&any(1)&&n<=4||verb==="sessions"&&any(1)&&n<=2||verb==="recall"&&any(1)&&n<=3;break;
  case "automation":
   valid=["list","due","recover"].includes(verb)&&exact(0)||["show","pause","resume","cancel"].includes(verb)&&exact(1)||verb==="run-due"&&n<=1||verb==="add"&&any(3)&&(args[2]==="inspect"&&exact(3)||args[2]==="verify"&&n>=4);break;
  case "worktree":
   valid=verb==="create"||verb==="list"&&exact(0)||["status","path","diff","promote","cancel","recover","remove"].includes(verb)&&exact(1);break;
  case "route":
   valid=verb==="list"&&exact(0)||["show","import","remove"].includes(verb)&&exact(1)||verb==="run"&&any(2);break;
  case "skillpack":
   valid=verb==="list"&&exact(0)||verb==="search"&&any(1)||["show","validate","evaluate","import","uninstall"].includes(verb)&&exact(1)||verb==="preview"&&any(2)||verb==="export"&&exact(2)||["draft","capture"].includes(verb)&&exact(3);break;
  case "eval":
   valid=verb==="list"&&exact(0)||verb==="run"&&n<=3||verb==="show"&&exact(1)||verb==="compare"&&exact(2);break;
  case "policy":
   valid=["status","show","init","enable","disable","remove","audit-on","audit-off","audit-clear"].includes(verb)&&exact(0)||verb==="set"&&n>=2&&n<=3||["unset","test"].includes(verb)&&n>=1&&n<=2||verb==="default"&&exact(1)||verb==="audit"&&n<=1||verb==="recover"&&exact(2);break;
  case "changes":
   valid=verb==="list"&&exact(0)||["show","plan","reconcile"].includes(verb)&&exact(1);break;
  case "brief":
   valid=verb==="inventory"&&exact(0)||verb==="search"&&any(1);break;
 }
 if(!valid)fail();
}
/** A shell-free argv parser for a slash command. Quotes group fields only;
 * nothing is executed or interpolated. Backslashes are literal except an
 * escaped matching quote inside a quoted field. */
export function parseOperatorArguments(input:string):string[]{
 if(Buffer.byteLength(input,"utf8")>32*1024||/[\u0000-\u001f\u007f-\u009f\p{Cf}\p{Zl}\p{Zp}\ud800-\udfff]/u.test(input))throw Error("Invalid operator command text");
 const args:string[]=[];let field="",quote:"'"|'"'|undefined,started=false;
 const append=()=>{if(started){args.push(field);if(args.length>256)throw Error("Too many operator arguments");field="";started=false;}};
 for(let i=0;i<input.length;i++){
  const c=input[i]!;
  if(quote){
   if(c===quote){quote=undefined;continue;}
   if(c==="\\"&&input[i+1]===quote){field+=quote;i++;continue;}
   field+=c;continue;
  }
  if(c===" "){append();continue;}
  if(c==="'"||c==='"'){quote=c;started=true;continue;}
  field+=c;started=true;
 }
 if(quote)throw Error("Unclosed quote in operator command");
 append();return args;
}
export type OperatorMenuItem={id:OperatorName;label:string;description:string;command:string;group:string};
export const OPERATOR_MENU:readonly OperatorMenuItem[]=[
 {id:"brief",label:"Project intelligence",description:"Local architecture and exact evidence",command:"/brief inventory",group:"Context"},
 {id:"memory",label:"Project memory",description:"Saved preferences, decisions and recall",command:"/memory list",group:"Context"},
 {id:"skillpack",label:"Skill library",description:"Reviewed versions and reusable references",command:"/skillpack list",group:"Context"},
 {id:"worktree",label:"Isolated worktree bench",description:"Review and promote local Git work",command:"/worktree list",group:"Execution"},
 {id:"route",label:"Model routes",description:"Explicit provider and model profiles",command:"/route list",group:"Execution"},
 {id:"automation",label:"Scheduled work",description:"Durable schedules and reviewed due runs",command:"/automation list",group:"Execution"},
 {id:"policy",label:"Project security policy",description:"Additional restrictions and audit",command:"/policy status",group:"Execution"},
 {id:"changes",label:"Multi-file change journal",description:"Review and reconcile verified changes",command:"/changes list",group:"Evidence"},
 {id:"eval",label:"Evaluation lab",description:"Reproducible offline agent checks",command:"/eval list",group:"Evidence"},
];
