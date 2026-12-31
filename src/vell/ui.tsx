import React,{useState,useRef,useEffect,useLayoutEffect,useMemo,useCallback} from "react";
import type {DOMElement} from "ink";
import {Box,Text,Spacer,useInput,useApp,terminalRect,containsCell} from "./ink-adapter.js";
import {AlternateScreen} from "./ink-adapter.js";
import {ScrollBox} from "./ink-adapter.js";
import {SearchBox} from "./ink-adapter.js";
import {useTerminalSize} from "./ink-adapter.js";
import {stringWidth} from "./ink-adapter.js";
import {ListItem} from "./ink-adapter.js";
import {Divider} from "./ink-adapter.js";
import {StreamingMarkdown} from "./ink-adapter.js";
import {readConfig,SessionCredentials,type ProviderName,PROVIDER_NAMES,providerKeyName,providerIsLocal,redactor,effortOptions,withEffort,type ReasoningEffort} from "@vell/engine/core/config";
import {hasEffortCatalog,isEffortRouter} from "@vell/engine/core/reasoning";
import {makeProvider,testConnection} from "@vell/engine/providers/index";
import {ModelPreferences,modelIdentity,preferenceKey,type ModelIdentity} from "@vell/engine/core/model-preferences";
import {loadModelCatalog} from "@vell/engine/core/model-catalog";
import {discoverInstalledAgents,INSTALLED_AGENT_ROWS,type InstalledAgentCandidate} from "@vell/engine/external/discovery";
import {freshSession,endpointIdentity} from "@vell/engine/core/session";
import {contextBytes,compactSession,contextSnapshot,fitsContext} from "@vell/engine/core/context";
import {Agent} from "@vell/engine/core/agent";
import {MODE_OPTIONS,normalizeMode,modeLabel,modeDescription,toolsForMode} from "@vell/engine/core/mode-policy";
import type {Mode,Usage,Event} from "@vell/engine/core/types";
import {streamActivityLabel} from "@vell/engine/core/stream-activity";
import type {ContextSnapshot} from "@vell/engine/core/token-context";
import {invokeDependencies} from "@vell/engine/tools/dependency-graph";
import {inventoryPaths,type PathInventory} from "@vell/engine/tools/path-inventory";
import {OPERATOR_MENU,isOperatorName,parseOperatorArguments,type OperatorName} from "@vell/engine/cli/operator-grammar";
import {runCompareCommand} from "@vell/engine/cli/compare-command";
import {runGoalCommand} from "@vell/engine/cli/goal-command";
import {runTeamCommand,runTeamConfig} from "@vell/engine/cli/team-command";
import {parseSwarmRequest,buildSwarmConfig,swarmLabel,swarmHandoffDraft,validateSwarmObjective,type SwarmRequest} from "@vell/engine/external/swarm-intent";
import type {TeamRunReport,TeamJobResult} from "@vell/engine/external/team";
import {prepareSwarmEvidence} from "@vell/engine/external/swarm-context";
import {redactExternal} from "@vell/engine/external/runtime";
import {verifyProject,latestVerification,formatVerification,reviewProject} from "@vell/engine/core/verification";
import {checkpointHistory} from "@vell/engine/tools/checkpoint";
import {readGitStatus,invokeGit} from "@vell/engine/tools/git";
import {parseGitCommand} from "@vell/engine/cli/git-command";
import {turnBudget} from "@vell/engine/core/budgets";
import type {ExternalProvider,ExternalEvent} from "@vell/engine/external/types";
import {ExternalStore,matchesLaunchBinding,type LaunchBinding,type RecoveredConversation,type RunRecord} from "@vell/engine/external/store";
import {selectStandaloneAgent,type StandaloneSelection} from "@vell/engine/external/standalone";
import {externalProvider,managedStatus,runManaged,OpenCodeConnection,CodexConversation,externalDisclosure} from "@vell/engine/external/runtime";
import {Registry,schemas} from "@vell/engine/tools/registry";
import {readLspConfig} from "@vell/engine/protocol/lsp";
import {McpStore} from "@vell/engine/protocol/mcp";
import {LIMITS,safeTerminal} from "@vell/engine/core/limits";
import {listSkills,loadSkill} from "@vell/engine/core/skills";
import {formatPlan} from "@vell/engine/core/plan";
import {Orbit} from "./motion.js";
import {LiveProgress,startLiveTurn,observeLiveTurn,appendPublicText,type LiveTurn} from "./live-progress.js";
import {parseLocalSlash,createPromptHistory,displayLabel,displayPath,createSourceFileFinder,mentionAtCaret,insertFileMention,recallPrompts,type SourceFileFinder,type MentionSpan} from "./source-bridge.js";
import {Header,EmptyConversation,FeedLine,StatusLine,T,type Line} from "./presentation.js";
import {SessionSidebar} from "./session-sidebar.js";
import {chatLayout,leaderAction,LEADER_HINT} from "./workspace-layout.js";
import {activateTheme,themeList,themes,validTheme,type ThemeId} from "./theme.js";
import {writeThemePreference} from "@vell/engine/core/appearance";
import {Approval} from "./review.js";
import {reviewRows,paginate} from "./review-model.js";
import {ContextPanel,contextEventTitle,contextEventDetail,type ContextCompaction} from "./context-panel.js";
import {ToolInspector} from "./tool-inspector.js";
import {compactNumber,fuzzyRank,safeNotice,mouseEnabled,transportActivityLabel} from "./ui-model.js";
import {checkForUpdate,automaticUpdateEnabled,type UpdateCheck} from "@vell/engine/update/client";
import {installUpdate} from "@vell/engine/update/install";
import {toolTarget,toolLabel} from "@vell/engine/ui/tool-presentation";
const commandHints=[
 ["/theme","Choose appearance · Ctrl+X T"],
 ["/palette","Search local commands · Ctrl+X P"],["/sidebar","Toggle session sidebar · Ctrl+X B"],
 ["/workspace","Open local operator workspace · Ctrl+W"],["/memory","Save, search and explicitly recall project memory"],["/brief","Repository inventory and evidence-based context"],["/skillpack","Manage reviewed versioned skill references"],["/worktree","Create and inspect isolated Git worktrees"],["/route","Configure and explicitly run model routes"],["/automation","Inspect durable schedules and reviewed due jobs"],["/eval","Run reproducible offline agent evaluations"],["/policy","Inspect additional project restrictions"],["/changes","Inspect multi-file change journal"],
 ["/runs","Browse completed and interrupted installed-agent turns"],["/run","Inspect a numbered local installed-agent turn"],["/trust","Review or revoke installed app launch trust"],["/disconnect","Revoke the active app and return to setup"],["/codex-session","Opt in to native saved Codex conversation"],["/clear","Clear the visible conversation (history preserved)"],["/pwd","Show the current workspace path"],["/version","Show the Vell version"],["/launch","Connect or launch an installed app"],["/connect","Connect an installed app or hosted API"],["/doctor","Inspect installed apps and connection status"],["/keys","Manage API credentials and connections"],["/connections","Provider connection settings"],["/update","Check or install a verified update"],["/model","Select a model from your provider"],["/effort","Choose reasoning effort for supported models"],["/key","Replace the current API key securely"],["/test-connection","Test provider catalogue / authentication"],["/apps","Discover installed AI apps"],["/commands","Show available commands"],["/model-default","Set or clear project default"],["/provider","Connect or change provider"],["/mode","Choose Code, Plan, Auto or Bypass"],["/context","Context panel · or attach a path"],["/files","Find project files or attach a reference"],["/dependencies","Inspect local import dependencies"],["/impact","Inspect reverse dependency impact"],["/prompts","Search recent submitted prompts"],["/skills","Discover local skills"],["/skill","Load a local skill"],["/plan","Show task plan"],["/goal","Start a durable coding goal"],["/goals","Manage saved goals"],["/workflow","Import or run reviewed workflows"],["/compare","Compare isolated implementations"],["/verify","Run reviewed project checks"],["/review","Run independent read-only review"],["/team","Run approved team graph"],["/swarm","Launch independent installed-agent workers"],["/progress","Inspect goal status"],["/tasks","List goal tasks"],["/pause","Pause a saved goal"],["/resume","Resume a saved goal"],["/cancel","Cancel a saved goal"],["/status","Context and session status"],["/agents","List available specialists"],["/mcp","List or call reviewed local MCP tools"],["/lsp","Inspect LSP configuration (no launch)"],["/tools","Browse actual tool activity"],["/sessions","Browse saved sessions"],["/session-name","Rename this session"],["/branch","Branch conversation"],["/git","Status, branches, stage, commit, history"],["/diff","Inspect unstaged changes"],["/history","Inspect local commits"],["/commit","Review local commit"],["/undo","Undo last tracked file change"],["/redo","Redo last tracked file change"],["/checkpoints","List tracked changes"],["/new","Start a fresh session"],["/compact","Keep recent turns; archive older context"],["/help","Show shortcuts"],["/exit","Quit Vell"],
];
const MANAGED_COMMANDS=new Set(["/theme","/palette","/sidebar","/swarm","/team","/workspace","/memory","/brief","/skillpack","/worktree","/route","/automation","/eval","/policy","/changes","/sessions","/runs","/run","/trust","/disconnect","/clear","/pwd","/version","/launch","/connect","/provider","/apps","/doctor","/keys","/connections","/key","/test-connection","/update","/model","/status","/context","/tools","/new","/prompts","/files","/commands","/help","/exit"]);
const APP_ROWS=INSTALLED_AGENT_ROWS;
const PROVIDER_LABELS:Record<string,string>={openai:"OpenAI",anthropic:"Anthropic",groq:"Groq",openrouter:"OpenRouter",ollama:"Ollama",nvidia:"NVIDIA",deepseek:"DeepSeek",mistral:"Mistral",gemini:"Google Gemini",cerebras:"Cerebras",together:"Together AI",fireworks:"Fireworks AI",xai:"xAI",huggingface:"Hugging Face",deepinfra:"DeepInfra",sambanova:"SambaNova",novita:"Novita AI",custom:"Custom OpenAI-compatible","anthropic-custom":"Custom Anthropic-compatible",lmstudio:"LM Studio",siliconflow:"SiliconFlow",perplexity:"Perplexity Orchestrator","vercel-gateway":"Vercel AI Gateway"};
const EFFORT_INFO:Record<string,string>={auto:"Provider default · omit manual effort",none:"No reasoning where supported",minimal:"Minimal reasoning budget",low:"Lower reasoning budget",medium:"Balanced reasoning budget",high:"Higher reasoning budget",xhigh:"Highest documented reasoning budget"};
const authRejected=(error:unknown)=>!!error&&typeof error==="object"&&"status" in error&&Number(error.status)===401;
const clean=(s:unknown)=>safeTerminal(String(s??""));
const toolTitles:Record<string,string>={discover_tools:"Discover tools",read_file:"Read file",write_file:"Write file",edit_file:"Edit file",list_files:"List files",search_text:"Search text",search_repository:"Repository index",project_brief:"Project evidence brief",run_command:"Terminal",git_diff:"Git diff",update_plan:"Update plan",get_plan:"Read plan",make_directory:"Create directory",delegate:"Delegate specialist"};
function historyFeed(s:any):Line[]{
 // Rendering a long retained transcript must not pose a huge markdown/layout
 // workload. This is a display-only preview; the session/export remains exact.
 const preview=(v:unknown,cap:number)=>{
  const text=clean(v);
  if(text.length<=cap)return text;
  return Array.from(text.slice(0,cap)).join("").replace(/[\ud800-\udbff]$/u,"")+"\n[Historical display shortened · export session for full retained text]";
 };
 const argumentsById=new Map<string,string|undefined>();for(const m of s?.messages??[])if(m.role==="assistant")for(const c of m.tools??[])argumentsById.set(c.id,argumentsById.has(c.id)?undefined:preview(c.arguments,4096));
 const statuses=new Map<string,any>();for(const j of s?.journal??[])statuses.set(j.id,statuses.has(j.id)?null:j);
 const feed:Line[]=[];let displayBytes=0;const messages=s?.messages??[];
 for(let i=messages.length-1;i>=0&&feed.length<200;i--){
  const m=messages[i];let line:Line|undefined;
  if((m.role==="user"||m.role==="assistant")&&m.content)line={kind:m.role,text:preview(m.content,4096)};
  else if(m.role==="tool"){
   const j=statuses.get(m.id);const phase=j?.status==="ok"?"done":j?.status==="proposed"||!j?"historical":j.status;
   line={kind:"tool",id:"history-tool-"+i,name:m.name,args:argumentsById.get(m.id),title:toolTitles[m.name]??clean(m.name),phase,durationMs:j?.durationMs,details:preview(m.content,4096),text:""};
  }
  if(!line)continue;
  const cost=Buffer.byteLength(JSON.stringify(line));
  if(displayBytes+cost>96*1024){feed.push({kind:"notice",text:"Earlier history is retained in the saved session; export to inspect it."});break;}
  displayBytes+=cost;feed.push(line);
 }
 return feed.reverse();
}
function Picker({title,subtitle,items,index,filter,footer,preservePath=false,enterAction="select",grouped=false,rowRef}:{title:string;subtitle:string;items:any[];index:number;filter?:string;footer?:string;preservePath?:boolean;enterAction?:string;grouped?:boolean;rowRef?:(index:number,id:string,node:DOMElement|null)=>void}){
 const {rows,columns}=useTerminalSize(),compact=columns>=88;
 const visible=Math.max(2,Math.min(compact?14:9,Math.floor((rows-(grouped?13:10))/(compact?(grouped?1.9:1):(grouped?2.6:2))))),start=Math.max(0,Math.min(index-Math.floor(visible/2),items.length-visible));
 const labelWidth=Math.max(14,Math.floor((columns-9)*.43)),descriptionWidth=Math.max(12,columns-labelWidth-12);
 return <Box flexDirection="column" paddingX={1} flexShrink={0}>
  <Box gap={1}><Text bold color={T.strong}>{title}</Text><Spacer/><Text color={T.dim}>{items.length?Math.min(index+1,items.length):0}/{items.length}</Text></Box>
  <Text color={T.sub}>{subtitle}</Text>
  {filter!==undefined&&<Box marginTop={1} paddingX={1} backgroundColor={T.panel}><SearchBox query={displayLabel(clean(filter),Math.max(8,columns-12))} placeholder="Search" borderless isFocused/></Box>}
  <Box marginY={1} flexDirection="column">
   {items.slice(start,start+visible).map((item,i)=>{const at=i+start,selected=index===at,label=(preservePath?displayPath:displayLabel)(clean(item.label||item.id),compact?labelWidth-2:Math.max(12,columns-12)),description=displayLabel(clean(item.description??""),compact?descriptionWidth:Math.max(10,columns-12));const swatches=Array.isArray(item.swatches)?item.swatches as string[]:[];return <React.Fragment key={item.id}>{grouped&&(!i||items[at-1]?.group!==item.group)&&<Box paddingTop={i?1:0}><Text color={T.dim} bold>{item.group}</Text></Box>}<Box ref={node=>rowRef?.(at,String(item.id),node)} backgroundColor={selected?T.selected:undefined} paddingX={1} flexShrink={0}>
     {compact?<Box flexDirection="row" flexGrow={1} gap={1}><Text color={selected?T.accent:T.dim}>{selected?"›":" "}</Text><Box width={labelWidth} flexShrink={0}><Text bold={selected} color={selected?T.accent:T.fg} wrap="truncate-end">{label}</Text></Box><Box flexShrink={1} minWidth={0}><Text color={T.dim} wrap="truncate-end">{description}</Text></Box>{swatches.length>0&&<Box gap={1} flexShrink={0}>{swatches.map((color,i)=><Text key={i} color={color}>■</Text>)}</Box>}</Box>:<ListItem isFocused={selected} declareCursor={false} description={description}>{label}</ListItem>}
   </Box></React.Fragment>;})}
   {!items.length&&<Text color={T.dim}>No matches.</Text>}
  </Box>
  <Text color={T.dim} wrap="wrap">↑↓ navigate · Enter {enterAction} · Esc back{footer?" · "+footer:""}</Text>
 </Box>;
}
function InputField({value,secret,label,placeholder,cursor,active=true,width}:{value:string;secret?:boolean;label:string;placeholder:string;cursor:number;active?:boolean;width?:number}){
 const {columns}=useTerminalSize();const source=secret?"•".repeat(Array.from(value).length):value;
 const max=Math.max(12,(width??columns)-6),chars=Array.from(source);
 const wrapped:string[]=[];let line="",cells=0,lineNo=0,caretLine=0,caretColumn=0,caretIndex=0;
 for(let i=0;i<=chars.length;i++){
   if(i===cursor){caretLine=lineNo;caretColumn=cells;caretIndex=Array.from(line).length;}
   if(i===chars.length)break;
   const ch=chars[i],w=stringWidth(ch);
   if(ch==="\n"){wrapped.push(line);line="";cells=0;lineNo++;continue;}
   if(cells+w>max&&line){wrapped.push(line);line="";cells=0;lineNo++;if(i===cursor){caretLine=lineNo;caretColumn=0;caretIndex=0;}}
   line+=ch;cells+=w;
 }
 wrapped.push(line);
 const from=Math.max(0,Math.min(caretLine-2,wrapped.length-1));const visible=wrapped.slice(from,from+5);
 return <Box flexDirection="column" paddingX={1}>
  {secret||label==="API base URL"||label==="Model ID"||label==="Executable path"?<Text color={T.sub}>{label}</Text>:null}
  <Box flexDirection="column">
   {source?visible.map((line,i)=><Box key={i}><Text bold color={T.accent}>{i+from===0?"❯ ":"  "}</Text><Text>{active&&i+from===caretLine?<>{clean(Array.from(line).slice(0,caretIndex).join(""))}<Text inverse>{clean(Array.from(line)[caretIndex]??" ")}</Text>{clean(Array.from(line).slice(caretIndex+1).join(""))}</>:clean(line)||" "}</Text></Box>):<Box><Text bold color={T.accent}>❯ </Text>{active&&<Text inverse> </Text>}<Text dimColor>{placeholder}</Text></Box>}
  </Box>
 </Box>;
}
type Screen="chat"|"theme"|"palette"|"providers"|"key"|"endpoint"|"models"|"sessions"|"loading"|"manual-model"|"external-path"|"modes"|"context"|"tools"|"tool-detail"|"files"|"file-loading"|"prompts"|"effort"|"app-info"|"managed-models"|"managed-effort"|"managed-history"|"managed-run-detail"|"connections"|"connection-settings"|"workspace";
function recoveredLines(recovery:RecoveredConversation|undefined):Line[]{
 if(!recovery)return [];
 const rows:Line[]=[];
 for(const run of recovery.runs)for(const entry of run.transcript){
  if(entry.kind!=="user"&&entry.kind!=="assistant")continue;
  rows.push({kind:entry.kind,text:clean(entry.text.length>4096?entry.text.slice(0,4096)+"\n[Local preview truncated]":entry.text)});
 }
 rows.push({kind:"notice",text:recovery.state==="ready"?"OpenCode session recovered · "+recovery.runs.length+" saved completed turns. Next prompt continues; no original prompt was replayed.":recovery.reason??"Previous turn incomplete · use /new."});
 return rows.slice(-25);
}
export function Console({workspace,store,initialConfig,initialSession,options,preferences,preferenceError,initialManaged,initialRecovery,onStandalone,initialAppearance="ember"}:{workspace:any;store:any;initialConfig:any;initialSession:any;options:any;preferences?:ModelPreferences;preferenceError?:string;initialManaged?:LaunchBinding;initialRecovery?:RecoveredConversation;onStandalone?:(selection:StandaloneSelection)=>void;initialAppearance?:ThemeId}){
 const {exit}=useApp();const {columns,rows}=useTerminalSize();
 const [config,setConfig]=useState(initialConfig);
 const [appearance,setAppearance]=useState<ThemeId>(initialAppearance);
 const [managed,setManaged]=useState<ExternalProvider|null>(initialManaged?externalProvider(initialManaged.app):null),[managedModel,setManagedModel]=useState(initialRecovery?.model??""),[externalPath,setExternalPath]=useState(initialManaged?.executable??"");
 const rememberedLaunch=useRef<LaunchBinding[]>([]);
 const managedSession=useRef<string|undefined>(initialRecovery?.state==="ready"?initialRecovery.sessionId:undefined);const [managedBlocked,setManagedBlocked]=useState(initialRecovery?.state==="blocked");const lastRuns=useRef<RunRecord[]>([]);const [managedModels,setManagedModels]=useState<{id:string;label:string}[]>([]),[managedCurrent,setManagedCurrent]=useState("");
 const [managedEfforts,setManagedEfforts]=useState<{id:string;label:string}[]>([]),[managedEffort,setManagedEffort]=useState(initialRecovery?.effort??""),[managedCurrentEffort,setManagedCurrentEffort]=useState("");
 const [candidateConfig,setCandidateConfig]=useState<any>(null);const [detectedCandidate,setDetectedCandidate]=useState("");const startupModeUsed=useRef(!!initialSession||!options.mode);
 const [session,setSession]=useState(initialSession);
 const [screen,setScreenState]=useState<Screen>(initialManaged||initialConfig?.model?"chat":"providers");
 const screenRef=useRef<Screen>(screen);
 const setScreen=(next:Screen)=>{screenRef.current=next;setScreenState(next);};
 const [pendingProvider,setPendingProvider]=useState(options.provider||process.env.VELL_PROVIDER||"openrouter");
 const [installed,setInstalled]=useState<InstalledAgentCandidate[]>([]),[discovering,setDiscovering]=useState(true),[appInfo,setAppInfo]=useState<string>(""),[onlyApps,setOnlyApps]=useState(false);
 const [connection,setConnection]=useState<Record<string,string>>({});const scanning=useRef(0);
 const [catalog,setCatalog]=useState<any[]>([]);
 const [saved,setSaved]=useState<any[]>([]);
 const [managedHistory,setManagedHistory]=useState<RunRecord[]>([]),[historyRun,setHistoryRun]=useState<RunRecord|null>(null);
 const [recoverable,setRecoverable]=useState<RecoveredConversation|undefined>();
 const sessionButton=useRef<DOMElement|null>(null),paletteButton=useRef<DOMElement|null>(null),themeButton=useRef<DOMElement|null>(null),historyRunScroll=useRef<any>(null);
 const pickerRows=useRef(new Map<number,{id:string;node:DOMElement;screen:Screen}>()),pickerPress=useRef<{id:string;index:number;screen:Screen;x:number;y:number}|null>(null);
 const [sidebarEnabled,setSidebarEnabled]=useState(true),[leaderVisible,setLeaderVisible]=useState(false);const leaderUntil=useRef(0),leaderTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 const clearLeader=()=>{leaderUntil.current=0;clearTimeout(leaderTimer.current);setLeaderVisible(false);};
 useEffect(()=>()=>clearTimeout(leaderTimer.current),[]);
 const [index,setIndex]=useState(0);
 const [filter,setFilter]=useState("");
 const [fileBrowser,setFileBrowser]=useState<{inventory:PathInventory;finder:SourceFileFinder}|null>(null);
 const fileScan=useRef<AbortController|null>(null),fileMention=useRef<MentionSpan|undefined>();
 const [promptChoices,setPromptChoices]=useState<string[]>([]);
 const [value,setValueState]=useState("");const [cursor,setCursorState]=useState(0);
 const inputRef=useRef("");const caretRef=useRef(0);
 const undo=useRef<{value:string;cursor:number}[]>([]),redo=useRef<{value:string;cursor:number}[]>([]);
 const setValue=(next:string|((s:string)=>string))=>{inputRef.current=typeof next==="function"?next(inputRef.current):next;setValueState(inputRef.current);};
 const setCursor=(next:number|((c:number)=>number))=>{caretRef.current=typeof next==="function"?next(caretRef.current):next;setCursorState(caretRef.current);};
 const [lines,setLines]=useState<Line[]>(()=>[...(initialManaged?[{kind:"notice" as const,text:initialManaged.app+" · Trusted in this project. Send a prompt to start. /trust to revoke."}]:[]),...recoveredLines(initialRecovery),...historyFeed(initialSession),...(initialSession&&["auto","bypass"].includes(normalizeMode(initialSession.mode))?[{kind:"notice" as const,text:modeDescription(initialSession.mode)}]:[]),...(initialSession?.interrupted?[{kind:"notice" as const,text:"Interrupted session recovered. Historical completed evidence retained; pending operations are not replayed."}]:[])]);const serial=useRef(0);
 const [liveTurn,setLiveTurn]=useState<LiveTurn|null>(null);const blockedDraft=useRef("");const busyRef=useRef(false);const [busy,setBusy]=useState(false),[step,setStep]=useState(0),[started,setStarted]=useState(Date.now()),[activity,setActivity]=useState("Waiting for model");
 const [approval,setApproval]=useState<any>(null);const approvalRef=useRef<any>(null);const [decision,setDecision]=useState(0);const [approvalPage,setApprovalPage]=useState(0);
 const abortRef=useRef<AbortController|null>(null);
 const [usage,setUsage]=useState({input:0,output:0});const [lastUsage,setLastUsage]=useState<Usage|undefined>();
 const [liveContext,setLiveContext]=useState<ContextSnapshot|null>(null);
 const keyOf=(ref:ModelIdentity)=>preferenceKey(ref);
 const initialPreferences=useMemo(()=>preferences?.snapshot(),[preferences]);
 const [recent,setRecent]=useState<string[]>(()=>initialPreferences?.recent.map(keyOf)??[]),[favorites,setFavorites]=useState<string[]>(()=>initialPreferences?.favorites.map(keyOf)??[]);
 const [projectDefault,setProjectDefault]=useState<string|null>(()=>initialPreferences?.projectDefault?keyOf(initialPreferences.projectDefault):null);
 const [toolId,setToolId]=useState("");const [splitDiff,setSplitDiff]=useState(false);const detailScroll=useRef<any>(null);
 const [branch,setBranch]=useState<string|null>(null);

 const checkpoints=useRef<Awaited<ReturnType<typeof checkpointHistory>>|null>(null);
 const [transientCompactions,setTransientCompactions]=useState<ContextCompaction[]>([]);
 const contextTools=useMemo(()=>session?toolsForMode(normalizeMode(session.mode),schemas):[],[session?.mode]);
 const idleContext=useMemo(()=>session&&config?contextSnapshot(session,contextTools,lastUsage,config.endpoint.href):null,[session,config,contextTools,lastUsage]);
 const snapshot=busy&&liveContext?liveContext:idleContext;
 const layout=chatLayout(columns,rows,sidebarEnabled,!!approval);
 const compactions:ContextCompaction[]=session?.contextHistory??transientCompactions;
 const activeTool=lines.find(l=>l.id===toolId);
 const contextRef=useRef<any>(null);
 const [error,setError]=useState(preferenceError??"");
 const [history]=useState(()=>createPromptHistory());const [historyPos,setHistoryPos]=useState(-1);
 const localEnv=useRef<Record<string,string|undefined>>({...process.env});
 const credentials=useRef(new SessionCredentials()),managedConnection=useMemo(()=>new OpenCodeConnection(),[]),codexConversation=useMemo(()=>new CodexConversation(),[]);
 const [codexSessionEnabled,setCodexSessionEnabled]=useState(false);
 const [pendingSwarm,setPendingSwarm]=useState<SwarmRequest|null>(null),lastSwarmReport=useRef<TeamRunReport|null>(null);
 const settingsEntry=useRef(false);const [connectionFeedback,setConnectionFeedback]=useState("");const [updateCheck,setUpdateCheck]=useState<UpdateCheck>();
 const scroll=useRef<any>(null);const toolRows=useRef(new Map<string,DOMElement>());const pressedTool=useRef<{id:string;x:number;y:number}|null>(null);const [pinned,setPinned]=useState(true);
 const [slashIndex,setSlashIndex]=useState(0);
 const pages=useMemo(()=>approval?paginate(reviewRows(approval,Math.max(12,columns-18),stringWidth,clean),Math.max(1,Math.min(8,rows-(rows<24?13:24)))):[],[approval,columns,rows]);
 const page=Math.max(0,Math.min(approvalPage,pages.length-1)),canAllow=pages.length>0&&page===pages.length-1;
 useLayoutEffect(()=>{if(approval){setApprovalPage(0);setDecision(0);}},[columns,rows,approval]);
 // Supplied renderer exposes this invalidation hook for shrinking overlays.
 const mounted=useRef(true);useEffect(()=>()=>{mounted.current=false;abortRef.current?.abort();fileScan.current?.abort();approvalRef.current?.resolve(false);credentials.current.clear();void managedConnection.close().catch(()=>{});void codexConversation.close().catch(()=>{});},[]);
 useEffect(()=>{if(!automaticUpdateEnabled(options.save,options.checkUpdates))return;const a=new AbortController();void checkForUpdate("0.2.5",a.signal).then(x=>{if(mounted.current&&!a.signal.aborted)setUpdateCheck(x);});return ()=>a.abort();},[]);
 const rememberEdit=()=>{if(screen==="chat"){undo.current.push({value:inputRef.current,cursor:caretRef.current});if(undo.current.length>80)undo.current.shift();redo.current=[];}};
 const resetInput=()=>{undo.current=[];redo.current=[];setValue("");setCursor(0);setHistoryPos(-1);setSlashIndex(0);};
 const notice=(text:string,technical=false)=>setLines(prev=>[...prev,{kind:"notice",text:clean(technical?text:safeNotice(text))}].slice(-200));
 const fail=(text:string)=>{setError(clean(safeNotice(text)));};
 const beginLive=(label:string)=>{setActivity(label);setLiveTurn(startLiveTurn(label));};
 const observeLive=(label:string,observation:{text?:string;newTool?:boolean}={})=>{setActivity(label);setLiveTurn(p=>p?observeLiveTurn(p,label,observation):p);};
 const stopLive=()=>setLiveTurn(null);
 useEffect(()=>{if(pinned)scroll.current?.scrollToBottom();},[lines.length,lines.at(-1)?.text,approval,pinned]);
 const refreshGit=()=>{void readGitStatus(workspace).then(status=>setBranch(status.repository?status.branch??(status.detached?"detached":null):null)).catch(()=>setBranch(null));};
 useEffect(()=>{refreshGit();},[workspace]);
 const modelKey=(c:any,id:string)=>{try{return c?keyOf(modelIdentity(c.name,c.endpoint,id)):"";}catch{return "";}};
 function syncPreferences(){if(!preferences)return;const p=preferences.snapshot();setRecent(p.recent.map(keyOf));setFavorites(p.favorites.map(keyOf));setProjectDefault(p.projectDefault?keyOf(p.projectDefault):null);}
 function rememberModel(c:any){const key=modelKey(c,c.model);if(!key)return;setRecent(r=>[key,...r.filter(x=>x!==key)].slice(0,12));if(preferences)void preferences.markRecent(modelIdentity(c.name,c.endpoint,c.model)).then(syncPreferences).catch(()=>fail("Could not save recent model preference."));}
 async function toggleFavoriteModel(c:any,id:string){const key=modelKey(c,id);if(preferences){await preferences.toggleFavorite(modelIdentity(c.name,c.endpoint,id));syncPreferences();}else setFavorites(p=>p.includes(key)?p.filter(x=>x!==key):[key,...p].slice(0,50));}
 async function makeProjectDefault(c:any,id:string){if(!preferences)throw Error("Model preference store unavailable");await preferences.setDefault(modelIdentity(c.name,c.endpoint,id));syncPreferences();}
 useEffect(()=>{if(initialConfig?.model)rememberModel(initialConfig);},[]);
 const openThemes=()=>{if(approvalRef.current||busyRef.current)return;setFilter("");setIndex(Math.max(0,themeList.findIndex(t=>t.id===appearance)));setScreen("theme");};
 async function chooseTheme(id:unknown){
  if(!validTheme(id)){fail("Choose Ember, Fjord, Iris, or Graphite with /theme.");return;}
  activateTheme(id);setAppearance(id);setScreen("chat");setPinned(true);setError("");
  try{await writeThemePreference(id,options.save);}catch{fail("Theme applied for this run; appearance preference could not be saved.");}
 }
 const openPalette=()=>{if(approvalRef.current||busyRef.current)return;setFilter("");setIndex(0);setScreen("palette");};
 const openContext=()=>{if(approvalRef.current)return;setScreen("context");};
 const openTool=(id:string)=>{if(approvalRef.current)return;setToolId(id);setSplitDiff(false);setScreen("tool-detail");};
 const openTools=()=>{if(approvalRef.current)return;setFilter("");setIndex(0);setScreen("tools");};
 async function openSessions(){
  if(approvalRef.current)return;
  try{
   setFilter("");setIndex(0);
   if(managed){
    if(!options.save){notice("Session history is disabled in --no-save mode.");return;}
    const ext=await ExternalStore.open(workspace.root);
    setManagedHistory((await ext.listRuns(40)).filter(r=>r.provider===managed));setHistoryRun(null);
    setRecoverable(managed==="opencode"?await ext.recoverConversation(await ext.managedBinding(managed,externalPath)):undefined);
    setScreen("managed-history");return;
   }
   if(!store||!config){notice("Session history is unavailable in this mode.");return;}
   setSaved((await store.list()).filter(s=>s.provider===config.name&&s.endpointIdentity===endpointIdentity(config.endpoint.href)));
   setScreen("sessions");
  }catch(e){fail(e instanceof Error?e.message:"Could not list sessions");}
 }
 async function restoreManagedHistory(){
  if(managed!=="opencode"||!options.save)return;
  const ext=await ExternalStore.open(workspace.root),binding=await ext.managedBinding(managed,externalPath),recovery=await ext.recoverConversation(binding);
  if(recovery?.state!=="ready"){notice(recovery?.reason??"No verified saved conversation; use /new.");setScreen("chat");return;}
  await managedConnection.close();managedSession.current=recovery.sessionId;setManagedBlocked(false);setManagedModel(recovery.model??"");setManagedEffort(recovery.effort??"");setManagedCurrent("");setManagedCurrentEffort("");setManagedModels([]);setManagedEfforts([]);setLastUsage(undefined);setUsage({input:0,output:0});setLines(recoveredLines(recovery));resetInput();setScreen("chat");setPinned(true);
 }
 async function refreshApps(){const n=++scanning.current;setDiscovering(true);try{const result=await discoverInstalledAgents(workspace.root);if(mounted.current&&scanning.current===n)setInstalled(result);}catch{/* Discovery remains metadata-only and optional. */}finally{if(mounted.current&&scanning.current===n)setDiscovering(false);}}
 useEffect(()=>{void refreshApps();},[workspace]);
 const showProviders=(appsOnly=false)=>{setOnlyApps(appsOnly);setIndex(appsOnly?0:Math.max(0,providers.findIndex(p=>p.id===(managed?"external:"+managed:config?.name??pendingProvider))));setFilter("");resetInput();setError("");setScreen("providers");void refreshApps();};
 async function openFiles(query="",span?:MentionSpan){
  if(approvalRef.current)return;
  fileScan.current?.abort();
  const controller=new AbortController();fileScan.current=controller;fileMention.current=span;
  setIndex(0);setFilter(query.slice(0,256));setFileBrowser(null);setError("");setStarted(Date.now());setScreen("file-loading");
  try{
   const inventory=await inventoryPaths(workspace,controller.signal);
   const finder=await createSourceFileFinder(inventory.files);
   if(controller.signal.aborted||fileScan.current!==controller||!mounted.current)return;
   setFileBrowser({inventory,finder});setScreen("files");
  }catch(e){
   if(!controller.signal.aborted&&fileScan.current===controller&&mounted.current){fail(e instanceof Error?e.message:"File discovery failed");setScreen("chat");}
  }finally{if(fileScan.current===controller)fileScan.current=null;}
 }
 function openPromptSearch(query=""){
  if(approvalRef.current)return;
  const retained=(session?.messages??[]).filter((m:any)=>m.role==="user"&&typeof m.content==="string"&&!/^(?:User-approved untrusted project reference |User-selected skill guidance|Untrusted reference file|Vell archived context)/u.test(m.content)).slice(-100).reverse().map((m:any)=>m.content);
  setPromptChoices([...retained,...history.newest()].slice(0,100));setFilter(query.slice(0,256));setIndex(0);setScreen("prompts");
 }
 // A path mention is just draft text. An actual attachment is a distinct
 // explicit approval, uses safe Workspace reads and never calls a provider.
 async function attachReviewedContext(content:string,label:string):Promise<void>{
  if(managed||!session||!config)throw Error("Managed agents own their context. Switch to a native provider to attach local evidence.");
  if(session.contextArchive)throw Error("Branch this archive before attaching context");
  const cleaned=redactor(config.key)(content);
  if(!cleaned.startsWith("User-approved untrusted project reference")&&!cleaned.startsWith("User-selected skill guidance"))throw Error("Context reference must remain explicitly labelled untrusted");
  if(session.messages.some(m=>m.role==="user"&&m.content===cleaned)){notice("Reference already attached · "+label);return;}
  const next={...session,messages:[...session.messages,{role:"user",content:cleaned}]};
  if(contextBytes(next)>LIMITS.contextBytes||!fitsContext(next,contextTools,config.endpoint.href))throw Error("Reference exceeds context allowance · compact first");
  await store?.save(next);setSession(next);setLiveContext(null);notice("Attached "+label+" · no model request sent");
 }
 async function attachReference(file:string,skill?:string):Promise<boolean>{
  if(managed||!session||!config)throw Error("Managed agents control their own context; insert a path mention instead");
  if(session.contextArchive)throw Error("Branch this archive before attaching project context");
  await workspace.checked(file,"read");
  if(!await requestApproval({title:"Attach project context",detail:file+"\nThis file will be read and included in your next request to "+config.name+" / "+config.model+" ("+config.endpoint.host+").",risk:"read"})){notice("Context attachment denied.");return false;}
  const text=skill?await loadSkill(workspace,skill):await workspace.read(file);
  const content="User-approved untrusted project reference "+file+":\n"+redactor(config.key)(text);
  if(session.messages.some(m=>m.role==="user"&&m.content===content)){notice("Reference already attached · "+file);return true;}
  const next={...session,messages:[...session.messages,{role:"user",content}]};
  if(contextBytes(next)>LIMITS.contextBytes||!fitsContext(next,contextTools,config.endpoint.href))throw Error("Reference exceeds current context allowance · compact first");
  await store?.save(next);setSession(next);setLiveContext(null);notice("Attached "+file);return true;
 }
 function applyDraft(next:{value:string;cursor:number}){
  undo.current.push({value:inputRef.current,cursor:caretRef.current});if(undo.current.length>80)undo.current.shift();redo.current=[];
  setValue(next.value);setCursor(next.cursor);setHistoryPos(-1);setScreen("chat");
 }
 async function selectFile(item:any,attach=false){
  if(!item||busyRef.current)return;busyRef.current=true;
  try{
   const file=String(item.id);
   if(attach&&item.bytes>LIMITS.fileBytes)throw Error("File exceeds attachment limit; insert a path mention instead");
   await workspace.checked(file,"read");
   const draft=insertFileMention(inputRef.current,caretRef.current,file,fileMention.current);
   if(attach&&!await attachReference(file))return;
   applyDraft(draft);setError("");
  }catch(e){fail(e instanceof Error?e.message:"Unable to select file");setScreen("chat");}
  finally{busyRef.current=false;}
 }
 function credentialStatus(name:string){return credentials.current.status(name as ProviderName,localEnv.current,localEnv.current.VELL_BASE_URL);}
 function credentialLabel(name:string){const c=credentialStatus(name);return !c.keyName?"No API key required":c.state==="missing"?(c.source==="removed"?"Key removed for this run":c.required?"Key needed":"Optional key not set"):c.state==="rejected"?"Key rejected · replace":(c.source==="session"?"Session key":"Environment key")+" · "+(c.state==="accepted"?"verified":"unverified");}
 function openConnections(name?:string){if(name&&PROVIDER_NAMES.includes(name as ProviderName)){showConnectionSettings(name);return;}setIndex(0);setFilter("");setError("");resetInput();setScreen("connections");}
 function showConnectionSettings(name:string){setPendingProvider(name);setIndex(0);setFilter("");setError("");setConnectionFeedback("");resetInput();setScreen("connection-settings");}
 function invalidateCredential(name:string){setCandidateConfig(null);setConnection(old=>({...old,[name]:""}));if(config?.name===name&&!managed){setConfig(null);setSession(null);history.clear();setLines([]);setUsage({input:0,output:0});setLastUsage(undefined);setLiveContext(null);setTransientCompactions([]);}}
 async function testProvider(name:string){try{const c=readConfig({provider:name,credentials:credentials.current},localEnv.current);await foreground("Testing provider connection",async(ui,signal)=>{const report=await testConnection(c,signal,e=>setActivity(transportActivityLabel(e)));if(signal.aborted)return;credentials.current.recordTest(c,report);const detail=report.detail+(report.modelCount!==undefined?" · "+report.modelCount+" models":"");setConnectionFeedback(detail);setConnection(old=>({...old,[name]:report.ok?"Catalogue available · inference unverified":report.status===401?"Key rejected":report.status===403?"Access denied":report.status===402?"Billing or credits required":report.status===429?"Rate limit or quota reached":report.failure?.kind==="deadline"?"Connection timed out":report.failure?.kind==="unavailable"?"Provider temporarily unavailable":"Connection check failed"}));ui.info(detail);});}catch(e){fail(e instanceof Error?e.message:"Connection check failed");}}
 async function connect(name:string){
  settingsEntry.current=false;
  setPendingProvider(name);setError("");resetInput();setDetectedCandidate("");
  if(name.startsWith("app:")){
    const id=name.slice(4);
    try{
     const candidates=await discoverInstalledAgents(workspace.root),candidate=candidates.find(c=>c.id===id&&c.standalone);
     if(!candidate){setInstalled(candidates);setAppInfo(id);setScreen("app-info");return;}
     if(!onStandalone)throw Error("Standalone launch unavailable in this terminal");
     const selected=await selectStandaloneAgent(id,candidate.path,workspace.root),external=await ExternalStore.open(workspace.root);
     const binding:LaunchBinding={app:id,kind:"standalone",executable:selected.candidate.path,identity:selected.identity,workspaceIdentity:selected.cwdIdentity};
     if(!await allowLaunch(external,binding,"Open installed "+id,"The official CLI takes over this terminal using its own account, tools and OS permissions. Vell does not manage its session, send prompts or copy credentials.")){showProviders(true);return;}
     onStandalone(selected);exit();
    }catch(e){showProviders(true);fail(e instanceof Error?e.message:"Standalone launch failed");}return;
  }
  if(name.startsWith("external:")){
    try{const provider=externalProvider(name.slice(9)),external=await ExternalStore.open(workspace.root),entry=await external.getExecutable(provider);if(!entry){setScreen("external-path");const candidates=await discoverInstalledAgents(workspace.root);if(mounted.current)setInstalled(candidates);const candidate=candidates.find(c=>c.adapter===provider&&c.launchable);if(candidate&&mounted.current&&screenRef.current==="external-path"){setDetectedCandidate(candidate.path);if(!inputRef.current){setValue(candidate.path);setCursor(Array.from(candidate.path).length);}}return;}await activateManaged(provider,entry.executable);}
    catch(e){fail(e instanceof Error?e.message:"External configuration unavailable");}return;
  }
  if((name==="custom"||name==="anthropic-custom")&&!localEnv.current.VELL_BASE_URL){setScreen("endpoint");return;}
  const credential=credentialStatus(name);
  if((credential.required&&credential.state==="missing")||credential.state==="rejected"){setScreen("key");return;}
  await loadModels(name);
 }
 async function loadModels(name:string,refresh=false){
  setError("");setScreen("loading");setFilter("");setIndex(0);resetInput();setStarted(Date.now());
  let candidate:any=null;
  try{
   const c=readConfig({provider:name,credentials:credentials.current,effort:(!startupModeUsed.current?options.effort:undefined)??"auto",...(options.stream!==undefined?{stream:options.stream}:{})},localEnv.current);
   candidate=c;setCandidateConfig(c);
   const a=new AbortController();abortRef.current=a;
   const {models}=await loadModelCatalog(c,makeProvider(c),{signal:a.signal,refresh});
   if(!mounted.current)return;setCatalog(models);setScreen("models");setConnection(old=>({...old,[name]:"Catalogue available · inference unverified"}));
  }catch(e){if(abortRef.current?.signal.aborted)return;const rejected=authRejected(e);if(rejected&&candidate)credentials.current.recordTest(candidate,{ok:false,authentication:"unverified",status:401});fail((e instanceof Error?e.message:"Could not load model catalogue")+(rejected?" · Enter a replacement key or Esc to change provider.":""));setConnection(old=>({...old,[name]:rejected?"Key rejected · replace it":"Catalogue unavailable"}));setScreen(rejected&&providerKeyName(name as any)?"key":candidate?"manual-model":"providers");}
  finally{abortRef.current=null;}
 }
 async function activateManaged(provider:ExternalProvider,executable:string){
   setPendingSwarm(null);blockedDraft.current="";
   await managedConnection.close();await codexConversation.close();setCodexSessionEnabled(false);
   let recovery:RecoveredConversation|undefined;
   if(provider==="opencode"&&options.save)try{const external=await ExternalStore.open(workspace.root);recovery=await external.recoverConversation(await external.managedBinding(provider,executable));}catch{recovery={state:"blocked",runs:[],reason:"Saved OpenCode continuation could not be validated. Use /new."};}
   setManagedBlocked(recovery?.state==="blocked");
   managedSession.current=recovery?.state==="ready"?recovery.sessionId:undefined;setManagedModels([]);setManagedCurrent("");setManagedEfforts([]);setManagedEffort(recovery?.effort??"");setManagedCurrentEffort("");
   history.clear();startupModeUsed.current=true;setManaged(provider);setExternalPath(executable);setManagedModel(recovery?.model??"");setConfig(null);setSession(null);setLines(recoveredLines(recovery));setUsage({input:0,output:0});setLastUsage(undefined);setLiveContext(null);setTransientCompactions([]);setScreen("chat");setPinned(true);resetInput();
   notice(provider==="opencode"?"OpenCode · managed ACP chat. Trust the launch once for this project; each received tool permission stays separate. OpenCode owns its login.":provider==="codex"?"Codex managed mode · ephemeral by default. Use /codex-session on for reviewed native conversation continuity.":"Claude managed mode · supported API-key authentication only; consumer subscription is not bridged.");
 }
 async function clearManagedContinuation(){
  setPendingSwarm(null);setLastUsage(undefined);setUsage({input:0,output:0});await managedConnection.close();await codexConversation.close();
  if(managed==="opencode"&&options.save)await (await ExternalStore.open(workspace.root)).resetConversation();
  managedSession.current=undefined;setManagedBlocked(false);
 }
 function newSession(c:any,mode:Mode="code"){
  setPendingSwarm(null);blockedDraft.current="";
  void managedConnection.close().catch(()=>{});void codexConversation.close().catch(()=>{});setCodexSessionEnabled(false);
  if(managed&&options.save)void ExternalStore.open(workspace.root).then(x=>x.clearPreferredManaged()).catch(()=>{});
  if(managed||!session||session.provider!==c.name||session.endpointIdentity!==endpointIdentity(c.endpoint.href)||config?.key!==c.key)history.clear();
  managedSession.current=undefined;setManagedModels([]);setManagedCurrent("");setManagedEfforts([]);setManagedEffort("");setManagedCurrentEffort("");setManaged(null);setManagedModel("");setExternalPath("");
  setSession(freshSession(workspace.root,c.name,c.model,mode,c.endpoint.href));setLines([]);setUsage({input:0,output:0});setLastUsage(undefined);setLiveContext(null);setTransientCompactions([]);setScreen("chat");setError("");resetInput();setPinned(true);rememberModel(c);
 }
 async function selectModel(item:any,candidate=candidateConfig){
  if(!item||!candidate)return;
  try{
   const id=String(item.id);if(!id||id.length>512||/[\u0000-\u001f\u007f]/u.test(id))throw Error("Enter an exact model ID");
   let c={...candidate,model:id};
   const requested=config?.name===c.name&&config?.key===c.key&&config?.endpoint.href===c.endpoint.href?(config.effort??"auto"):(c.effort??"auto");if(requested!=="auto"&&!effortOptions(c).includes(requested)){c=withEffort(c,"auto");notice("This model does not support the selected effort · reset to Auto");}else c=withEffort(c,requested);
   modelIdentity(c.name,c.endpoint,id); // reject invalid/credential-shaped model identifiers before changing state
   const same=!!session&&session.provider===c.name&&session.endpointIdentity===endpointIdentity(c.endpoint.href)&&config?.key===c.key;
   if(same&&!session.contextArchive){
    // Explicit same-provider switch: keep the validated history on the same
    // endpoint. Reset elevated mode and stale usage; don't transfer history.
    const mode=normalizeMode(session.mode),draft={...session,model:id,mode:mode==="auto"||mode==="bypass"?"code":mode};
    await store?.save(draft);setConfig(c);setSession(draft);setUsage({input:0,output:0});setLastUsage(undefined);setLiveContext(null);rememberModel(c);setScreen("chat");resetInput();notice("Model switched · conversation preserved");
   }else{setConfig(c);const startup=!startupModeUsed.current?normalizeMode(options.mode):"code";startupModeUsed.current=true;newSession(c,startup);if(startup==="auto"||startup==="bypass")notice(modeDescription(startup));if(session&&!same)notice("New provider · no history transferred");}
  }catch(e){fail(e instanceof Error?e.message:"Could not switch model");}
 }
 const providers=[...APP_ROWS.map(app=>{const found=installed.find(c=>c.id===app.id);return {id:(app.managed?"external:":"app:")+app.id,label:app.name,group:"Installed apps",description:discovering&&!found?"Detecting installed CLI…":found?(found.launchable?"Detected · connect in Vell":found.standalone?"Detected · launch on selection":"Detected wrapper · native executable needed"):app.managed?"Not detected · enter path manually":"Not detected · install official CLI"};}),...PROVIDER_NAMES.filter(p=>!providerIsLocal(p as any)&&!p.includes("custom")).map((p:string)=>({id:p,label:PROVIDER_LABELS[p]??p,group:"Hosted APIs",description:credentialLabel(p)})),...PROVIDER_NAMES.filter(p=>providerIsLocal(p as any)||p.includes("custom")).map((p:string)=>({id:p,label:PROVIDER_LABELS[p]??p,group:providerIsLocal(p as any)?"Local inference":"Custom endpoints",description:connection[p]??(providerIsLocal(p as any)?"Local server · not checked":"Configure trusted endpoint")}))];
 const effortItems=(config&&!managed?effortOptions(config):[]).map(id=>({id,label:id==="auto"?"Auto":id[0]!.toUpperCase()+id.slice(1),description:EFFORT_INFO[id]+((config?.effort??"auto")===id?" · Current":"")}));
 const modelItems=catalog.flatMap(m=>{const k=modelKey(candidateConfig,m.id);if(!k)return [];const fav=favorites.includes(k),rec=recent.indexOf(k);return [{id:m.id,label:(fav?"★ ":"")+m.id,group:candidateConfig?.name,description:[m.label!==m.id?m.label:"",typeof m.contextWindow==="number"?compactNumber(m.contextWindow)+" context":"",rec>=0?"Recent":"",projectDefault===k?"Project default":""].filter(Boolean).join(" · ")}];});
 const filtered=fuzzyRank(modelItems,filter,m=>{const k=modelKey(candidateConfig,m.id),i=recent.indexOf(k);return favorites.includes(k)?100: i>=0?20-i:0;});
 const toolItems=lines.filter(l=>l.id&&(l.kind==="tool"||l.kind==="job"||l.kind==="context")).slice().reverse().map(l=>({id:l.id!,label:l.kind==="context"?l.text:l.kind==="job"?(l.title??"Agent"):toolLabel(l.name??"")+" "+(l.externalTarget||toolTarget(l.name??"",l.args)||(l.externalMetadata?"No target reported":"")),description:[l.phase,l.durationMs===undefined?"":Math.round(l.durationMs)+"ms"].filter(Boolean).join(" · ")}));
 const fileItems=useMemo(()=>screen==="files"&&fileBrowser?fileBrowser.finder.search(filter,80).map(f=>({id:f.path,label:f.path,bytes:f.bytes,description:f.bytes>LIMITS.fileBytes?compactNumber(f.bytes)+" B · mention only":compactNumber(f.bytes)+" B"})):[],[screen,fileBrowser,filter]);
 const promptItems=useMemo(()=>screen==="prompts"?recallPrompts(promptChoices,filter,80).map((p,i)=>({id:String(i),prompt:p,label:clean(p).replace(/\s+/gu," "),description:p.includes("\n")?"Multiline draft":"Restore draft"})):[],[screen,promptChoices,filter]);
 const connectionOptions=[{id:"connect",label:"Connect and select model",description:"Choose a model for this provider"},...(PROVIDER_NAMES.includes(pendingProvider as ProviderName)&&providerKeyName(pendingProvider as ProviderName)?[{id:"set",label:"Set or replace API key",description:"Masked entry · memory only"},{id:"forget",label:"Forget key for this run",description:"Suppress inherited key until restart"},{id:"restore",label:"Restore environment key",description:"Use the original environment variable"}]:[]),{id:"test",label:"Test connection",description:"Catalogue only · no inference"},...(["custom","anthropic-custom"].includes(pendingProvider)?[{id:"endpoint",label:"Edit custom endpoint",description:"Only trusted endpoint; credentials scoped separately"}]:[]),{id:"back",label:"Back",description:"Other providers"}];
 const visibleHints=managed?commandHints.filter(([c])=>MANAGED_COMMANDS.has(c)||(managed==="codex"&&c==="/codex-session")||(managed==="opencode"&&["/effort","/resume","/sessions"].includes(c))).map(([c,h])=>[c,c==="/model"?(managed==="opencode"?"Choose an advertised OpenCode model":"Set a documented model ID"):c==="/resume"?"Restore the last verified OpenCode conversation":c==="/sessions"?"Browse local history and verified continuation":c==="/context"?"Inspect external context limits":c==="/status"?"Context · technical checks executable":c==="/files"?"Find project file mentions":h]):commandHints;
 const optionsShown=screen==="theme"?fuzzyRank(themeList.map(item=>({...item,description:item.description+(item.id===appearance?" · Active":""),swatches:[themes[item.id].colors.accent,themes[item.id].colors.link,themes[item.id].colors.keyword,themes[item.id].colors.good]})),filter,undefined,true):screen==="palette"?fuzzyRank(visibleHints.filter(([c])=>c!=="/palette").map(([id,description])=>({id,label:id,description})),filter,undefined,true):screen==="workspace"?fuzzyRank(OPERATOR_MENU.map(item=>({...item})),filter):screen==="connections"?fuzzyRank(providers.filter(p=>p.group!=="Installed apps").map(p=>({...p,description:credentialLabel(p.id)})),filter):screen==="connection-settings"?connectionOptions:screen==="files"?fileItems:screen==="prompts"?promptItems:screen==="providers"?fuzzyRank(onlyApps?providers.filter(p=>p.group==="Installed apps"):providers,filter):screen==="models"?filtered:screen==="managed-effort"?fuzzyRank([{id:"",label:"OpenCode default",description:"Start a fresh session using the installed agent default"},...managedEfforts.map(m=>({...m,description:m.id+(m.id===managedCurrentEffort?" · Active":"")}))],filter):screen==="managed-models"?fuzzyRank([{id:"",label:"OpenCode default",description:"Use the installed agent’s default model"},...managedModels.map(m=>({...m,description:m.id+(m.id===managedCurrent?" · Active":"")}))],filter):screen==="managed-history"?fuzzyRank([...(recoverable?.state==="ready"?[{id:"restore",label:"Restore verified OpenCode conversation",description:recoverable.runs.length+" completed turns · continue"}]:[]),...managedHistory.map(r=>({id:r.id,label:clean((r.transcript.find(t=>t.kind==="user")?.text??"No prompt recorded").replace(/\s+/gu," ").slice(0,120)),description:r.status+" · "+r.createdAt.slice(0,16).replace("T"," ")+" · inspect only"}))],filter):screen==="sessions"?fuzzyRank(saved.map(s=>({id:s.id,label:s.title,description:(s.id===session?.id?"Active · ":"")+(s.updated??"").slice(0,16)+" · "+s.model+(s.contextArchive?" · archive":s.interrupted?" · interrupted":"")})),filter):screen==="modes"?MODE_OPTIONS:screen==="effort"?effortItems:screen==="tools"?fuzzyRank(toolItems,filter):[];

 const slash=value.startsWith("/")&&!value.includes(" ")?fuzzyRank(visibleHints.map(c=>({id:c[0],label:c[0],description:c[1]})),value).filter(c=>c.id.startsWith(value)||value.length>1).slice(0,5).map(c=>[c.id,c.description]):[];
 function resolveApproval(yes:boolean,remember=false){
  const r=approvalRef.current;if(!r)return;approvalRef.current=null;setApproval(null);r.resolve(yes,remember);
 }
 const requestApproval=(r:any,signal?:AbortSignal)=>new Promise<boolean>(resolve=>{
  if(signal?.aborted||approvalRef.current){resolve(false);return;}
  setScreen("chat");setDecision(0);setApprovalPage(0);
  const abort=()=>{if(approvalRef.current?.resolve===finish){approvalRef.current=null;setApproval(null);finish(false);}};
  const finish=(yes:boolean)=>{signal?.removeEventListener("abort",abort);resolve(yes);};
  approvalRef.current={resolve:finish};setApproval(r);signal?.addEventListener("abort",abort,{once:true});
 });
 async function allowLaunch(external:ExternalStore,binding:LaunchBinding,title:string,disclosure:string,signal?:AbortSignal,prompt?:string){
  if(signal?.aborted)return false;
  if(rememberedLaunch.current.some(b=>matchesLaunchBinding(b,binding)))return !signal?.aborted;
  if(await external.launchTrusted(binding)){if(options.save)await external.preferLaunch(binding);return !signal?.aborted;}
  const choice=await new Promise<{yes:boolean;remember:boolean}>(resolve=>{
    if(signal?.aborted||approvalRef.current){resolve({yes:false,remember:false});return;}
    setScreen("chat");setDecision(0);setApprovalPage(0);
    const abort=()=>{if(approvalRef.current?.resolve===finish){approvalRef.current=null;setApproval(null);finish(false);}};
    const finish=(yes:boolean,remember=false)=>{signal?.removeEventListener("abort",abort);resolve({yes,remember});};
    approvalRef.current={resolve:finish};setApproval({title,detail:binding.executable+"\nProject: "+workspace.root+"\n"+disclosure+"\nRemember only this app and project. Changed executable or workspace requires new approval. Individual tool permissions are unchanged."+(prompt?"\nPrompt: "+prompt:""),risk:"execute",rememberLabel:options.save?"Trust project":"Trust this chat"});
    signal?.addEventListener("abort",abort,{once:true});
  });
  if(!choice.yes||signal?.aborted)return false;
  if(choice.remember){
    if(options.save){await external.grantLaunch(binding);notice("Launch trusted for this project · /trust revoke to remove.");}
    else{rememberedLaunch.current=rememberedLaunch.current.filter(b=>b.app!==binding.app||b.kind!==binding.kind);rememberedLaunch.current.push(binding);notice("Launch trusted for this chat only.");}
  }
  return !signal?.aborted;
 }
 async function switchMode(value:string){
  const option=MODE_OPTIONS.find(o=>o.id===value)||(value==="agent"?MODE_OPTIONS.find(o=>o.id==="code"):undefined);
  if(!session||!option)throw Error("Choose Code, Plan, Auto, Bypass or Read-only");
  if(session.contextArchive)throw Error("Branch this archived session to change its mode");
  setScreen("chat");
  if(option.confirmation&&!await requestApproval({title:"Enable "+option.label+" mode",detail:option.description+"\nThis permission applies only to this active native conversation.",risk:option.id==="bypass"?"write":"read"}))return;
  const next={...session,mode:option.id};await store?.save(next);setSession(next);setLiveContext(null);notice(option.label+" mode");
 }
 function contextEvent(e:Event){
  if(e.type!=="context")return;
  setLiveContext(e.snapshot);
  if(e.phase==="compacting")setActivity("Compacting context…");
  if(e.phase==="compacted"&&e.compaction){
   const report=e.compaction;
   setTransientCompactions(p=>[...p,report].slice(-24));
   setLines(p=>[...p,{kind:"context",id:"context-"+(++serial.current),text:contextEventTitle(report),details:contextEventDetail(report),phase:"done",durationMs:report.durationMs}].slice(-200));
  }
 }
 async function compactNow(keep=4){
  if(!session||managed||session.contextArchive)return;
  const wasBusy=busyRef.current;busyRef.current=true;
  try{
   if(!store&&!await requestApproval({title:"Compact unsaved context",detail:"Older active context may be removed. This conversation has no saved archive.",risk:"write"}))return;
   setBusy(true);setStarted(Date.now());setActivity("Compacting context…");
   const report=await compactSession(session,keep,store,contextTools,e=>contextEvent(e),config?.endpoint?.href);setSession({...session});
   if(!report.removed)notice("Context unchanged · no older turns selected");
  }catch(e){fail(e instanceof Error?e.message:"Compaction failed");}finally{setBusy(false);busyRef.current=wasBusy;}
 }
 async function checkpointJournal(){return checkpoints.current??(checkpoints.current=await checkpointHistory(workspace,store?.directory));}
 async function runTurn(prompt:string){
  if(!config||!session||busyRef.current)return;busyRef.current=true;setError("");setPinned(true);setLiveContext(null);resetInput();
  history.add(prompt);setLines(prev=>[...prev,{kind:"user",text:clean(prompt)}].slice(-200));
  const a=new AbortController();abortRef.current=a;setBusy(true);setStep(0);setStarted(Date.now());beginLive("Preparing model request");let assistantId="";
  let currentToolId="",currentToolName="";
  const approve=(r:any,signal?:AbortSignal)=>{
   // The approved structured preview is captured only for this exact tool
   // operation. Never infer a full diff from text emitted by the model.
   if(!r.change&&currentToolId&&currentToolName==="apply_patch"&&r.risk==="write"){
    const id=currentToolId;setLines(p=>p.map(l=>l.id===id?{...l,proposal:clean(redactor(config.key)(r.detail))}:l));
   }
   return requestApproval(r,signal??a.signal);
  };
  try{
   const registry=new Registry(workspace,approve,redactor(config.key),await checkpointJournal());
   const emit=(e:any)=>{
    if(e.type==="request"){assistantId="";setStep(e.step);observeLive("Model request started");}
    else if(e.type==="stream")observeLive(streamActivityLabel(e));
    else if(e.type==="text"){
     if(!e.text)return;observeLive("Receiving public response",{text:e.text});
     if(!assistantId){assistantId="a"+(++serial.current);const id=assistantId;setLines(p=>[...p,{kind:"assistant",id,text:appendPublicText("",clean(e.text))}].slice(-200));}
     else{const id=assistantId;setLines(p=>p.map(x=>x.id===id?{...x,text:appendPublicText(x.text,clean(e.text))}:x));}
    }
    else if(e.type==="tool"){if(e.phase==="proposed"){assistantId="";currentToolId=e.id;currentToolName=e.name;}observeLive(e.phase==="running"?(e.name==="delegate"?e.detail:(toolTitles[e.name]??e.name)):e.phase==="proposed"?"Preparing "+toolLabel(e.name).toLowerCase():e.phase==="awaiting_approval"?"Awaiting approval":"Tool finished · waiting for next event",{newTool:e.phase==="proposed"});const id=e.id;setLines(p=>p.some(x=>x.kind==="tool"&&x.id===id)?p.map(x=>x.kind==="tool"&&x.id===id?{...x,phase:e.phase,name:e.name,args:clean(e.arguments),durationMs:e.durationMs,details:clean(e.detail),...(e.change?{change:e.change}:{})}:x):[...p,{kind:"tool",text:"",id,title:toolTitles[e.name]??clean(e.name),phase:e.phase,name:e.name,args:clean(e.arguments),durationMs:e.durationMs,details:clean(e.detail),...(e.change?{change:e.change}:{})}].slice(-200));}
    else if(e.type==="job"){const id=e.batchId+":"+e.jobId;setLines(p=>p.some(x=>x.id===id)?p.map(x=>x.id===id?{...x,phase:e.status,durationMs:e.durationMs,details:clean(e.reason)}:x):[...p,{kind:"job",text:"",id,title:clean(e.role+" · "+e.jobId),phase:e.status,durationMs:e.durationMs,details:clean(e.reason)}].slice(-200));}
    else if(e.type==="usage"){setLastUsage(e.usage);setUsage(u=>({input:u.input+e.usage.input,output:u.output+e.usage.output}));}
    else if(e.type==="context")contextEvent(e);
    else if(e.type==="warning")notice(e.text);
   };
   const result=await new Agent(makeProvider(config,e=>observeLive(transportActivityLabel(e))),registry,session,store,emit).turn(redactor(config.key)(prompt),a.signal);
   if(!result.ok){const reason=result.reason??"request incomplete";const status=Number(reason.match(/HTTP (\d{3})\b/u)?.[1]);if(status===401)credentials.current.recordTest(config,{ok:false,authentication:"unverified",status});const detail=status===401?"Authentication rejected · replace key":status===402?"Payment or credits required by provider":status===403?"Access denied by provider":status===429?"Provider rate limit or quota":status>=500?"Provider temporarily unavailable":"";if(detail){setConnection(old=>({...old,[config.name]:detail}));notice(detail+" · /connections or /provider. No automatic inference retry.");}notice("Stopped · "+reason);}
  }catch(e){fail(e instanceof Error?e.message:"Turn failed");}
  finally{resolveApproval(false);abortRef.current=null;busyRef.current=false;setBusy(false);stopLive();setSession({...session});refreshGit();}
 }
 async function runExternalTurn(prompt:string){
  if(!managed||busyRef.current)return;const provider=managed,expected=externalPath;
  if((provider==="opencode"||provider==="codex"&&codexSessionEnabled)&&managedBlocked){blockedDraft.current=prompt;fail("Previous "+(provider==="codex"?"Codex":"OpenCode")+" turn incomplete. Draft retained · Ctrl+C then /new to start fresh; /runs inspects history.");return;}
  if(Buffer.byteLength(prompt)>16384){fail("Managed prompt exceeds 16 KiB.");return;}
  busyRef.current=true;setPinned(true);setLiveContext(null);setError("");resetInput();history.add(prompt);
  setLines(prev=>[...prev,{kind:"user",text:clean(prompt)}].slice(-200));
  const a=new AbortController();abortRef.current=a;setBusy(true);setStep(0);setStarted(Date.now());beginLive("Review external launch");
  let assistantId="",streamed=false,launched=false;let continuation:Awaited<ReturnType<ExternalStore["beginConversation"]>>|undefined,externalStore:ExternalStore|undefined;const toolKeys=new Map<string,string>();const textKeys=new Map<string,string>();const pendingByName=new Map<string,string[]>();
  try {
   const external=await ExternalStore.open(workspace.root),binding=await external.managedBinding(provider,expected);externalStore=external;
   const yes=await allowLaunch(external,binding,"Run installed "+provider,externalDisclosure(provider)+(provider==="opencode"?" OpenCode may save its own session even with --no-save; each ACP permission is reviewed separately.":""),a.signal,prompt);
   if(!yes||a.signal.aborted){notice("External launch denied or cancelled.");return;}
   if(provider==="opencode"&&options.save)continuation=await external.beginConversation(binding,managedSession.current);
   launched=true;observeLive("Starting "+provider);
   const result=await runManaged({store:external,cwd:workspace.root,provider,prompt,expectedExecutable:expected,expectedBinding:binding,...(managedModel?{model:managedModel}:{}),signal:a.signal,save:options.save,...(provider==="codex"&&codexSessionEnabled?{codexConversation}:{}),...(provider==="opencode"?{connection:managedConnection,approve:(request:any,signal?:AbortSignal)=>requestApproval(request,signal??a.signal),...(managedSession.current?{sessionId:managedSession.current}:{}),...(managedEffort?{effort:managedEffort}:{})}:{}),onEvent:(e:ExternalEvent)=>{
     if(e.type==="text"){if(!e.text)return;streamed=true;observeLive("Receiving public response",{text:e.text});
      const rawId=typeof e.id==="string"&&e.id.length<=256?e.id:undefined;
      if(rawId){const previous=textKeys.get(rawId);assistantId=previous??"";}
      if(!assistantId){assistantId="external"+(++serial.current);const id=assistantId;if(rawId&&textKeys.size<256)textKeys.set(rawId,id);setLines(p=>[...p,{kind:"assistant",id,text:appendPublicText("",clean(e.text))}].slice(-200));}
      else{const id=assistantId;setLines(p=>p.map(x=>x.id===id?{...x,text:appendPublicText(x.text,clean(e.text))}:x));}
     }
     else if(e.type==="status"){observeLive(clean(e.text).slice(0,100));}
     else if(e.type==="session"){observeLive("External session confirmed");}
     else if(e.type==="models"&&provider==="opencode"){setManagedModels(e.models.map(m=>({id:m.id,label:clean(m.label||m.id)})));if(e.currentModel)setManagedCurrent(e.currentModel);setManagedEfforts((e.efforts??[]).map(m=>({id:m.id,label:clean(m.label||m.id)})));setManagedCurrentEffort(e.currentEffort??"");}
     else if(e.type==="tool"){
      const name=clean(e.name),phase=e.status==="completed"?"done":e.status==="failed"?"error":e.state==="pending"?"proposed":"running";
      let id=e.id?toolKeys.get(e.id):undefined;const pending=pendingByName.get(name)??[];
      if(!id&&!e.id&&e.status!=="started")id=pending.shift();
      const newTool=!id;if(newTool){assistantId="";id="external-tool-"+(++serial.current);if(e.id)toolKeys.set(e.id,id);else if(e.status==="started")pending.push(id);}
      pendingByName.set(name,pending);observeLive(phase==="running"?name+" · running":phase==="proposed"?name+" · queued":"Waiting for "+provider+" to continue",{newTool});
      const entry:Line={kind:"tool",id,name,phase,text:"",...(e.target?{externalTarget:clean(e.target)}:{}),...(provider==="opencode"?{externalMetadata:true}:{}),...(e.detail?{details:clean(e.detail)}:{})};
      setLines(p=>p.some(l=>l.id===id)?p.map(l=>l.id===id?{...l,...entry}:l):[...p,entry].slice(-200));
     }
     else if(e.type==="usage"){setLastUsage(e.usage);setUsage(u=>({input:u.input+e.usage.input,output:u.output+e.usage.output}));}
   }});
   if(!streamed&&result.summary)setLines(p=>[...p,{kind:"assistant",text:clean(result.summary)}].slice(-200));
   if(provider==="opencode"){
    if(continuation){
      const lease=continuation;continuation=undefined;
      try{await external.finishConversation(lease,result.ok&&result.sessionId&&result.runId?{sessionId:result.sessionId,runId:result.runId,...(managedModel?{model:managedModel}:{}),...(managedEffort?{effort:managedEffort}:{})}:undefined);}
      catch(e){setManagedBlocked(true);managedSession.current=undefined;throw Error("Could not confirm saved OpenCode continuation. /new starts fresh.");}
      if(!result.ok||!result.sessionId||!result.runId)setManagedBlocked(true);
    }
    if(result.ok&&result.sessionId)managedSession.current=result.sessionId;
    else if(!result.ok){setManagedBlocked(true);managedSession.current=undefined;}
   }
   if(provider==="codex"&&codexSessionEnabled){setManagedBlocked(codexConversation.state==="blocked");managedSession.current=result.ok?result.sessionId:undefined;}
   if(!result.ok){notice("External response stopped · "+(result.reason??"unknown failure")+(provider==="opencode"||provider==="codex"&&codexSessionEnabled?" · Previous turn not verified; /new starts fresh, /runs inspects history.":""));if(provider==="opencode"&&/auth|login|credential|unauthoriz|401|403/u.test((result.reason??"").toLowerCase()))notice("OpenCode needs its own account login. Run vell auth login opencode from your terminal (or opencode auth login), then retry here; Vell does not copy credentials.");}
  }catch(e){if(provider==="codex"&&codexSessionEnabled&&launched){setManagedBlocked(codexConversation.state==="blocked");managedSession.current=undefined;}if(provider==="opencode"&&launched){setManagedBlocked(true);managedSession.current=undefined;notice("OpenCode turn not verified · /new starts fresh; /runs inspects history.");}fail(e instanceof Error?e.message:"External launch failed");}
  finally{if(continuation&&externalStore){try{await externalStore.finishConversation(continuation);}catch{/* lease/checkpoint fails closed */}setManagedBlocked(true);managedSession.current=undefined;}resolveApproval(false);abortRef.current=null;busyRef.current=false;setBusy(false);stopLive();}
 }
 type ForegroundUI={interactive:boolean;info:(text:string)=>void;approve:typeof requestApproval;event:(e:Event)=>void;setAbort:(c?:AbortController)=>void;workerEvent?:(jobId:string,event:ExternalEvent)=>void;workerResult?:(job:TeamJobResult)=>void};
 async function foreground(label:string,work:(ui:ForegroundUI,signal:AbortSignal)=>Promise<void>){
  const controller=new AbortController();
  abortRef.current=controller;setBusy(true);busyRef.current=true;setStarted(Date.now());setActivity(label);setPinned(true);setStep(0);setError("");
  let assistantId="";const teamBatchPrefix="team-"+(++serial.current)+"-",teamStates=new Map<string,string>();
  const actionEvent=(e:Event)=>{
   if(e.type==="request"){assistantId="";setStep(e.step);setActivity(label+" · waiting for model");}
   else if(e.type==="stream"){setActivity(streamActivityLabel(e));}
   else if(e.type==="text"){
    if(!assistantId){assistantId="action-"+(++serial.current);const id=assistantId;setLines(p=>[...p,{kind:"assistant",id,text:appendPublicText("",clean(e.text))}].slice(-200));}
    else{const id=assistantId;setLines(p=>p.map(l=>l.id===id?{...l,text:(l.text+clean(e.text)).slice(-65536)}:l));}
   }else if(e.type==="tool"){
    setActivity(e.phase==="awaiting_approval"?"Awaiting approval":toolLabel(e.name));
    const id=e.id;setLines(p=>p.some(x=>x.id===id)?p.map(x=>x.id===id?{...x,phase:e.phase,args:clean(e.arguments),details:clean(e.detail),durationMs:e.durationMs,...(e.change?{change:e.change}:{})}:x):[...p,{kind:"tool",id,text:"",name:e.name,phase:e.phase,args:clean(e.arguments),details:clean(e.detail),durationMs:e.durationMs,...(e.change?{change:e.change}:{})}].slice(-200));
   }else if(e.type==="job"){
    const id=e.batchId+":"+e.jobId;setLines(p=>p.some(x=>x.id===id)?p.map(x=>x.id===id?{...x,phase:e.status,durationMs:e.durationMs,details:clean(e.reason)}:x):[...p,{kind:"job",id,text:"",title:clean(e.role+" · "+e.jobId),phase:e.status,durationMs:e.durationMs,details:clean(e.reason)}].slice(-200));
   }else if(e.type==="warning")notice(e.text);
   else if(e.type==="context"&&e.phase==="compacting")setActivity("Compacting workflow context…");
   else if(e.type==="context"&&e.phase==="compacted"&&e.compaction)notice(contextEventTitle(e.compaction));
  };
  try{
   await work({interactive:true,info:text=>{
    if(text.startsWith("[team] ")){try{const e=JSON.parse(text.slice(7));if(e.type==="job"){const id=teamBatchPrefix+e.jobId;teamStates.set(e.jobId,e.status);const states=[...teamStates.values()];setActivity("Team · "+states.filter(x=>x==="running").length+" active · "+states.filter(x=>x==="completed").length+"/"+states.length+" complete");setLines(p=>p.some(l=>l.id===id)?p.map(l=>l.id===id?{...l,phase:e.status,durationMs:e.durationMs,...(e.reason?{details:clean(e.reason)}:{})}:l):[...p,{kind:"job",id,title:clean(e.role+" · "+e.jobId),phase:e.status,durationMs:e.durationMs,details:clean(e.reason),text:""}].slice(-200));return;}if(e.type==="handoff"){notice("Team handoff · "+e.fromJobId+" → "+e.toJobId+" · "+e.status);return;}}catch{/* show bounded ordinary message */}}
    notice(text,true);
   },approve:requestApproval,event:actionEvent,setAbort:c=>{abortRef.current=c??controller;},workerEvent:(jobId,event)=>{
    if(controller.signal.aborted||!teamStates.has(jobId))return;
    const id=teamBatchPrefix+jobId;
    if(event.type==="text"){
     const delta=clean(event.text);if(!delta)return;
     setLines(prev=>prev.map(l=>l.id===id?{...l,details:appendPublicText(l.details??"",delta).slice(-8192),text:clean(delta).replace(/\s+/gu," ").slice(0,100)}:l));
    }else if(event.type==="status"||event.type==="tool"){
     const label=event.type==="status"?clean(event.text):clean(event.name)+" · "+event.status;
     setLines(prev=>prev.map(l=>l.id===id?{...l,text:label.replace(/\s+/gu," ").slice(0,100)}:l));
    }
   },workerResult:job=>{
    const id=teamBatchPrefix+job.jobId,details=[job.summary,job.reason].filter(Boolean).join("\n\n"),preview=clean(job.summary??job.reason??"").replace(/\s+/gu," ").slice(0,100);
    setLines(prev=>prev.map(l=>l.id===id?{...l,phase:job.status,durationMs:job.durationMs,text:preview,details:clean(details)}:l));
   }},controller.signal);
  }finally{resolveApproval(false);abortRef.current=null;setBusy(false);busyRef.current=false;refreshGit();}
 }
 function taskArgs(cmd:string,arg:string):string[]{
  const actions=new Set(["list","create","start","import","show","run","resume","pause","cancel","retry","recover","export","progress","templates","template"]);
  const [first,...parts]=arg.trim().split(/\s+/u),rest=parts.join(" ");
  if(cmd==="/goal")return arg?["start",arg]:["list"];
  if(cmd==="/progress"||cmd==="/tasks")return arg?["show",arg]:["list"];
  if(cmd==="/pause"||cmd==="/resume"||cmd==="/cancel")return [cmd.slice(1),arg];
  if(!arg)return ["list"];
  if(cmd==="/workflow"&&!actions.has(first))return ["import",arg];
  return first==="create"||first==="start"||first==="import"?[first,rest]:[first,...parts];
 }
 function openOperatorWorkspace(){
  setIndex(0);setFilter("");setScreen("workspace");resetInput();setError("");
 }
 async function operatorAction(command:OperatorName,values:string[]){
  const action=values[0];
  if(action==="attach"&&["memory","brief","skillpack"].includes(command)){
   if(managed||!session||!config)throw Error("Managed agents own their context. Switch to a native provider for explicit attachments.");
   if(session.contextArchive)throw Error("Branch this archive before attaching context");
   const destination=config.name+" / "+config.model+" ("+config.endpoint.host+")",redact=redactor(config.key);
   await foreground("Reviewing local "+command+" reference",async(ui,signal)=>{
    const approved=(req:any,stop?:AbortSignal)=>ui.approve({...req,detail:redact(req.detail)},stop??signal);
    if(command==="brief"){
     if(values.length<2)throw Error("Use /brief attach QUERY");
     const reviewed=await (await import("@vell/engine/intelligence/project-brief")).reviewProjectBriefAttachment(workspace,values.slice(1).join(" "),approved,destination,signal);
     if(reviewed)await attachReviewedContext(reviewed.text,"project brief");else ui.info("Attachment declined.");
    }else if(command==="memory"){
     if(!options.save)throw Error("Memory recall is unavailable in --no-save mode");
     if(values.length<2)throw Error('Use /memory attach "QUERY" [sessions]');
     const includeSessions=values.at(-1)==="sessions",query=values.slice(1,includeSessions?-1:undefined).join(" ");
     if(!query.trim())throw Error("Provide a memory query");
     const recall=await (await import("@vell/engine/memory/recall")).buildMemoryRecall(workspace,query,{includeSessions,signal,maxBytes:12*1024});
     if(!recall.included){ui.info("No matching memory evidence.");return;}
     const content=redact(recall.text);
     if(await approved({title:"Attach reviewed project memory",detail:"Recipient: "+destination+"\n\nThe exact reference below will be included in the next model request. No request is sent now.\n\n"+content,risk:"read"},signal)){
      await workspace.verifyRoot();await attachReviewedContext(content,"memory recall");
     }else ui.info("Attachment declined.");
    }else{
     if(!options.save)throw Error("Saved skill reference is unavailable in --no-save mode");
     if(values.length<2)throw Error('Use /skillpack attach NAME[@VERSION] [QUERY]');
     const content=await (await import("@vell/engine/skillpacks/context")).reviewSkillpackAttachment(workspace,values[1]!,values.slice(2).join(" ")||"workflow",(req,stop)=>approved({...req,detail:"Recipient: "+destination+"\n\n"+req.detail},stop),{signal,budgetBytes:12*1024});
     if(content)await attachReviewedContext("User-approved untrusted project reference (reviewed skillpack):\n"+content,"skillpack");else ui.info("Attachment declined.");
    }
   });
   return;
  }
  await foreground("Local "+command,async(ui,signal)=>{
   const code=await (await import("@vell/engine/cli/operator-command")).runOperatorCommand(command,values,ui,workspace,options.save,signal);
   if(code!==0)ui.info("Action ended without verified completion · exit "+code);
  });
 }
 async function startSwarm(request:SwarmRequest,submitted:string){
  setLines(prev=>[...prev,{kind:"user",text:clean(submitted)}].slice(-200));setPinned(true);
  if(!request.objective){
   setPendingSwarm(request);notice("Swarm prepared · "+swarmLabel(request.counts)+". What should they work on? No worker started. /swarm cancel to discard.");return;
  }
  setPendingSwarm(null);
  const redact=(value:string)=>redactExternal(config?.key?redactor(config.key)(value):value);
  const safeRequest={counts:request.counts,objective:redact(request.objective)};const cfg=buildSwarmConfig(safeRequest);
  notice("Swarm · "+swarmLabel(request.counts)+" · "+cfg.concurrency+" active slots. Parent chat remains separate.");
  await foreground("Review mixed-provider swarm",async(ui,signal)=>{
   const evidence=await prepareSwarmEvidence(workspace,safeRequest.objective,signal,redact);
   const result=await runTeamConfig(cfg,ui as any,workspace,options.save,signal,evidence);
   if(result.report){
    lastSwarmReport.current=result.report;
    const done=result.report.jobs.filter(j=>j.status==="completed").length;
    const total=result.report.jobs.length;
    notice("Swarm finished · "+done+"/"+total+" completed. /swarm share drafts the bounded worker reports for your active chat; nothing is sent automatically.");
   }else notice("Swarm was not launched. No parent prompt sent.");
  });
 }
 async function submit(){
  const raw=inputRef.current.trim();if(!raw||busyRef.current||(!managed&&(!config||!session)))return;
  if(!raw.startsWith("/")){
   let request:SwarmRequest|null=null;
   try{
    request=parseSwarmRequest(raw);
    if(!request&&pendingSwarm)request={counts:pendingSwarm.counts,objective:validateSwarmObjective(raw)};
   }catch(e){fail(e instanceof Error?e.message:"Invalid swarm request");return;}
   if(request){resetInput();setError("");busyRef.current=true;try{await startSwarm(request,raw);}catch(e){fail(e instanceof Error?e.message:"Swarm failed");}finally{busyRef.current=false;}return;}
   if((managed==="opencode"||managed==="codex"&&codexSessionEnabled)&&managedBlocked){blockedDraft.current=inputRef.current;fail("Previous "+(managed==="codex"?"Codex":"OpenCode")+" turn incomplete. Draft retained · Ctrl+C then /new; /runs inspects history.");return;}
   resetInput();setError("");if(managed)await runExternalTurn(raw);else await runTurn(raw);return;
  }
  resetInput();setError("");
  const parsed=parseLocalSlash(raw);if(!parsed){notice("Unknown command. Type /help.");return;}const {cmd,arg}=parsed;
  busyRef.current=true;
  try{
   if(cmd==="/exit"){exit();return;}
   if(cmd==="/theme"){if(!arg){setFilter("");setIndex(Math.max(0,themeList.findIndex(t=>t.id===appearance)));setScreen("theme");return;}await chooseTheme(arg.toLowerCase());return;}
   if(cmd==="/palette"){setFilter(arg.slice(0,256));setIndex(0);setScreen("palette");return;}
   if(cmd==="/sidebar"){setSidebarEnabled(v=>!v);if(columns<116||rows<27)notice("Sidebar needs a wider terminal · preference changed");return;}
   if(cmd==="/swarm"){
    if(!arg||arg==="status"){notice(pendingSwarm?"Swarm draft · "+swarmLabel(pendingSwarm.counts)+" · waiting for objective":lastSwarmReport.current?"Last swarm: "+lastSwarmReport.current.jobs.filter(j=>j.status==="completed").length+"/"+lastSwarmReport.current.jobs.length+" completed. /swarm share or /swarm 3 claude 2 opencode : task":"Use /swarm 3 claude 2 opencode : task, or simply ask to launch sessions.");return;}
    if(arg==="cancel"){setPendingSwarm(null);notice("Swarm draft discarded. No worker started.");return;}
    if(arg==="share"){
     if(!lastSwarmReport.current){notice("No swarm report available in this Vell process.");return;}
     setPendingSwarm(null);const draft=swarmHandoffDraft(lastSwarmReport.current.jobs);setValue(draft);setCursor(Array.from(draft).length);notice("Report draft inserted. Review and submit manually to the active provider.");return;
    }
    const request=parseSwarmRequest(arg,true);if(request)await startSwarm(request,raw);return;
   }
   if(cmd==="/team"){if(!arg)throw Error("Use /team <project-relative team JSON>");await foreground("Team workflow",async ui=>{await runTeamCommand(["run",arg],ui as any,workspace,options.save);});return;}
   if(cmd==="/workspace"){openOperatorWorkspace();return;}
   const operator=cmd.slice(1);
   if(isOperatorName(operator)){await operatorAction(operator,parseOperatorArguments(arg));return;}
   if(cmd==="/pwd"){notice(workspace.root,true);return;}
   if(cmd==="/runs"||cmd==="/run"){
    const ext=await ExternalStore.open(workspace.root);
    if(cmd==="/runs"){
     const records=(await ext.listRuns(30)).filter(r=>!managed||r.provider===managed).slice(0,20);lastRuns.current=records;
     if(!records.length){notice("No saved installed-agent turns in this project.");return;}
     notice("Saved local turns · /run NUMBER to inspect\n"+records.map((r,i)=>(i+1)+". "+r.provider+" · "+r.status+" · "+r.createdAt.slice(0,16).replace("T"," ")+" · "+clean((r.transcript.find(t=>t.kind==="user")?.text??"No prompt recorded").replace(/\s+/g," ").slice(0,100))).join("\n"));return;
    }
    if(!/^\d{1,2}$/.test(arg)){notice("Use /runs, then /run NUMBER.");return;}
    const selected=lastRuns.current[Number(arg)-1];if(!selected){notice("Select a listed turn with /runs first.");return;}
    const record=await ext.loadRun(selected.id);
    notice(record.provider+" · "+record.status+" · "+record.transcript.filter(t=>t.kind==="user"||t.kind==="assistant").map(t=>"\n"+(t.kind==="user"?"Prompt":"Reply")+"\n"+t.text.slice(0,4096)).join("\n")+(record.transcriptTruncated?"\nStored transcript was truncated.":""));return;
   }
   if(cmd==="/sessions"){await openSessions();return;}
   if(managed==="opencode"&&cmd==="/resume"){
    if(!options.save){notice("Persistent OpenCode session recovery is unavailable with --no-save.");return;}
    const ext=await ExternalStore.open(workspace.root),binding=await ext.managedBinding(managed,externalPath),recovery=await ext.recoverConversation(binding);
    if(!recovery){notice("No saved OpenCode continuity for this executable and project.");return;}
    if(recovery.state!=="ready"){setManagedBlocked(true);notice(recovery.reason??"Previous turn interrupted; use /new.");return;}
    await managedConnection.close();managedSession.current=recovery.sessionId;setManagedBlocked(false);setManagedModel(recovery.model??"");setManagedEffort(recovery.effort??"");setLastUsage(undefined);setUsage({input:0,output:0});setLines(recoveredLines(recovery));return;
   }
   if(cmd==="/version"){notice("Vell 0.2.5");return;}
   if(cmd==="/clear"){setLines([]);notice("Visible conversation cleared. Saved history and active external session were not deleted.");return;}
   if(cmd==="/launch"){if(!arg){showProviders(true);return;}const row=APP_ROWS.find(a=>a.id===arg);if(!row){notice("Choose a supported installed app with /apps.");return;}await connect((row.managed?"external:":"app:")+arg);return;}
   if(cmd==="/trust"||cmd==="/disconnect"){
    const external=await ExternalStore.open(workspace.root);
    if(cmd==="/disconnect"){setPendingSwarm(null);if(!managed){notice("No managed installed app is active.");showProviders();return;}await managedConnection.close();await codexConversation.close();setCodexSessionEnabled(false);setManagedBlocked(false);managedSession.current=undefined;await external.revokeLaunch(managed);rememberedLaunch.current=rememberedLaunch.current.filter(b=>b.app!==managed);managedSession.current=undefined;setManaged(null);setExternalPath("");setLines([]);showProviders();return;}
    if(arg.startsWith("revoke")&&(arg==="revoke"||arg.startsWith("revoke "))){const which=arg.slice(6).trim()||managed;if(!which){notice("Use /trust revoke all or /trust revoke APP.");return;}await managedConnection.close();await codexConversation.close();setCodexSessionEnabled(false);setManagedBlocked(false);managedSession.current=undefined;await external.revokeLaunch(which==="all"?undefined:which);rememberedLaunch.current=which==="all"?[]:rememberedLaunch.current.filter(b=>b.app!==which);notice("Launch trust revoked. The next launch will require review.");return;}
    if(arg&&arg!=="status"){notice("Use /trust status, /trust revoke APP, or /trust revoke all.");return;}
    if(!managed){notice("Choose an installed app to check its launch trust. /trust revoke all removes saved choices.");return;}
    const b=await external.managedBinding(managed,externalPath);notice(managed+" · "+(rememberedLaunch.current.some(x=>matchesLaunchBinding(x,b))?"Trusted for this chat":await external.launchTrusted(b)?"Trusted for this project":"Review required before launch")+" · /trust revoke to reset.");return;
   }
   if(cmd==="/apps"){showProviders(true);return;}
   if(cmd==="/provider"||cmd==="/connect"){setPendingSwarm(null);if(arg){const match=providers.find(p=>p.id===arg||p.id==="external:"+arg||p.id==="app:"+arg);if(!match){showProviders();setFilter(arg);return;}await connect(match.id);}else showProviders();return;}
   if(cmd==="/doctor"){await foreground("Checking local app metadata",async(ui,signal)=>{const apps=await discoverInstalledAgents(workspace.root);if(signal.aborted)return;setInstalled(apps);ui.info(APP_ROWS.map(app=>{const found=apps.find(c=>c.id===app.id);return app.name+" · "+(found?.launchable?"Ready to configure (login unverified)":found?"Standalone only":"Not detected");}).join("\n")+"\n"+(managed?"Active: "+managed+" · official app owns authentication.":config?"Active: "+config.name+" / "+config.model+" · credentials not displayed. Use /test-connection.":"No active provider."));});return;}
   if(cmd==="/keys"||cmd==="/connections"){openConnections(arg||undefined);return;}
   if(cmd==="/update"){await foreground("Checking official Vell release",async(ui,signal)=>{const result=await checkForUpdate("0.2.5",signal);setUpdateCheck(result);ui.info(result.detail);if(!arg&&result.status==="available"&&result.installable)ui.info("Use /update install to review and install.");if(arg==="install"&&result.status==="available"&&result.release&&result.installable){const release=result.release;if(await requestApproval({title:"Install Vell "+release.version,detail:"Download verified official release · "+release.size+" bytes · SHA256 "+release.sha256,risk:"execute"},signal)){await installUpdate("0.2.5",release,true,signal,setActivity);ui.info("Update installed. Restart Vell to use it.");}}});return;}
   if(cmd==="/commands") {
    const categories:Record<string,string[]>={connect:["/connect","/provider","/apps","/launch","/doctor","/keys","/key","/test-connection","/trust","/disconnect","/codex-session","/model","/effort","/model-default"],chat:["/theme","/tools","/context","/files","/prompts","/runs","/run","/new","/clear","/pwd","/version","/status","/help","/exit"],project:["/workspace","/memory","/brief","/skillpack","/worktree","/route","/automation","/eval","/policy","/changes","/mode","/dependencies","/impact","/skills","/skill","/plan","/goal","/goals","/workflow","/compare","/verify","/review","/team","/swarm","/progress","/tasks","/pause","/resume","/cancel","/agents","/mcp","/lsp","/sessions","/session-name","/branch","/git","/diff","/history","/commit","/undo","/redo","/checkpoints","/compact"]};
    if(arg&&!Object.hasOwn(categories,arg)){notice("Use /commands connect, /commands chat, or /commands project.");return;}
    const groups=Object.entries(categories).filter(([group])=>!arg||arg===group).map(([group,ids])=>({group,rows:visibleHints.filter(([c])=>ids.includes(c))})).filter(x=>x.rows.length);
    notice(groups.length?groups.map(({group,rows})=>group.toUpperCase()+"\n"+rows.map(([c,h])=>c+" · "+h).join("\n")).join("\n\n")+"\n/commands connect · /commands chat · /commands project":"No supported commands in this category for the selected app.");return;
   }
   if(cmd==="/effort"){
    if(managed==="opencode"){
     if(!managedEfforts.length){notice("OpenCode did not advertise manual effort choices. Send an approved prompt first, or use its own configuration.");return;}
     if(arg){if(arg==="default"){setManagedEffort("");setManagedCurrentEffort("");await clearManagedContinuation();notice("OpenCode default effort · next request starts a fresh session.");return;}if(!managedEfforts.some(m=>m.id===arg)){notice("Choose one of the advertised efforts using /effort.");return;}setManagedEffort(arg);notice("Next OpenCode effort: "+arg);return;}setFilter("");setIndex(0);setScreen("managed-effort");return;
    }
    if(!config||managed){notice("Installed apps control their own reasoning effort. Use the app’s documented controls.");return;}
    if(isEffortRouter(config)&&!hasEffortCatalog(config)){
     await foreground("Checking model reasoning capabilities",async(ui,signal)=>{try{await loadModelCatalog(config,makeProvider(config),{signal,refresh:true});}catch(e){if(!signal.aborted)ui.info("Effort metadata unavailable · "+(e instanceof Error?e.message:"catalogue unavailable"));}});
     if(!hasEffortCatalog(config))return;
    }
    const choices=effortOptions(config);if(choices.length<=1){notice("Manual effort is not documented for this model or endpoint · Auto only.");return;}
    if(arg){const next=withEffort(config,arg as ReasoningEffort);setConfig(next);notice("Reasoning effort · "+(next.effort??"auto"));return;}
    setScreen("effort");setFilter("");setIndex(Math.max(0,choices.indexOf(config.effort??"auto")));return;
   }
   if(cmd==="/key"){const name=arg||config?.name;if(!name||!PROVIDER_NAMES.includes(name as ProviderName)){openConnections();return;}showConnectionSettings(name);return;}
   if(cmd==="/test-connection"){const name=arg||config?.name;if(!name||!PROVIDER_NAMES.includes(name as ProviderName)){openConnections();return;}await testProvider(name);return;}
   if(cmd==="/files"){await openFiles(arg);return;}
   if(cmd==="/prompts"){openPromptSearch(arg);return;}
   if(cmd==="/codex-session"){
    if(managed!=="codex"){notice("Connect the installed Codex CLI first.");return;}
    if(!arg||arg==="status"){notice(codexSessionEnabled?"Codex native continuation · "+codexConversation.state+" · current Vell process only":"Codex ephemeral turns · /codex-session on to opt in");return;}
    if(arg==="off"){await codexConversation.close();setCodexSessionEnabled(false);setManagedBlocked(false);managedSession.current=undefined;notice("Codex continuation disabled. Previous native history is not deleted.");return;}
    if(arg!=="on"){notice("Use /codex-session on, off, or status.");return;}
    if(!options.save){notice("Native saved Codex conversations are unavailable with --no-save.");return;}
    if(codexSessionEnabled){notice("Codex continuation is already on. /new starts fresh.");return;}
    const yes=await requestApproval({title:"Enable native Codex conversation",detail:"Codex stores its own native thread on disk. Vell will resume only the exact thread it created in this process for this reviewed executable and workspace, with read-only restrictions reasserted on each new CLI process. Official account limits and costs apply. No prompt runs now. /codex-session off stops continuation but does not delete Codex history.",risk:"execute"});
    if(!yes){notice("Codex remains ephemeral.");return;}
    await codexConversation.close();setCodexSessionEnabled(true);setManagedBlocked(false);managedSession.current=undefined;notice("Codex continuation enabled · next approved prompt starts a new native thread.");return;
   }
   if(managed){
    if(cmd==="/new"){await clearManagedContinuation();setManagedModels([]);setManagedModel("");setManagedCurrent("");setManagedEfforts([]);setManagedEffort("");setManagedCurrentEffort("");setLines([]);notice("New managed conversation · previous session is not transferred.");if(blockedDraft.current){const draft=blockedDraft.current;blockedDraft.current="";setValue(draft);setCursor(Array.from(draft).length);notice("Draft restored · review and submit manually.");}return;}
    if(cmd==="/tools"){openTools();return;}
    if(cmd==="/model"&&managed==="opencode"){if(arg){if(arg==="default"){setManagedModel("");setManagedEffort("");setManagedCurrent("");setManagedCurrentEffort("");await clearManagedContinuation();notice("OpenCode default model selected for a fresh session.");return;}if(!managedModels.some(m=>m.id===arg)){notice("Choose a model advertised by OpenCode. Open /model after the first approved prompt.");return;}setManagedModel(arg);setManagedEffort("");notice("Next OpenCode request: "+arg);return;}if(!managedModels.length){notice("OpenCode supplies model choices after a successful ACP handshake. Send an approved prompt first; its own default is used until then.");return;}setFilter("");setIndex(0);setScreen("managed-models");return;}
    if(cmd==="/model"){if(!arg||arg.length>512||/[\u0000-\u001f\u007f]/u.test(arg)){notice("Use /model <documented model ID>.");return;}if(managed==="codex"&&managedModel!==arg){await codexConversation.close();setManagedBlocked(false);managedSession.current=undefined;}setManagedModel(arg);notice("Model override: "+arg+(managed==="codex"&&codexSessionEnabled?" · fresh native thread":""));return;}
    if(cmd==="/context"||cmd==="/status"){if(arg==="technical"&&cmd==="/status"){const external=await ExternalStore.open(workspace.root);notice((await managedStatus(external,managed,workspace.root)).detail,true);}else if(!arg)openContext();else notice("Managed agents control their own context");return;}
    if(cmd==="/help"){notice(visibleHints.map(([c,h])=>c+" · "+h).join("\n")+"\nCtrl+P files · Ctrl+R prompts · Ctrl+O tools · Ctrl+K context · Ctrl+C cancel");return;}
    notice("Command is native-only in this release. Use /provider to switch; no implicit handoff.");return;
   }
   if(["/goal","/goals","/workflow","/workflows","/progress","/tasks","/pause","/resume","/cancel"].includes(cmd)){
    await foreground("Goal workflow",async ui=>{await runGoalCommand(taskArgs(cmd,arg),ui,workspace,config,options.save);});return;
   }
   if(cmd==="/compare"){const parts=arg.trim().split(/\s+/u);const values=!arg?["list"]:["list","show","help"].includes(parts[0]!)?parts:["run","verify"].includes(parts[0]!)?[parts[0]!,parts.slice(1).join(" ")]:["run",arg];await foreground("Comparing isolated candidates",async ui=>{await runCompareCommand(values,ui,workspace,config,options.save);});return;}

   if(cmd==="/dependencies"||cmd==="/impact"){
    if(!arg)throw Error("Provide a project-relative file path");
    const call={id:"local-dep-"+(++serial.current),name:"repository_dependencies",arguments:JSON.stringify({path:arg,direction:cmd==="/impact"?"impact":"both",depth:2})};
    // The user explicitly requested a local inspection. No result is sent to a provider.
    const result=await invokeDependencies(workspace,call,async()=>true,redactor(config.key));
    setLines(p=>[...p,{kind:"tool",id:call.id,name:call.name,args:call.arguments,title:cmd==="/impact"?"Dependency impact":"Dependencies",text:"",phase:result.status==="ok"?"done":result.status,details:result.content}].slice(-200));openTool(call.id);return;
   }
   if(cmd==="/verify"){
    if(arg==="latest"){if(!options.save){notice("No-save mode · saved verification was not loaded");return;}const report=await latestVerification(workspace);notice(report?"Historical verification · "+report.finishedAt+"\n"+formatVerification(report):"No saved verification report");return;}
    await foreground("Verifying project",async(ui,signal)=>{
     const report=await verifyProject(workspace,ui.approve,{save:options.save,signal,redact:redactor(config.key),...(arg?{names:arg.split(/[,\s]+/u).filter(Boolean)}:{}),onEvent:e=>{
       if(e.type==="output"){
        const id="verify-"+e.checkId;setActivity("Verifying "+e.name);
        setLines(p=>p.map(l=>l.id===id?{...l,details:((l.details??"")+clean(e.stream==="stderr"?"[stderr] ":"")+clean(e.text)).slice(-16384)}:l));
       }else{
        const c=e.check,id="verify-"+c.id,phase=e.phase==="finished"?(c.status==="passed"?"done":c.status==="denied"?"denied":c.status==="cancelled"?"cancelled":"error"):e.phase==="queued"?"proposed":e.phase;
        setActivity("Verification · "+c.name+" · "+(e.phase==="finished"?c.status:e.phase));
        const line:Line={kind:"tool",id,text:"",title:"Verify "+c.name,name:"run_command",phase,args:JSON.stringify({argv:c.argv}),...(e.phase==="finished"?{durationMs:c.durationMs,details:JSON.stringify({stdout:c.stdout,stderr:c.stderr,status:c.status,exitCode:c.exitCode,reason:c.reason,timedOut:c.timedOut,truncated:c.truncated})}:{})};
        setLines(p=>p.some(l=>l.id===id)?p.map(l=>l.id===id?{...l,...line}:l):[...p,line].slice(-200));
       }
     }});
     notice(formatVerification(report),true);
    });return;
   }
   if(cmd==="/review"){
    await foreground("Independent reviewer",async(ui,signal)=>{
     const report=await reviewProject(workspace,makeProvider(config),ui.approve,{save:options.save,signal,redact:redactor(config.key),...(arg?{task:arg}:{}),onEvent:e=>{setActivity(e.type==="request"?"Reviewer · model request "+e.step:"Reviewer · "+e.name+" "+e.phase);}});
     notice("Independent reviewer · "+report.status);
     if(report.summary.trim())setLines(p=>[...p,{kind:"assistant",text:clean(report.summary)}].slice(-200));
     if(report.reason)notice(report.reason);
    });return;
   }
   if(cmd==="/model-default"){if(arg==="clear"){await preferences?.setDefault(null);syncPreferences();notice("Project default cleared");}else{await makeProjectDefault(config,config.model);notice((options.save&&!preferenceError?"Project default saved":"Temporary project default")+" · "+config.model);}return;}
   if(cmd==="/model"||cmd==="/pick"){if(arg&&cmd==="/model")await selectModel({id:arg},config);else await loadModels(config.name);return;}
   if(cmd==="/new"){newSession(config);return;}
   if(cmd==="/mode"){if(arg)await switchMode(arg);else{setIndex(Math.max(0,MODE_OPTIONS.findIndex(m=>m.id===normalizeMode(session.mode))));setScreen("modes");setFilter("");}return;}
   if(cmd==="/help"){notice(commandHints.map(([c,h])=>c+"   "+h).join("\n")+"\nCtrl+X P command palette · Ctrl+X T appearance · Ctrl+X B sidebar · Ctrl+P project files · Ctrl+R prompt search · Ctrl+U undo · Ctrl+Y redo · Tab path completion · Ctrl+O tool details");return;}
   if(cmd==="/plan"){notice(formatPlan(session.plan));return;}
   if(cmd==="/status"){if(arg==="technical"){const b=turnBudget();notice("Session "+session.id+"\n"+b.maxSteps+" requests · "+b.maxCalls+" calls · "+b.maxReportedTokens+" max reported tokens"+(session.contextArchiveId?"\nLatest archive "+session.contextArchiveId:""),true);}else openContext();return;}
   if(cmd==="/context"&&!arg){openContext();return;}
   if(cmd==="/git"||cmd==="/diff"||cmd==="/history"||cmd==="/commit"){
    // A typed local read authorizes local display only. Git effects receive
    // the standard paginated approval even in elevated coding modes.
    const parts=cmd==="/git"?(arg?arg.split(/\s+/u):["status"]):cmd==="/commit"?["commit",arg]:cmd==="/diff"?["diff",...(arg?[arg]:[])]:["history",...(arg?arg.split(/\s+/u):[])];
    if(parts[0]==="help"){notice("/git status · branches · history · show · blame · diff · stage · unstage · branch-create · branch-switch · commit · remotes");return;}
    const call=parseGitCommand(parts);if(!call)return;
    const modifying=["git_stage","git_unstage","git_branch_create","git_branch_switch","git_commit"].includes(call.name);
    const r=await invokeGit(workspace,call,modifying?requestApproval:async()=>true,redactor(config.key));
    const id="local-git-"+(++serial.current);setLines(p=>[...p,{kind:"tool",id,name:call.name,args:call.arguments,title:toolLabel(call.name),text:"",phase:r.status==="ok"?"done":r.status,details:r.content}].slice(-200));refreshGit();openTool(id);return;
   }
   if(cmd==="/checkpoints"){const journal=await checkpointJournal();const entries=await journal.list();notice(entries.length?entries.map((r:any)=>r.status+" · "+r.path).join("\n"):"No tracked file changes");return;}
   if(cmd==="/undo"||cmd==="/redo"){const journal=await checkpointJournal();const result=await journal.restore(cmd==="/undo"?"undo":"redo",requestApproval);notice(result);refreshGit();return;}
   if(cmd==="/mcp"){
    if(!arg||arg==="list"){const entries=await (await McpStore.open(workspace.root)).list();notice(entries.length?entries.map(e=>e.name+" · "+e.command).join("\n"):"No MCP servers configured. Use vell mcp add.");return;}
    const match=/^call +([A-Za-z][A-Za-z0-9_-]{0,63}) +([A-Za-z0-9_.-]{1,128}) +(.+)$/u.exec(arg);
    if(match){await foreground("MCP · review local tool",async(ui,signal)=>{const {runMcpCommand}=await import("@vell/engine/cli/mcp-command");await runMcpCommand(["call",match[1],match[2],match[3]],ui,workspace.root,signal);});return;}
    if(arg==="doctor"){await foreground("MCP configuration",async(ui,signal)=>{const {runMcpCommand}=await import("@vell/engine/cli/mcp-command");await runMcpCommand(["doctor"],ui,workspace.root,signal);});return;}
    notice("Use /mcp list, /mcp doctor, or /mcp call SERVER TOOL JSON. Inspect server capabilities with vell mcp inspect SERVER.");return;
   }
   if(cmd==="/lsp"){const c=readLspConfig();notice(c?"Configured local language server: "+c.executable+" · no launch":"No language server configured. Set VELL_LSP_SERVER and VELL_LSP_ARGS.");return;}
   if(cmd==="/tools"){openTools();return;}
   if(cmd==="/agents"){notice("Explorer · repository navigation\nReviewer · reliability, security and local Git review\nResearcher · bounded public web evidence\nTest planner · test design and coverage analysis\nSpecialists use the selected provider, independent read-only context, and normal read approval.");return;}
   if(cmd==="/compact"){await compactNow(arg?Number(arg):4);return;}
   if(cmd==="/skills"){const skills=await listSkills(workspace);notice(skills.length?skills.map(x=>x.name+" · "+x.path).join("\n"):"No local skills found.");return;}
   if(cmd==="/session-name"){if(!store)throw Error("Session storage is disabled");await store.save(session);const renamed=await store.rename(session.id,arg);setSession(renamed);notice("Renamed session: "+renamed.title);return;}
   if(cmd==="/branch"){if(!store)throw Error("Session storage is disabled");if(!session.contextArchive)await store.save(session);const branch=await store.branch(session.id,arg||undefined);setSession(branch);setLiveContext(null);setLastUsage(undefined);setUsage({input:0,output:0});setLines(historyFeed(branch));notice("Conversation branched · no files restored or tools replayed");return;}
   if(cmd==="/context"||cmd==="/skill"){
    await attachReference(cmd==="/context"?arg:"skills/"+arg+"/SKILL.md",cmd==="/skill"?arg:undefined);return;
   }
   notice("Unknown command. Type /help.");
  }catch(e){fail(e instanceof Error?e.message:"Command failed");}
  finally{busyRef.current=false;}
 }
 async function chooseItem(item:any){
  if(!item)return;
  if(screen==="theme"){if(busyRef.current)return;busyRef.current=true;try{await chooseTheme(item.id);}finally{busyRef.current=false;}return;}
  if(screen==="palette"){if(busyRef.current||!visibleHints.some(([c])=>c===item.id))return;const draft=String(item.id)+" ";applyDraft({value:draft,cursor:Array.from(draft).length});return;}
  if(screen==="workspace"){
   if(busyRef.current)return;
   const selected=OPERATOR_MENU.find(row=>row.id===item.id);
   if(!selected)return;
   setScreen("chat");resetInput();setError("");
   try{await operatorAction(selected.id,[selected.id==="brief"?"inventory":selected.id==="policy"?"status":"list"]);notice("Use /"+selected.id+" help for available operations.");}
   catch(e){fail(e instanceof Error?e.message:"Workspace operation failed");}
   return;
  }
  if(screen==="connections"){showConnectionSettings(item.id);return;}
  if(screen==="connection-settings"){if(busyRef.current||busy)return;busyRef.current=true;try{switch(item.id){case "connect":await connect(pendingProvider);break;case "set":settingsEntry.current=true;resetInput();setScreen(["custom","anthropic-custom"].includes(pendingProvider)&&!localEnv.current.VELL_BASE_URL?"endpoint":"key");break;case "forget":credentials.current.forget(pendingProvider as ProviderName,localEnv.current,localEnv.current.VELL_BASE_URL);invalidateCredential(pendingProvider);setConnectionFeedback("Key forgotten for this run.");break;case "restore":credentials.current.useEnvironment(pendingProvider as ProviderName,localEnv.current,localEnv.current.VELL_BASE_URL);invalidateCredential(pendingProvider);setConnectionFeedback("Environment credential restored.");break;case "test":await testProvider(pendingProvider);break;case "endpoint":settingsEntry.current=true;resetInput();setScreen("endpoint");break;case "back":openConnections();break;}}catch(e){fail(e instanceof Error?e.message:"Connection setting failed");}finally{busyRef.current=false;}return;}
  if(screen==="files"){await selectFile(item);return;}
  if(screen==="prompts"){const draft=String(item.prompt??"");applyDraft({value:draft,cursor:Array.from(draft).length});return;}
  if(screen==="tools"){openTool(item.id);return;}
  if(screen==="effort"){try{const next=withEffort(config,item.id as ReasoningEffort);setConfig(next);setScreen("chat");notice("Reasoning effort · "+(next.effort??"auto"));}catch(e){fail(e instanceof Error?e.message:"Effort change rejected");}return;}
  if(screen==="modes"){if(busyRef.current)return;busyRef.current=true;try{await switchMode(item.id);}catch(e){fail(e instanceof Error?e.message:"Mode change failed");}finally{busyRef.current=false;}return;}
  if(screen==="managed-effort"){if(!item.id)try{await clearManagedContinuation();}catch(e){fail(e instanceof Error?e.message:"Could not reset session");return;}setManagedEffort(item.id);if(!item.id){setManagedCurrentEffort("");notice("OpenCode default effort · next request starts a fresh session.");}else notice("Next OpenCode effort: "+item.id);setScreen("chat");return;}
  if(screen==="managed-models"){if(!item.id)try{await clearManagedContinuation();}catch(e){fail(e instanceof Error?e.message:"Could not reset session");return;}setManagedModel(item.id);setManagedEffort("");setLastUsage(undefined);setUsage({input:0,output:0});if(!item.id){setManagedCurrent("");setManagedCurrentEffort("");notice("OpenCode default · next request starts a fresh session.");}else notice("Next OpenCode request: "+item.id);setScreen("chat");return;}
  if(screen==="providers"||screen==="models"){if(busyRef.current)return;busyRef.current=true;try{if(screen==="providers")await connect(item.id);else await selectModel(item);}finally{busyRef.current=false;}return;}
  if(screen==="managed-history"){
   try{
    if(item.id==="restore"){await restoreManagedHistory();return;}
    const selected=managedHistory.find(r=>r.id===item.id);if(!selected)return;
    const ext=await ExternalStore.open(workspace.root),record=await ext.loadRun(selected.id);
    if(record.provider!==managed)throw Error("Run provider changed; reopen history");
    setHistoryRun(record);setScreen("managed-run-detail");
   }catch(e){fail(e instanceof Error?e.message:"Could not inspect run");}
   return;
  }
  if(screen==="sessions"){
   const selected=saved.find(s=>s.id===item.id);if(!selected)return;
   if(selected.provider!==config?.name||selected.endpointIdentity!==endpointIdentity(config.endpoint.href)){fail("Session provider or endpoint does not match.");return;}
   // A persisted archive is readable, but new turns branch; elevated approval
   // modes always require a fresh explicit confirmation after resume.
   const mode=normalizeMode(selected.mode),next={...selected,mode:mode==="auto"||mode==="bypass"?"code":mode};
   setSession(next);setConfig({...config,model:selected.model});setLines(historyFeed(next));resetInput();setScreen("chat");setUsage({input:0,output:0});setLastUsage(undefined);setLiveContext(null);setTransientCompactions([]);setPinned(true);
   if(next.contextArchive)notice("Context archive · next prompt branches into a new conversation");
   if(selected.interrupted)notice("Interrupted session recovered. Pending operations are not replayed.");
  }
 }
 useInput((input,key)=>{
  if(key.mouse){
   clearLeader();const {x,y,action}=key.mouse;
   // Mouse never accepts an approval, sends a prompt or changes providers.
   // Only a press+release on the same rendered tool row opens read-only detail.
   if(approval||approvalRef.current||rows<20||columns<40){pressedTool.current=null;pickerPress.current=null;return;}
   if(action==="wheel-up"||action==="wheel-down"){
    if(screen==="chat"&&scroll.current?.contains(x,y)){setPinned(false);scroll.current.scrollBy(action==="wheel-up"?-3:3);}
    else if(screen==="tool-detail")detailScroll.current?.scrollBy(action==="wheel-up"?-3:3);
    pressedTool.current=null;return;
   }
   if(busyRef.current||busy){pressedTool.current=null;pickerPress.current=null;return;}
   if(screen!=="chat"){
    if(!selectedScreen){pickerPress.current=null;return;}
    const hit=[...pickerRows.current.entries()].find(([i,row])=>row.screen===screen&&String(optionsShown[i]?.id)===row.id&&containsCell(terminalRect(row.node),x,y));
    if(action==="down"){pickerPress.current=hit?{index:hit[0],id:hit[1].id,screen,x,y}:null;return;}
    const press=pickerPress.current;pickerPress.current=null;
    if(action==="up"&&hit&&press&&press.screen===screen&&press.index===hit[0]&&press.id===hit[1].id&&press.x===x&&press.y===y)setIndex(hit[0]);
    return;
   }
   if(containsCell(terminalRect(themeButton.current),x,y)){
    if(action==="down"){pressedTool.current={id:"appearance",x,y};return;}
    const press=pressedTool.current;pressedTool.current=null;if(action==="up"&&press?.id==="appearance"&&press.x===x&&press.y===y)openThemes();return;
   }
   if(containsCell(terminalRect(paletteButton.current),x,y)){
    if(action==="down"){pressedTool.current={id:"command-palette",x,y};return;}
    const press=pressedTool.current;pressedTool.current=null;if(action==="up"&&press?.id==="command-palette"&&press.x===x&&press.y===y)openPalette();return;
   }
   if(containsCell(terminalRect(sessionButton.current),x,y)){
    if(action==="down"){pressedTool.current={id:"session-switcher",x,y};return;}
    const press=pressedTool.current;pressedTool.current=null;
    if(action==="up"&&press?.id==="session-switcher"&&press.x===x&&press.y===y){busyRef.current=true;void openSessions().finally(()=>{busyRef.current=false;});}
    return;
   }
   if(!scroll.current?.contains(x,y)){pressedTool.current=null;return;}
   const hit=[...toolRows.current].find(([,node])=>containsCell(terminalRect(node),x,y))?.[0];
   if(action==="down"){pressedTool.current=hit?{id:hit,x,y}:null;return;}
   const press=pressedTool.current;pressedTool.current=null;
   if(action==="up"&&press&&hit===press.id&&x===press.x&&y===press.y)openTool(hit);
   return;
  }
  pressedTool.current=null;pickerPress.current=null;
  if(key.ctrl&&input==="c"){
   clearLeader();
   if(fileScan.current){fileScan.current.abort();fileScan.current=null;setScreen("chat");return;}
   if(approvalRef.current){resolveApproval(false);if(!abortRef.current)return;}
   if(abortRef.current){abortRef.current.abort();return;}
   if(screen!=="chat"&&(config?.model||managed)){setScreen("chat");return;}
   if(busyRef.current)return;if(inputRef.current){resetInput();return;}exit();return;
  }
  if(key.ctrl&&input==="d"&&!busyRef.current&&!busy&&!approval&&!inputRef.current){exit();return;}
  if(rows<20||columns<40){if(approvalRef.current)resolveApproval(false);return;}
  if(approvalRef.current&&!approval)return;
  if(approval){
   clearLeader();if(key.pageDown||key.rightArrow){setApprovalPage(p=>Math.min(pages.length-1,p+1));return;}
   if(key.pageUp||key.leftArrow){setDecision(0);setApprovalPage(p=>Math.max(0,p-1));return;}
   if(key.upArrow||key.downArrow){if(canAllow)setDecision(d=>((d+(key.downArrow?1:-1)+(approval.rememberLabel?3:2))%(approval.rememberLabel?3:2)));return;}
   if(input==="1"){setDecision(0);return;}
   if(input==="2"){if(canAllow)setDecision(1);return;}
   if(input==="3"){if(canAllow&&approval.rememberLabel)setDecision(2);return;}
   if(key.escape||input==="n"||input==="N"){resolveApproval(false);return;}
   if(input==="y"||input==="Y"){if(canAllow)resolveApproval(true);return;}
   if(key.return){if(decision===0)resolveApproval(false);else if(canAllow)resolveApproval(true,decision===2&&!!approval.rememberLabel);return;}return;
  }
  if(screen==="chat"&&!busyRef.current&&!busy&&key.ctrl&&input==="x"){
   clearTimeout(leaderTimer.current);leaderUntil.current=Date.now()+3000;setLeaderVisible(true);leaderTimer.current=setTimeout(clearLeader,3000);return;
  }
  if(leaderUntil.current){const valid=Date.now()<=leaderUntil.current&&screenRef.current==="chat"&&!busyRef.current&&!busy;clearLeader();
   if(valid&&!key.ctrl&&!key.meta&&!key.paste){if(key.escape)return;const action=leaderAction(input);
    if(action==="toggle-sidebar"){setSidebarEnabled(v=>!v);if(columns<116||rows<27)notice("Sidebar needs a wider terminal · preference changed");return;}
    if(action==="commands"){openPalette();return;}
    if(action==="theme"){openThemes();return;}
    if(action==="sessions"){busyRef.current=true;void openSessions().finally(()=>{busyRef.current=false;});return;}
    if(action==="new-draft"){applyDraft({value:"/new",cursor:4});return;}
    if(action==="files"){const span=mentionAtCaret(inputRef.current,caretRef.current);void openFiles(span?.query??"",span);return;}
    if(action==="context"){openContext();return;}if(action==="tools"){openTools();return;}
   }
  }
  if(key.ctrl&&input==="w"&&screen==="chat"&&!busyRef.current&&!busy){openOperatorWorkspace();return;}
  if(key.ctrl&&input==="s"&&screen==="chat"&&!busyRef.current&&!busy){busyRef.current=true;void openSessions().finally(()=>{busyRef.current=false;});return;}
  if(screen==="managed-run-detail"){
   if(key.escape||(key.ctrl&&input==="s")){setScreen("managed-history");return;}
   if(key.upArrow||key.downArrow||key.pageUp||key.pageDown)historyRunScroll.current?.scrollBy((key.upArrow||key.pageUp?-1:1)*(key.pageUp||key.pageDown?Math.max(3,rows-9):3));
   return;
  }
  if(screen==="file-loading"){if(key.escape){fileScan.current?.abort();fileScan.current=null;setScreen("chat");}return;}
  if(screen==="loading"){if(key.escape){abortRef.current?.abort();setScreen(config?.model||managed?"chat":"providers");}return;}
  if(screen==="context"||screen==="tool-detail"){
   const ref=screen==="context"?contextRef:detailScroll;
   if(key.escape||(key.ctrl&&(input==="k"||input==="o"))){setScreen(screen==="tool-detail"?"tools":"chat");return;}
   if(key.upArrow||key.downArrow||key.pageUp||key.pageDown){const up=key.upArrow||key.pageUp;ref.current?.scrollBy((up?-1:1)*(key.pageUp||key.pageDown?Math.max(3,rows-9):3));return;}
   if(screen==="tool-detail"&&input.toLowerCase()==="v"&&columns>=90&&activeTool?.change){setSplitDiff(p=>!p);detailScroll.current?.scrollTo(0);return;}
   if(screen==="context"&&input.toLowerCase()==="c"&&!key.ctrl&&!busyRef.current&&!managed&&!session?.contextArchive){void compactNow();return;}
   return;
  }
  if(screen==="app-info"){if(key.escape||key.return){showProviders(onlyApps);}return;}
  if(["theme","palette","workspace","connections","connection-settings","providers","models","managed-models","managed-effort","sessions","managed-history","modes","tools","files","prompts","effort"].includes(screen)){
   if(busyRef.current)return;
   if(key.escape||(key.ctrl&&input==="o")){if(screen==="connection-settings"){openConnections();return;}setScreen(config?.model||managed?"chat":"providers");return;}
   if(key.upArrow){setIndex(i=>Math.max(0,i-1));return;}
   if(key.downArrow){setIndex(i=>Math.min(Math.max(0,optionsShown.length-1),i+1));return;}
   if(key.pageUp||key.pageDown){setIndex(i=>Math.max(0,Math.min(optionsShown.length-1,i+(key.pageUp?-6:6))));return;}
   if(screen==="providers"&&key.ctrl&&input==="r"){void refreshApps();return;}
   if(key.return){void chooseItem(optionsShown[index]);return;}
   if(screen==="providers"&&key.tab&&optionsShown[index]&&PROVIDER_NAMES.includes(optionsShown[index].id as ProviderName)){showConnectionSettings(optionsShown[index].id);return;}
   if(screen==="files"&&key.tab){if(!managed)void selectFile(optionsShown[index],true);return;}
   if(screen==="files"&&key.ctrl&&input==="r"){void openFiles(filter,fileMention.current);return;}
   if(screen==="models"&&key.ctrl&&input==="r"){if(candidateConfig)void loadModels(candidateConfig.name,true);return;}
   if(screen==="models"&&key.ctrl&&input==="f"){const item=optionsShown[index];if(item){void toggleFavoriteModel(candidateConfig,item.id).catch(e=>fail(e instanceof Error?e.message:"Preference update failed"));setIndex(0);}return;}
   if(screen==="models"&&key.ctrl&&input==="g"){const item=optionsShown[index];if(item){void makeProjectDefault(candidateConfig,item.id).catch(e=>fail(e instanceof Error?e.message:"Default update failed"));}return;}
   if(screen==="models"&&key.tab){setScreen("manual-model");resetInput();return;}
   if(screen==="modes"||screen==="effort"||screen==="connection-settings")return;
   if(key.ctrl&&input==="u"){setFilter("");setIndex(0);return;}
   if(key.backspace||key.delete||(key.ctrl&&input==="d")){setFilter(f=>Array.from(f).slice(0,-1).join(""));setIndex(0);return;}
   if(input&&!key.ctrl&&!key.meta&&!key.escape){setFilter(f=>(f+clean(input)).slice(0,256));setIndex(0);}
   return;
  }
  if(screen==="key"||screen==="endpoint"||screen==="manual-model"||screen==="external-path"){
   if(key.ctrl&&input==="u"){resetInput();return;}
   if(screen==="external-path"&&key.tab&&!inputRef.current&&detectedCandidate){setValue(detectedCandidate);setCursor(Array.from(detectedCandidate).length);return;}
   if(key.escape){resetInput();if(settingsEntry.current){settingsEntry.current=false;showConnectionSettings(pendingProvider);}else showProviders();return;}
   if(key.return){
    if(screen==="external-path"){const exe=inputRef.current.trim();if(!exe){fail("Review and enter an executable path before connecting.");return;}void(async()=>{try{const p=externalProvider(pendingProvider.slice(9));const external=await ExternalStore.open(workspace.root);const entry=await external.setExecutable(p,exe);await activateManaged(p,entry.executable);}
      catch(e){fail(e instanceof Error?e.message:"Invalid executable path");}})();return;}
    if(screen==="manual-model"){try{const model=inputRef.current.trim();if(!model||model.length>512||/[\u0000-\u001f\u007f]/u.test(model))throw Error("Enter an exact model ID");if(!candidateConfig)throw Error("Select a provider first");selectModel({id:model});}catch(e){fail(e instanceof Error?e.message:"Invalid model");}return;}
    if(screen==="key"){try{credentials.current.set(pendingProvider as ProviderName,inputRef.current,localEnv.current,localEnv.current.VELL_BASE_URL);invalidateCredential(pendingProvider);resetInput();if(settingsEntry.current){settingsEntry.current=false;showConnectionSettings(pendingProvider);setConnectionFeedback("Key set · not verified.");}else void loadModels(pendingProvider,true);}catch{fail("Invalid key or endpoint. Check the credential format.");}}
    else{try{const next=new URL(inputRef.current.trim());if(next.username||next.password||next.search||next.hash||(next.protocol!=="https:"&&!(next.protocol==="http:"&&["localhost","127.0.0.1","[::1]"].includes(next.hostname))))throw Error("Invalid endpoint");}catch{fail("Invalid endpoint. Use HTTPS or loopback HTTP without credentials, query or fragment.");return;}const nextBase=inputRef.current.trim(),previousBase=localEnv.current.VELL_BASE_URL;localEnv.current.VELL_BASE_URL=nextBase;if(nextBase!==previousBase){for(const name of ["custom","anthropic-custom"] as const)credentials.current.forget(name,localEnv.current,nextBase);}invalidateCredential("custom");invalidateCredential("anthropic-custom");resetInput();if(settingsEntry.current){settingsEntry.current=false;showConnectionSettings(pendingProvider);setConnectionFeedback("Endpoint updated.");}else void connect(pendingProvider);}

    return;
   }
  }
  if(screen==="chat"){
   if(key.ctrl&&(input==="u"||input==="y")&&!busyRef.current){const from=input==="u"?undo.current:redo.current,to=input==="u"?redo.current:undo.current;const snap=from.pop();if(snap){to.push({value:inputRef.current,cursor:caretRef.current});setValue(snap.value);setCursor(snap.cursor);}return;}
   if(key.ctrl&&input==="o"){openTools();return;}
   if(key.ctrl&&input==="k"){openContext();return;}
   if(key.pageUp||key.pageDown){setPinned(false);scroll.current?.scrollBy((key.pageUp?-1:1)*(key.pageUp||key.pageDown?Math.max(3,rows-12):3));return;}
   if(key.ctrl&&input==="e"&&!inputRef.current){setPinned(true);scroll.current?.scrollToBottom();return;}
   if(busyRef.current)return;
   if(key.ctrl&&input==="p"){const span=mentionAtCaret(inputRef.current,caretRef.current);void openFiles(span?.query??"",span);return;}
   if(key.ctrl&&input==="r"){openPromptSearch();return;}
   if(key.return){
    if(key.shift){rememberEdit();const chars=Array.from(inputRef.current);chars.splice(caretRef.current,0,"\n");setValue(chars.join(""));setCursor(c=>c+1);return;}
    if(slash.length&&(slashIndex>0||!commandHints.some(c=>c[0]===inputRef.current))){const v=slash[slashIndex]?.[0]??value;setValue(v+" ");setCursor(v.length+1);return;}
    void submit();return;
   }
   if(key.tab&&slash.length){const v=slash[slashIndex]?.[0]??value;rememberEdit();setValue(v+" ");setCursor(v.length+1);return;}
   if(key.tab){
    const original=inputRef.current,caret=caretRef.current,span=mentionAtCaret(original,caret);
    if(span){const partial=span.query,slashAt=partial.lastIndexOf("/"),dir=slashAt<0?".":partial.slice(0,slashAt),base=slashAt<0?partial:partial.slice(slashAt+1);
     void(async()=>{
      let hits:string[]=[];try{const result=await workspace.list(dir||".");if(!result.truncated)hits=result.files.filter((x:string)=>x.startsWith(base)&&!/[\s@]/u.test(x));}catch{/* arbitrary partial query → fuzzy picker, no unsafe path read */}
      if(inputRef.current!==original||caretRef.current!==caret||busyRef.current||screenRef.current!=="chat")return;
      if(hits.length===1){const selected=(slashAt<0?"":dir+"/")+hits[0];applyDraft(insertFileMention(original,caret,selected,span));}
      else await openFiles(partial,span);
     })().catch(e=>fail(e instanceof Error?e.message:"Path completion failed"));
    }return;
   }
   if((key.upArrow||key.downArrow)&&slash.length){setSlashIndex(i=>(i+(key.downArrow?1:-1)+slash.length)%slash.length);return;}
   if(key.upArrow||key.downArrow){
    const next=key.upArrow?Math.min(history.length-1,historyPos+1):Math.max(-1,historyPos-1);setHistoryPos(next);const v=next<0?"":history.atOffset(next);setValue(v);setCursor(Array.from(v).length);return;
   }
  }
  const chars=Array.from(inputRef.current);const caret=caretRef.current;
  if(key.leftArrow){setCursor(c=>Math.max(0,c-1));return;}
  if(key.rightArrow){setCursor(c=>Math.min(chars.length,c+1));return;}
  if(key.home||(key.ctrl&&input==="a")){setCursor(0);return;}
  if(key.end||(key.ctrl&&input==="e")){setCursor(chars.length);return;}
  if(key.backspace){if(caret>0){rememberEdit();chars.splice(caret-1,1);setValue(chars.join(""));setCursor(c=>c-1);}return;}
  if(key.delete||(key.ctrl&&input==="d")){if(caret<chars.length){rememberEdit();chars.splice(caret,1);setValue(chars.join(""));}return;}
  if((input&&!key.ctrl&&!key.meta&&!key.escape&&!key.tab&&!key.return)||key.paste){const incoming=Array.from(screen==="chat"?clean(input):clean(input).replace(/[\r\n\t]/gu,""));const next=[...chars.slice(0,caret),...incoming,...chars.slice(caret)].join("");if(Buffer.byteLength(next)<=LIMITS.promptBytes){rememberEdit();setValue(next);setCursor(c=>c+incoming.length);setSlashIndex(0);}}
 });
 const selectedScreen=["theme","palette","workspace","connections","connection-settings","providers","models","managed-models","managed-effort","sessions","managed-history","modes","tools","files","prompts","effort"].includes(screen);
 const currentApp=APP_ROWS.find(a=>a.id===appInfo),candidateApp=installed.find(a=>a.id===appInfo);
 
 if(rows<20||columns<40)return <AlternateScreen><Box flexDirection="column"><Text bold>Vell</Text><Text>Resize terminal to at least 40 × 20.</Text><Text dimColor>Ctrl+C to quit.</Text></Box></AlternateScreen>;
 return <AlternateScreen>
  <Box key={appearance} backgroundColor={T.canvas} flexDirection="column" width="100%" height={Math.max(12,rows)} paddingX={columns>65?1:0}>
   <Header compact={lines.length>0} root={workspace.root} branch={branch} themeName={themes[appearance].label} themeRef={screen==="chat"&&(managed||config?.model)&&!busy&&!approval?(node=>{themeButton.current=node;}):undefined} paletteRef={screen==="chat"&&(managed||config?.model)&&!busy&&!approval?(node=>{paletteButton.current=node;}):undefined} sessionTitle={managed?managedSession.current?"Active managed conversation":"Managed conversation":session?.title} sessionRef={screen==="chat"&&(managed||config?.model)&&!busy&&!approval?(node=>{sessionButton.current=node;}):undefined}/>
   {updateCheck?.status==="available"&&<Text color={T.sub}>Update {updateCheck.latestVersion} available · /update</Text>}
   {screen==="context"?<ContextPanel snapshot={snapshot} managed={managed} history={compactions} usage={usage} scrollRef={contextRef} busy={busy} activity={activity} started={started} archive={!!session?.contextArchive} toolScope={liveContext?.toolScope}/>:
    screen==="tool-detail"?<ToolInspector line={activeTool} scrollRef={detailScroll} sideBySide={splitDiff}/>:
    screen==="managed-run-detail"?<Box flexDirection="column" flexGrow={1} minHeight={0} paddingX={1}><Text bold color={T.strong}>Saved turn · {historyRun?.status??"unavailable"}</Text><Text color={T.dim}>Read-only local history · no session restored or prompt replayed</Text><ScrollBox ref={historyRunScroll} flexGrow={1} flexShrink={1} flexBasis={0} minHeight={1}>{historyRun?.transcript.filter(t=>t.kind==="user"||t.kind==="assistant").slice(0,24).map((t,i)=><FeedLine key={i} line={{kind:t.kind==="user"?"user":"assistant",text:clean(t.text.slice(0,4096)+(t.text.length>4096?"\n[Local preview truncated]":""))}}/>)}{historyRun?.transcriptTruncated&&<Text dimColor>Stored transcript was truncated.</Text>}</ScrollBox><Text color={T.dim}>Esc back · ↑↓ scroll · PgUp/PgDn page</Text></Box>:
    selectedScreen?<Picker rowRef={(i,id,node)=>{if(node)pickerRows.current.set(i,{id,node,screen});else pickerRows.current.delete(i);}} grouped={screen==="workspace"||screen==="providers"||screen==="connections"} title={screen==="theme"?"Appearance":screen==="palette"?"Command palette":screen==="workspace"?"Workspace":screen==="connections"?"Connections":screen==="connection-settings"?(PROVIDER_LABELS[pendingProvider]??pendingProvider):screen==="providers"?"Connect a provider":screen==="models"||screen==="managed-models"?"Select a model":screen==="modes"?"Agent mode":screen==="effort"||screen==="managed-effort"?"Reasoning effort":screen==="tools"?"Tool activity":screen==="files"?"Find a file":screen==="prompts"?"Recall a prompt":screen==="managed-history"?"Managed sessions":"Switch session"} subtitle={screen==="theme"?"Choose a terminal theme · no provider changes":screen==="palette"?"Search local actions · selection inserts a draft, never executes":screen==="workspace"?"Local project operations · no implicit model request":screen==="connections"?(managed?"OpenCode owns credentials when connected · hosted keys editable here":"Hosted keys and local connections"):screen==="connection-settings"?credentialLabel(pendingProvider)+(connectionFeedback?" · "+connectionFeedback:""):screen==="providers"?"Installed CLI apps · hosted APIs · local and custom endpoints":screen==="effort"?(config?.model??"Current model")+" · only documented choices":screen==="managed-models"?"OpenCode · advertised ACP models only":screen==="managed-effort"?"OpenCode · advertised ACP effort choices only":screen==="models"?"Catalogue · "+(candidateConfig?.name??"provider"):screen==="modes"?"Choose your approval policy":screen==="tools"?"Actual calls, results and changes":screen==="files"?((fileBrowser?.finder.count??0)+" indexed files"+(fileBrowser?.inventory.truncated?" · bounded scan":"")+" · filenames only"):screen==="prompts"?"Recent and retained prompts · never submits automatically":screen==="managed-history"?"Latest verified continuation and local turns · historical turns are inspect-only":"Local conversations on the current provider and endpoint"} items={screen==="modes"?MODE_OPTIONS.map(o=>({...o,description:o.description})):optionsShown} index={index} filter={screen==="modes"||screen==="effort"?undefined:filter} preservePath={screen==="files"} enterAction={screen==="theme"?"apply":screen==="palette"?"insert":screen==="files"?"mention":screen==="prompts"?"restore":screen==="managed-history"?"inspect or restore":"select"} footer={screen==="theme"?(options.save?"Saved to your user preferences":"Temporary in no-save mode"):screen==="palette"?"Review draft in the composer · Enter to run":screen==="workspace"?"Select a module · use /command help for more":screen==="providers"?"Tab connection settings · Ctrl+R refresh discovery":screen==="models"?"Tab manual ID · Ctrl+F favorite · Ctrl+G default · Ctrl+R refresh":screen==="files"?(managed?"Ctrl+R refresh":"Tab attach with approval · Ctrl+R refresh"):screen==="prompts"?"No automatic submission":undefined}/>:
    screen==="file-loading"?<Box flexDirection="column" paddingX={1}><Orbit step={0} started={started} label="Indexing filenames"/><Text dimColor>Reading project filenames only · Esc cancels</Text></Box>:
    screen==="loading"?<Box flexDirection="column" paddingX={1}><Orbit step={0} started={started} label="Loading models"/><Text dimColor>Loading the provider catalogue… Esc cancels.</Text></Box>:
    screen==="app-info"?<Box flexDirection="column" paddingX={1}><Text bold>{currentApp?.name??"Installed app"}</Text><Text color={T.sub}>Standalone integration · the official app owns login, tools and permissions.</Text>{candidateApp?<Text color={T.fg} wrap="wrap">Detected: {clean(candidateApp.path)}</Text>:<Text color={T.warn}>Not detected. Install the official app, then refresh discovery.</Text>}<Text color={T.dim}>Install or refresh the official CLI, then select it here to launch. Vell does not emulate its session.</Text><Text color={T.dim}>Enter / Esc back</Text></Box>:screen==="external-path"?<Box flexDirection="column" paddingX={1}><Text bold>Connect installed {pendingProvider.slice(9)}</Text><Text dimColor>{pendingProvider==="external:opencode"?"Review the detected native executable. OpenCode owns its login; first prompt starts ACP after approval.":"Choose the trusted absolute executable path. No process or login is started yet."}</Text><InputField label="Executable path" placeholder={detectedCandidate||"C:\\path\\to\\agent.exe"} value={value} cursor={cursor}/>{detectedCandidate&&<Text dimColor>Detected installation · review the path before Enter. Ctrl+U clear · Home/End · Backspace/Delete edit.</Text>}<Text dimColor>Enter trusts displayed executable · no launch yet · Esc back</Text></Box>:screen==="manual-model"?<Box flexDirection="column" paddingX={1}><Text bold>Manual model identifier</Text><Text dimColor>Use an exact documented ID; access and tool support are not verified.</Text><InputField label="Model ID" placeholder="provider model identifier" value={value} cursor={cursor}/><Text dimColor>Enter select · Esc back</Text></Box>:screen==="key"||screen==="endpoint"?<Box flexDirection="column" paddingX={1}><Text bold>{pendingProvider} setup</Text><Text dimColor>{screen==="key"?"API key remains in process memory; never saved or shown. Enter to load catalogue.":"Enter the trusted API base URL."}</Text><InputField label={screen==="key"?"API key":"API base URL"} placeholder={screen==="key"?"Type or paste your key":"https://provider.example/v1"} value={value} secret={screen==="key"} cursor={cursor}/><Text dimColor>Enter continue · Esc back · Ctrl+U clear · Home/End · Backspace/Delete</Text></Box>:
    <Box flexDirection="row" gap={layout.gap} flexGrow={1} flexShrink={1} flexBasis={0} minHeight={0}>
     <Box flexDirection="column" width={layout.main} flexShrink={0} minHeight={0}>
     <ScrollBox ref={scroll} flexGrow={1} flexShrink={1} flexBasis={0} flexDirection="column" minHeight={1} stickyScroll={true}>
      {lines.length?lines.map((l,i)=><FeedLine key={l.id??i} line={l} width={layout.main} inspectable={!!l.id&&(l.kind==="tool"||l.kind==="context"||l.kind==="job")} rowRef={l.id&&(l.kind==="tool"||l.kind==="context"||l.kind==="job")?(node=>{if(node)toolRows.current.set(l.id!,node);else toolRows.current.delete(l.id!);}):undefined}/>):<EmptyConversation managed={managed} mode={session?.mode} wide={layout.main>=80}/>}
     </ScrollBox>
     {approval?<Approval request={approval} decision={decision} page={page} pages={pages}/>:busy?(liveTurn?<LiveProgress turn={liveTurn} pinned={pinned} step={step} width={layout.main}/>:<Box paddingX={1} marginBottom={1}><Orbit step={step} started={started} label={activity}/><Spacer/><Text dimColor>Ctrl+C cancel</Text></Box>):
      <Box flexDirection="column" flexShrink={0}>
       {slash.length>0&&<Box paddingX={1} flexDirection="column">{slash.map(([c,h],i)=><Box key={c} backgroundColor={i===slashIndex?T.panel:undefined}><Text color={T.dim}>{i===slashIndex?"› ":"  "}</Text><Text color={T.strong}>{c}</Text><Text color={T.dim} wrap="truncate-end">  {displayLabel(h,Math.max(6,layout.main-c.length-7))}</Text></Box>)}<Text dimColor>↑↓ choose · Tab complete · Enter run exact command</Text></Box>}
       {leaderVisible&&<Box paddingX={1}><Text color={T.accent} wrap="truncate-end">{LEADER_HINT}</Text></Box>}
       <Box flexDirection="column" backgroundColor={T.panel} borderStyle="single" borderLeft borderRight={false} borderTop={false} borderBottom={false} borderColor={T.accent} paddingY={1}>
        <InputField width={layout.main} label={modeLabel(session?.mode??"code")} placeholder={pendingSwarm?"Describe the swarm objective · /swarm cancel":"Ask Vell · / commands · @ path"} value={value} cursor={cursor}/>
        <Box marginTop={1} width="100%"><StatusLine width={layout.main-2} session={session} config={config} snapshot={snapshot} managed={managed} managedModel={managed==="opencode"?(managedCurrent||(managedModel?managedModel+" (requested)":"default")):managedModel} managedEffort={managed==="opencode"?(managedCurrentEffort||(managedEffort?managedEffort+" (requested)":"")):undefined}/></Box>
       </Box>
      </Box>}
     {(approval||busy)&&<StatusLine width={layout.main} session={session} config={config} snapshot={snapshot} managed={managed} managedModel={managed==="opencode"?(managedCurrent||(managedModel?managedModel+" (requested)":"default")):managedModel} managedEffort={managed==="opencode"?(managedCurrentEffort||(managedEffort?managedEffort+" (requested)":"")):undefined}/>}
     {!approval&&!busy&&<Box paddingX={1} gap={1}><Text color={T.dim} wrap="truncate-end">{layout.main>=58?"Ctrl+X P commands · Ctrl+P files":"Ctrl+X P commands"}</Text><Spacer/><Text color={T.dim} wrap="truncate-end">{toolItems.length?(mouseEnabled()?"Ctrl+O tools · click ›":"Ctrl+O tools"):"Shift+Enter newline"}</Text></Box>}
     </Box>
     {layout.sidebar>0&&<SessionSidebar width={layout.sidebar} height={Math.max(0,rows-(lines.length?4:7)-(error?1:0)-(updateCheck?.status==="available"?1:0))} workspace={workspace.root} branch={branch} title={managed?"Managed conversation":session?.title} provider={managed??(config?.name==="custom"?"Custom API":config?.name==="anthropic-custom"?"Custom Anthropic":(PROVIDER_LABELS[config?.name]??config?.name??"Not connected"))} model={managed==="opencode"?(managedCurrent||(managedModel?managedModel+" (requested)":"")):managed?managedModel:config?.model} mode={managed?"Managed":modeLabel(session?.mode??"code")} managed={!!managed} snapshot={snapshot} reportedUsage={lastUsage?{input:lastUsage.input,output:lastUsage.output,scope:"last"}:null} activity={busy?activity:null} lines={lines}/>}
    </Box>}
   {error&&<Box paddingX={1}><Text color={T.bad}>! {error}</Text></Box>}
  </Box>
 </AlternateScreen>;
}
