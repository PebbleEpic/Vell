import {createHash} from "node:crypto";
import type {Config} from "./config.js";

export const REASONING_EFFORTS = ["auto","none","minimal","low","medium","high","xhigh"] as const;
export type ReasoningEffort = typeof REASONING_EFFORTS[number];
const unknownOptions: readonly ReasoningEffort[] = ["auto"];
const native: Readonly<Record<string,readonly ReasoningEffort[]>> = {
  "gpt-5":["auto","minimal","low","medium","high"],
  "gpt-5-mini":["auto","minimal","low","medium","high"],
  "gpt-5-nano":["auto","minimal","low","medium","high"],
  "gpt-5.1":["auto","none","low","medium","high"],
  "gpt-5.2":["auto","none","low","medium","high","xhigh"],
};
const routerEndpoint="https://openrouter.ai/api/v1";
export const isEffortRouter=(c:Config)=>c.name==="openrouter"&&c.endpoint.href===routerEndpoint;
type Catalog={at:number;models:Map<string,readonly ReasoningEffort[]>};
const catalogs=new Map<string,Catalog>();
const ttl=6*60_000;
const identity=(c:Config)=>createHash("sha256").update(JSON.stringify([c.name,c.endpoint.href,c.key])).digest("hex");
function catalogue(c:Config):Catalog|undefined{
  const v=catalogs.get(identity(c));return v&&Date.now()-v.at<ttl?v:undefined;
}
function object(v:unknown):Record<string,unknown>{
  return v!==null&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:{};
}
export function parseReasoningEffort(value:unknown):ReasoningEffort{
  if(typeof value !== "string" || !REASONING_EFFORTS.includes(value as ReasoningEffort))
    throw Error("Invalid reasoning effort. Choose "+REASONING_EFFORTS.join(", ")+".");
  return value as ReasoningEffort;
}
/** Only exact public OpenRouter catalogue capability metadata is accepted.
 * Key-scoped, bounded cache; unknown models are not assumed to support effort. */
export function registerEffortCatalog(c:Config,data:unknown[]):void{
  if(!isEffortRouter(c))return;
  const models=new Map<string,readonly ReasoningEffort[]>(),duplicates=new Set<string>();
  for(const raw of data.slice(0,1000)){
    const m=object(raw),r=object(m.reasoning),id=m.id;
    if(typeof id!=="string"||!id||id.length>512||/[\p{Cc}\p{Cf}]/u.test(id))continue;
    if(models.has(id)||duplicates.has(id)){models.delete(id);duplicates.add(id);continue;}
    const advertised=r.supported_efforts;
    // null is the documented all-levels sentinel; missing/malformed means unknown.
    const allowed=REASONING_EFFORTS.filter(e=>e==="auto"||
      (e!=="none"||r.mandatory===false)&&
      (advertised===null||Array.isArray(advertised)&&advertised.includes(e)));
    models.set(id,allowed);
  }
  const key=identity(c);catalogs.delete(key);catalogs.set(key,{at:Date.now(),models});
  while(catalogs.size>16)catalogs.delete(catalogs.keys().next().value!);
}
export function hasEffortCatalog(c:Config):boolean{return !!catalogue(c);}
export function effortOptions(c:Config):readonly ReasoningEffort[]{
  if(c.name==="openai"&&c.endpoint.href==="https://api.openai.com/v1")return [...(Object.hasOwn(native,c.model)?native[c.model]??unknownOptions:unknownOptions)];
  if(isEffortRouter(c))return [...(catalogue(c)?.models.get(c.model)??unknownOptions)];
  return ["auto"];
}
export function withEffort(c:Config,value:unknown):Config{
  const effort=parseReasoningEffort(value),options=effortOptions(c);
  if(!options.includes(effort))throw Error("Reasoning effort "+effort+" is unavailable for this provider/model. Supported settings: "+options.join(", ")+".");
  return {...c,effort};
}
export function requestEffortParameters(c:Config):Record<string,unknown>{
  const effort=withEffort(c,c.effort??"auto").effort;
  if(effort==="auto")return {};
  if(isEffortRouter(c))return {reasoning:{effort,exclude:true}};
  return {reasoning_effort:effort};
}
