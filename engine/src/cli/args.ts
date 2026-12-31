import {isOperatorName,OPERATOR_USAGE,OPERATOR_NAMES,validateOperatorArguments} from "./operator-grammar.js";
import {isStandaloneAgent} from "../external/discovery.js";
import {parseMode} from "../core/mode-policy.js";
import type {Mode} from "../core/types.js";
import type {ReasoningEffort} from "../core/config.js";
export type Args={command:string;values:string[];cwd?:string;provider?:string;model?:string;effort?:ReasoningEffort;stream?:boolean;mode?:Mode;save:boolean;json:boolean;checkUpdates?:boolean};
export function parseArgs(argv:string[]):Args{
  const a:Args={command:"chat",values:[],save:true,json:false};let command=false,literal=false,help=false,version=false;
  for(let i=0;i<argv.length;i++){
    const s=argv[i]!;
    if(!literal&&s==="--"){literal=true;continue;}
    if(!literal&&(s.startsWith("--")||s==="-h"||s==="-v")){
      switch(s){
        case "-h":case "--help":help=true;continue;
        case "-v":case "--version":version=true;continue;
        case "--no-save":a.save=false;continue;
        case "--no-update-check":a.checkUpdates=false;continue;
        case "--no-stream":a.stream=false;continue;
        case "--stream":a.stream=true;continue;
        case "--json":a.json=true;continue;
        case "--usages-only":if(a.command!=="lsp"||a.values[0]!=="references")throw Error("--usages-only is an LSP references option");a.values.push(s);continue;
        case "--staged":if(a.command!=="git")throw Error("--staged is a Git option");a.values.push(s);continue;
        case "--cwd":case "--provider":case "--model":case "--mode":case "--effort":{
          const v=argv[++i];if(v===undefined||v.startsWith("--"))throw Error("Missing value for "+s);
          if(s==="--cwd")a.cwd=v;else if(s==="--provider")a.provider=v;else if(s==="--mode")a.mode=parseMode(v);else if(s==="--effort"){if(!["auto","none","minimal","low","medium","high","xhigh"].includes(v))throw Error("Invalid reasoning effort; use auto, none, minimal, low, medium, high, or xhigh where supported");a.effort=v as ReasoningEffort;}else a.model=v;continue;
        }
        default:throw Error("Unknown option "+s);
      }
    }
    if(!command){a.command=s;command=true;}else a.values.push(s);
  }
  if(help){a.values=command&&a.command!=="help"?[a.command]:a.command==="help"?a.values:[];a.command="help";}
  else if(version){a.command="version";a.values=[];}
  if(!help&&!version&&["providers","effort","models","sessions","checkpoints","git","external","auth","mcp","lsp","teams","swarm","goal","goals","workflow","workflows","compare","verify","update",...OPERATOR_NAMES].includes(a.command)&&a.values.length===1&&a.values[0]==="help"){a.values=[a.command];a.command="help";}
  validateCommandArgs(a);
  return a;
}
/** Static usage validation runs before workspace/config/store/network access, and
 * also runs in the lazy launch path. Literal prompt/child argv still requires --. */
