/**
 * Restricted bridge to a separately installed, explicitly selected Claude Code
 * executable. No subscription credential handling, SDK token forwarding,
 * installation, shell invocation, automatic tool approval or permission bypass.
 */
import { managedGenerationLimit } from "./deadline.js";
import { spawn } from "node:child_process";
import { mkdtemp, realpath, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { LIMITS, byteLength, safeTerminal } from "../core/limits.js";
import { minimalEnvironment, runProcess } from "../tools/process.js";
import type { ExternalEvent, ExternalRequest, ExternalResult, ExternalStatus, ExternalUsage } from "./types.js";

const LIMIT = Object.freeze({
  line: 1024 * 1024, wire: 4 * 1024 * 1024, lines: 8192, stderr: 128 * 1024,
  answer: 128 * 1024, timeout: 120_000, maxTimeout: 300_000, probeTimeout: 10_000,
});
const MIN_VERSION = [2, 1, 248] as const; // --restricted documented minimum
type Obj = Record<string, unknown>;
const object = (v: unknown): Obj | undefined =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? v as Obj : undefined;
const integer = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const validId = (v: unknown): v is string =>
  typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(v);

function failed(reason: string, exitCode: number|null = null, cancelled = false): ExternalResult {
  return { ok:false, summary:"", exitCode, reason, ...(cancelled ? {cancelled:true} : {}) };
}
async function trustedExecutable(executable: string): Promise<string> {
  if (typeof executable !== "string" || !path.isAbsolute(executable) || byteLength(executable) > 4096 ||
      safeTerminal(executable) !== executable || /[\r\n\t]/u.test(executable)) {
    throw Error("Select the absolute path to a trusted installed Claude Code executable");
  }
  // No shell wrappers on Windows; Node cannot safely spawn .cmd/.bat directly.
  if (process.platform === "win32" && /\.(?:bat|cmd|ps1)$/iu.test(executable)) {
    throw Error("Select the native Claude Code executable, not a shell wrapper");
  }
  try {
    const resolved = await realpath(executable);
    if (!(await stat(resolved)).isFile()) throw Error("Not a regular file");
    if (process.platform === "win32" && /\.(?:bat|cmd|ps1)$/iu.test(resolved)) throw Error("Shell wrapper");
    return resolved;
  } catch { throw Error("Trusted Claude Code executable is inaccessible"); }
}
async function trustedCwd(cwd: string): Promise<string> {
  if (typeof cwd !== "string" || !path.isAbsolute(cwd)) throw Error("A valid absolute workspace path is required");
  try {
    const resolved = await realpath(cwd);
    if (!(await stat(resolved)).isDirectory()) throw Error("Not directory");
    return resolved;
  } catch { throw Error("Workspace directory is inaccessible"); }
}
function parseVersion(text:string): string|undefined {
  // Native --version reports a dotted version optionally followed by the
  // documented product label. Do not echo arbitrary stdout.
  const match = /^(\d{1,5})\.(\d{1,5})\.(\d{1,5})(?:\s+\(Claude Code\))?\s*$/u.exec(text.trim());
  return match ? match.slice(1,4).map(Number).join(".") : undefined;
}
function newEnough(version:string): boolean {
  const parts = version.split(".").map(Number);
  for (let i=0;i<3;i++) {
    if (parts[i]! > MIN_VERSION[i]!) return true;
    if (parts[i]! < MIN_VERSION[i]!) return false;
  }
  return true;
}
async function probe(executable:string, signal?:AbortSignal, deadline = performance.now() + 2*LIMIT.probeTimeout):Promise<ExternalStatus> {
  if (signal?.aborted) return {available:false, detail:"Claude Code status cancelled"};
  const scratch = await mkdtemp(path.join(os.tmpdir(),"vell-claude-probe-"));
  let version:string|undefined;
  try {
    const remaining = () => Math.max(1, Math.min(LIMIT.probeTimeout, Math.floor(deadline - performance.now())));
    const check = await runProcess([executable,"--version"],scratch,{timeout:remaining(),limit:16*1024,...(signal ? {signal} : {})});
    version = check.status===0 && !check.timedOut && !check.truncated ? parseVersion(check.stdout) : undefined;
    if (!version) return {available:false,detail:"Claude Code version probe failed; select the official installed CLI"};
    if (!newEnough(version)) return {available:true,version,authenticated:false,detail:"Unsupported Claude Code version; update the official CLI (restricted mode requires 2.1.248 or later)"};
    if (performance.now() >= deadline) return {available:true,version,detail:"Claude Code status timed out"};
    const auth = await runProcess([executable,"auth","status"],scratch,{timeout:remaining(),limit:32*1024,...(signal ? {signal} : {})});
    if (auth.timedOut || auth.truncated || (auth.status !== 0 && auth.status !== 1)) {
      return {available:true,version,detail:"Claude Code authentication status could not be verified"};
    }
    let status:Obj|undefined;
    try { status=object(JSON.parse(auth.stdout)); } catch { /* do not relay credentials or raw status */ }
    if (!status || typeof status.authMethod !== "string") return {available:true,version,detail:"Claude Code authentication status was not recognized"};
    if (auth.status!==0 || status.authMethod==="none" || status.loggedIn===false) {
      return {available:true,version,authenticated:false,detail:"Not authenticated for this bridge. Sign in through the official CLI with `claude auth login --console`"};
    }
    if (status.authMethod !== "api_key") {
      return {available:true,version,authenticated:false,detail:"This programmatic bridge requires Claude Console API-key authentication. Use your subscription only in the official standalone Claude Code CLI; cloud and key helpers are not enabled by this bridge"};
    }
    return {available:true,version,authenticated:true,detail:"Claude CLI reports API-key authentication; model access and quota not tested"};
  } catch {
    return {available:version!==undefined,...(version?{version}:{}),detail:signal?.aborted?"Claude Code status cancelled":"Claude Code status probe failed"};
  } finally {
    await rm(scratch,{recursive:true,force:true}).catch(()=>{});
  }
}
export async function claudeStatus(executable:string,cwd:string,signal?:AbortSignal):Promise<ExternalStatus> {
  try {
    await trustedCwd(cwd);
    return await probe(await trustedExecutable(executable),signal);
  } catch (e) {
    return {available:false,detail:e instanceof Error ? e.message : "Claude Code unavailable"};
  }
}

/** The fixed arguments intentionally never expose tool-enabling or bypass flags. */
export function claudeRunArgs(model?:string):string[] {
  if (model !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._:/\[\]-]{0,127}$/u.test(model)) throw Error("Invalid Claude Code model identifier");
  return [
    "--print","--input-format","text","--output-format","stream-json","--verbose","--include-partial-messages",
    "--permission-mode","plan","--permission-prompts","none",
    "--restricted","--safe-mode","--tools","","--disallowedTools","*",
    "--strict-mcp-config","--mcp-config",'{"mcpServers":{}}',
    "--settings",'{"disableAllHooks":true,"permissions":{"deny":["*"]}}',
    "--disable-slash-commands","--no-chrome","--no-session-persistence","--max-turns","1",
    ...(model!==undefined?["--model",model]:[]),
  ];
}

