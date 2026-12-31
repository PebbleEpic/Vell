import type { Config } from "../core/config.js";
import {hasEffortCatalog,isEffortRouter,registerEffortCatalog,requestEffortParameters} from "../core/reasoning.js";
import { asObject, LIMITS } from "../core/limits.js";
import type { Emit, Message, ModelInfo, Provider, Reply, ToolCall, ToolSchema, Usage } from "../core/types.js";
import { jsonBody, response, sse, ProviderError, isEventStream, snapshotConfig,contextualizeFailure,recordCompletedTransport,clearCompletedTransport,type TransportObserver,assertResponseActive } from "./http.js";
import {CompletionPrivacy} from "./completion-privacy.js";
import {ResponseIdentity,UsageLedger,isToolId,isToolName,validToolArguments} from "./stream-integrity.js";
import {modelInfoFromCatalog,registerModelCatalog,modelContextLimit,outputTokenReserve} from "../core/token-context.js";
export function wireMessages(messages: Message[]): unknown[] {
  return messages.map(m => m.role === "tool" ? { role:"tool", tool_call_id:m.id, content:m.content } :
    m.role === "assistant" && m.tools?.length ? { role:"assistant", content:m.content || null, tool_calls:m.tools.map(t => ({ id:t.id,type:"function",function:{name:t.name,arguments:t.arguments} })) } :
    { role:m.role, content:m.content });
}
export function parseCalls(value: unknown): ToolCall[] {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > LIMITS.maxToolCalls) throw new ProviderError("Invalid tool calls");
  const ids=new Set<string>();
  return value.map(x => {
    const c = asObject(x), f = asObject(c.function);
    if (!isToolId(c.id)||ids.has(c.id)||(c.type!==undefined&&c.type!=="function")||!isToolName(f.name)||typeof f.arguments!=="string"||!validToolArguments(f.arguments,LIMITS.promptBytes)) throw new ProviderError("Malformed tool call");
    ids.add(c.id);
    return {id:c.id,name:f.name,arguments:f.arguments};
  });
}
function tokenCount(value:unknown):number|undefined{
  return typeof value==="number"&&Number.isSafeInteger(value)&&value>=0?value:undefined;
}
export function openAIUsage(v: unknown): Usage | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return;
  const u=asObject(v),input=tokenCount(u.prompt_tokens),output=tokenCount(u.completion_tokens);
  if(input===undefined||output===undefined)return;
  const details=u.prompt_tokens_details&&typeof u.prompt_tokens_details==="object"&&!Array.isArray(u.prompt_tokens_details)?asObject(u.prompt_tokens_details):{};
  const cached=tokenCount(details.cached_tokens),written=tokenCount(details.cache_write_tokens);
  return {input,output,...(cached===undefined||cached>input?{}:{cachedInput:cached}),
    ...(written===undefined||written>input||(cached!==undefined&&cached<=input&&cached+written>input)?{}:{cacheWriteInput:written})};
}
// Presence only: the adapter must never emit hidden reasoning or signatures.
function hasReasoning(delta:Record<string,unknown>):boolean{
  return ["reasoning_content","reasoning","reasoning_details"].some(k=>typeof delta[k]==="string"&&delta[k]!==""||Array.isArray(delta[k])&&(delta[k] as unknown[]).length>0);
}
function accountingDelta(delta:Record<string,unknown>):boolean{
  return Object.keys(delta).every(k=>k==="role"&&delta[k]==="assistant"||k==="content"&&(delta[k]===""||delta[k]===null));
}
function finish(v: unknown): Reply["finish"] { return v === "tool_calls" ? "tools" : v === "stop" ? "stop" : "incomplete"; }
export class OpenAIProvider implements Provider {
  private readonly c:Config;
  constructor(c:Config,private readonly observer?:TransportObserver){this.c=snapshotConfig(c);}
  get name() { return this.c.name; } get model() { return this.c.model; }
  get endpoint() { return this.c.endpoint.href; }
  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    clearCompletedTransport(this);
    const fireworks=this.name==="fireworks"&&this.endpoint==="https://api.fireworks.ai/inference/v1";
    const resp=await response(fireworks?{...this.c,endpoint:new URL("https://api.fireworks.ai/v1")}:this.c,fireworks?"/accounts/fireworks/models":this.name==="siliconflow"&&this.endpoint==="https://api.siliconflow.com/v1"?"/models?sub_type=chat":"/models","GET",undefined,signal,this.observer);
    try{const result=await jsonBody(resp);
    let data:unknown;
    if(this.name==="together"&&Array.isArray(result))data=result;
    else if(fireworks){
      const items=asObject(result).models;
      data=Array.isArray(items)?items.slice(0,1000).flatMap(raw=>{
        if(!raw||typeof raw!=="object"||Array.isArray(raw))return [];
        const m=asObject(raw);
        return typeof m.name==="string"&&/^accounts\/fireworks\/models\/[^/]+$/u.test(m.name)?[{id:m.name,name:m.displayName}]:[];
      }):undefined;
    }else data=asObject(result).data;
    if (!Array.isArray(data)) throw new ProviderError("Unexpected model catalogue");
    registerEffortCatalog(this.c,data);
    const models=data.slice(0,1000).flatMap(v=>{const m=modelInfoFromCatalog(this.name,this.endpoint,v);return m?[m]:[];});
    registerModelCatalog(this.name,this.endpoint,models);
    return models;}catch(error){throw contextualizeFailure(resp,error);}finally{recordCompletedTransport(this,resp);}
  }
  async complete(messages: Message[], tools: ToolSchema[], emit: Emit, signal?: AbortSignal): Promise<Reply> {
    if(this.c.effort!==undefined&&this.c.effort!=="auto"&&isEffortRouter(this.c)&&!hasEffortCatalog(this.c))await this.listModels(signal);
    const req: Record<string, unknown> = {model:this.model,messages:wireMessages(messages),stream:this.c.stream,...requestEffortParameters(this.c)};
    if (tools.length) { req.tools=tools.map(t=>({type:"function",function:t})); req.tool_choice="auto"; }
    // Request usage only on documented compatible endpoints. Other streams
    // may provide usage unsolicited; absence is not zero.
    const direct=this.name==="openai"&&this.endpoint==="https://api.openai.com/v1";
    const router=this.name==="openrouter"&&this.endpoint==="https://openrouter.ai/api/v1";
    const groq=this.name==="groq"&&this.endpoint==="https://api.groq.com/openai/v1";
    // Direct DeepSeek defaults to thinking; its multi-turn tool contract
    // requires replaying opaque reasoning metadata which Vell does not store.
    // Use the documented non-thinking mode instead for safe standard tools.
    const deepseek=this.name==="deepseek"&&this.endpoint==="https://api.deepseek.com/";
    if(deepseek)req.thinking={type:"disabled"};
    if(this.c.stream&&direct)req.stream_options={include_usage:true};
    if((direct||router||groq)&&modelContextLimit(this.name,this.model,this.endpoint)!==null){
      // OpenRouter's documented max_tokens is compatible, while reasoning
      // models on direct OpenAI require max_completion_tokens.
      req[router?"max_tokens":"max_completion_tokens"]=outputTokenReserve(this.name,this.model,this.endpoint);
    }
    // Explicit routes opt into a stricter wire contract. Ordinary adapter
    // behavior (including aliases and compatible endpoint parameters) is unchanged.
    if(this.c.routePolicy){
      delete req.max_tokens; delete req.max_completion_tokens;
      req[this.c.routePolicy.outputParameter]=this.c.routePolicy.maxOutputTokens;
      if(router)req.provider={allow_fallbacks:false,require_parameters:true};
    }
    clearCompletedTransport(this);
    const resp=await response(this.c,"/chat/completions","POST",req,signal,this.observer);
    const identity=new ResponseIdentity(resp,this.model,!!this.c.routePolicy),usageLedger=new UsageLedger(resp),privacy=new CompletionPrivacy(this.c.key,emit);
    try{
    if (!this.c.stream || !isEventStream(resp)) {
      emit({type:"stream",phase:"buffered"});
      const data=asObject(await jsonBody(resp));identity.observe(data);if(data.error)throw new ProviderError("Provider returned an error response");
      const choices=data.choices; if(!Array.isArray(choices)||choices.length!==1||!choices[0]) throw new ProviderError("Provider returned no choices");
      const choice=asObject(choices[0]), m=asObject(choice.message);
      if(choice.index!==undefined&&choice.index!==0)throw new ProviderError("Unexpected choice index");
      if(m.role!==undefined&&m.role!=="assistant"||m.content!=null&&typeof m.content!=="string")throw new ProviderError("Invalid provider assistant message");
      const text=typeof m.content==="string"?m.content:"", calls=parseCalls(m.tool_calls);
      const finished=finish(choice.finish_reason);
      if(finished==="tools"&&!calls.length||finished==="stop"&&calls.length)throw new ProviderError("Inconsistent provider tool completion");
      if(calls.length&&(deepseek||router)&&hasReasoning(m))
        throw new ProviderError("Provider returned unsupported reasoning metadata for tool calls; use a standard tool-compatible model.");
      const u=openAIUsage(data.usage);assertResponseActive(resp);
      if(finished==="tools")privacy.validateTools(calls);
      privacy.push(text);
      const visible=privacy.finish(finished!=="incomplete");assertResponseActive(resp);
      return {text:visible,tools:finished==="tools"?calls:[],finish:finished,...(u?{usage:u}:{})};
    }
    emit({type:"stream",phase:"connected"});
    let stop:Reply["finish"]="incomplete", done=false, finalized=false, reasoning=false;
    let rawFinish:unknown,nativeFinish:unknown,accountingSeen=false;
    const calls=new Map<number,ToolCall & {argumentBytes:number}>();
    for await (const e of sse(resp)) {
      if(signal?.aborted)throw new ProviderError("Provider request cancelled or timed out");
      if(e.type==="error")throw new ProviderError("Provider stream reported an error");
      if(e.data==="[DONE]"){done=true;break;}
      let v:Record<string,unknown>; try {v=asObject(JSON.parse(e.data));}catch{throw new ProviderError("Invalid streaming event");}
      if(v.error) throw new ProviderError("Provider stream reported an error");
      identity.observe(v);
      const measured=openAIUsage(v.usage)??(groq&&v.x_groq&&typeof v.x_groq==="object"&&!Array.isArray(v.x_groq)?openAIUsage(asObject(v.x_groq).usage):undefined);
      if(!Array.isArray(v.choices))throw new ProviderError("Missing stream choices");
      if(!v.choices.length){
        if(finalized&&measured){if(accountingSeen)throw new ProviderError("Duplicate stream accounting after finalization");accountingSeen=true;}
        if(v.usage!=null&&!measured)throw new ProviderError("Invalid streaming usage accounting");
        usageLedger.observe(measured);continue;
      }
      if(v.choices.length!==1)throw new ProviderError("Unexpected choices after finalization");
      const choice=asObject(v.choices[0]), d=asObject(choice.delta??{});
      if(choice.index!==undefined&&choice.index!==0)throw new ProviderError("Unexpected choice index");
      if(finalized){
        // OpenRouter intentionally repeats the last finish reason in its final
        // accounting frame. Permit one exact content-free matching frame only.
        if(!router||accountingSeen||!measured||choice.finish_reason!==rawFinish||choice.native_finish_reason!==nativeFinish||!accountingDelta(d))
          throw new ProviderError("Unexpected choices after finalization");
        accountingSeen=true;usageLedger.observe(measured);continue;
      }
      if(v.usage!=null&&!measured)throw new ProviderError("Invalid streaming usage accounting");
      usageLedger.observe(measured);
      if(d.role!==undefined&&d.role!=="assistant"||d.content!=null&&typeof d.content!=="string"||d.tool_calls!=null&&!Array.isArray(d.tool_calls))throw new ProviderError("Invalid provider assistant delta");
      if(hasReasoning(d)&&!reasoning){reasoning=true;emit({type:"stream",phase:"reasoning"});}
      if(typeof d.content==="string"&&d.content)privacy.push(d.content);
      const priorCalls=calls.size;
      const frameIndices=new Set<number>();
      if(Array.isArray(d.tool_calls))for(const x of d.tool_calls){
        const t=asObject(x),i=t.index;
        if(typeof i!=="number"||!Number.isInteger(i)||i<0||i>=LIMITS.maxToolCalls)throw new ProviderError("Invalid stream tool index");
        if(frameIndices.has(i))throw new ProviderError("Duplicate stream tool index in one event");frameIndices.add(i);
        const c=calls.get(i)??{id:"",name:"",arguments:"",argumentBytes:0}; const f=asObject(t.function??{});
        if(t.type!==undefined&&t.type!=="function")throw new ProviderError("Invalid stream tool type");
        if((t.id!=null&&typeof t.id!=="string")||(f.name!=null&&typeof f.name!=="string")||(f.arguments!=null&&typeof f.arguments!=="string"))throw new ProviderError("Invalid tool fragment");
        if(typeof t.id==="string"){
          if(c.id&&t.id===c.id)throw new ProviderError("Duplicate stream tool identity");
          c.id+=t.id;
        }
        if(typeof f.name==="string"){
          if(c.name&&f.name===c.name)throw new ProviderError("Duplicate stream tool name");
          c.name+=f.name;
        }
        if(typeof f.arguments==="string"){c.arguments+=f.arguments;c.argumentBytes+=Buffer.byteLength(f.arguments);}
        if(c.id.length>256||c.name.length>128||c.argumentBytes>LIMITS.promptBytes)throw new ProviderError("Stream tool fragment exceeds limit");
        calls.set(i,c);
      }
      if(calls.size>priorCalls)emit({type:"stream",phase:"tool_arguments",toolCount:calls.size});
      if(choice.finish_reason!=null){rawFinish=choice.finish_reason;nativeFinish=choice.native_finish_reason;stop=finish(rawFinish);finalized=true;emit({type:"stream",phase:"awaiting_finish"});}
    }
    assertResponseActive(resp);
    if((deepseek||router)&&calls.size&&reasoning)throw new ProviderError("Provider returned unsupported reasoning metadata for tool calls; use a standard tool-compatible model.");
    // Refuse to execute tool calls unless stream termination was explicit.
    const finished=done&&finalized?stop:"incomplete";
    if(finished==="tools"&&!calls.size||finished==="stop"&&calls.size)throw new ProviderError("Inconsistent provider tool completion");
    // A fractured or incomplete stream can display partial text, never
    // return partial executable calls to lower-level callers.
    const finalCalls=finished==="tools"?parseCalls([...calls.entries()].sort((a,b)=>a[0]-b[0]).map(([,c])=>({id:c.id,function:{name:c.name,arguments:c.arguments}}))):[];
    privacy.validateTools(finalCalls);
    const u=done&&finalized?usageLedger.current:undefined;
    const text=privacy.finish(finished!=="incomplete");assertResponseActive(resp);
    return {text,tools:finalCalls,finish:finished,...(u?{usage:u}:{})};
    }catch(error){throw contextualizeFailure(resp,error);}finally{recordCompletedTransport(this,resp);}
  }
}
