import {createHash} from "node:crypto";
import { LIMITS } from "./limits.js";
import {parseReasoningEffort,type ReasoningEffort} from "./reasoning.js";
export {REASONING_EFFORTS, effortOptions, withEffort, type ReasoningEffort} from "./reasoning.js";
export type Config = { name: ProviderName; model: string; endpoint: URL; key: string; protocol: "openai" | "anthropic"; stream: boolean; timeout: number; effort?: ReasoningEffort; routePolicy?: {maxOutputTokens:number; outputParameter:"max_tokens"|"max_completion_tokens"; strictModel:true} };
const providers = {
  openai: ["https://api.openai.com/v1", "OPENAI_API_KEY", "openai"],
  anthropic: ["https://api.anthropic.com/v1", "ANTHROPIC_API_KEY", "anthropic"],
  groq: ["https://api.groq.com/openai/v1", "GROQ_API_KEY", "openai"],
  openrouter: ["https://openrouter.ai/api/v1", "OPENROUTER_API_KEY", "openai"],
  ollama: ["http://127.0.0.1:11434/v1", "", "openai"],
  // Official endpoints, not user-controlled overrides. Models are discovered or supplied by the user.
  nvidia: ["https://integrate.api.nvidia.com/v1", "NVIDIA_API_KEY", "openai"],
  deepseek: ["https://api.deepseek.com", "DEEPSEEK_API_KEY", "openai"],
  zai: ["https://api.z.ai/api/paas/v4", "ZAI_API_KEY", "openai"],
  "zai-coding": ["https://api.z.ai/api/coding/paas/v4", "ZAI_API_KEY", "openai"],
  moonshot: ["https://api.moonshot.ai/v1", "MOONSHOT_API_KEY", "openai"],
  mistral: ["https://api.mistral.ai/openai/v1", "MISTRAL_API_KEY", "openai"],
  lmstudio: ["http://127.0.0.1:1234/v1", "LM_API_TOKEN", "openai"],
  gemini: ["https://generativelanguage.googleapis.com/v1beta/openai", "GEMINI_API_KEY", "openai"],
  together: ["https://api.together.ai/v1", "TOGETHER_API_KEY", "openai"],
  fireworks: ["https://api.fireworks.ai/inference/v1", "FIREWORKS_API_KEY", "openai"],
  cerebras: ["https://api.cerebras.ai/v1", "CEREBRAS_API_KEY", "openai"],
  huggingface: ["https://router.huggingface.co/v1", "HF_TOKEN", "openai"],
  deepinfra: ["https://api.deepinfra.com/v1/openai", "DEEPINFRA_API_KEY", "openai"],
  sambanova: ["https://api.sambanova.ai/v1", "SAMBANOVA_API_KEY", "openai"],
  novita: ["https://api.novita.ai/openai/v1", "NOVITA_API_KEY", "openai"],
  siliconflow: ["https://api.siliconflow.com/v1", "SILICONFLOW_API_KEY", "openai"],
  perplexity: ["https://api.perplexity.ai/orchestrator/v1", "PERPLEXITY_API_KEY", "openai"],
  "vercel-gateway": ["https://ai-gateway.vercel.sh/v1", "AI_GATEWAY_API_KEY", "openai"],
  custom: ["", "VELL_API_KEY", "openai"],
  "anthropic-custom": ["", "VELL_API_KEY", "anthropic"],
} as const;
export type ProviderName = keyof typeof providers;
export const PROVIDER_NAMES = Object.keys(providers) as ProviderName[];
export function endpoint(value: string): URL {
  if (!value || value.length > 2048 || /[\s\\\u0000-\u001f\u007f]/u.test(value) || !/^https?:\/\//iu.test(value)) throw new Error("Invalid API endpoint");
  const u = new URL(value);
  if (u.username || u.password || u.search || u.hash) throw new Error("Endpoint must not contain credentials, query or fragment");
  if (u.protocol !== "https:" && !(u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)))
    throw new Error("Remote API endpoints require HTTPS; HTTP is loopback only");
  u.pathname = u.pathname.replace(/\/+$/, "");
  return u;
}
type CredentialSource = "environment"|"session"|"removed"|"none";
export type CredentialStatus = {
  source:CredentialSource;
  state:"present"|"missing"|"rejected"|"accepted";
  keyName:string;
  required:boolean;
};
type CredentialCheck={ok:boolean;authentication:"verified"|"unverified";status?:number};
const keyIsValid=(key:string)=>key.length<=8192&&!/[\u0000-\u001f\u007f]/u.test(key)&&key===key.trim();
function assertKey(key:string,keyName:string):void {
  if(!keyIsValid(key))throw new Error("Invalid API key: use a single credential without surrounding whitespace in "+keyName);
}
function scopedEndpoint(name:ProviderName,env:NodeJS.ProcessEnv,customBase?:string):URL{
  const [base]=providers[name];
  return endpoint(base||customBase||env.VELL_BASE_URL||"");
}
const scope=(name:ProviderName,url:URL)=>JSON.stringify([name,url.href]);
const fingerprint=(name:ProviderName,url:URL,key:string)=>createHash("sha256").update(JSON.stringify([name,url.href,key])).digest("hex");

/** Per-process overrides: private fields are not serialized, inherited env is
 * not modified, and credentials/test results are scoped to an exact endpoint.
 * Forget hides the inherited environment until explicitly restored in this run.
 * No secure erasure of JavaScript strings, OS keychain or persistence promised. */