function isToolBlock(type:unknown):boolean {
  return typeof type==="string" && (type==="tool_use" || type==="tool_result" || /(?:_tool_use|_tool_result)$/u.test(type));
}
function readUsage(raw:unknown):ExternalUsage|undefined {
  const usage=object(raw);
  if (!usage || !integer(usage.input_tokens) || !integer(usage.output_tokens)) return undefined;
  // Input is reported directly; cachedInput is separately reported, not added
  // or treated as a billable estimate.
  return {input:usage.input_tokens,output:usage.output_tokens,...(integer(usage.cache_read_input_tokens)?{cachedInput:usage.cache_read_input_tokens}:{})};
}

/** Only typed, public SDK failure identifiers are interpreted. Never show
 * raw provider error text (which can include a request, account or key). */
function assistantFailure(code:unknown):string{
  switch(code){
    case "authentication_failed":return "Claude Code rejected the credential; review the account in the official CLI";
    case "billing_error":return "Claude Code reported a billing error; check billing with your provider";
    case "rate_limit":return "Claude Code reported a rate limit; Vell did not replay this request";
    case "invalid_request":return "Claude Code rejected this request; verify the chosen model and input";
    case "server_error":return "Claude Code reported a provider server error; Vell did not replay this request";
    default:return "Claude Code reported an assistant error; private details omitted";
  }
}

