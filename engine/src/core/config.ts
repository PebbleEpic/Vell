import { LIMITS } from "./limits.js";
import {parseReasoningEffort,type ReasoningEffort} from "./reasoning.js";
export {REASONING_EFFORTS, effortOptions, withEffort, type ReasoningEffort} from "./reasoning.js";
export type Config = { name: ProviderName; model: string; endpoint: URL; key: string; protocol: "openai" | "anthropic"; stream: boolean; timeout: number; effort?: ReasoningEffort };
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
export function readConfig({ provider, model, stream, effort }: { provider?: string; model?: string; stream?: boolean; effort?: string } = {}, env = process.env): Config {
  const name = provider ?? env.VELL_PROVIDER ?? "openrouter";
  if (!Object.hasOwn(providers, name)) throw new Error("Unknown provider: " + name);
  const p = name as ProviderName, [base, keyName, protocol] = providers[p];
  const url = endpoint(base || env.VELL_BASE_URL || "");
  const key = keyName ? env[keyName] ?? "" : "";
  if (key.length > 8192 || /[\u0000-\u001f\u007f]/u.test(key) || key !== key.trim()) throw new Error("Invalid API key: use a single credential without surrounding whitespace in "+keyName);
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
