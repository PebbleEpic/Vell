import {Agent,type TurnResult} from "../core/agent.js";
import {freshSession} from "../core/session.js";
import {makeProvider} from "../providers/index.js";
import {redactor,type Config} from "../core/config.js";
import type {Approve,ChangePreview,Emit,Message,ModelInfo,Provider,Reply,ToolCall,ToolSchema,Usage} from "../core/types.js";
import {measureContext,modelContextLimit,estimateText} from "../core/token-context.js";
import {effortOptions} from "../core/reasoning.js";
import {safeTerminal,byteLength,LIMITS} from "../core/limits.js";
import {Registry,type ToolResult} from "../tools/registry.js";
import type {Workspace} from "../tools/workspace.js";
import {ROLE_INSTRUCTIONS,resolveRoute,type RouteProfile,type RoutePricing} from "./profiles.js";

export type RouteCapabilities={
 requestedOutputParameter:"max_tokens"|"max_completion_tokens";
 outputLimitKind:"requested-provider-limit";
 modelIdentity:"strict-response-id";
 effort:string;
 context:{limit:number|null;source:string};
 tools:"reviewed-local-read"|"reviewed-local-code";
 executor:"native";
};
export interface RouteRunReport {
 result:TurnResult;
 profile:string;
 provider:string;
 model:string;
 requests:number;
 catalogueRequests:number;
 reportedInputTokens:number;
 reportedOutputTokens:number;
 usageReports:number;
 usageComplete:boolean;
 estimatedCostMicrousd:number|null;
 maxObservedContext:{tokens:number;source:"estimate"|"tokenizer"}|null;
 denial:boolean;
 elapsedMs:number;
}
const readonlyTools=new Set(["list_files","read_file","search_text","search_repository","inspect_project","repository_dependencies","get_plan","update_plan","git_status","git_diff","git_branches","git_history","git_show","git_blame","git_remotes"]);
const codeOnlyTools=new Set(["edit_file","write_file","apply_patch","make_directory","run_command"]);

/** Provider parameter support is deliberately narrow; unknown endpoints are
 * not declared compatible by a fuzzy name match. Custom is explicitly the
 * user's own OpenAI-compatible endpoint contract and may reject/ignore caps. */
export function routeOutputParameter(config:Config):"max_tokens"|"max_completion_tokens"{
 const identity=config.name+" "+config.endpoint.href;
 if(identity==="openai https://api.openai.com/v1"||identity==="groq https://api.groq.com/openai/v1")
   return "max_completion_tokens";
 if(identity==="anthropic https://api.anthropic.com/v1"||
    identity==="openrouter https://openrouter.ai/api/v1"||
    identity==="ollama http://127.0.0.1:11434/v1"||
    identity==="lmstudio http://127.0.0.1:1234/v1"||config.name==="custom")return "max_tokens";
 throw Error("This native adapter has no verified route output-limit contract; use ordinary Vell provider mode until route support is added");
}
export function routeCapabilities(profile:RouteProfile,config:Config):RouteCapabilities{
 const parameter=routeOutputParameter(config);
 const local=measureContext(config.name,config.model,[],[],undefined,config.endpoint.href);
 return {
  requestedOutputParameter:parameter,outputLimitKind:"requested-provider-limit",modelIdentity:"strict-response-id",
  effort:effortOptions(config).includes(profile.effort)?profile.effort:"requires catalogue verification",
  context:{limit:local.limit,source:local.limitSource},
  tools:profile.mode==="read-only"?"reviewed-local-read":"reviewed-local-code",
  executor:"native"
 };
}
function filteredTools(profile:RouteProfile,tools:ToolSchema[]):ToolSchema[]{
 return tools.filter(t=>readonlyTools.has(t.name)||profile.mode==="code"&&codeOnlyTools.has(t.name));
}
function money(pricing:RoutePricing,input:number,output:number):number{
 // Exact ceiling in millionths of USD. All arithmetic before rounding uses
 // BigInt to avoid floating-point or overflow-based budget bypasses.
 const numerator=BigInt(input)*BigInt(pricing.inputMicrousdPerMillion)+BigInt(output)*BigInt(pricing.outputMicrousdPerMillion);
 const value=(numerator+999999n)/1000000n;
 if(value>BigInt(Number.MAX_SAFE_INTEGER))throw Error("Cost accounting exceeds numeric bounds");
 return Number(value);
}
function safeUsage(usage:Usage):boolean {
 return Number.isSafeInteger(usage.input)&&usage.input>=0&&Number.isSafeInteger(usage.output)&&usage.output>=0;
}
function exactModel(provider:Provider,config:Config):void{
 if(provider.name!==config.name||provider.model!==config.model||provider.endpoint!==config.endpoint.href)
  throw Error("Native provider adapter identity differs from the reviewed route");
}

