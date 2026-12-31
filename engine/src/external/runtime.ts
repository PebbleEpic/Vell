import os from "node:os";
import {externalCredentials,ExternalPublicText} from "./public-text.js";
import {sanitizeT3Diagnostic} from "./t3-interop.js";
import {safeTerminal,byteLength,boundedText} from "../core/limits.js";
import {ExternalStore,matchesLaunchBinding,type LaunchBinding} from "./store.js";
import {runCodex,codexStatus,CodexConversation} from "./codex.js";
import {runClaude,claudeStatus} from "./claude.js";
import {runOpenCode,opencodeStatus,OpenCodeSession} from "./opencode.js";
import type {Approve} from "../core/types.js";
import type {ExternalEvent,ExternalProvider,ExternalResult,ExternalStatus} from "./types.js";

export {CodexConversation};
export const EXTERNAL_PROVIDERS=["codex","claude","opencode"] as const;
export function externalProvider(value:unknown):ExternalProvider{
 if(value!=="codex"&&value!=="claude"&&value!=="opencode")throw Error("Supported managed adapters: codex, claude, opencode");return value;
}
/** Suppress already-known Vell/API environment credentials from child output.
 * No auth caches or token files are read. Arbitrary sensitive repo text is not
 * guaranteed to be recognizable and is still private transcript data. */
export function redactExternal(text:string,credentials:readonly string[]=externalCredentials(process.env)):string{
 let result=safeTerminal(text);
 for(const value of credentials)result=result.split(value).join("[REDACTED]");
 return result;
}
export function externalDisclosure(provider:ExternalProvider):string{
 if(provider==="opencode")return "Runs your trusted OpenCode ACP executable with its own official authentication, saved sessions, project/global plugins and configured tools. It has your OS authority, not a Vell sandbox. Vell reviews permission requests it receives; pre-authorized tools may run independently. Provider usage may incur charges.";
 return provider==="codex"?"Runs the official, configured Codex executable with its own authentication and a requested read-only sandbox. Plan limits and account eligibility apply.":"Runs the official Claude Code executable using a supported API-key account only. Consumer subscriptions, cloud and key-helper auth are not implemented by this bridge. Tools are restricted; this is not an OS sandbox.";
}
export async function managedStatus(store:ExternalStore,provider:ExternalProvider,cwd:string,signal?:AbortSignal):Promise<ExternalStatus>{
 const config=await store.getExecutable(provider);if(!config)return {available:false,detail:"Not configured"};
 const result=provider==="codex"?await codexStatus(config.executable,cwd,signal):provider==="claude"?await claudeStatus(config.executable,cwd,signal):await opencodeStatus(config.executable,cwd,signal);
 return {...result,detail:boundedText(redactExternal(sanitizeT3Diagnostic(result.detail,os.homedir(),process.env)),1024)};
}
/** The TUI owns this connection; only an explicitly reviewed matching
 * binding may keep an ACP subprocess alive between user-submitted prompts. */
