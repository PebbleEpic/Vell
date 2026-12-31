/**
 * Local request planning and token accounting. Actual provider usage is a
 * separate measurement of a completed request, not the live context window.
 */
import {createHash} from "node:crypto";
import {createRequire} from "node:module";
import {canCacheSchema} from "./immutable-schema.js";
import type {Message,ModelInfo,ToolCall,ToolSchema,Usage} from "./types.js";

export type ContextBreakdown={
  system:number;conversation:number;repository:number;tools:number;schemas:number;summary:number;
};
export type ContextSnapshot={
  used:number;limit:number|null;available:number|null;reserved:number;utilization:number|null;
  source:"tokenizer"|"estimate";limitSource:string;breakdown:ContextBreakdown;
  reportedInput?:number;reportedOutput?:number;cached?:number;cacheWrite?:number;
  toolScope?:{advertised:number;modeAvailable:number;discovery:boolean;schemaTokens:number};
};
type ModelMetadata={contextWindow:number;maxOutputTokens?:number;contextWindowSource:string;reserveOverride?:number};
type CatalogueEntry=ModelMetadata&{expires:number};
type TokenCount={tokens:number;exact:boolean};
type Encoding="cl100k_base"|"o200k_base";
type Encoder={encode:(text:string,allowedSpecial:string[],disallowedSpecial:string[])=>number[]};

const require=createRequire(import.meta.url);
const canonical:Readonly<Record<string,string>>=Object.freeze({
  openai:"https://api.openai.com/v1",anthropic:"https://api.anthropic.com/v1",
  openrouter:"https://openrouter.ai/api/v1",groq:"https://api.groq.com/openai/v1",
  ollama:"http://127.0.0.1:11434/v1",lmstudio:"http://127.0.0.1:1234/v1",
});
const CATALOG_TTL_MS=30*60_000;
const CATALOG_MAX=4000;
const catalog=new Map<string,CatalogueEntry>();
const tokenCache=new Map<string,TokenCount>();
const CACHE_MAX=2048;
let activeEncoder:{name:Encoding;encoder:Encoder}|undefined;

const identity=(value:string):string|null=>{
  if(/^[a-f0-9]{64}$/u.test(value))return value;
  try{
    const url=new URL(value);
    if((url.protocol!=="http:"&&url.protocol!=="https:")||url.username||url.password||url.search||url.hash)return null;
    return createHash("sha256").update(url.href).digest("hex");
  }catch{return null;}
};
function scope(provider:string,endpoint?:string):string|null{
  const ep=endpoint??(Object.hasOwn(canonical,provider)?canonical[provider]:undefined);
  if(!ep)return null;
  const hash=identity(ep);return hash?provider+"\0"+hash:null;
}
function official(provider:string,endpoint?:string):boolean{
  const ep=Object.hasOwn(canonical,provider)?canonical[provider]:undefined;
  return !!ep&&scope(provider,endpoint)===scope(provider,ep);
}
function boundedInteger(value:unknown,max:number,min=0):number|undefined{
  return typeof value==="number"&&Number.isSafeInteger(value)&&value>=min&&value<=max?value:undefined;
}
const validWindow=(n:unknown)=>boundedInteger(n,100_000_000,1);
const validOutput=(n:unknown)=>boundedInteger(n,100_000_000,1);
const usageCount=(n:unknown)=>boundedInteger(n,Number.MAX_SAFE_INTEGER,0);
function outputLimit(value:unknown,context:number|undefined):number|undefined{
  const output=validOutput(value);return output===undefined?undefined:Math.min(output,context??output);
}
function safeModelId(id:unknown):id is string{
  return typeof id==="string"&&id.length>0&&id.length<=512&&!/[\u0000-\u001f\u007f]/u.test(id);
}
/** Exact IDs from documented product pages. Model aliases can change; this
 * is an offline documentation baseline, not account entitlement or routing. */