class StreamParser {
  private buffer = Buffer.alloc(0);
  private wireBytes = 0;
  private lineCount = 0;
  private answerBytes = 0;
  private initialized = false;
  private resultSeen = false;
  private streamed = false;
  private streamText = "";
  private reasoningReported=false;
  sessionId:string|undefined;
  summary = "";
  usage:ExternalUsage|undefined;
  constructor(private readonly emit:(event:ExternalEvent)=>void) {}
  consume(chunk:Buffer):void {
    this.wireBytes += chunk.length;
    if (this.wireBytes > LIMIT.wire) throw Error("Claude Code output exceeded limit");
    this.buffer = Buffer.concat([this.buffer,chunk]);
    for (;;) {
      const end=this.buffer.indexOf(10);
      if (end<0) {
        if (this.buffer.length > LIMIT.line) throw Error("Claude Code JSON line exceeded limit");
        return;
      }
      if (end > LIMIT.line) throw Error("Claude Code JSON line exceeded limit");
      const line=this.buffer.subarray(0,end);
      this.buffer=this.buffer.subarray(end+1);
      this.parse(line);
    }
  }
  finish():void {
    if (this.buffer.length) { this.parse(this.buffer);this.buffer=Buffer.alloc(0); }
    if (!this.initialized || !this.resultSeen) throw Error("Claude Code exited without a verified successful result");
  }
  result(exitCode:number|null):ExternalResult {
    return {ok:true,summary:this.summary,exitCode,...(this.sessionId?{sessionId:this.sessionId}:{}),...(this.usage?{usage:this.usage}:{})};
  }
  private parse(line:Buffer):void {
    if (++this.lineCount > LIMIT.lines || line.length > LIMIT.line) throw Error("Claude Code output exceeded line limit");
    let text:string;
    try { text=new TextDecoder("utf-8",{fatal:true}).decode(line); } catch { throw Error("Malformed Claude Code UTF-8 output"); }
    if (!text.trim()) return;
    let m:Obj|undefined;
    try { m=object(JSON.parse(text)); } catch { /* raw CLI output may contain account or prompt data */ }
    if (!m || typeof m.type!=="string") throw Error("Malformed Claude Code stream-json event");
    if (m.type==="system" && m.subtype==="init") {
      if (this.initialized || !validId(m.session_id)) throw Error("Invalid Claude Code session initialization");
      // Probe the real runtime, too: do not continue with fallback OAuth or
      // unexpected managed/user tools. This is detection, not OS confinement.
      if (m.apiKeySource !== "/login managed key" && m.apiKeySource !== "ANTHROPIC_API_KEY") {
        throw Error("Claude Code session did not confirm permitted API-key authentication");
      }
      if (m.permissionMode !== "plan" || !Array.isArray(m.tools) || m.tools.length ||
          !Array.isArray(m.mcp_servers) || m.mcp_servers.length ||
          !Array.isArray(m.plugins) || m.plugins.length ||
          (Array.isArray(m.skills) && m.skills.length)) {
        throw Error("Claude Code reported unexpected tools, plugins, MCP or permission mode; stopped");
      }
      this.initialized=true;
      this.sessionId=m.session_id;
      this.emit({type:"session",id:m.session_id});
      this.emit({type:"status",text:"Claude Code initialized with API-key authentication and no tools"});
      return;
    }
    if (m.type==="system" && (typeof m.subtype==="string" && /^hook_|^plugin_install$/u.test(m.subtype) ||
        m.subtype==="informational" && m.tag==="settings_not_in_effect")) {
      throw Error("Claude Code reported unexpected customization or disabled settings; stopped");
    }
    if (m.session_id!==undefined && this.sessionId!==undefined && m.session_id!==this.sessionId) {
      throw Error("Claude Code reported another session; stopped");
    }
    // Unknown status events are ignored; no raw JSON, thinking, prompt replays,
    // auth fields, hook output or tool arguments are surfaced.
    if (m.type==="stream_event") {
      if (!this.initialized || this.resultSeen || m.parent_tool_use_id!==null && m.parent_tool_use_id!==undefined) {
        throw Error("Unexpected Claude Code streaming session");
      }
      const event=object(m.event);
      if (!event) throw Error("Malformed Claude Code stream event");
      const block=object(event.content_block),delta=object(event.delta);
      if (isToolBlock(block?.type) || delta?.type==="input_json_delta") throw Error("Claude Code attempted unexpected tool activity; stopped");
      if(event.type==="message_start"){this.reasoningReported=false;this.emit({type:"status",text:"Claude Code response started"});}
      if((event.type==="content_block_start"&&block?.type==="thinking"||event.type==="content_block_delta"&&delta?.type==="thinking_delta")&&!this.reasoningReported){this.reasoningReported=true;this.emit({type:"status",text:"Claude Code reported reasoning activity"});}
      if (event.type==="content_block_delta" && delta?.type==="text_delta") {
        if (typeof delta.text!=="string") throw Error("Malformed Claude Code text delta");
        const clean=safeTerminal(delta.text);
        this.answerBytes+=byteLength(clean);
        if (this.answerBytes > LIMIT.answer) throw Error("Claude Code answer exceeded limit");
        if (clean) {this.streamed=true;this.streamText+=clean;this.emit({type:"text",text:clean});}
      }
      return;
    }
    if (m.type==="assistant" || m.type==="user") {
      const content=object(m.message)?.content;
      if (m.parent_tool_use_id!==null && m.parent_tool_use_id!==undefined ||
          Array.isArray(content) && content.some(v=>isToolBlock(object(v)?.type))) {
        throw Error("Claude Code attempted unexpected tool or subagent activity; stopped");
      }
      if(m.type==="assistant"&&!this.initialized)throw Error("Unexpected assistant message before initialization");
      if(m.type==="assistant"&&m.error!==null&&m.error!==undefined)throw Error(assistantFailure(m.error));
      if(m.type==="assistant"&&this.resultSeen)throw Error("Unexpected Claude Code assistant message after result");
      if(m.type==="assistant"&&Array.isArray(content)&&!this.streamed){
        const publicText=content.filter(v=>object(v)?.type==="text").map(v=>object(v)?.text).filter((v):v is string=>typeof v==="string").join("");
        const clean=safeTerminal(publicText);
        if(clean){if(byteLength(clean)>LIMIT.answer)throw Error("Claude Code answer exceeded limit");this.streamed=true;this.streamText=clean;this.answerBytes=byteLength(clean);this.emit({type:"text",text:clean});}
      }
      return;
    }
    if (m.type==="result") {
      if (!this.initialized || this.resultSeen || m.session_id!==this.sessionId) throw Error("Unexpected Claude Code result");
      this.resultSeen=true;
      if (m.subtype!=="success" || m.is_error!==false || typeof m.result!=="string" ||
          m.deferred_tool_use!==undefined || Array.isArray(m.permission_denials)&&m.permission_denials.length ||
          integer(m.num_turns)&&m.num_turns>1 ||
          m.stop_reason==="max_tokens" || m.stop_reason==="tool_use" || m.stop_reason==="pause_turn") {
        // SDK result text/errors can contain authentication or billing details.
        if(m.subtype==="error_max_turns")throw Error("Claude Code reached the configured turn limit; the turn is incomplete");
        if(m.subtype==="error_max_budget_usd")throw Error("Claude Code reached this run’s budget limit; this is not an account balance");
        throw Error("Claude Code reported an unsuccessful or incomplete turn");
      }
      if (byteLength(m.result)>LIMIT.answer) throw Error("Claude Code answer exceeded limit");
      const clean=safeTerminal(m.result);
      if (!clean.trim()) throw Error("Claude Code did not return an answer");
      if(this.streamed&&!clean.startsWith(this.streamText))throw Error("Claude Code revised already displayed text; stopped without replay");
      this.summary=clean;
      this.usage=readUsage(m.usage);
      // Partial text deltas are already visible; append only the result suffix
      // when the final text extends the exact stream. Final summary is canonical.
      if (!this.streamed) this.emit({type:"text",text:clean});
      else if (clean.startsWith(this.streamText)&&clean.length>this.streamText.length) {
        this.emit({type:"text",text:clean.slice(this.streamText.length)});
      }
      if (this.usage) this.emit({type:"usage",usage:this.usage});
    }
  }
}

