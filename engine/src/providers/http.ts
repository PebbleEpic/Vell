import { LIMITS } from "../core/limits.js";
import {providerKeyName,type Config} from "../core/config.js";
export class ProviderError extends Error {
  constructor(message: string, public readonly status?: number) { super(message); this.name = "ProviderError"; }
}
const responseSignals=new WeakMap<Response,AbortSignal>();
export function isEventStream(response:Response):boolean{
  return response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()==="text/event-stream";
}
export async function response(c: Config, path: string, method: "GET" | "POST", body: unknown, signal?: AbortSignal): Promise<Response> {
  if (!path.startsWith("/") || path.includes("..")) throw new ProviderError("Invalid provider resource");
  const headers: Record<string, string> = { Accept: "application/json, text/event-stream" };
  if (c.protocol === "anthropic") { headers["anthropic-version"] = "2023-06-01"; if (c.key) headers["x-api-key"] = c.key; }
  else if (c.key) headers.Authorization = "Bearer " + c.key;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const abort = AbortSignal.timeout(c.timeout);
  const joined = signal ? AbortSignal.any([signal, abort]) : abort;
  const opts: RequestInit = { method, headers, signal: joined, redirect: "error" };
  if (body !== undefined) opts.body = JSON.stringify(body);
  let resp: Response;
  try { resp = await fetch(c.endpoint.href.replace(/\/$/, "") + path, opts); }
  catch { throw new ProviderError(joined.aborted ? "Provider request cancelled or timed out" : "Provider connection failed"); }
  if (!resp.ok) {
    await resp.body?.cancel().catch(() => {});
    const reason = resp.status === 401 || resp.status === 403 ? "Authentication or model access denied" :
      resp.status === 402 ? "Payment required" : resp.status === 429 ? "Rate limit or quota reached" : resp.status >= 500 ? "Provider unavailable" : "Provider rejected request";
    const credential=providerKeyName(c.name)||"local server credential";
    const next=resp.status===401?". Credential rejected by "+c.name+"; replace "+credential+" with a valid provider API key, not an app subscription login, then run the connection test.":
      resp.status===403?". Check provider account permissions and model access; a valid key alone is not enough.":resp.status===402?". Review account billing and model availability; no retry was attempted.":"";
    throw new ProviderError(reason + " (HTTP " + resp.status + ")" +next, resp.status);
  }
  const n = Number(resp.headers.get("content-length"));
  if (Number.isFinite(n) && n > LIMITS.responseBytes) {
    await resp.body?.cancel().catch(() => {}); throw new ProviderError("Response exceeds byte limit");
  }
  responseSignals.set(resp,joined);
  return resp;
}
export async function* decodeBody(resp: Response): AsyncGenerator<string> {
  if (!resp.body) throw new ProviderError("Empty provider response");
  const reader = resp.body.getReader(), decoder = new TextDecoder("utf-8", { fatal: true });
  const signal=responseSignals.get(resp);
  const check=()=>{if(signal?.aborted)throw new ProviderError("Provider request cancelled or timed out");};
  // Stop waiting on the body even when a stream stalls after headers.
  const cancel=()=>{void reader.cancel().catch(()=>{});};
  signal?.addEventListener("abort",cancel,{once:true});
  let n = 0;
  try {
    while (true) {
      check();
      const {done, value} = await reader.read(); check(); if (done) break;
      n += value.byteLength; if (n > LIMITS.responseBytes) throw new ProviderError("Response exceeds byte limit");
      const s = decoder.decode(value, { stream: true }); if (s) yield s;
    }
    const tail = decoder.decode(); check(); if (tail) yield tail;
  } catch(error){
    if(error instanceof ProviderError)throw error;
    throw new ProviderError(signal?.aborted?"Provider request cancelled or timed out":"Provider body interrupted or invalid UTF-8");
  } finally { signal?.removeEventListener("abort",cancel);await reader.cancel().catch(() => {}); reader.releaseLock(); }
}
export async function jsonBody(resp: Response): Promise<unknown> {
  let s = ""; for await (const chunk of decodeBody(resp)) s += chunk;
  try { return JSON.parse(s); } catch { throw new ProviderError("Invalid provider JSON"); }
}
export type SSEEvent = { type: string; data: string };
export async function* sse(resp: Response): AsyncGenerator<SSEEvent> {
  let pending = "", event = "message", fields: string[] = [], skipLF=false;
  // Normalize split CRLF and handle multiple data lines and keep-alive comments.
  function push(line: string): SSEEvent | undefined {
    if (!line) {
      const e = fields.length ? { type: event, data: fields.join("\n") } : undefined; fields = []; event = "message"; return e;
    }
    if (line.startsWith(":")) return;
    const at = line.indexOf(":"); const k = at < 0 ? line : line.slice(0,at);
    let v = at < 0 ? "" : line.slice(at+1); if (v.startsWith(" ")) v = v.slice(1);
    if (k === "data") fields.push(v); else if (k === "event") event = v;
    return;
  }
  for await (const chunk of decodeBody(resp)) {
    let start=0;
    for(let i=0;i<chunk.length;i++){
      const c=chunk.charCodeAt(i);
      if(skipLF){skipLF=false;if(c===10){start=i+1;continue;}}
      if(c!==10&&c!==13)continue;
      const e=push(pending+chunk.slice(start,i));pending="";start=i+1;
      skipLF=c===13;if(e)yield e;
    }
    pending+=chunk.slice(start);
  }
  // An event is dispatched only by an actual blank line. EOF is not a
  // delimiter; a half-written completion sentinel must never enable tools.
}
