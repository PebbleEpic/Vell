import {createHash} from "node:crypto";
import {safeTerminal} from "./limits.js";
import type {Config} from "./config.js";
import type {ModelInfo,Provider} from "./types.js";
type Catalog={models:ModelInfo[];fetchedAt:number;source:"network"|"cache"};
const ttl=5*60_000,maxEntries=16;
const cache=new Map<string,{models:ModelInfo[];fetchedAt:number}>();
/** Catalogue-only cache: keyed to provider, endpoint, and a one-way identity
 * of the configured credential. No keys or catalogue data are persisted. A
 * discovery entry is not proof of inference access or account eligibility. */
export async function loadModelCatalog(config:Config,provider:Provider,opts:{refresh?:boolean;signal?:AbortSignal}={}):Promise<Catalog>{
  if(opts.signal?.aborted)throw Error("Model discovery cancelled");
  if(provider.name!==config.name||(provider.endpoint!==undefined&&provider.endpoint!==config.endpoint.href))throw Error("Provider/catalogue scope mismatch");
  const key=createHash("sha256").update(JSON.stringify([config.name,config.endpoint.href,config.key])).digest("hex");
  const prior=cache.get(key),now=Date.now();
  if(!opts.refresh&&prior&&now-prior.fetchedAt<ttl){cache.delete(key);cache.set(key,prior);return {models:prior.models.map(m=>({...m})),fetchedAt:prior.fetchedAt,source:"cache"};}
  const seen=new Set<string>(),models:ModelInfo[]=[];
  for(const m of await provider.listModels(opts.signal)){
    if(models.length>=1000)break;
    if(typeof m.id!=="string"||!m.id||m.id.length>512||/[\p{Cc}\p{Cf}]/u.test(m.id)||seen.has(m.id))continue;
    seen.add(m.id);models.push({...m,label:typeof m.label==="string"?safeTerminal(m.label).replace(/[\p{Cc}\p{Cf}]/gu,"").slice(0,512)||m.id:m.id});
  }
  if(opts.signal?.aborted)throw Error("Model discovery cancelled");
  const fetchedAt=Date.now();cache.delete(key);cache.set(key,{models,fetchedAt});
  while(cache.size>maxEntries)cache.delete(cache.keys().next().value!);
  return {models:models.map(m=>({...m})),fetchedAt,source:"network"};
}