function supervise(executable:string,args:string[],cwd:string,request:ExternalRequest,timeoutMs:number):Promise<ExternalResult> {
  return new Promise(resolve=>{
    if(request.signal?.aborted){resolve(failed("Claude Code cancelled",null,true));return;}
    const parser=new StreamParser(event=>request.onEvent?.(event));
    const child=spawn(executable,args,{cwd,env:minimalEnvironment(),shell:false,windowsHide:true,
      detached:process.platform!=="win32",stdio:["pipe","pipe","pipe"]});
    let stderrBytes=0,settled=false;
    const terminate=()=>{
      try {
        if(process.platform!=="win32"&&child.pid)process.kill(-child.pid,"SIGKILL");
        else if(child.exitCode===null&&child.signalCode===null)child.kill("SIGKILL");
      } catch { /* process may already have exited */ }
      child.stdin.destroy();child.stdout.destroy();child.stderr.destroy();
    };
    const complete=(value:ExternalResult)=>{
      if(settled)return;
      settled=true;clearTimeout(timer);
      request.signal?.removeEventListener("abort",cancel);
      resolve(value);
    };
    const abort=(reason:string,cancelled=false)=>{terminate();complete(failed(reason,null,cancelled));};
    const cancel=()=>abort("Claude Code cancelled",true);
    const timer=setTimeout(()=>abort("Claude Code timed out"),timeoutMs);
    request.signal?.addEventListener("abort",cancel,{once:true});
    child.on("error",()=>abort("Unable to start the selected Claude Code executable"));
    child.stdin.on("error",()=>{if(!settled)abort("Claude Code closed its input unexpectedly");});
    child.stdout.on("error",()=>{if(!settled)abort("Claude Code output stream failed");});
    child.stderr.on("error",()=>{if(!settled)abort("Claude Code error stream failed");});
    child.stderr.on("data",(chunk:Buffer)=>{
      stderrBytes+=chunk.length;
      if(!settled&&stderrBytes>LIMIT.stderr)abort("Claude Code stderr exceeded limit");
    });
    child.stdout.on("data",(chunk:Buffer)=>{
      if(settled)return;
      try{parser.consume(chunk);}
      catch(e){abort(e instanceof Error?e.message:"Claude Code output processing failed");}
    });
    child.on("close",(code)=>{
      if(settled)return;
      if(code!==0){complete(failed("Claude Code exited unsuccessfully (check supported CLI version and Console sign-in)",code));return;}
      try {parser.finish();complete(parser.result(code));}
      catch(e){complete(failed(e instanceof Error?e.message:"Claude Code result was incomplete",code));}
    });
    if (request.signal?.aborted) {cancel();return;}
    child.stdin.end(request.prompt,"utf8");
  });
}

