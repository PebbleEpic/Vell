import {LIMITS} from "../core/limits.js";
import {endpoint,PROVIDER_NAMES,providerKeyName,readConfig,type Config} from "../core/config.js";
import {performance} from "node:perf_hooks";
import {setTimeout as delay} from "node:timers/promises";

export type ProviderErrorKind=
 "invalid_request"|"cancelled"|"deadline"|"connection"|"authentication"|"access"|"billing"|
 "rate_limit"|"unavailable"|"http_rejected"|"response_size"|"body_interrupted"|
 "invalid_encoding"|"invalid_json"|"protocol"|"identity";
export type ProviderPhase="before_request"|"headers"|"retry_wait"|"body"|"protocol";
export interface FailureDetails {
 kind:ProviderErrorKind;
 phase:ProviderPhase;
 attempts:number;
 elapsedMs:number;
 /** Does not assert billing occurred or was avoided. */
 requestMayHaveBeenSent:boolean;
 /** A POST can only be resubmitted through a new explicit user action. */
 method?:"GET"|"POST";
 retryAfterMs?:number;
 retryAfterSaturated?:true;
 automaticRetry:"not_permitted"|"exhausted"|"delay_exceeds_limit"|"not_applicable";
}
const defaultFailure:FailureDetails={kind:"protocol",phase:"protocol",attempts:0,elapsedMs:0,requestMayHaveBeenSent:false,automaticRetry:"not_applicable"};
/** Error text and metadata never include the server's raw payload, credential,
 * arbitrary exception cause, header values, URL, prompt or response text. */
export class ProviderError extends Error {
 readonly failure:FailureDetails;
 constructor(message:string,public readonly status?:number,failure:FailureDetails=defaultFailure){
  super(message);this.name="ProviderError";this.failure={...failure};
 }
}
export interface TransportReport {
 method:"GET"|"POST";
 status:number;
 attempts:number;
 headerElapsedMs:number;
 retryWaitMs:number;
 bodyBytes:number;
 bodyElapsedMs?:number;
 completion:"headers"|"body_complete"|"body_interrupted"|"consumer_stopped";
}
export type TransportEvent=
 {phase:"attempt";method:"GET"|"POST";attempt:number;elapsedMs:number}|
 {phase:"headers";method:"GET"|"POST";attempt:number;elapsedMs:number;status:number}|
 {phase:"retry_wait";method:"GET";attempt:number;elapsedMs:number;delayMs:number}|
 {phase:"body_end";method:"GET"|"POST";attempt:number;elapsedMs:number;completion:TransportReport["completion"];bodyBytes:number};
export type TransportObserver=(event:TransportEvent)=>void;
type RequestState={started:number;external?:AbortSignal;deadline:AbortSignal;joined:AbortSignal;report:TransportReport;observer?:TransportObserver};
function notify(state:RequestState,event:TransportEvent){
 // Presentation errors cannot turn a safe GET into a replay or make a POST
 // repeat; observers see only transport metadata and may cancel explicitly.
 try{state.observer?.(event);}catch{/* Non-authoritative observer. */}
}
const responseStates=new WeakMap<Response,RequestState>();
const completedTransports=new WeakMap<object,TransportReport>();
export const HTTP_RETRY_POLICY=Object.freeze({maxAttempts:2,maxDelayMs:1500,defaultDelayMs:120,minRemainingMs:50});
export const SSE_LIMITS=Object.freeze({eventBytes:512*1024,fields:4096,events:32768,eventTypeBytes:128});
const elapsed=(start:number)=>Math.max(0,performance.now()-start);

export function transportReport(response:Response):TransportReport|undefined{
 const r=responseStates.get(response)?.report;
 return r?{...r}:undefined;
}
/** Safe diagnostics from the last settled operation on the adapter. A fresh
 * adapter must be used when timing one operation independently; parallel
 * operations can finish in either order. */
export function lastCompletedTransport(owner:object):TransportReport|undefined{
 const r=completedTransports.get(owner);return r?{...r}:undefined;
}
export function recordCompletedTransport(owner:object,response:Response):void{
 const report=transportReport(response);if(report)completedTransports.set(owner,report);
}
export function clearCompletedTransport(owner:object):void{completedTransports.delete(owner);}
export function isEventStream(response:Response):boolean{
 return response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()==="text/event-stream";
}
function stateFailure(state:RequestState|undefined,kind:ProviderErrorKind,phase:ProviderPhase,retry:FailureDetails["automaticRetry"]="not_permitted"):FailureDetails{
 if(!state)return {...defaultFailure,kind,phase};
 return {kind,phase,attempts:state.report.attempts,elapsedMs:elapsed(state.started),requestMayHaveBeenSent:state.report.attempts>0,method:state.report.method,automaticRetry:retry};
}
/** Reclassify a downstream protocol failure while retaining only our own
 * constant error text. Unknown thrown values are never serialized. */
