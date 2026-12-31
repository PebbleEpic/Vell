import {PROVIDER_NAMES,readConfig,type Config,type ProviderName} from "../core/config.js";
import {parseReasoningEffort,type ReasoningEffort} from "../core/reasoning.js";
import {modelIdentity,sameModel,type ModelIdentity} from "../core/model-preferences.js";
import {asObject,byteLength} from "../core/limits.js";

export const ROUTE_ROLES=["planner","coder","reviewer","researcher","debugger","tester","documenter","general"] as const;
export type RouteRole=typeof ROUTE_ROLES[number];
export type RouteMode="read-only"|"code";
export const ROUTE_MAX_PROFILES=32;
export const ROUTE_CONFIG_BYTES=64*1024;
export const ROUTE_NAME=/^[a-z][a-z0-9-]{0,39}$/u;
const HASH=/^[0-9a-f]{64}$/u;
const controls=/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

export interface RouteBudget {
 maxRequests:number;
 maxToolCalls:number;
 maxWallMs:number;
 maxReportedTokens:number;
 /** Local token-count/estimate admission ceiling, not provider measurement. */
 maxContextTokens:number;
 /** Requested server-side generation ceiling when adapter supports it. */
 maxOutputTokens:number;
 /** Integer USD millionths: user-supplied rates per million tokens. */
 maxEstimatedCostMicrousd?:number;
}
export interface RoutePricing {
 inputMicrousdPerMillion:number;
 outputMicrousdPerMillion:number;
 /** User-declared reference URL; never downloaded/automatically trusted. */
 source:string;
}
export interface RouteProfile {
 name:string;
 role:RouteRole;
 identity:ModelIdentity;
 mode:RouteMode;
 effort:ReasoningEffort;
 budget:RouteBudget;
 pricing?:RoutePricing;
}
export type RouteSet={version:1;profiles:RouteProfile[]};
export const ROLE_INSTRUCTIONS:Readonly<Record<RouteRole,string>>=Object.freeze({
 planner:"Inspect relevant files and produce an actionable plan. Identify constraints, dependencies, decisions, acceptance checks and unknowns. Do not make changes.",
 coder:"Implement the explicit task. Inspect existing conventions, make minimal coherent changes, and describe actual verification. Do not claim unperformed actions.",
 reviewer:"Review for correctness, security, compatibility and regression risk. Prioritize evidence with file references and distinguish confirmed issues from hypotheses.",
 researcher:"Answer the question using available approved workspace evidence. Separate verified facts, assumptions and unresolved issues. No browsing is implied by this route.",
 debugger:"Trace the reported failure, inspect evidence, identify plausible causes and propose or implement a fix only within the granted mode. Distinguish observed results from speculation.",
 tester:"Identify targeted regression checks, edge cases and measurable acceptance criteria. Report actual test output only if execution was granted.",
 documenter:"Inspect the source and produce accurate technical documentation. Retain exact supported commands and state verification limitations.",
 general:"Address the task precisely with the approved tools. Separate observations from conclusions."
});
const defaults:Readonly<Record<RouteRole,RouteBudget>>=Object.freeze({
 planner:{maxRequests:8,maxToolCalls:12,maxWallMs:120000,maxReportedTokens:60000,maxContextTokens:24000,maxOutputTokens:4096},
 coder:{maxRequests:16,maxToolCalls:32,maxWallMs:300000,maxReportedTokens:120000,maxContextTokens:48000,maxOutputTokens:8192},
 reviewer:{maxRequests:8,maxToolCalls:18,maxWallMs:180000,maxReportedTokens:80000,maxContextTokens:32000,maxOutputTokens:4096},
 researcher:{maxRequests:8,maxToolCalls:12,maxWallMs:180000,maxReportedTokens:60000,maxContextTokens:24000,maxOutputTokens:4096},
 debugger:{maxRequests:12,maxToolCalls:24,maxWallMs:240000,maxReportedTokens:90000,maxContextTokens:32000,maxOutputTokens:4096},
 tester:{maxRequests:8,maxToolCalls:16,maxWallMs:180000,maxReportedTokens:60000,maxContextTokens:24000,maxOutputTokens:4096},
 documenter:{maxRequests:8,maxToolCalls:12,maxWallMs:120000,maxReportedTokens:60000,maxContextTokens:24000,maxOutputTokens:4096},
 general:{maxRequests:8,maxToolCalls:16,maxWallMs:180000,maxReportedTokens:60000,maxContextTokens:24000,maxOutputTokens:4096}
});
function fields(value:unknown,allowed:readonly string[],required:readonly string[]):Record<string,unknown>{
 const v=asObject(value);
 if(Object.keys(v).some(k=>!allowed.includes(k))||required.some(k=>!Object.hasOwn(v,k)))
  throw Error("Unknown or missing route configuration field");
 return v;
}
function label(value:unknown,what:string):string{
 if(typeof value!=="string"||!value||value.trim()!==value||value.length>512||controls.test(value))
  throw Error("Invalid "+what);
 return value;
}
export function routeName(value:unknown):string{
 if(typeof value!=="string"||!ROUTE_NAME.test(value))throw Error("Route names use lowercase ASCII letters, digits and hyphens (1–40 characters)");
 return value;
}
function roleOf(value:unknown):RouteRole {
 if(typeof value!=="string"||!(ROUTE_ROLES as readonly string[]).includes(value))throw Error("Invalid route role");
 return value as RouteRole;
}
function modeOf(value:unknown):RouteMode{
 if(value!=="read-only"&&value!=="code")throw Error("Routes support only read-only or reviewed code modes");
 return value;
}
function fixedModel(provider:ProviderName,model:string){
 if(provider==="openrouter"&&["openrouter/auto","openrouter/free","openrouter/optimus-alpha","openrouter/auto-router"].includes(model.toLowerCase()))
  throw Error("Choose a specific model; automatic model routers are not valid route identities");
}
function providerOf(value:unknown):ProviderName{
 if(typeof value!=="string"||!(PROVIDER_NAMES as readonly string[]).includes(value))throw Error("Unknown native route provider");
 return value as ProviderName;
}
function num(value:unknown,min:number,max:number,what:string):number{
 if(typeof value!=="number"||!Number.isSafeInteger(value)||value<min||value>max)throw Error("Invalid "+what+" (range "+min+"–"+max+")");
 return value;
}
function budgetOf(raw:unknown,role:RouteRole,partial:boolean):RouteBudget{
 const keys=["maxRequests","maxToolCalls","maxWallMs","maxReportedTokens","maxContextTokens","maxOutputTokens","maxEstimatedCostMicrousd"];
 const obj=fields(raw,keys,partial?[]:keys.slice(0,6));
 const b={...defaults[role],...obj};
 const result:RouteBudget={
  maxRequests:num(b.maxRequests,1,32,"maxRequests"),
  maxToolCalls:num(b.maxToolCalls,1,128,"maxToolCalls"),
  maxWallMs:num(b.maxWallMs,1000,600000,"maxWallMs"),
  maxReportedTokens:num(b.maxReportedTokens,1,1000000,"maxReportedTokens"),
  maxContextTokens:num(b.maxContextTokens,512,131072,"maxContextTokens"),
  maxOutputTokens:num(b.maxOutputTokens,64,32768,"maxOutputTokens")
 };
 if(result.maxOutputTokens>=result.maxContextTokens||result.maxOutputTokens>=result.maxReportedTokens)throw Error("Output reservation must be smaller than context and reported-token budgets");
 if(obj.maxEstimatedCostMicrousd!==undefined)result.maxEstimatedCostMicrousd=num(obj.maxEstimatedCostMicrousd,1,1000000000,"maxEstimatedCostMicrousd");
 return result;
}
function pricingOf(raw:unknown):RoutePricing{
 const p=fields(raw,["inputMicrousdPerMillion","outputMicrousdPerMillion","source"],["inputMicrousdPerMillion","outputMicrousdPerMillion","source"]);
 const source=label(p.source,"pricing source URL");
 let u:URL;
 try{u=new URL(source);}catch{throw Error("Pricing source must be a public HTTPS reference");}
 if(u.protocol!=="https:"||u.username||u.password||u.search||u.hash)throw Error("Pricing source must be a public HTTPS reference with no query or credentials");
 return {
  inputMicrousdPerMillion:num(p.inputMicrousdPerMillion,0,1000000000,"input rate"),
  outputMicrousdPerMillion:num(p.outputMicrousdPerMillion,0,1000000000,"output rate"),
  source:u.href
 };
}
function identityOf(raw:unknown):ModelIdentity{
 const obj=fields(raw,["provider","model","endpointIdentity"],["provider","model","endpointIdentity"]);
 const provider=providerOf(obj.provider),model=label(obj.model,"model ID");
 // Validate the same model syntax as the native model preference subsystem.
 modelIdentity(provider,"https://example.invalid/v1",model);fixedModel(provider,model);
 if(typeof obj.endpointIdentity!=="string"||!HASH.test(obj.endpointIdentity))throw Error("Invalid endpoint fingerprint");
 return {provider,model,endpointIdentity:obj.endpointIdentity};
}
function verifyCostInput(budget:RouteBudget,pricing:RoutePricing|undefined){
 if(budget.maxEstimatedCostMicrousd!==undefined&&!pricing)throw Error("A cost estimate cap requires explicit user-declared input/output pricing");
}
function verifyRoleMode(role:RouteRole,mode:RouteMode){
 if(mode==="code"&&!(["coder","debugger","tester","documenter","general"] as const).includes(role as "coder"))
  throw Error("Planner, reviewer, and researcher routes must remain read-only");
}
function decodeProfile(raw:unknown):RouteProfile{
 const p=fields(raw,["name","role","identity","mode","effort","budget","pricing"],["name","role","identity","mode","effort","budget"]);
 const name=routeName(p.name),role=roleOf(p.role),identity=identityOf(p.identity),mode=modeOf(p.mode);
 const effort=parseReasoningEffort(p.effort),budget=budgetOf(p.budget,role,false);
 const pricing=p.pricing===undefined?undefined:pricingOf(p.pricing);
 verifyCostInput(budget,pricing);verifyRoleMode(role,mode);
 return {name,role,identity,mode,effort,budget,...(pricing?{pricing}:{})};
}
function wellFormed(profiles:RouteProfile[]):RouteSet{
 if(profiles.length>ROUTE_MAX_PROFILES||new Set(profiles.map(p=>p.name)).size!==profiles.length)throw Error("Duplicate or too many route profiles");
 return {version:1,profiles:profiles.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)};
}
function rootOf(raw:unknown):unknown[]{
 const root=fields(raw,["version","profiles"],["version","profiles"]);
 if(root.version!==1||!Array.isArray(root.profiles)||root.profiles.length>ROUTE_MAX_PROFILES)throw Error("Invalid route set version or profile count");
 return root.profiles;
}
export const decodeRouteSet=(raw:unknown):RouteSet=>wellFormed(rootOf(raw).map(decodeProfile));
/** Explicit local import: no network, no credential persistence, no automatic discovery.
 * A custom destination is resolved from the user's live VELL_BASE_URL only. */