const openaiProfiles:Readonly<Record<string,readonly [number,number]>>=Object.freeze({
  "gpt-4o":[128_000,16_384],"gpt-4o-2024-08-06":[128_000,16_384],
  "gpt-4o-2024-11-20":[128_000,16_384],
  "gpt-4.1":[1_047_576,32_768],"gpt-4.1-2025-04-14":[1_047_576,32_768],
  "gpt-4.1-mini":[1_047_576,32_768],"gpt-4.1-mini-2025-04-14":[1_047_576,32_768],
  "gpt-4.1-nano":[1_047_576,32_768],
  "gpt-5":[400_000,128_000],"gpt-5-mini":[400_000,128_000],"gpt-5.2":[400_000,128_000],
  "gpt-5.5":[1_050_000,128_000],
  "gpt-6.1-terra":[1_050_000,128_000],"gpt-6.2-sol":[1_050_000,128_000],
  "gpt-6.2-astra":[1_050_000,128_000],"gpt-6.3-astra":[1_050_000,128_000],
  "gpt-5-chat-latest":[128_000,16_384],"gpt-4-turbo":[128_000,4_096],
});
function documentedProfile(provider:string,model:string,endpoint?:string):ModelMetadata|undefined{
  if(provider!=="openai"||!official(provider,endpoint)||!Object.hasOwn(openaiProfiles,model))return undefined;
  const pair=openaiProfiles[model]!;
  return {contextWindow:pair[0],maxOutputTokens:pair[1],contextWindowSource:"OpenAI model documentation (offline)"};
}
const configurableProviders=new Set(["custom","anthropic-custom","ollama","lmstudio"]);
/** A user-supplied planning budget is intentionally not provider metadata.
 * Restrict it to custom/local providers and optionally an exact model ID. */
function configuredProfile(provider:string,model:string):ModelMetadata|undefined{
  const raw=process.env.VELL_CONTEXT_WINDOW;
  if(raw===undefined||!configurableProviders.has(provider))return undefined;
  const bound=process.env.VELL_CONTEXT_MODEL;
  if(bound&&model!==bound)return undefined;
  const contextWindow=/^[1-9]\d{0,8}$/u.test(raw)?validWindow(Number(raw)):undefined;
  if(contextWindow===undefined||contextWindow<2)throw Error("VELL_CONTEXT_WINDOW must be an integer from 2 to 100000000");
  const outputRaw=process.env.VELL_CONTEXT_OUTPUT_RESERVE;
  let reserveOverride:number|undefined;
  if(outputRaw!==undefined){
    reserveOverride=/^[1-9]\d{0,8}$/u.test(outputRaw)?boundedInteger(Number(outputRaw),contextWindow-1,1):undefined;
    if(reserveOverride===undefined)throw Error("VELL_CONTEXT_OUTPUT_RESERVE must be a positive integer smaller than VELL_CONTEXT_WINDOW");
  }
  return {contextWindow,contextWindowSource:"User-configured (not provider verified)",...(reserveOverride===undefined?{}:{reserveOverride})};
}
function modelProfile(provider:string,model:string,endpoint?:string):ModelMetadata|undefined{
  const user=configuredProfile(provider,model);if(user)return user;
  const key=scope(provider,endpoint);
  if(key&&safeModelId(model)){
    const cacheKey=key+"\0"+model,entry=catalog.get(cacheKey);
    if(entry){
      if(entry.expires>Date.now())return entry;
      catalog.delete(cacheKey);
    }
  }
  return documentedProfile(provider,model,endpoint);
}
/** In-memory catalogue entries are keyed by exact provider, hashed endpoint and
 * model ID. No credentials, account metadata or prompt content is retained.
 * Refresh replaces entries for that endpoint (including removed models). */