/** Guard the complete native request, not just the user-visible agent steps.
 * No retry or alternate provider call; fail the turn after a missing usage
 * report when another request cannot be admitted with budget evidence. */
export class RouteGuard implements Provider {
 readonly name:string;
 readonly model:string;
 readonly endpoint:string;
 requests=0;
 toolCalls=0;
 usageReports=0;
 input=0;
 output=0;
 maxObservedContext:RouteRunReport["maxObservedContext"]=null;
 constructor(private readonly adapter:Provider,private readonly profile:RouteProfile,private readonly config:Config,private readonly denied:()=>boolean){
  exactModel(adapter,config);
  this.name=config.name;this.model=config.model;this.endpoint=config.endpoint.href;
 }
 listModels(signal?:AbortSignal):Promise<ModelInfo[]>{return this.adapter.listModels(signal);}
 async complete(messages:Message[],tools:ToolSchema[],emit:Emit,signal?:AbortSignal):Promise<Reply>{
  if(signal?.aborted)throw Error("Route cancelled before request");
  if(this.denied())throw Error("A route approval was denied; stop without further inference");
  exactModel(this.adapter,this.config);
  const p=this.profile,b=p.budget,available=filteredTools(p,tools);
  if(this.requests>=b.maxRequests)throw Error("Route request budget reached");
  if(this.requests!==this.usageReports)throw Error("Previous route request did not report usage; stop before another request");
  const snap=measureContext(this.name,this.model,messages,available,undefined,this.endpoint);
  const knownLimit=modelContextLimit(this.name,this.model,this.endpoint);
  const limit=Math.min(b.maxContextTokens,knownLimit??b.maxContextTokens);
  if(snap.used+b.maxOutputTokens>limit)throw Error("Route request would exceed its local context ceiling");
  if(!this.maxObservedContext||snap.used>this.maxObservedContext.tokens)
   this.maxObservedContext={tokens:snap.used,source:snap.source};
  const plannedTokens=snap.used+b.maxOutputTokens;
  if(this.input+this.output+plannedTokens>b.maxReportedTokens)throw Error("Projected request exceeds route token budget");
  if(p.pricing&&b.maxEstimatedCostMicrousd!==undefined&&money(p.pricing,this.input+snap.used,this.output+b.maxOutputTokens)>b.maxEstimatedCostMicrousd)
   throw Error("Projected request exceeds user-declared estimated cost ceiling");
  this.requests++;
  // Text is emitted by the actual provider; route-only response identity checks
  // occur before text in buffered and first content-bearing stream frames.
  const r=await this.adapter.complete(messages,available,emit,signal);
  if(r.usage){
   if(!safeUsage(r.usage)||!Number.isSafeInteger(this.input+this.output+r.usage.input+r.usage.output))throw Error("Invalid route usage report");
   this.usageReports++;this.input+=r.usage.input;this.output+=r.usage.output;
   if(r.usage.output>b.maxOutputTokens)throw Error("Provider reported output exceeding requested route limit; do not execute tools");
   if(this.input+this.output>b.maxReportedTokens)throw Error("Observed route token budget exceeded; do not execute tools");
   if(p.pricing&&b.maxEstimatedCostMicrousd!==undefined&&money(p.pricing,this.input,this.output)>b.maxEstimatedCostMicrousd)
    throw Error("Observed cost estimate exceeds route ceiling; do not execute tools");
  }else if(r.tools.length)throw Error("Provider omitted usage; no tool effects allowed and no further request");
  if(!Array.isArray(r.tools)||r.tools.some(t=>!available.some(a=>a.name===t.name)))throw Error("Route returned disallowed tools; no tools executed");
  if(r.tools.length+this.toolCalls>b.maxToolCalls)throw Error("Entire response exceeds route tool-call budget; no tools executed");
  this.toolCalls+=r.tools.length;
  // Providers can omit/underreport usage. Keep a separate estimate of the
  // visible response, never relabel it as measured model tokens.
  const estimatedVisible=estimateText(this.name,this.model,r.text+JSON.stringify(r.tools),this.endpoint);
  if(estimatedVisible>b.maxOutputTokens*2)throw Error("Visible response greatly exceeds requested output budget; no tools executed");
  return r;
 }
 get estimatedCost():number|null {
  return this.profile.pricing&&this.requests===this.usageReports?money(this.profile.pricing,this.input,this.output):null;
 }
}
/** Existing code-mode registry may list safe filenames without prompting.
 * Route disclosure promises individual filesystem review, therefore explicitly
 * gate that metadata-only operation too. Other file/Git/command tools retain
 * their native complete previews and stale-path/effect validation. */
