import os from "node:os";
import {sanitizeT3Diagnostic} from "./t3-interop.js";
import {safeTerminal,byteLength,boundedText} from "../core/limits.js";
import {ExternalStore,matchesLaunchBinding,type LaunchBinding} from "./store.js";
import {runCodex,codexStatus} from "./codex.js";
import {runClaude,claudeStatus} from "./claude.js";
import {runOpenCode,opencodeStatus} from "./opencode.js";
import type {Approve} from "../core/types.js";
import type {ExternalEvent,ExternalProvider,ExternalResult,ExternalStatus} from "./types.js";

export const EXTERNAL_PROVIDERS=["codex","claude","opencode"] as const;
export function externalProvider(value:unknown):ExternalProvider{
 if(value!=="codex"&&value!=="claude"&&value!=="opencode")throw Error("Supported managed adapters: codex, claude, opencode");return value;
}
/** Suppress already-known Vell/API environment credentials from child output.
 * No auth caches or token files are read. Arbitrary sensitive repo text is not
 * guaranteed to be recognizable and is still private transcript data. */
export function redactExternal(text:string):string{
 let result=safeTerminal(text);
 for(const [name,value] of Object.entries(process.env)){
  if(value&&value.length>=8&&value.length<=8192&&/^(VELL_API_KEY|HF_TOKEN|LM_API_TOKEN|[A-Z0-9_]+_API_KEY|[A-Z0-9_]+_ACCESS_TOKEN)$/u.test(name))result=result.split(value).join("[REDACTED]");
 }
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
export type ManagedOptions={store:ExternalStore;cwd:string;provider:ExternalProvider;prompt:string;model?:string;effort?:string;sessionId?:string;approve?:Approve;signal?:AbortSignal;timeoutMs?:number;save?:boolean;expectedExecutable?:string;expectedBinding?:LaunchBinding;onEvent?:(event:ExternalEvent)=>void};
export async function runManaged(options:ManagedOptions):Promise<ExternalResult&{runId?:string}>{
 const {store,cwd,provider,signal}=options,prompt=options.prompt;
 if(!prompt.trim()||byteLength(prompt)>16*1024)throw Error("Managed prompt is empty or exceeds 16 KiB");
 if(options.model!==undefined&&(!options.model.trim()||byteLength(options.model)>512||/[\u0000-\u001f\u007f-\u009f]/u.test(options.model)))throw Error("Invalid model identifier");
 if(signal?.aborted)return {ok:false,summary:"",exitCode:null,cancelled:true,reason:"Cancelled before launch"};
 if(provider==="opencode"&&!options.approve)throw Error("OpenCode requires an interactive permission callback");
 if(provider!=="opencode"&&(options.sessionId||options.effort))throw Error("External continuation/effort unavailable for this adapter");
 const config=await store.getExecutable(provider);if(!config)throw Error("Configure an explicit trusted executable before running "+provider);
 if(options.expectedExecutable!==undefined&&config.executable!==options.expectedExecutable)throw Error("Configured executable changed after approval; review it again");
 const record=options.save===false?undefined:await store.startRun(provider);
 let result:ExternalResult;
 try{
  if(record)await store.appendRun(record.id,{kind:"user",text:redactExternal(prompt)});
  if(options.expectedBinding&&!matchesLaunchBinding(options.expectedBinding,await store.managedBinding(provider,config.executable)))throw Error("Executable or workspace changed after launch review; reconnect");
  const request={executable:config.executable,cwd,prompt,...(options.model?{model:options.model}:{}),...(options.effort?{effort:options.effort}:{}),...(options.sessionId?{sessionId:options.sessionId}:{}),...(options.approve?{approve:options.approve}:{}),...(signal?{signal}:{}),...(options.timeoutMs?{timeoutMs:options.timeoutMs}:{}),onEvent:(event:ExternalEvent)=>{
    if(event.type==="text"||event.type==="status")options.onEvent?.({...event,text:redactExternal(event.text)});
    else if(event.type==="tool")options.onEvent?.({...event,name:redactExternal(event.name),...(event.target?{target:redactExternal(event.target)}:{}),...(event.detail?{detail:redactExternal(event.detail)}:{})});
    else if(event.type==="session")options.onEvent?.({...event,id:redactExternal(event.id)});
    else if(event.type==="models"){const clean=(rows:{id:string;label?:string}[])=>rows.filter(m=>redactExternal(m.id)===m.id).map(m=>({...m,...(m.label?{label:redactExternal(m.label)}:{})}));options.onEvent?.({type:"models",models:clean(event.models),...(event.currentModel&&redactExternal(event.currentModel)===event.currentModel?{currentModel:event.currentModel}:{}),...(event.efforts?{efforts:clean(event.efforts)}:{}),...(event.currentEffort&&redactExternal(event.currentEffort)===event.currentEffort?{currentEffort:event.currentEffort}:{})});}
    else options.onEvent?.(event);
  }};
  result=provider==="codex"?await runCodex(request):provider==="claude"?await runClaude(request):await runOpenCode(request);
 }catch(e){result={ok:false,summary:"",exitCode:null,reason:redactExternal(e instanceof Error?e.message:"External execution failed"),...(signal?.aborted?{cancelled:true}:{})};}
 if(result.ok&&result.exitCode!==0)result={...result,ok:false,reason:"External adapter returned inconsistent completion status"};
 result={...result,summary:boundedText(redactExternal(result.summary),32*1024),...(result.reason?{reason:boundedText(redactExternal(sanitizeT3Diagnostic(result.reason,os.homedir(),process.env)),1024)}:{})};
 if(record){
   try{if(result.summary)await store.appendRun(record.id,{kind:"assistant",text:result.summary});
       await store.finishRun(record.id,result.cancelled?"cancelled":result.ok?"completed":"failed",result.exitCode);}
   catch{options.onEvent?.({type:"status",text:"Result returned; local run journal could not be finalized. Do not replay automatically."});}
 }
 return {...result,...(record?{runId:record.id}:{})};
}