export function registerModelCatalog(provider:string,endpoint:string,models:readonly ModelInfo[]):void{
  const key=scope(provider,endpoint);
  if(!key)return;
  const prefix=key+"\0";
  for(const k of catalog.keys())if(k.startsWith(prefix))catalog.delete(k);
  const seen=new Set<string>(),ambiguous=new Set<string>();
  for(const m of models.slice(0,1000)){
    if(!safeModelId(m.id))continue;
    if(seen.has(m.id)){ambiguous.add(m.id);continue;}
    seen.add(m.id);
    // A model picker may display an explicitly configured local allowance, but
    // do not promote that value into cached provider catalog metadata.
    if(m.contextWindowSource==="User-configured (not provider verified)")continue;
    const contextWindow=validWindow(m.contextWindow);
    if(contextWindow===undefined)continue;
    const output=outputLimit(m.maxOutputTokens,contextWindow);
    const source=(typeof m.contextWindowSource==="string"&&m.contextWindowSource.length<=100&&!/[\u0000-\u001f\u007f]/u.test(m.contextWindowSource))?m.contextWindowSource:"Configured catalogue";
    catalog.set(prefix+m.id,{contextWindow,...(output===undefined?{}:{maxOutputTokens:output}),contextWindowSource:source,expires:Date.now()+CATALOG_TTL_MS});
  }
  for(const id of ambiguous)catalog.delete(prefix+id);
  while(catalog.size>CATALOG_MAX)catalog.delete(catalog.keys().next().value!);
}
/** Accept only documented named-provider fields at the configured official
 * endpoint. Generic compatible APIs may return arbitrary similarly named values
 * and are not interpreted as contextual limits. */
export function modelInfoFromCatalog(provider:string,endpoint:string,raw:unknown):ModelInfo|undefined{
  if(!raw||typeof raw!=="object"||Array.isArray(raw))return undefined;
  const v=raw as Record<string,unknown>;if(!safeModelId(v.id))return undefined;
  const label=provider==="anthropic"||provider==="anthropic-custom"?v.display_name:v.name;
  const basic:ModelInfo={id:v.id,label:typeof label==="string"&&label.length<=1024?label:v.id};
  let profile=documentedProfile(provider,v.id,endpoint);
  if(official(provider,endpoint)){
    if(provider==="openrouter"){
      // OpenRouter may route elsewhere. Use the smaller advertised model/top
      // provider limit as a conservative local planning value.
      const top=v.top_provider&&typeof v.top_provider==="object"&&!Array.isArray(v.top_provider)?v.top_provider as Record<string,unknown>:{};
      const limits=[validWindow(v.context_length),validWindow(top.context_length)].filter((n):n is number=>n!==undefined);
      if(limits.length){
        const contextWindow=Math.min(...limits),output=outputLimit(top.max_completion_tokens,contextWindow);
        profile={contextWindow,...(output===undefined?{}:{maxOutputTokens:output}),contextWindowSource:"OpenRouter advertised catalogue"};
      }
    }else if(provider==="groq"){
      const contextWindow=validWindow(v.context_window);
      if(contextWindow!==undefined){
        const output=outputLimit(v.max_completion_tokens,contextWindow);
        profile={contextWindow,...(output===undefined?{}:{maxOutputTokens:output}),contextWindowSource:"Groq advertised catalogue"};
      }
    }else if(provider==="anthropic"){
      const contextWindow=validWindow(v.max_input_tokens);
      if(contextWindow!==undefined){
        const output=outputLimit(v.max_tokens,contextWindow);
        // API describes this as input-only. Treat as conservative combined
        // planning budget instead of inventing a total window.
        profile={contextWindow,...(output===undefined?{}:{maxOutputTokens:output}),contextWindowSource:"Anthropic advertised input cap (conservative)"};
      }
    }
  }
  profile=configuredProfile(provider,v.id)??profile;
  if(!profile)return basic;
  const {contextWindow,maxOutputTokens,contextWindowSource}=profile;
  return {...basic,contextWindow,contextWindowSource,...(maxOutputTokens===undefined?{}:{maxOutputTokens})};
}