export function importRouteSet(raw:unknown,env:NodeJS.ProcessEnv=process.env):RouteSet{
 return wellFormed(rootOf(raw).map(raw=>{
  const p=fields(raw,["name","role","provider","model","mode","effort","budget","pricing"],["name","role","provider","model"]);
  const name=routeName(p.name),role=roleOf(p.role),provider=providerOf(p.provider),model=label(p.model,"model ID");
  const mode=p.mode===undefined?"read-only":modeOf(p.mode);
  const effort=p.effort===undefined?"auto":parseReasoningEffort(p.effort);
  const config=readConfig({provider,model,effort},env);
  const identity=modelIdentity(provider,config.endpoint,model);fixedModel(provider,model);
  const budget=budgetOf(p.budget??{},role,true);
  const pricing=p.pricing===undefined?undefined:pricingOf(p.pricing);
  verifyCostInput(budget,pricing);verifyRoleMode(role,mode);
  const profile={name,role,identity,mode,effort,budget,...(pricing?{pricing}:{})};
  if(config.key&&config.key.length>=8&&JSON.stringify(profile).includes(config.key))throw Error("Route metadata must not contain credentials");
  return profile;
 }));
}
export function selectRoute(set:RouteSet,name:string):RouteProfile{
 const id=routeName(name),profile=set.profiles.find(p=>p.name===id);
 if(!profile)throw Error("Unknown route profile "+id+"; use vell route list");
 return profile;
}
export function resolveRoute(profile:RouteProfile,env:NodeJS.ProcessEnv=process.env):Config{
 const c=readConfig({provider:profile.identity.provider,model:profile.identity.model,effort:profile.effort},env);
 if(!sameModel(profile.identity,modelIdentity(c.name,c.endpoint,c.model)))throw Error("Route endpoint identity changed; explicitly re-import the profile");
 if(c.key&&c.key.length>=8&&JSON.stringify(profile).includes(c.key))
  throw Error("Route metadata must not contain credentials");
 return c;
}
export function parseRouteJson(text:string):unknown{
 if(byteLength(text)>ROUTE_CONFIG_BYTES)throw Error("Route configuration exceeds size limit");
 try{return JSON.parse(text);}catch{throw Error("Invalid route configuration JSON");}
}