export class SessionCredentials {
  #values=new Map<string,string|null>();
  #checks=new Map<string,{state:"accepted"|"rejected";at:number}>();
  #resolve(name:ProviderName,env:NodeJS.ProcessEnv,url?:URL):{source:CredentialSource;key:string}{
    const keyName=providerKeyName(name);
    if(!keyName)return {source:"none",key:""};
    if(url&&this.#values.has(scope(name,url))){
      const value=this.#values.get(scope(name,url));
      return value===null?{source:"removed",key:""}:{source:"session",key:value??""};
    }
    const value=env[keyName]??"";
    return {source:value?"environment":"none",key:value};
  }
  /** Used by configuration only. Raw keys must never be rendered/logged. */
  keyFor(name:ProviderName,url:URL,env=process.env):string{return this.#resolve(name,env,url).key;}
  status(name:ProviderName,env=process.env,customBase?:string):CredentialStatus{
    const keyName=providerKeyName(name);
    let url:URL|undefined;
    try{url=scopedEndpoint(name,env,customBase);}catch{/* custom endpoint not configured yet */}
    const {source,key}=this.#resolve(name,env,url);
    const check=key&&url?this.#checks.get(fingerprint(name,url,key)):undefined;
    return {source,keyName,required:!!keyName&&(url===undefined||url.protocol!=="http:")&&!providerIsLocal(name),
      state:!key?"missing":!keyIsValid(key)?"rejected":check&&Date.now()-check.at<5*60_000?check.state:"present"};
  }
  set(name:ProviderName,key:string,env=process.env,customBase?:string):CredentialStatus {
    const keyName=providerKeyName(name);
    if(!keyName)throw Error("This provider has no configurable API key.");
    if(!key)throw Error("Empty credential. Use Forget to remove a key.");
    assertKey(key,keyName);
    const url=scopedEndpoint(name,env,customBase),id=scope(name,url);
    if(!this.#values.has(id)&&this.#values.size>=128)throw Error("Too many session credential scopes; clear a scope or restart Vell.");
    this.#values.set(id,key);
    this.#checks.delete(fingerprint(name,url,key));
    return this.status(name,env,customBase);
  }
  forget(name:ProviderName,env=process.env,customBase?:string):CredentialStatus{
    if(!providerKeyName(name))return this.status(name,env,customBase);
    const url=scopedEndpoint(name,env,customBase),id=scope(name,url);
    if(!this.#values.has(id)&&this.#values.size>=128)throw Error("Too many session credential scopes; clear a scope or restart Vell.");
    const current=this.#resolve(name,env,url).key;
    if(current)this.#checks.delete(fingerprint(name,url,current));
    this.#values.set(id,null);
    return this.status(name,env,customBase);
  }
  useEnvironment(name:ProviderName,env=process.env,customBase?:string):CredentialStatus{
    if(!providerKeyName(name))return this.status(name,env,customBase);
    const url=scopedEndpoint(name,env,customBase),key=this.#resolve(name,env,url).key;
    if(key)this.#checks.delete(fingerprint(name,url,key));
    this.#values.delete(scope(name,url));
    const inherited=this.#resolve(name,env,url).key;
    if(inherited)this.#checks.delete(fingerprint(name,url,inherited));
    return this.status(name,env,customBase);
  }
  recordTest(config:Pick<Config,"name"|"endpoint"|"key">,result:CredentialCheck):void{
    if(!config.key)return;
    const id=fingerprint(config.name,config.endpoint,config.key);
    const state=result.status===401?"rejected":result.authentication==="verified"?"accepted":undefined;
    if(!state){this.#checks.delete(id);return;}
    this.#checks.delete(id);this.#checks.set(id,{state,at:Date.now()});
    while(this.#checks.size>128)this.#checks.delete(this.#checks.keys().next().value!);
  }
  clear():void{this.#values.clear();this.#checks.clear();}
}
export function readConfig({ provider, model, stream, effort, credentials, customBase }: { provider?: string; model?: string; stream?: boolean; effort?: string; credentials?:SessionCredentials; customBase?:string } = {}, env = process.env): Config {
  const name = provider ?? env.VELL_PROVIDER ?? "openrouter";
  if (!Object.hasOwn(providers, name)) throw new Error("Unknown provider: " + name);
  const p = name as ProviderName, [base, keyName, protocol] = providers[p];
  const url = endpoint(base || customBase || env.VELL_BASE_URL || "");
  const key = credentials?credentials.keyFor(p,url,env):keyName ? env[keyName] ?? "" : "";
  assertKey(key,keyName);
  if (!key && url.protocol !== "http:" && p !== "ollama") throw new Error("Set " + keyName + " for " + p + " using a provider API key, or enter it in masked interactive setup. API access is separate from app subscriptions.");
  const m = model ?? env.VELL_MODEL ?? "";
  if (m.length > 512 || /[\r\n\u0000]/u.test(m)) throw new Error("Invalid model ID");
  const requestedEffort=effort??env.VELL_REASONING_EFFORT;
  return { name: p, model: m, endpoint: url, key, protocol, stream: stream ?? env.VELL_STREAM !== "0", timeout: LIMITS.networkMs, ...(requestedEffort===undefined?{}:{effort:parseReasoningEffort(requestedEffort)}) };
}
export function redactor(key: string): (s: string) => string {
  return (s) => key ? s.split(key).join("[REDACTED]") : s;
}
export function providerKeyName(name: ProviderName): string { return providers[name][1]; }

/** The preset points exclusively to local inference; the optional LM Studio token may still be supplied. */
export function providerIsLocal(name: ProviderName): boolean { return name === "ollama" || name === "lmstudio"; }