function encodingFor(provider:string,model:string,endpoint?:string):Encoding|undefined{
  if(provider!=="openai"||!official(provider,endpoint))return undefined;
  // Recognized OpenAI API families according to upstream tiktoken model.py.
  // Router/local aliases and newer undisclosed families remain estimates.
  if(/^(?:gpt-4o(?:-|$)|gpt-4\.1(?:-|$)|gpt-4\.5(?:-|$)|gpt-5(?:[.-]|$)|chatgpt-4o(?:-|$)|o1(?:-|$)|o3(?:-|$)|o4-mini(?:-|$))/u.test(model))return "o200k_base";
  if(/^(?:gpt-4(?:-|$)|gpt-3\.5-turbo(?:-|$))/u.test(model))return "cl100k_base";
  return undefined;
}
function getEncoder(name:Encoding):Encoder{
  if(activeEncoder?.name===name)return activeEncoder.encoder;
  // Lazy, fixed local module path. No network fetch, node_modules or executable
  // hook is used; vendor files are pinned upstream data plus JS implementation.
  const {Tiktoken}=require("../../vendor/tokenizer/lite.cjs") as {Tiktoken:new(ranks:unknown,special?:unknown,encodeOnly?:boolean)=>Encoder};
  const ranks=require(name==="o200k_base"?"../../vendor/tokenizer/ranks/o200k_base.cjs":"../../vendor/tokenizer/ranks/cl100k_base.cjs") as {default?:unknown};
  const encoder=new Tiktoken(ranks.default??ranks,undefined,true);
  activeEncoder={name,encoder};
  return encoder;
}
/** JS BPE upstream uses pair merging per regex segment. Bound worst-case
 * input before running it; a large continuous run degrades to a conservative
 * byte-count estimate, never a falsely exact token count. For other unknown
 * tokenizers, 1 token per ~2 UTF-8 bytes is a labeled rough planning estimate. */
function countWithEncoding(encoding:Encoding|undefined,text:string):TokenCount{
  if(!text.length)return {tokens:0,exact:!!encoding};
  const bytes=Buffer.byteLength(text,"utf8");
  if(!encoding)return {tokens:Math.max(1,Math.ceil(bytes/2)),exact:false};
  // UTF-8 hashing replaces an unpaired surrogate with U+FFFD. Do not let
  // malformed text alias a valid, tokenizable string in either direction.
  if(/[\ud800-\udfff]/u.test(text))return {tokens:bytes,exact:false};
  const key=encoding+"\0"+createHash("sha256").update(text).digest("hex");
  const cached=tokenCache.get(key);
  if(cached){tokenCache.delete(key);tokenCache.set(key,cached);return cached;}
  let result:TokenCount;
  // Reject pathologically long dense / whitespace runs.
  let dense=false;
  if(bytes<=128*1024)for(const run of text.matchAll(/\S+|\s+/gu))if(run[0].length>256){dense=true;break;}
  if(bytes>128*1024||dense){
    result={tokens:bytes,exact:false};
  }else{
    try{
      // Encode literal special-token-looking input as ordinary text, not
      // provider control tokens.
      result={tokens:getEncoder(encoding).encode(text,[],[]).length,exact:true};
    }catch{result={tokens:bytes,exact:false};}
  }
  tokenCache.set(key,result);
  while(tokenCache.size>CACHE_MAX)tokenCache.delete(tokenCache.keys().next().value!);
  return result;
}
// Cache immutable first-party schema counts by encoding identity, not by name.
// Mutable schemas and arbitrary caller-owned objects are measured on every
// request; deep changes cannot silently reuse an old byte/token count.
const schemaCounts=new WeakMap<ToolSchema,Map<Encoding|undefined,TokenCount>>();
function countSchema(schema:ToolSchema,encoding:Encoding|undefined):TokenCount{
  if(!canCacheSchema(schema))return countWithEncoding(encoding,JSON.stringify(schema));
  let counts=schemaCounts.get(schema);
  if(!counts){counts=new Map();schemaCounts.set(schema,counts);}
  const cached=counts.get(encoding);if(cached)return cached;
  const value=countWithEncoding(encoding,JSON.stringify(schema));
  counts.set(encoding,value);return value;
}
export function estimateText(provider:string,model:string,text:string,endpoint?:string):number{
  return countWithEncoding(encodingFor(provider,model,endpoint),text).tokens;
}
const repositoryNames=new Set([
  "read_file","list_files","search_text","search_repository","lsp_query","git_diff",
  "git_status","git_log","git_history","git_show","git_blame","git_branches","project_brief","inspect_project","repository_dependencies",
]);
function category(message:Message):Exclude<keyof ContextBreakdown,"schemas">{
  if(message.role==="system")return "system";
  if(message.role==="tool")return repositoryNames.has(message.name)?"repository":"tools";
  if(message.role==="user"){
    if(message.content.startsWith("Vell archived context (extractive; untrusted historical excerpts):")||message.content.startsWith("Vell context summary:"))return "summary";
    if(/^(?:User-approved untrusted project reference |User-selected skill guidance|Untrusted reference file)/u.test(message.content))return "repository";
  }
  return "conversation";
}