export function protocolFailure(resp:Response,message:string,kind:ProviderErrorKind="protocol"):ProviderError{
 return new ProviderError(message,undefined,stateFailure(responseStates.get(resp),kind,"protocol"));
}
export function contextualizeFailure(resp:Response,error:unknown):ProviderError{
 const state=responseStates.get(resp);
 if(state?.joined.aborted)return cancelled(state,"body");
 if(error instanceof ProviderError){
  if(error.failure.attempts>0)return error;
  return protocolFailure(resp,error.message,error.failure.kind);
 }
 return protocolFailure(resp,"Invalid provider response structure");
}
function cancelled(state:RequestState,phase:ProviderPhase):ProviderError{
 const kind=state.external?.aborted?"cancelled":"deadline";
 // Retain legacy human-text substring for existing clients, append useful
 // distinction without exposing abort.reason (caller may supply secrets).
 const detail=kind==="cancelled"?" · cancelled by caller":" · deadline reached";
 return new ProviderError("Provider request cancelled or timed out"+detail,undefined,stateFailure(state,kind,phase));
}
function check(state:RequestState,phase:ProviderPhase){
 if(state.joined.aborted)throw cancelled(state,phase);
}
export function assertResponseActive(response:Response):void{
 const state=responseStates.get(response);if(state)check(state,"body");
}
/** API adapter ownership: clone mutable URL and policy objects as well as
 * primitive config values. Route/ordinary session identity cannot drift if
 * the caller later mutates the Config passed into the constructor. */
export function snapshotConfig(c:Config,allowCatalogAlternative=false):Config{
 let destination:URL;
 try{destination=endpoint(c.endpoint.href);}
 catch{throw new ProviderError("Invalid provider endpoint",undefined,{...defaultFailure,kind:"invalid_request",phase:"before_request"});}
 if(!PROVIDER_NAMES.includes(c.name))throw invalidRequest("Unknown provider configuration");
 if(c.name!=="custom"&&c.name!=="anthropic-custom"){
  let preset:Config;
  try{preset=readConfig({provider:c.name,model:c.model},{[providerKeyName(c.name)]:c.key});}
  catch{throw invalidRequest("Invalid preset provider configuration");}
  const alternative=allowCatalogAlternative&&c.name==="fireworks"&&destination.href==="https://api.fireworks.ai/v1";
  if((destination.href!==preset.endpoint.href&&!alternative)||c.protocol!==preset.protocol)throw invalidRequest("Provider destination does not match its credential scope");
 }else if(c.protocol!==(c.name==="custom"?"openai":"anthropic"))throw invalidRequest("Provider protocol does not match its credential scope");
 return {...c,endpoint:destination,...(c.routePolicy?{routePolicy:{...c.routePolicy}}:{})};
}
/** RFC delay-seconds or IMF-fixdate. Do not silently compress a long server
 * delay into our retry budget; the caller decides when to try again. */