export function validateCommandArgs(a:Args):void{
  if(isOperatorName(a.command)){validateOperatorArguments(a.command,a.values);return;}
  const v=a.values,act=v[0],rest=v.slice(1),n=rest.length;
  const fail=()=>{throw Error("Usage: "+commandHelp(a.command).split("\n")[0]);};
  const must=(yes:unknown)=>{if(!yes)fail();};
  const prompt=(xs:string[])=>xs.length>0&&xs.join(" ").trim().length>0;
  const oneOf=(xs:string[])=>!!act&&xs.includes(act);
  const exact=(size:number)=>n===size;
  const optionalHelp=()=>act==="help"&&n===0;
  switch(a.command){
    case "help":must(v.length<=1);if(v[0]&&!Object.hasOwn(COMMAND_USAGE,v[0])&&v[0]!=="help")throw Error("Unknown help topic: "+v[0]);break;
    case "version":case "agents":case "doctor":case "tools":case "chat":case "setup":must(!v.length);break;
    case "run":case "plan":must(prompt(v));break;
    case "resume":
      must(v.length===1);
      if(!a.save)throw Error("Resume requires saved-session access; use a new chat with --no-save");
      if(a.provider!==undefined||a.model!==undefined||a.mode!==undefined)throw Error("Resume uses the saved provider/model; change the model or mode after resuming");
      break;
    case "update":must(!act||oneOf(["check","install"])&&exact(0));if(!a.save&&act==="install")throw Error("Update installation is unavailable with --no-save");break;
    case "providers":must(!act||oneOf(["list","doctor","test"])&&exact(0));break;
    case "effort":must(!act||act==="list"&&exact(0));break;
    case "models":must(!act||oneOf(["list","refresh","recent"])&&exact(0)||act==="favorites"&&(exact(0)||exact(1)&&rest[0]==="toggle")||act==="default"&&(exact(0)||exact(1)&&["set","clear"].includes(rest[0]!)));break;
    case "sessions":
      must(!act||act==="list"&&exact(0)||act==="search"&&prompt(rest)||act==="rename"&&n>=2&&prompt(rest.slice(1))||act==="branch"&&n>=1||oneOf(["export","export-history"])&&exact(1)||act==="evidence"&&n>=1&&n<=3);
      if(!a.save&&oneOf(["rename","branch"]))throw Error("Saved-session changes are unavailable with --no-save");
      break;
    case "checkpoints":
      must(!act||act==="list"&&exact(0)||oneOf(["undo","redo"])&&n<=1||oneOf(["resolve","forget"])&&exact(1));
      if(!a.save&&act&&act!=="list")throw Error("Saved-checkpoint changes are unavailable with --no-save");
      break;
    case "git":must(!act||optionalHelp()||oneOf(["status","branches","remotes"])&&exact(0)||act==="history"&&n<=2||act==="show"&&n>=1&&n<=2||act==="blame"&&n>=1&&n<=3||act==="diff"&&n<=2&&(n<2||rest[0]==="--staged")||oneOf(["stage","unstage","branch-create","branch-switch"])&&exact(1)||act==="commit"&&prompt(rest));break;
    case "external":must(!act||optionalHelp()||act==="open"&&exact(2)&&isStandaloneAgent(rest[0])||oneOf(["discover","list","runs"])&&exact(0)||act==="inspect"&&exact(1)||oneOf(["remove","status"])&&exact(1)&&["codex","claude","opencode"].includes(rest[0]!)||act==="add"&&exact(2)&&["codex","claude","opencode"].includes(rest[0]!)||act==="run"&&n>=2&&["codex","claude","opencode"].includes(rest[0]!)&&prompt(rest.slice(1)));break;
    case "auth":must(!act||optionalHelp()||act==="status"&&exact(1)&&["codex","claude","opencode"].includes(rest[0]!)||act==="login"&&n>=1&&n<=2&&["codex","claude","opencode"].includes(rest[0]!)&&(n===1||rest[0]==="codex"&&rest[1]==="device"));break;
    case "mcp":must(!act||optionalHelp()||oneOf(["list","doctor"])&&exact(0)||act==="add"&&n>=2||oneOf(["remove","inspect"])&&exact(1)||act==="call"&&exact(3));break;
    case "lsp":{
      const coordinates = rest.slice(1,3).length===2 && rest.slice(1,3).every(x=>/^\d{1,7}$/u.test(x)&&Number(x)<=1_000_000);
      must(!act||oneOf(["list","inspect"])&&exact(0)||oneOf(["symbols","diagnostics"])&&exact(1)||act==="workspace-symbols"&&(exact(1)||exact(2))
        ||oneOf(["definition","hover","references","implementation","type-definition"])&&exact(3)&&coordinates
        ||act==="references"&&exact(4)&&coordinates&&rest[3]==="--usages-only");
      break;
    }
    case "teams":must(!act||optionalHelp()||act==="list"&&exact(0)||act==="run"&&exact(1));break;
    case "swarm":must(!act||optionalHelp()||oneOf(["plan","run"])&&prompt(rest));break;
    case "goals":case "goal":case "workflow":case "workflows":{
      const verbs=["list","create","start","import","show","run","resume","pause","cancel","retry","export","progress","recover","templates","template","help"];
      if(a.command==="goal"&&act&&!verbs.includes(act)){must(prompt(v));break;}
      if(a.command==="workflow"&&act&&!verbs.includes(act)){must(v.length===1);break;}
      must(!act||optionalHelp()||oneOf(["list","templates"])&&exact(0)||oneOf(["create","start"])&&prompt(rest)||oneOf(["import","show","run","resume","pause","cancel","export","progress","recover"])&&exact(1)||act==="retry"&&exact(2)||act==="template"&&n>=2&&prompt(rest.slice(1)));break;
    }
    case "compare":must(!act||optionalHelp()||act==="list"&&exact(0)||act==="show"&&exact(1)||oneOf(["run","verify"])&&prompt(rest));break;
    case "dependencies":case "impact":must(v.length===1);break;
    case "verify":if(act==="latest")must(exact(0));break;
    case "review":break; // optional freeform task
    default:break; // main prints full usage for unknown command.
  }
}
export const HELP=`VELL / 0.2.5
A native-assisted local coding agent.

Usage:
  vell chat                       Interactive console (default)
  vell run "request"              One bounded agent turn
  vell plan "request"             Read-only planning with approved local inspection
  vell models list|refresh        Discover provider model IDs and catalog metadata
  vell models favorites|recent|default  Inspect local preferences
  vell models favorites toggle   Toggle selected native model favorite
  vell models default set|clear  Set or clear explicit project default
  vell setup                      Interactive provider/model picker
  vell sessions list               List local project sessions
  vell sessions search QUERY       Search saved titles
  vell sessions rename ID TITLE    Rename saved session
  vell sessions branch ID [TITLE]  Branch validated conversation
  vell sessions evidence ID [INDEX_OR_UUID [PAGE]]  Inspect archived tool output locally
  vell sessions evidence ID list [PAGE]  List verified records without showing their contents
  vell sessions export ID          Print active private session JSON
  vell sessions export-history ID  Export active context, archives and clipped evidence
  vell resume <session-id>        Resume a session
  vell providers list|doctor|test  List presets, diagnose or test selected connection
  vell effort                     Show supported reasoning effort for selected model
  vell agents                     List read-only specialists
  vell external discover|open|list|add|remove|status|run|runs|inspect
  vell auth status codex|claude|opencode    Probe official installed authentication
  vell auth login codex           Start official user-controlled Codex login
  vell teams run FILE             Execute explicit mixed-provider team with approvals
  vell swarm plan|run 3 claude 2 opencode : OBJECTIVE
  vell goal OBJECTIVE              Create and run a reviewed durable coding goal
  vell goals list|create|show|run|resume|pause|cancel|import|export
  vell goals templates|template|retry|recover|progress
  vell workflow FILE               Import a reviewed workflow (saved only)
  vell dependencies FILE          Inspect bounded local import and reverse dependencies
  vell impact FILE                Inspect bounded lexical change impact
  vell verify [CHECKS]             Run explicitly approved project checks
  vell verify latest               Read last saved verification report
  vell review [TASK]               Run an isolated read-only reviewer
  vell compare run|verify OBJECTIVE  Compare isolated source candidates
  vell compare list|show ID          Inspect saved candidate evidence
  vell tools                      List registered agent tools
  vell git                        Git status/history/diff and approved local changes
  vell checkpoints list|undo|redo|resolve|forget  Review local edit checkpoints
  vell mcp list|add|remove|inspect|call|doctor
  vell lsp list|inspect|symbols|workspace-symbols|definition|type-definition|implementation|references|hover|diagnostics
  vell policy [status|show|set|audit]   Restrictive project policy
  vell changes [list|show|plan|reconcile]  Multi-file change journal
  vell memory [list|search|add|recall]  Persistent local memory and session recall
  vell brief [inventory|search QUERY]   Project evidence and architecture
  vell skillpack [list|validate|import|evaluate]  Reviewed local skill library
  vell worktree [create|list|diff|promote]       Isolated local task branches
  vell route [list|show|import|run]              Explicit native model routing
  vell automation [list|due|run-due]            Durable reviewed schedules
  vell eval [list|run|show|compare]              Reproducible offline evaluation lab
  vell update [check|install]     Check official release / approve managed update
  vell doctor                     Local diagnostics (no network)
  vell version                    Print version
  vell help [COMMAND]             Usage without initializing providers or state

Options:
  --cwd <directory>               Project root
  --provider <name>               openai | anthropic | groq | openrouter
                                  | ollama | lmstudio | nvidia | deepseek
                                  | zai | zai-coding | moonshot | mistral | gemini
                                  | together | fireworks | cerebras | huggingface
                                  | custom | anthropic-custom | deepinfra | sambanova | novita
                                  | siliconflow | perplexity | vercel-gateway
  --model <id>                    Exact provider model
  --effort <level>                Explicit supported reasoning effort; auto omits it
  --mode code|plan|auto|bypass|read-only
                                  Explicit permission mode (Code default)
  --no-stream                     Use complete responses
  --no-update-check               Disable background release checks
  --no-save                       Do not persist new/updated conversation or task evidence
                                  Explicit configuration commands may still persist settings
  --json                          Emit machine-readable events; interactive reviews deny
                                  Explicit auto/bypass modes retain bounded local allowances
  --                              Treat the remainder literally

Environment:
  VELL_PROVIDER / VELL_MODEL      Provider and model selection
  VELL_REASONING_EFFORT           Optional supported reasoning effort
  OPENAI_API_KEY / ANTHROPIC_API_KEY / GROQ_API_KEY / OPENROUTER_API_KEY
  VELL_BASE_URL / VELL_API_KEY    Custom endpoints
  NVIDIA_API_KEY / DEEPSEEK_API_KEY / ZAI_API_KEY / MOONSHOT_API_KEY
  MISTRAL_API_KEY / GEMINI_API_KEY / LM_API_TOKEN (optional local)
  DEEPINFRA_API_KEY / SAMBANOVA_API_KEY / NOVITA_API_KEY
  TOGETHER_API_KEY / FIREWORKS_API_KEY / CEREBRAS_API_KEY / HF_TOKEN
  VELL_MAX_STEPS / VELL_MAX_CALLS / VELL_MAX_REPORTED_TOKENS / VELL_MAX_WALL_MS
  VELL_LSP_SERVER / VELL_LSP_ARGS  Explicit trusted executable and JSON argv
  VELL_MCP_CONFIG_DIR             User-controlled configuration outside project
  VELL_UPDATE_CHECK=0             Disable background release checks
  VELL_MANAGED_TIMEOUT_MS          Managed turn deadline (1000–3600000 ms; default 900000)
  VELL_STREAM=0                   Disable streaming
  VELL_EXTERNAL_STATE_DIR         User-managed external config and run journal
  VELL_STATE_DIR                  Override local session directory
  VELL_TOOL_SELECTION=full        Advertise every mode-permitted native tool
  VELL_SEARCH_ENGINE=blood        Opt into compiled Blood search
  VELL_NO_NATIVE=1                Force TypeScript search fallback
  VELL_THEME=ember|fjord|iris|graphite    Override saved interactive appearance
  NO_COLOR=1                      Plain monochrome output
`;
export const CHAT_HELP=`  /help                    Commands
  /workspace               Operator workspace menu
  /memory /brief /skillpack /worktree /route /automation /eval /policy /changes  Local operator commands
  /mode code|plan|auto|bypass|read-only   Choose permission mode
  /pick [filter]           Fetch and select model
  /provider <name> <id>    Switch provider, new session
  /model <id>              Switch model, new session
  /effort [level]          Show/set supported reasoning effort
  /connection              Test selected provider metadata connection
  /context [path]          Context report, or approve attaching a project file
  /skills                  Discover local skills
  /skill <name>            Approve loading a local SKILL.md
  /plan                    Display agent-reported task plan
  /paste                   Multiline input; finish with .end
  /status                  Model, mode, context and session
  /sessions                List local saved conversations
  /resume <id>             Resume same-provider session
  /compact [turns]         Archive and keep last N user turns (default 4)
  /checkpoints             List local file-edit checkpoints
  /undo, /redo             Review exact restoration
  /new                     Start a new conversation
  /exit                    Close
`;

