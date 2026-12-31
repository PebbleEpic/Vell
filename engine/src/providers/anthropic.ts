import type { Config } from "../core/config.js";
import {requestEffortParameters} from "../core/reasoning.js";
import { asObject, LIMITS } from "../core/limits.js";
import type { Emit, Message, ModelInfo, Provider, Reply, ToolCall, ToolSchema, Usage } from "../core/types.js";
import { jsonBody, response, sse, ProviderError, isEventStream } from "./http.js";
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
  for(const key of usageFields)if(Object.hasOwn(v,key))target[key]=v[key];
}
const finish=(s:unknown):Reply["finish"]=>s==="tool_use"?"tools":s==="end_turn"||s==="stop_sequence"?"stop":"incomplete";
export class AnthropicProvider implements Provider {
  constructor(private readonly c:Config) {}
  get name(){return this.c.name;}get model(){return this.c.model;}
  get endpoint(){return this.c.endpoint.href;}
  async listModels(signal?:AbortSignal):Promise<ModelInfo[]>{
    const d=asObject(await jsonBody(await response(this.c,"/models","GET",undefined,signal))).data;
    if(!Array.isArray(d))throw new ProviderError("Unexpected model catalogue");
    const models=d.slice(0,1000).flatMap(v=>{const m=modelInfoFromCatalog(this.name,this.endpoint,v);return m?[m]:[];});
    registerModelCatalog(this.name,this.endpoint,models);
    return models;
  }
  async complete(messages:Message[],tools:ToolSchema[],emit:Emit,signal?:AbortSignal):Promise<Reply>{
    requestEffortParameters(this.c);
    const req:Record<string,unknown>={model:this.model,...anthropicWire(messages),max_tokens:this.c.routePolicy?.maxOutputTokens??outputTokenReserve(this.name,this.model,this.endpoint),stream:this.c.stream};
    if(tools.length)req.tools=tools.map(t=>({name:t.name,description:t.description,input_schema:t.parameters}));
    const verifyModel=(value:unknown)=>{
      if(this.c.routePolicy&&value!==this.model)throw new ProviderError("Route response did not identify the exact requested model");
    };
    const r=await response(this.c,"/messages","POST",req,signal);
    if(!this.c.stream||!isEventStream(r)){
      emit({type:"stream",phase:"buffered"});
      const d=asObject(await jsonBody(r));verifyModel(d.model);if(!Array.isArray(d.content))throw new ProviderError("Invalid message blocks");
      let text="",thinking=false;const calls:ToolCall[]=[];
      for(const x of d.content){const b=asObject(x);
        if(b.type==="text"&&typeof b.text==="string")text+=b.text;
        if(b.type==="thinking"||b.type==="redacted_thinking")thinking=true;
        if(b.type==="tool_use"){
          if(typeof b.id!=="string"||!b.id.trim()||typeof b.name!=="string"||!b.name.trim()||calls.some(c=>c.id===b.id)||calls.length>=LIMITS.maxToolCalls)throw new ProviderError("Invalid tool block");
          calls.push({id:b.id,name:b.name,arguments:JSON.stringify(asObject(b.input))});
        }
      }
      if(thinking&&calls.length)throw new ProviderError("Provider returned unsupported reasoning metadata for tool calls; use a standard tool-compatible model.");
      if(text)emit({type:"text",text});
      const u=anthropicUsage(d.usage);return {text,tools:calls,finish:finish(d.stop_reason),...(u?{usage:u}:{})};
    }
    emit({type:"stream",phase:"connected"});
    let text="",stop:Reply["finish"]="incomplete",done=false,started=false,finalized=false,thinking=false;const usage:Record<string,unknown>={};
    const calls=new Map<number,ToolCall>(),blocks=new Map<number,{type:unknown;closed:boolean;initial?:string;partial?:boolean}>();
    const indexFor=(x:unknown):number=>{
      if(typeof x!=="number"||!Number.isInteger(x)||x<0||x>=100)throw new ProviderError("Invalid content block index");
      return x;
    };
    for await(const event of sse(r)){
      if(signal?.aborted)throw new ProviderError("Provider request cancelled or timed out");
      let d:Record<string,unknown>;try{d=asObject(JSON.parse(event.data));}catch{throw new ProviderError("Invalid Messages streaming event");}
      if(event.type!=="message"&&event.type!==d.type)throw new ProviderError("Mismatched Messages streaming event");
      if(d.type==="error")throw new ProviderError("Provider stream error");
      if(d.type==="message_start"){if(started)throw new ProviderError("Duplicate message start");started=true;const initial=asObject(d.message);verifyModel(initial.model);updateUsage(usage,initial.usage);}
      if(d.type==="ping")continue;
      if(!started)throw new ProviderError("Missing message start");
      if(d.type==="content_block_start"){
        const b=asObject(d.content_block),i=indexFor(d.index);
        if(finalized||blocks.has(i))throw new ProviderError("Duplicate or late content block");
        const block:{type:unknown;closed:boolean;initial?:string;partial?:boolean}={type:b.type,closed:false};blocks.set(i,block);
        if(b.type==="text"&&typeof b.text==="string"&&b.text){text+=b.text;emit({type:"text",text:b.text});}
        if((b.type==="thinking"||b.type==="redacted_thinking")&&!thinking){thinking=true;emit({type:"stream",phase:"reasoning"});}
        if(b.type==="tool_use"){
          if(calls.size>=LIMITS.maxToolCalls||typeof b.id!=="string"||!b.id.trim()||typeof b.name!=="string"||!b.name.trim()||[...calls.values()].some(c=>c.id===b.id))throw new ProviderError("Invalid tool block");
          block.initial=JSON.stringify(asObject(b.input));
          calls.set(i,{id:b.id,name:b.name,arguments:""});
          emit({type:"stream",phase:"tool_arguments",toolCount:calls.size});
        }
      }
      if(d.type==="content_block_delta"){
        const delta=asObject(d.delta),i=indexFor(d.index),block=blocks.get(i),c=calls.get(i);
        if(finalized||!block||block.closed)throw new ProviderError("Unexpected content block delta");
        if(delta.type==="text_delta"){
          if(block.type!=="text"||typeof delta.text!=="string")throw new ProviderError("Invalid text delta");
          if(delta.text){text+=delta.text;emit({type:"text",text:delta.text});}
        }
        if(delta.type==="input_json_delta"){
          if(!c||typeof delta.partial_json!=="string"||block.initial!=="{}")throw new ProviderError("Invalid tool arguments delta");
          block.partial=true;c.arguments+=delta.partial_json;
        }
      }
      if(d.type==="content_block_stop"){
        const i=indexFor(d.index),block=blocks.get(i),call=calls.get(i);
        if(finalized||!block||block.closed)throw new ProviderError("Unexpected content block stop");
        block.closed=true;if(call){
          if(!block.partial)call.arguments=block.initial!;
          try{asObject(JSON.parse(call.arguments));}catch{throw new ProviderError("Invalid complete tool arguments");}
        }
      }
      if(d.type==="message_delta"){
        if([...blocks.values()].some(b=>!b.closed))throw new ProviderError("Message finalized before content block closed");
        const reason=asObject(d.delta).stop_reason;
        if(reason!=null){if(finalized)throw new ProviderError("Duplicate message finalization");stop=finish(reason);finalized=true;emit({type:"stream",phase:"awaiting_finish"});}
        updateUsage(usage,d.usage);
      }
      if(d.type==="message_stop"){done=finalized&&[...blocks.values()].every(b=>b.closed);break;}
    }
    if(signal?.aborted)throw new ProviderError("Provider request cancelled or timed out");
    if(thinking&&calls.size)throw new ProviderError("Provider returned unsupported reasoning metadata for tool calls; use a standard tool-compatible model.");
    const measured=done?anthropicUsage(usage):undefined;
    return {text,tools:[...calls.entries()].sort((a,b)=>a[0]-b[0]).map(([,c])=>c),finish:done?stop:"incomplete",...(measured?{usage:measured}:{})};
  }
}