export class OpenCodeConnection {
 private readonly session:OpenCodeSession;private binding:LaunchBinding|undefined;private running=false;
 constructor(idleMs?:number){this.session=new OpenCodeSession(idleMs);}
 async run(request:import("./types.js").ExternalRequest,binding:LaunchBinding):Promise<ExternalResult>{
  if(this.running)return {ok:false,summary:"",exitCode:null,reason:"OpenCode connection is busy"};
  if(this.binding&&!matchesLaunchBinding(this.binding,binding)){await this.close();return {ok:false,summary:"",exitCode:null,reason:"OpenCode connection binding changed; reconnect explicitly"};}
  if(binding.app!=="opencode"||binding.kind!=="managed"||binding.executable!==request.executable)return {ok:false,summary:"",exitCode:null,reason:"Invalid OpenCode launch binding"};
  this.binding={...binding};this.running=true;
  try{return await this.session.run(request);}finally{this.running=false;}
 }
 async close():Promise<void>{this.binding=undefined;await this.session.close();}
}
export type ManagedOptions={store:ExternalStore;cwd:string;provider:ExternalProvider;prompt:string;model?:string;effort?:string;sessionId?:string;approve?:Approve;signal?:AbortSignal;timeoutMs?:number;save?:boolean;expectedExecutable?:string;expectedBinding?:LaunchBinding;oneTimeDetected?:boolean;connection?:OpenCodeConnection;codexConversation?:CodexConversation;onEvent?:(event:ExternalEvent)=>void};
export async function runManaged(options:ManagedOptions):Promise<ExternalResult&{runId?:string}>{
 const {store,cwd,provider,signal}=options,prompt=options.prompt;
 if(!prompt.trim()||byteLength(prompt)>16*1024)throw Error("Managed prompt is empty or exceeds 16 KiB");
 if(options.model!==undefined&&(!options.model.trim()||byteLength(options.model)>512||/[\u0000-\u001f\u007f-\u009f]/u.test(options.model)))throw Error("Invalid model identifier");
 if(signal?.aborted)return {ok:false,summary:"",exitCode:null,cancelled:true,reason:"Cancelled before launch"};
 if(options.codexConversation&&options.save===false)throw Error("Native Codex conversation requires saving; use an ephemeral turn with no-save");
 if(options.codexConversation&&(provider!=="codex"||options.connection||!options.expectedBinding||store.workspace!==cwd||options.sessionId!==undefined||options.effort!==undefined))
   throw Error("Native Codex conversation requires an exact reviewed workspace binding and no caller-supplied thread");
 if(options.connection&&(provider!=="opencode"||!options.expectedBinding||store.workspace!==cwd))throw Error("Persistent OpenCode connection requires reviewed workspace binding");
 if(provider==="opencode"&&!options.approve)throw Error("OpenCode requires an interactive permission callback");
 if(provider!=="opencode"&&(options.sessionId||options.effort))throw Error("External continuation/effort unavailable for this adapter");
 if(options.oneTimeDetected&&(!options.expectedBinding||!options.expectedExecutable||store.workspace!==cwd||options.connection||options.codexConversation||options.sessionId!==undefined||options.effort!==undefined))throw Error("One-time detected execution requires exact reviewed binding and a fresh independent turn");
 const config=options.oneTimeDetected?{executable:options.expectedExecutable!}:await store.getExecutable(provider).catch(async e=>{await options.connection?.close();options.codexConversation?.invalidate();throw e;});if(!config){await options.connection?.close();options.codexConversation?.invalidate();throw Error("Configure an explicit trusted executable before running "+provider);}
 if(options.expectedExecutable!==undefined&&config.executable!==options.expectedExecutable){await options.connection?.close();options.codexConversation?.invalidate();throw Error("Configured executable changed after approval; review it again");}
 const record=options.save===false?undefined:await store.startRun(provider);
 let result:ExternalResult;
 const credentials=externalCredentials(process.env);
 const cleanField=(text:string)=>redactExternal(text,credentials);
 const guard=new ExternalPublicText(credentials);
 let partialText="",partialId:string|undefined,lastId:string|undefined;
 const emitText=(text:string,id?:string)=>{
   if(!text)return;
   if(record&&byteLength(partialText)<32*1024){
     partialText=boundedText(partialText+(partialId!==undefined&&id!==undefined&&partialId!==id?"\n\n":"")+text,32*1024);
     partialId=id;
   }
   options.onEvent?.({type:"text",text,...(id===undefined?{}:{id})});
 };
 try{
  if(record)await store.appendRun(record.id,{kind:"user",text:cleanField(prompt)});
  if(options.expectedBinding&&!matchesLaunchBinding(options.expectedBinding,await (options.oneTimeDetected?store.unregisteredBinding(provider,config.executable):store.managedBinding(provider,config.executable))))throw Error("Executable or workspace changed after launch review; reconnect");
  const request={executable:config.executable,cwd,prompt,...(options.model?{model:options.model}:{}),...(options.effort?{effort:options.effort}:{}),...(options.sessionId?{sessionId:options.sessionId}:{}),...(options.approve?{approve:options.approve}:{}),...(signal?{signal}:{}),...(options.timeoutMs?{timeoutMs:options.timeoutMs}:{}),onEvent:(event:ExternalEvent)=>{
    if(event.type==="text"){
      lastId=event.id!==undefined&&cleanField(event.id)===event.id?event.id:undefined;
      emitText(guard.push(event.text),lastId);
    }else if(event.type==="status")options.onEvent?.({...event,text:cleanField(event.text)});
    else if(event.type==="tool"){const {id,...rest}=event;options.onEvent?.({...rest,...(id!==undefined&&cleanField(id)===id?{id}:{}),name:cleanField(event.name),...(event.target?{target:cleanField(event.target)}:{}),...(event.detail?{detail:cleanField(event.detail)}:{})});}
    else if(event.type==="session"){if(cleanField(event.id)===event.id)options.onEvent?.(event);}
    else if(event.type==="models"){const clean=(rows:{id:string;label?:string}[])=>rows.filter(m=>cleanField(m.id)===m.id).map(m=>({...m,...(m.label?{label:cleanField(m.label)}:{})}));options.onEvent?.({type:"models",models:clean(event.models),...(event.currentModel&&cleanField(event.currentModel)===event.currentModel?{currentModel:event.currentModel}:{}),...(event.efforts?{efforts:clean(event.efforts)}:{}),...(event.currentEffort&&cleanField(event.currentEffort)===event.currentEffort?{currentEffort:event.currentEffort}:{})});}
    else options.onEvent?.(event);
  }};
  result=provider==="codex"?(options.codexConversation?await options.codexConversation.run(request,options.expectedBinding!):await runCodex(request)):provider==="claude"?await runClaude(request):options.connection?await options.connection.run(request,options.expectedBinding!):await runOpenCode(request);
 }catch(e){if(options.connection)await options.connection.close();options.codexConversation?.invalidate();result={ok:false,summary:"",exitCode:null,reason:cleanField(e instanceof Error?e.message:"External execution failed"),...(signal?.aborted?{cancelled:true}:{})};}
 if(result.ok&&result.exitCode!==0&&!(provider==="opencode"&&options.connection&&result.completion==="protocol"&&result.exitCode===null))result={...result,ok:false,reason:"External adapter returned inconsistent completion status"};
 try{emitText(guard.finish(result.ok),lastId);}catch{options.codexConversation?.invalidate();result={...result,ok:false,reason:"External event consumer failed"};}
 const summaryGuard=new ExternalPublicText(credentials);
 const summary=summaryGuard.push(result.summary)+summaryGuard.finish(result.ok);
 if(result.sessionId!==undefined&&cleanField(result.sessionId)!==result.sessionId){delete result.sessionId;}
 result={...result,summary:boundedText(summary,32*1024),...(result.reason?{reason:boundedText(cleanField(sanitizeT3Diagnostic(result.reason,os.homedir(),process.env)),1024)}:{})};
 if(record){
   try{if(result.summary)await store.appendRun(record.id,{kind:"assistant",text:result.summary});
       else if(!result.ok&&partialText){await store.appendRun(record.id,{kind:"event",text:"Incomplete turn · public partial response retained for inspection; not a verified answer."});await store.appendRun(record.id,{kind:"assistant",text:cleanField(partialText)});}
       await store.finishRun(record.id,result.cancelled?"cancelled":result.ok?"completed":"failed",result.exitCode,result.completion);}
   catch{options.onEvent?.({type:"status",text:"Result returned; local run journal could not be finalized. Do not replay automatically."});}
 }
 return {...result,...(record?{runId:record.id}:{})};
}