export async function runClaude(request:ExternalRequest):Promise<ExternalResult> {
  if(request.signal?.aborted)return failed("Claude Code cancelled",null,true);
  try {
    if(typeof request.prompt!=="string"||!request.prompt.trim()||request.prompt.includes("\0")||
        byteLength(request.prompt)>LIMITS.promptBytes) return failed("Invalid or oversized Claude Code prompt");
    const timeoutMs=managedGenerationLimit(request.timeoutMs);
    if(timeoutMs<100)return failed("Invalid Claude Code timeout");
    const args=claudeRunArgs(request.model);
    const cwd=await trustedCwd(request.cwd),executable=await trustedExecutable(request.executable);
    const deadline=performance.now()+timeoutMs;
    request.onEvent?.({type:"status",text:"Checking installed Claude Code and API-key authentication"});
    const status=await probe(executable,request.signal,deadline);
    if(request.signal?.aborted)return failed("Claude Code cancelled",null,true);
    if(!status.available||status.authenticated!==true)return failed(status.detail);
    const remaining=Math.floor(deadline-performance.now());
    if(remaining<=0)return failed("Claude Code timed out");
    request.onEvent?.({type:"status",text:"Launching restricted Claude Code; account usage may incur charges"});
    return await supervise(executable,args,cwd,request,remaining);
  }catch(e){
    if(request.signal?.aborted)return failed("Claude Code cancelled",null,true);
    return failed(e instanceof Error?e.message:"Claude Code bridge failed");
  }
}