export function parseRetryAfter(raw:string|null,now=Date.now()):number|undefined{
 if(raw===null)return;
 const value=raw.trim();
 if(value.length>128)return /^\d+$/u.test(value)?Number.MAX_SAFE_INTEGER:undefined;
 if(/^\d+$/u.test(value)){
  const seconds=Number(value),ms=seconds*1000;
  return Number.isSafeInteger(ms)?ms:Number.MAX_SAFE_INTEGER;
 }
 if(!/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/u.test(value))return;
 const timestamp=Date.parse(value);
 if(!Number.isSafeInteger(timestamp))return;
 // Date.parse accepts some invalid calendar dates by normalization.
 if(new Date(timestamp).toUTCString()!==value)return;
 return Math.max(0,timestamp-now);
}
function catalogResource(path:string):boolean{
 return path==="/models"||path==="/models?sub_type=chat"||path==="/accounts/fireworks/models";
}
function classify(status:number):{kind:ProviderErrorKind;message:string}{
 if(status===401)return {kind:"authentication",message:"Authentication or model access denied"};
 if(status===403)return {kind:"access",message:"Authentication or model access denied"};
 if(status===402)return {kind:"billing",message:"Payment required"};
 if(status===429)return {kind:"rate_limit",message:"Rate limit or quota reached"};
 if(status>=500||status===408)return {kind:"unavailable",message:"Provider unavailable"};
 return {kind:"http_rejected",message:"Provider rejected request"};
}
function retryCandidate(status:number,retryAfter:number|undefined):boolean{
 // No automatic retry for auth, payment, permissions, arbitrary 4xx, or
 // 429 without a valid server delay. Gateway/server unavailability only.
 return status===408||status===502||status===503||status===504||status===429&&retryAfter!==undefined;
}
function invalidRequest(message:string):ProviderError{
 return new ProviderError(message,undefined,{...defaultFailure,kind:"invalid_request",phase:"before_request"});
}
function validateResource(path:string):void{
 if(path.length>1024||!path.startsWith("/")||path.startsWith("//")||path.includes("..")||
   /[\p{Cc}\p{Cf}\s\\#]/u.test(path)||/%(?:2f|5c|2e|00)/iu.test(path))
  throw invalidRequest("Invalid provider resource");
}
/** Header-only retry, scoped exclusively to a catalogue GET. Caller-supplied
 * request body or content is never replayed. One wall-clock deadline covers
 * both attempts, delay, headers and the entire successful response body. */
export async function response(config:Config,path:string,method:"GET"|"POST",body:unknown,signal?:AbortSignal,observer?:TransportObserver):Promise<Response>{
 validateResource(path);
 const c=snapshotConfig(config,method==="GET"&&path==="/accounts/fireworks/models");
 if(!Number.isSafeInteger(c.timeout)||c.timeout<1||c.timeout>3600000)throw invalidRequest("Invalid provider timeout");
 if(method!=="GET"&&method!=="POST")throw invalidRequest("Invalid provider method");
 if(method==="GET"&&body!==undefined)throw invalidRequest("GET provider requests cannot have a body");
 if(c.key.length>8192||/[\u0000-\u001f\u007f]/u.test(c.key)||c.key.trim()!==c.key)throw invalidRequest("Invalid provider credential format");
 const headers:Record<string,string>={Accept:"application/json, text/event-stream"};
 if(c.protocol==="anthropic"){
  headers["anthropic-version"]="2023-06-01";if(c.key)headers["x-api-key"]=c.key;
 }else if(c.key)headers.Authorization="Bearer "+c.key;
 let serialized:string|undefined;
 if(body!==undefined){
  headers["Content-Type"]="application/json";
  try{serialized=JSON.stringify(body);}catch{throw invalidRequest("Invalid provider request body");}
  if(serialized===undefined)throw invalidRequest("Invalid provider request body");
 }
 const started=performance.now(),deadline=AbortSignal.timeout(c.timeout),joined=signal?AbortSignal.any([signal,deadline]):deadline;
 const state:RequestState={
  started,deadline,joined,...(signal?{external:signal}:{}),...(observer?{observer}:{}),
  report:{method,status:0,attempts:0,headerElapsedMs:0,retryWaitMs:0,bodyBytes:0,completion:"headers"}
 };
 const request:RequestInit={method,headers,signal:joined,redirect:"error",...(serialized===undefined?{}:{body:serialized})};
 const eligible=method==="GET"&&catalogResource(path)&&serialized===undefined;
 const destination=c.endpoint.href.replace(/\/$/,"")+path;
 const maybeRetry=async(waitMs:number):Promise<FailureDetails["automaticRetry"]|"retry">=>{
  if(!eligible)return "not_permitted";
  if(state.report.attempts>=HTTP_RETRY_POLICY.maxAttempts)return "exhausted";
  if(waitMs>HTTP_RETRY_POLICY.maxDelayMs||elapsed(started)+waitMs+HTTP_RETRY_POLICY.minRemainingMs>=c.timeout)return "delay_exceeds_limit";
  const waiting=performance.now();
  notify(state,{phase:"retry_wait",method:"GET",attempt:state.report.attempts,elapsedMs:elapsed(started),delayMs:waitMs});
  try{check(state,"retry_wait");await delay(waitMs,undefined,{signal:joined});check(state,"retry_wait");}
  catch{throw cancelled(state,"retry_wait");}
  finally{state.report.retryWaitMs+=elapsed(waiting);}
  return "retry";
 };
 const postHint=method==="POST"?". Inference was not retried; the provider may have received the request.":"";
 const retryHint=(reason:FailureDetails["automaticRetry"])=>reason==="exhausted"?". Catalogue retry exhausted.":reason==="delay_exceeds_limit"?". Server delay exceeds the bounded catalogue retry budget; try again later.":"";
 for(;;){
  check(state,"before_request");
  state.report.attempts++;
  notify(state,{phase:"attempt",method,attempt:state.report.attempts,elapsedMs:elapsed(started)});
  // Observer-triggered abort before fetch means this attempt was not sent.
  if(joined.aborted){state.report.attempts--;throw cancelled(state,"before_request");}
  let resp:Response;
  try{resp=await fetch(destination,request);}
  catch{
   if(joined.aborted)throw cancelled(state,"headers");
   const decision=await maybeRetry(HTTP_RETRY_POLICY.defaultDelayMs);
   if(decision==="retry")continue;
   throw new ProviderError("Provider connection failed"+retryHint(decision)+postHint,undefined,stateFailure(state,"connection","headers",decision));
  }
  state.report.status=resp.status;
  state.report.headerElapsedMs=elapsed(started);
  notify(state,{phase:"headers",method,attempt:state.report.attempts,elapsedMs:state.report.headerElapsedMs,status:resp.status});
  if(joined.aborted){void resp.body?.cancel().catch(()=>{});throw cancelled(state,"headers");}
  if(!resp.ok){
   // Never inspect the response body for provider-supplied error text,
   // which can reflect keys or user prompts. Cancel, do not replay it.
   void resp.body?.cancel().catch(()=>{});
   const retryAfterMs=parseRetryAfter(resp.headers.get("retry-after"));
   const classification=classify(resp.status);
   const decision=retryCandidate(resp.status,retryAfterMs)?
    await maybeRetry(retryAfterMs??HTTP_RETRY_POLICY.defaultDelayMs):"not_applicable";
   if(decision==="retry")continue;
   const credential=providerKeyName(c.name)||"local server credential";
   const next=resp.status===401?". Credential rejected by "+c.name+"; replace "+credential+" with a valid provider API key, not an app subscription login, then run the connection test.":
    resp.status===403?". Check provider account permissions and model access; a valid key alone is not enough.":
    resp.status===402?". Review account billing and model availability; no retry was attempted.":"";
   const retry=method==="POST"?"not_permitted":decision;
   throw new ProviderError(classification.message+" (HTTP "+resp.status+")"+next+retryHint(retry)+postHint,resp.status,{
    ...stateFailure(state,classification.kind,"headers",retry),...(retryAfterMs===undefined?{}:{retryAfterMs,...(retryAfterMs===Number.MAX_SAFE_INTEGER?{retryAfterSaturated:true as const}:{})})
   });
  }
  const rawLength=resp.headers.get("content-length");
  if(rawLength!==null&&/^\d+$/u.test(rawLength)&&Number(rawLength)>LIMITS.responseBytes){
   void resp.body?.cancel().catch(()=>{});
   throw new ProviderError("Response exceeds byte limit"+postHint,undefined,stateFailure(state,"response_size","headers"));
  }
  responseStates.set(resp,state);
  return resp;
 }
}

/** Bounded streaming body, timeout applies to reads after headers too. Body
 * errors cannot initiate another HTTP request, even for a catalogue GET. */
export async function* decodeBody(resp:Response):AsyncGenerator<string>{
 const state=responseStates.get(resp),started=performance.now();
 const fail=(message:string,kind:ProviderErrorKind)=>new ProviderError(message,undefined,stateFailure(state,kind,"body"));
 if(!resp.body)throw fail("Empty provider response","body_interrupted");
 let reader:ReadableStreamDefaultReader<Uint8Array>;
 try{reader=resp.body.getReader();}catch{throw fail("Provider response body unavailable","body_interrupted");}
 const decoder=new TextDecoder("utf-8",{fatal:true});
 const signal=state?.joined;
 const active=()=>{if(state)check(state,"body");};
 const cancel=()=>{void reader.cancel().catch(()=>{});};
 signal?.addEventListener("abort",cancel,{once:true});
 let n=0,complete=false,failed=false;
 try{
  for(;;){
   active();
   let chunk:ReadableStreamReadResult<Uint8Array>;
   try{chunk=await reader.read();}catch{active();throw fail("Provider body interrupted","body_interrupted");}
   active();
   if(chunk.done)break;
   n+=chunk.value.byteLength;if(state)state.report.bodyBytes=n;
   if(n>LIMITS.responseBytes)throw fail("Response exceeds byte limit","response_size");
   let decoded:string;
   try{decoded=decoder.decode(chunk.value,{stream:true});}catch{throw fail("Invalid UTF-8 provider body","invalid_encoding");}
   if(decoded)yield decoded;
  }
  let tail:string;
  try{tail=decoder.decode();}catch{throw fail("Invalid UTF-8 provider body","invalid_encoding");}
  active();complete=true;if(tail)yield tail;
 }catch(error){failed=true;throw error;}finally{
   if(state){
    state.report.completion=complete?"body_complete":failed?"body_interrupted":"consumer_stopped";
    state.report.bodyElapsedMs=elapsed(started);
    notify(state,{phase:"body_end",method:state.report.method,attempt:state.report.attempts,elapsedMs:elapsed(state.started),completion:state.report.completion,bodyBytes:state.report.bodyBytes});
   }
   signal?.removeEventListener("abort",cancel);
   // Reader cancellation must not hold a completed/aborted operation hostage
   // if the underlying stream never resolves its asynchronous cancel promise.
   cancel();reader.releaseLock();
 }
}
export async function jsonBody(resp:Response):Promise<unknown>{
 const chunks:string[]=[],small:string[]=[];
 for await(const chunk of decodeBody(resp)){
  small.push(chunk);
  // Prevent millions of tiny transport chunks from creating millions of
  // retained array entries despite the body byte limit.
  if(small.length>=1024){chunks.push(small.join(""));small.length=0;}
 }
 if(small.length)chunks.push(small.join(""));
 assertResponseActive(resp);
 try{return JSON.parse(chunks.join(""));}catch{
  throw new ProviderError("Invalid provider JSON",undefined,stateFailure(responseStates.get(resp),"invalid_json","body"));
 }
}
export type SSEEvent={type:string;data:string};
export async function* sse(resp:Response):AsyncGenerator<SSEEvent>{
 let pending="",event="message",fields:string[]=[],skipLF=false,events=0,fieldBytes=0,pendingBytes=0;
 const oversized=()=>protocolFailure(resp,"Provider SSE event exceeds framing limit","response_size");
 // This parser deliberately does not reconnect, replay Last-Event-ID, or
 // interpret server-supplied retry instructions. EOF cannot finish an event.
 function push(line:string):SSEEvent|undefined{
  if(!line){
   const e=fields.length?{type:event,data:fields.join("\n")}:undefined;
   fields=[];event="message";fieldBytes=0;
   if(e&&++events>SSE_LIMITS.events)throw oversized();
   return e;
  }
  if(Buffer.byteLength(line)>SSE_LIMITS.eventBytes)throw oversized();
  if(line.startsWith(":"))return;
  const at=line.indexOf(":"),k=at<0?line:line.slice(0,at);
  let v=at<0?"":line.slice(at+1);if(v.startsWith(" "))v=v.slice(1);
  if(k==="data"){
   fieldBytes+=Buffer.byteLength(v)+1;if(fieldBytes>SSE_LIMITS.eventBytes||fields.length>=SSE_LIMITS.fields)throw oversized();
   fields.push(v);
  }else if(k==="event"){
   if(Buffer.byteLength(v)>SSE_LIMITS.eventTypeBytes||/[\p{Cc}\p{Cf}]/u.test(v))throw protocolFailure(resp,"Invalid provider SSE event type");
   event=v||"message";
  }
  return;
 }
 for await(const chunk of decodeBody(resp)){
  let start=0;
  for(let i=0;i<chunk.length;i++){
   const char=chunk.charCodeAt(i);
   if(skipLF){skipLF=false;if(char===10){start=i+1;continue;}}
   if(char!==10&&char!==13)continue;
   const result=push(pending+chunk.slice(start,i));pending="";pendingBytes=0;start=i+1;
   skipLF=char===13;if(result){assertResponseActive(resp);yield result;}
  }
  const trailing=chunk.slice(start);pending+=trailing;pendingBytes+=Buffer.byteLength(trailing);
  // Bound the unprocessed line even when a server never sends a newline.
  if(pendingBytes>SSE_LIMITS.eventBytes)throw oversized();
 }
}