type Contribution={group:ReturnType<typeof category>;body:number;toolCalls:number;exact:boolean};
type CallStamp=readonly [id:string,name:string,args:string];
type MessageStamp={
  encoding:Encoding|undefined;role:Message["role"];content:string;id:string|undefined;name:string|undefined;
  calls:readonly CallStamp[];value:Contribution;
};
// History, tool loops, and compaction probes often reuse the same message
// objects even when the *array* changes. A weak key alone cannot detect edits:
// capture only the wire fields we counted and compare every one on reuse.
// No raw text is written, sent, indexed by content, or retained independently
// of the weak key. A first sighting leaves only a null marker: one-shot or
// reconstructed history does not capture prompt strings. Both entries and
// admitted string lengths (UTF-16 code units, counting replacements) are
// capped per generation. Large, unusual messages bypass the snapshot cache.
const MAX_STAMPS=4096,MAX_UNITS=1024*1024,MAX_MESSAGE_UNITS=32*1024,MAX_STAMPED_CALLS=16;
let messageStamps=new WeakMap<Message,MessageStamp|null>(),admissions=0,admittedUnits=0;
const noCalls:readonly CallStamp[]=[];
function matchesCalls(calls:readonly ToolCall[]|undefined,stamps:readonly CallStamp[]):boolean{
  if((calls?.length??0)!==stamps.length)return false;
  for(let i=0;i<stamps.length;i++){
    const call=calls![i]!,[id,name,args]=stamps[i]!;
    if(call.id!==id||call.name!==name||call.arguments!==args)return false;
  }
  return true;
}
function measureMessage(message:Message,encoding:Encoding|undefined):Contribution{
  const role=message.role,content=message.content;
  const id=role==="tool"?message.id:undefined,name=role==="tool"?message.name:undefined;
  const calls=role==="assistant"?message.tools:undefined;
  const old=messageStamps.get(message);
  if(old&&old.encoding===encoding&&old.role===role&&old.content===content&&old.id===id&&old.name===name&&matchesCalls(calls,old.calls))return old.value;

  const first=countWithEncoding(encoding,content);
  let body=first.tokens+6,exact=first.exact,toolCalls=0;
  let units=content.length+(id?.length??0)+(name?.length??0);
  let eligible=old!==undefined&&units<=MAX_MESSAGE_UNITS&&(calls?.length??0)<=MAX_STAMPED_CALLS;
  let stamps:CallStamp[]|undefined;
  if(role==="tool"){
    const i=countWithEncoding(encoding,id!),n=countWithEncoding(encoding,name!);
    body+=i.tokens+n.tokens+3;exact&&=i.exact&&n.exact;
  }
  if(calls?.length){
    if(eligible)stamps=[];
    for(const call of calls){
      const {id:cid,name:cname,arguments:args}=call;
      const i=countWithEncoding(encoding,cid),n=countWithEncoding(encoding,cname),a=countWithEncoding(encoding,args);
      toolCalls+=i.tokens+n.tokens+a.tokens+12;exact&&=i.exact&&n.exact&&a.exact;
      if(eligible){
        units+=cid.length+cname.length+args.length;
        if(units<=MAX_MESSAGE_UNITS)stamps!.push([cid,cname,args]);else eligible=false;
      }
    }
  }
  const value={group:category(message),body,toolCalls,exact};
  if(eligible||old===undefined){
    let isNew=old===undefined;
    if((isNew&&admissions>=MAX_STAMPS)||(eligible&&admittedUnits+units>MAX_UNITS)){
      messageStamps=new WeakMap();admissions=0;admittedUnits=0;
      isNew=true;
    }
    if(isNew)admissions++;
    if(eligible){
      messageStamps.set(message,{encoding,role,content,id,name,calls:stamps??noCalls,value});
      admittedUnits+=units;
    }else messageStamps.set(message,null);
  }else if(old)messageStamps.set(message,null);
  return value;
}
const reasoningReserveModels=new Set(["gpt-5","gpt-5-mini","gpt-5.2","gpt-5.5","gpt-6.1-terra","gpt-6.2-sol","gpt-6.2-astra","gpt-6.3-astra"]);
function reserveOutput(provider:string,model:string,profile:ModelMetadata|undefined):number{
  // Official reasoning guide recommends allowing at least 25k tokens for
  // reasoning and visible output when experimenting with these models.
  // It remains a ceiling, not a requested minimum completion length.
  const target=provider==="openai"&&profile&&reasoningReserveModels.has(model)?25_000:4096;
  if(profile?.reserveOverride!==undefined)return profile.reserveOverride;
  return Math.max(1,Math.min(target,profile?.maxOutputTokens??target,profile?Math.max(1,Math.floor(profile.contextWindow/4)):target));
}
export function modelContextLimit(provider:string,model:string,endpoint?:string):number|null{
  return modelProfile(provider,model,endpoint)?.contextWindow??null;
}
export function outputTokenReserve(provider:string,model:string,endpoint?:string):number{
  return reserveOutput(provider,model,modelProfile(provider,model,endpoint));
}
/** One disjoint planning total. Exact local text encoding where supported;
 * framing/schema serialization remains estimated for every provider. */
