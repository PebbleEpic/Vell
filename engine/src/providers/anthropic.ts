import type { Config } from "../core/config.js";
import {requestEffortParameters} from "../core/reasoning.js";
import { asObject, LIMITS } from "../core/limits.js";
import type { Emit, Message, ModelInfo, Provider, Reply, ToolCall, ToolSchema, Usage } from "../core/types.js";
import { jsonBody, response, sse, ProviderError, isEventStream,snapshotConfig,contextualizeFailure,recordCompletedTransport,clearCompletedTransport,type TransportObserver,assertResponseActive } from "./http.js";
import {CompletionPrivacy} from "./completion-privacy.js";
import {ResponseIdentity,isToolId,isToolName,validToolArguments} from "./stream-integrity.js";
import {modelInfoFromCatalog,registerModelCatalog,outputTokenReserve} from "../core/token-context.js";
export function anthropicWire(messages: Message[]): { system: string; messages: unknown[] } {
  const system=messages.filter(x=>x.role==="system").map(x=>x.content).join("\n");
  const out:{role:"user"|"assistant";content:unknown[]}[]=[];
  for(const m of messages){
    if(m.role==="system")continue;
    const role=m.role==="assistant"?"assistant":"user";
    const blocks:unknown[]=m.role==="tool"?[{type:"tool_result",tool_use_id:m.id,content:m.content}]:
      m.role==="assistant"?[...(m.content?[{type:"text",text:m.content}]:[]),...(m.tools??[]).map(t=>({type:"tool_use",id:t.id,name:t.name,input:JSON.parse(t.arguments)}))]:
      [{type:"text",text:m.content}];
    const last=out.at(-1);
    if(last?.role===role)last.content.push(...blocks);else out.push({role,content:blocks});
  }
  return {system,messages:out};
}
function tokenCount(value:unknown):number|undefined{
  return typeof value==="number"&&Number.isSafeInteger(value)&&value>=0?value:undefined;
}
// Anthropic reports uncached input, cache creation, and cache reads separately.
// Their sum is total context input, not merely newly processed input.
export function anthropicUsage(value:unknown):Usage|undefined{
  if(!value||typeof value!=="object"||Array.isArray(value))return;
  const v=asObject(value),uncached=tokenCount(v.input_tokens),output=tokenCount(v.output_tokens);
  if(uncached===undefined||output===undefined)return;
  const read=tokenCount(v.cache_read_input_tokens),written=tokenCount(v.cache_creation_input_tokens);
  // If optional fields were provided but malformed, do not under-report totals.
  if((v.cache_read_input_tokens!=null&&read===undefined)||(v.cache_creation_input_tokens!=null&&written===undefined))return;
  const input=uncached+(read??0)+(written??0);
  if(!Number.isSafeInteger(input))return;
  return {input,output,...(read===undefined?{}:{cachedInput:read}),...(written===undefined?{}:{cacheWriteInput:written})};
}
const usageFields=["input_tokens","output_tokens","cache_read_input_tokens","cache_creation_input_tokens"] as const;
function updateUsage(target:Record<string,unknown>,partial:unknown):void{
  if(!partial||typeof partial!=="object"||Array.isArray(partial))return;
  const v=asObject(partial);
  for(const key of usageFields)if(Object.hasOwn(v,key)){
    const value=tokenCount(v[key]),before=tokenCount(target[key]);
    if(value===undefined||before!==undefined&&value<before)throw new ProviderError("Invalid or decreasing Messages cumulative usage");
    target[key]=value;
  }
}
const finish=(s:unknown):Reply["finish"]=>s==="tool_use"?"tools":s==="end_turn"||s==="stop_sequence"?"stop":"incomplete";
export class AnthropicProvider implements Provider {
  private readonly c:Config;
  constructor(c:Config,private readonly observer?:TransportObserver){this.c=snapshotConfig(c);}
  get name(){return this.c.name;}get model(){return this.c.model;}
  get endpoint(){return this.c.endpoint.href;}
  async listModels(signal?:AbortSignal):Promise<ModelInfo[]>{
    clearCompletedTransport(this);
    const resp=await response(this.c,"/models","GET",undefined,signal,this.observer);
    try{const d=asObject(await jsonBody(resp)).data;
    if(!Array.isArray(d))throw new ProviderError("Unexpected model catalogue");
    const models=d.slice(0,1000).flatMap(v=>{const m=modelInfoFromCatalog(this.name,this.endpoint,v);return m?[m]:[];});
    registerModelCatalog(this.name,this.endpoint,models);
    return models;}catch(error){throw contextualizeFailure(resp,error);}finally{recordCompletedTransport(this,resp);}
  }
  async complete(messages:Message[],tools:ToolSchema[],emit:Emit,signal?:AbortSignal):Promise<Reply>{
    requestEffortParameters(this.c);
    const req:Record<string,unknown>={model:this.model,...anthropicWire(messages),max_tokens:this.c.routePolicy?.maxOutputTokens??outputTokenReserve(this.name,this.model,this.endpoint),stream:this.c.stream};
    if(tools.length)req.tools=tools.map(t=>({name:t.name,description:t.description,input_schema:t.parameters}));
    clearCompletedTransport(this);
    const r=await response(this.c,"/messages","POST",req,signal,this.observer);
    const identity=new ResponseIdentity(r,this.model,!!this.c.routePolicy),privacy=new CompletionPrivacy(this.c.key,emit);
    try{
    if(!this.c.stream||!isEventStream(r)){
      emit({type:"stream",phase:"buffered"});
      const d=asObject(await jsonBody(r));identity.observe(d);if(d.error||d.type==="error")throw new ProviderError("Provider returned an error response");if(!Array.isArray(d.content))throw new ProviderError("Invalid message blocks");
      let text="",thinking=false;const calls:ToolCall[]=[];
      for(const x of d.content){const b=asObject(x);
        if(!["text","thinking","redacted_thinking","tool_use"].includes(String(b.type)))throw new ProviderError("Unsupported Messages content block");
        if(b.type==="text"){if(typeof b.text!=="string")throw new ProviderError("Invalid text block");text+=b.text;}
        if(b.type==="thinking"||b.type==="redacted_thinking")thinking=true;
        if(b.type==="tool_use"){
          if(!isToolId(b.id)||!isToolName(b.name)||calls.some(c=>c.id===b.id)||calls.length>=LIMITS.maxToolCalls)throw new ProviderError("Invalid tool block");
          const argumentsText=JSON.stringify(asObject(b.input));
          if(!validToolArguments(argumentsText,LIMITS.promptBytes))throw new ProviderError("Invalid complete tool arguments");
          calls.push({id:b.id,name:b.name,arguments:argumentsText});
        }
      }
      if(thinking&&calls.length)throw new ProviderError("Provider returned unsupported reasoning metadata for tool calls; use a standard tool-compatible model.");
      const finished=finish(d.stop_reason);
      if(finished==="stop"&&calls.length||finished==="tools"&&!calls.length)throw new ProviderError("Inconsistent Messages tool completion");
      assertResponseActive(r);if(finished==="tools")privacy.validateTools(calls);
      privacy.push(text);const visible=privacy.finish(finished!=="incomplete");assertResponseActive(r);
      const u=anthropicUsage(d.usage);return {text:visible,tools:finished==="tools"?calls:[],finish:finished,...(u?{usage:u}:{})};
    }
    emit({type:"stream",phase:"connected"});
    let stop:Reply["finish"]="incomplete",done=false,started=false,finalized=false,thinking=false,messageDeltaSeen=false;const usage:Record<string,unknown>={};
    const calls=new Map<number,ToolCall>(),blocks=new Map<number,{type:unknown;closed:boolean;initial?:string;partial?:boolean;argumentBytes:number}>();
    const indexFor=(x:unknown):number=>{
      if(typeof x!=="number"||!Number.isInteger(x)||x<0||x>=100)throw new ProviderError("Invalid content block index");
      return x;
    };
    for await(const event of sse(r)){
      if(signal?.aborted)throw new ProviderError("Provider request cancelled or timed out");
      let d:Record<string,unknown>;try{d=asObject(JSON.parse(event.data));}catch{throw new ProviderError("Invalid Messages streaming event");}
      if(typeof d.type!=="string"||!d.type)throw new ProviderError("Invalid Messages event type");
      if(event.type!=="message"&&event.type!==d.type)throw new ProviderError("Mismatched Messages streaming event");
      if(d.type==="error")throw new ProviderError("Provider stream error");
      if(d.type==="message_start"){
        if(started)throw new ProviderError("Duplicate message start");
        started=true;const initial=asObject(d.message);identity.observe(initial);
        if(initial.content!==undefined&&(!Array.isArray(initial.content)||initial.content.length!==0))throw new ProviderError("Unexpected initial Messages content");
        updateUsage(usage,initial.usage);
      }
      if(d.type==="ping")continue;
      if(!started)throw new ProviderError("Missing message start");
      if(d.type==="content_block_start"){
        const b=asObject(d.content_block),i=indexFor(d.index);
        if(finalized||messageDeltaSeen||blocks.has(i)||[...blocks.values()].some(b=>!b.closed))throw new ProviderError("Duplicate or late content block");
        if(!["text","thinking","redacted_thinking","tool_use"].includes(String(b.type)))throw new ProviderError("Unsupported Messages content block");
        const block:{type:unknown;closed:boolean;initial?:string;partial?:boolean;argumentBytes:number}={type:b.type,closed:false,argumentBytes:0};blocks.set(i,block);
        if(b.type==="text"){
          if(typeof b.text!=="string")throw new ProviderError("Invalid text block");
          if(b.text)privacy.push(b.text);
        }
        if((b.type==="thinking"||b.type==="redacted_thinking")&&!thinking){thinking=true;emit({type:"stream",phase:"reasoning"});}
        if(b.type==="tool_use"){
          if(calls.size>=LIMITS.maxToolCalls||!isToolId(b.id)||!isToolName(b.name)||[...calls.values()].some(c=>c.id===b.id))throw new ProviderError("Invalid tool block");
          block.initial=JSON.stringify(asObject(b.input));
          if(!validToolArguments(block.initial,LIMITS.promptBytes))throw new ProviderError("Invalid initial tool arguments");
          calls.set(i,{id:b.id,name:b.name,arguments:""});
          emit({type:"stream",phase:"tool_arguments",toolCount:calls.size});
        }
      }
      if(d.type==="content_block_delta"){
        const delta=asObject(d.delta),i=indexFor(d.index),block=blocks.get(i),c=calls.get(i);
        if(finalized||!block||block.closed)throw new ProviderError("Unexpected content block delta");
        if(delta.type==="text_delta"){
          if(block.type!=="text"||typeof delta.text!=="string")throw new ProviderError("Invalid text delta");
          if(delta.text)privacy.push(delta.text);
        }
        if(delta.type==="input_json_delta"){
          if(!c||typeof delta.partial_json!=="string"||block.initial!=="{}")throw new ProviderError("Invalid tool arguments delta");
          block.partial=true;c.arguments+=delta.partial_json;block.argumentBytes+=Buffer.byteLength(delta.partial_json);
          if(block.argumentBytes>LIMITS.promptBytes)throw new ProviderError("Messages tool arguments exceed limit");
        }else if(delta.type==="thinking_delta"||delta.type==="signature_delta"){
          if(block.type!=="thinking")throw new ProviderError("Invalid reasoning delta");
          // Never render or persist thinking/signature content.
        }else if(delta.type==="citations_delta"){
          if(block.type!=="text")throw new ProviderError("Invalid citation delta");
        }else if(delta.type!=="text_delta")throw new ProviderError("Unsupported Messages block delta");
      }
      if(d.type==="content_block_stop"){
        const i=indexFor(d.index),block=blocks.get(i),call=calls.get(i);
        if(finalized||!block||block.closed)throw new ProviderError("Unexpected content block stop");
        block.closed=true;if(call){
          if(!block.partial)call.arguments=block.initial!;
          if(!validToolArguments(call.arguments,LIMITS.promptBytes))throw new ProviderError("Invalid complete tool arguments");
        }
      }
      if(d.type==="message_delta"){
        messageDeltaSeen=true;
        if([...blocks.values()].some(b=>!b.closed))throw new ProviderError("Message finalized before content block closed");
        const reason=asObject(d.delta).stop_reason;
        if(reason!=null){if(finalized)throw new ProviderError("Duplicate message finalization");stop=finish(reason);finalized=true;emit({type:"stream",phase:"awaiting_finish"});}
        updateUsage(usage,d.usage);
      }
      if(d.type==="message_stop"){done=finalized&&[...blocks.values()].every(b=>b.closed);break;}
    }
    assertResponseActive(r);
    if(thinking&&calls.size)throw new ProviderError("Provider returned unsupported reasoning metadata for tool calls; use a standard tool-compatible model.");
    const finished=done?stop:"incomplete";
    if(finished==="tools"&&!calls.size||finished==="stop"&&calls.size)throw new ProviderError("Inconsistent Messages tool completion");
    const measured=done?anthropicUsage(usage):undefined;
    const finalCalls=finished==="tools"?[...calls.entries()].sort((a,b)=>a[0]-b[0]).map(([,c])=>c):[];
    privacy.validateTools(finalCalls);
    const text=privacy.finish(finished!=="incomplete");assertResponseActive(r);
    return {text,tools:finalCalls,finish:finished,...(measured?{usage:measured}:{})};
    }catch(error){throw contextualizeFailure(r,error);}finally{recordCompletedTransport(this,r);}
  }
}