const COMMAND_USAGE:Record<string,{usage:string,detail:string}>={
  ...OPERATOR_USAGE,
  chat:{usage:"vell chat",detail:"Interactive terminal conversation (default). Use run or plan for headless requests."},
  setup:{usage:"vell setup",detail:"Interactive provider/model selection; no model inference starts until a request is submitted."},
  run:{usage:"vell run PROMPT",detail:"One bounded native model turn. Use -- before literal prompt arguments beginning with flags; --json emits event JSON."},
  plan:{usage:"vell plan PROMPT",detail:"Read-only planning with approved local inspection; no file edits or commands."},
  models:{usage:"vell models [list|refresh|favorites [toggle]|recent|default [set|clear]]",detail:"Catalog discovery uses the selected provider. Preferences are local; catalog presence does not prove inference access. Toggle/set need an exact configured provider/model."},
  sessions:{usage:"vell sessions [list|search QUERY|rename ID TITLE|branch ID [TITLE]|export ID|export-history ID|evidence ID [INDEX_OR_UUID [PAGE]]|evidence ID list [PAGE]]",detail:"Evidence lists verified records from this session and its bounded archive chain. Open one locally by index or exact ID; pages start at 1. No inference, replay or edits. Output and exports may contain sensitive history. Rename/branch require persistence."},
  resume:{usage:"vell resume SESSION_ID",detail:"Interactive resume with the original saved provider and endpoint. Requires saved-session access; in-session commands can switch model/mode."},
  providers:{usage:"vell providers [list|doctor|test]",detail:"List and doctor are local diagnostics. Test explicitly requests provider catalog/auth metadata without model inference or project contents."},
  effort:{usage:"vell effort [list]",detail:"Display documented supported reasoning effort for the selected provider/model. Use --effort LEVEL or /effort in chat; auto sends no override."},
  agents:{usage:"vell agents",detail:"List available read-only specialist roles."},
  external:{usage:"vell external [discover|open ID ABSOLUTE_EXE|list|add codex|claude|opencode ABSOLUTE_EXE|remove PROVIDER|status PROVIDER|run PROVIDER PROMPT|runs|inspect RUN_ID]",detail:"Configured official installed adapters are restricted; explicit trust required. Discovery includes common install paths without launching processes. Antigravity (agy), Gemini, Pi, Copilot, Cursor CLI, Aider, Amp, Qwen Code, and Kiro CLI can be opened as standalone terminal apps after exact-path review, not managed inference. OpenCode supports managed ACP, with explicit reviews and external account/configuration. External run may use '-' to read bounded stdin; --no-save does not retain run journals."},
  auth:{usage:"vell auth [status codex|claude|opencode|login codex [device]|login opencode]",detail:"Probe documented official installed authentication. Codex and OpenCode login require an interactive terminal; Vell does not capture account credentials. Claude consumer subscription relay is unsupported."},
  swarm:{usage:"vell swarm [plan|run COUNT PROVIDER ... : OBJECTIVE]",detail:"Review or launch independent installed Claude, Codex and OpenCode workers. Plan launches nothing; run requires interactive approval."},
  teams:{usage:"vell teams [list|run PROJECT_RELATIVE_JSON]",detail:"Explicit reviewed mixed-provider DAG execution. Each native content read and cross-provider handoff needs approval; model calls may incur usage."},
  goal:{usage:"vell goal OBJECTIVE  (or goal <goals action>)",detail:"Create a durable goal and request interactive execution approval. Saving is required. See vell help goals."},
  goals:{usage:"vell goals [list|create OBJECTIVE|start OBJECTIVE|import FILE|show ID|run ID|resume ID|pause ID|cancel ID|retry ID STAGE|recover ID|export ID|progress ID|templates|template TEMPLATE OBJECTIVE]",detail:"Create and inspect durable local goal state. Imported workflows require approval to save; execution/retry/recovery require interactive review. No automatic replay of unknown effects."},
  workflow:{usage:"vell workflow PROJECT_RELATIVE_JSON  (or workflow <goals action>)",detail:"Import and review a workflow without executing it. See vell help goals for management."},
  workflows:{usage:"vell workflows <goals action>",detail:"Alias for goals; see vell help goals."},
  dependencies:{usage:"vell dependencies PROJECT_RELATIVE_FILE",detail:"Inspect bounded lexical import and reverse dependency relationships locally; no model call."},
  impact:{usage:"vell impact PROJECT_RELATIVE_FILE",detail:"Inspect bounded local lexical change impact; not a complete semantic graph."},
  verify:{usage:"vell verify [CHECK ...|latest]",detail:"Run only declared candidate checks after each explicit execution approval. Latest reads historical evidence; no passing claim for denied, interrupted or unexecuted checks."},
  review:{usage:"vell review [TASK]",detail:"Review actual bounded Git and verification evidence through an isolated read-only reviewer after explicit provider disclosure approval."},
  compare:{usage:"vell compare [run OBJECTIVE|verify OBJECTIVE|list|show ID]",detail:"Two reviewed isolated source candidates; no automatic merge or publication. verify additionally offers real approved checks."},
  tools:{usage:"vell tools",detail:"List registered native tools."},
  git:{usage:"vell git [status|branches|history [LIMIT] [FILE]|show COMMIT [FILE]|blame FILE [START] [END]|diff [--staged] [FILE]|stage FILE|unstage FILE|branch-create NAME|branch-switch NAME|commit MESSAGE|remotes]",detail:"Local Git inspection and reviewed local mutations only; no automatic fetch, push, branch deletion, or remote publishing."},
  checkpoints:{usage:"vell checkpoints [list|undo [ID]|redo [ID]|resolve ID|forget ID]",detail:"Bounded exact-text edit records, reviewed restoration and interrupted marker resolution. Does not undo arbitrary commands or restore all project files."},
  mcp:{usage:"vell mcp [list|add NAME -- ABSOLUTE_EXECUTABLE [ARG ...]|remove NAME|inspect NAME|call NAME TOOL JSON|doctor]",detail:"Explicit local configuration outside the workspace. Inspect and approved calls launch the selected server with OS permissions."},
  lsp:{usage:"vell lsp [list|inspect|symbols FILE|workspace-symbols QUERY [ANCHOR]|diagnostics FILE|definition FILE LINE0 UTF16CHAR0|type-definition FILE LINE0 UTF16CHAR0|implementation FILE LINE0 UTF16CHAR0|references FILE LINE0 UTF16CHAR0 [--usages-only]|hover FILE LINE0 UTF16CHAR0]",detail:"Explicit trusted absolute executable via VELL_LSP_SERVER. List does not launch; other supported actions start the configured local language server."},
  update:{usage:"vell update [check|install]",detail:"Check the fixed official GitHub release. Install requires interactive explicit approval, a verified SHA256 setup asset, and the current managed user installation. No silent installation or downgrade; other packages use their original install method."},
  doctor:{usage:"vell doctor",detail:"Local runtime, search backend and credential-presence inspection; no provider network calls."},
  version:{usage:"vell version",detail:"Show the installed CLI version."},
};
export function commandHelp(topic?:string):string{if(!topic||topic==="help")return HELP;const found=COMMAND_USAGE[topic];return found?found.usage+"\n\n"+found.detail+"\n\nGlobal options: --cwd, --provider, --model, --effort, --mode, --no-stream, --no-save, --no-update-check, --json. Use -- before literal arguments.":HELP;}