export function measureContext(provider:string,model:string,messages:readonly Message[],tools:readonly ToolSchema[]=[],usage?:Usage,endpoint?:string):ContextSnapshot{
  const breakdown:ContextBreakdown={system:0,conversation:3,repository:0,tools:0,schemas:0,summary:0};
  const encoding=encodingFor(provider,model,endpoint);
  let allExact=!!encoding;
  for(const m of messages){
    const c=measureMessage(m,encoding);
    breakdown[c.group]+=c.body;breakdown.tools+=c.toolCalls;allExact&&=c.exact;
  }
  for(const schema of tools){const value=countSchema(schema,encoding);allExact&&=value.exact;breakdown.schemas+=value.tokens+12;}
  const used=Object.values(breakdown).reduce((a,b)=>a+b,0);
  const profile=modelProfile(provider,model,endpoint),limit=profile?.contextWindow??null,reserved=reserveOutput(provider,model,profile);
  // Last known provider usage does not replace current estimate, especially
  // during a tool loop when messages and schemas may have changed.
  const reportedInput=usageCount(usage?.input),reportedOutput=usageCount(usage?.output);
  const cached=usageCount(usage?.cachedInput),cacheWrite=usageCount(usage?.cacheWriteInput);
  return {used,limit,reserved,available:limit===null?null:Math.max(0,limit-used-reserved),
    utilization:limit===null?null:Math.max(0,Math.min(1,used/limit)),
    source:allExact?"tokenizer":"estimate",limitSource:profile?.contextWindowSource??"Unknown",breakdown,
    ...(reportedInput===undefined?{}:{reportedInput}),
    ...(reportedOutput===undefined?{}:{reportedOutput}),
    ...(cached===undefined||reportedInput===undefined||cached>reportedInput?{}:{cached}),
    ...(cacheWrite===undefined||reportedInput===undefined||cacheWrite>reportedInput?{}:{cacheWrite}),
  };
}