class RouteRegistry extends Registry {
 constructor(workspace:Workspace,private readonly routeApprove:Approve,private readonly routeProfile:RouteProfile,redact:(s:string)=>string,private readonly stopped:()=>boolean){
  super(workspace,routeApprove,redact);
 }
 override async invoke(call:ToolCall,signal?:AbortSignal,onPhase:(phase:"awaiting_approval"|"running",detail:string,change?:ChangePreview)=>void=()=>{},forceReview=false):Promise<ToolResult>{
  if(this.stopped())return {status:"denied",content:"Earlier route approval was denied; remaining tools stopped."};
  if(!readonlyTools.has(call.name)&&!(this.routeProfile.mode==="code"&&codeOnlyTools.has(call.name)))
   return {status:"error",content:"Tool disabled in this route."};
  if(call.name==="list_files"){
   onPhase("awaiting_approval","List project paths");
   const approved=await this.routeApprove({
    title:"List project paths",detail:safeTerminal(this.redactArguments(call.arguments))+"\nBounded filenames will be sent to the exact selected model.",risk:"read"
   },signal);
   if(!approved)return {status:"denied",content:"Route path listing denied. Do not retry."};
  }
  return super.invoke(call,signal,onPhase,forceReview);
 }
}
export function routeDisclosure(profile:RouteProfile,config:Config,workspace:Workspace,objective:string):string{
 const caps=routeCapabilities(profile,config);
 return safeTerminal([
  "Route: "+profile.name+" · "+profile.role,
  "Native adapter: "+config.name+" / "+config.model,
  "Destination: "+config.endpoint.href,
  "Project: "+workspace.root,
  "Effort: "+profile.effort+(caps.effort!==profile.effort?" (must be verified from approved catalogue)":""),
  "Model context: "+(caps.context.limit===null?"unknown":caps.context.limit)+" · "+caps.context.source,
  "Limits: "+profile.budget.maxRequests+" requests, "+profile.budget.maxToolCalls+" tool calls, "+profile.budget.maxWallMs+"ms wall time, "+profile.budget.maxReportedTokens+" cumulative reported tokens.",
  "Admission: "+profile.budget.maxContextTokens+" local context tokens; request "+profile.budget.maxOutputTokens+" output tokens via "+caps.requestedOutputParameter+".",
  profile.pricing?"User-declared cost rates (not verified billing): "+profile.pricing.inputMicrousdPerMillion+" / "+profile.pricing.outputMicrousdPerMillion+" USD millionths per million input/output tokens.":"Pricing unknown; no cost estimate is promised.",
  ...(profile.budget.maxEstimatedCostMicrousd===undefined?[]:["Estimated maximum: "+profile.budget.maxEstimatedCostMicrousd+" USD millionths. Provider may bill/cache differently; not a financial spending cap."]),
  "A fresh exact-model catalogue GET and then inference may consume provider usage. No previous session is sent, no transcript is saved, and no fallback occurs.",
  "Filesystem reads and effects require individual review; ephemeral plan updates remain local to this turn. "+(profile.mode==="code"?"Commands have the OS user's permissions; inspect effects before approval.":"No filesystem changes or commands."),
  "Web, MCP, LSP, delegation and external agents are excluded in route mode.",
  ...(config.name==="openrouter"?["OpenRouter may choose an upstream host for the exact model; Vell requests no upstream fallback and requires supported parameters."]:[]),
  "Role instruction: "+ROLE_INSTRUCTIONS[profile.role],
  "Objective:\n"+objective
 ].join("\n"));
}
type RunArgs={
 profile:RouteProfile;
 workspace:Workspace;
 objective:string;
 approve:Approve;
 emit:Emit;
 signal?:AbortSignal;
 env?:NodeJS.ProcessEnv;
};
export async function runRoute(input:RunArgs):Promise<RouteRunReport|null>{
 const {profile,workspace,objective,approve,emit}=input;
 if(!objective.trim()||byteLength(objective)>LIMITS.promptBytes-2048)throw Error("Route objective is empty or too large");
 const prompt=ROLE_INSTRUCTIONS[profile.role]+"\n\nUser objective:\n"+objective;
 const config=resolveRoute(profile,input.env);
 const caps=routeCapabilities(profile,config);
 if(config.key&&config.key.length>=8&&objective.includes(config.key))throw Error("Route objective contains the current provider credential; remove it before sending");
 // No inference, catalogue, session writes or tools before the first approval.
 if(input.signal?.aborted)return null;
 if(!await approve({title:"Run isolated route",detail:routeDisclosure(profile,config,workspace,objective),risk:"execute"},input.signal)||input.signal?.aborted)return null;
 const started=performance.now(),deadline=AbortSignal.timeout(profile.budget.maxWallMs);
 const signal=input.signal?AbortSignal.any([input.signal,deadline]):deadline;
 let denied=false;
 const gate:Approve=async(request,approvalSignal)=>{
  if(denied||signal.aborted||approvalSignal?.aborted)return false;
  const answer=await approve(request,approvalSignal??signal);
  if(!answer)denied=true;
  return answer&&!signal.aborted;
 };
 const redact=redactor(config.key),safeEmit:Emit=e=>{
  if(e.type==="text"||e.type==="warning")emit({...e,text:redact(e.text)});
  else emit(e);
 };
 // Validate requested model directly against a fresh catalogue after explicit
 // disclosure. A catalogue identifies declared model IDs, not model weights,
 // inference entitlement, or truthfulness of a custom service.
 const adapter=makeProvider({...config,routePolicy:{maxOutputTokens:profile.budget.maxOutputTokens,outputParameter:caps.requestedOutputParameter,strictModel:true}});
 exactModel(adapter,config);
 let catalogueRequests=0;
 const catalogue=await (async()=>{catalogueRequests++;return await adapter.listModels(signal);})();
 const match=catalogue.filter(m=>m.id===config.model);
 if(match.length!==1)throw Error("Selected route model is absent or ambiguous in the exact provider catalogue; no inference started");
 if(signal.aborted)throw Error("Route cancelled during catalogue preflight");
 if(!effortOptions(config).includes(profile.effort))throw Error("Selected route reasoning effort is not supported by the exact model");
 const listed=match[0]!;
 if(listed.maxOutputTokens!==undefined&&profile.budget.maxOutputTokens>listed.maxOutputTokens)
  throw Error("Route output budget exceeds catalogue maximum");
 const guard=new RouteGuard(adapter,profile,config,()=>denied);
 const session=freshSession(workspace.root,config.name,config.model,profile.mode,config.endpoint.href);
 // Never save this as a normal resumable session: reopening it through ordinary
 // mode could silently drop route-specific caps. Route invocations are fresh.
 const registry=new RouteRegistry(workspace,gate,profile,redact,()=>denied);
 const agent=new Agent(guard,registry,session,undefined,safeEmit,{
  maxSteps:profile.budget.maxRequests,maxCalls:profile.budget.maxToolCalls,maxWallMs:profile.budget.maxWallMs,maxReportedTokens:profile.budget.maxReportedTokens
 });
 const result=await agent.turn(prompt,signal);
 return {
  result:denied?{...result,ok:false,reason:"A route approval was denied; no further inference attempted."}:result,
  profile:profile.name,provider:config.name,model:config.model,
  catalogueRequests,requests:guard.requests,reportedInputTokens:guard.input,reportedOutputTokens:guard.output,usageReports:guard.usageReports,
  usageComplete:guard.requests===guard.usageReports,estimatedCostMicrousd:guard.estimatedCost,
  maxObservedContext:guard.maxObservedContext,denial:denied,elapsedMs:Math.round(performance.now()-started)
 };
}
