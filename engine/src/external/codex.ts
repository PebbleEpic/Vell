import {managedGenerationLimit} from "./deadline.js";
import {spawn} from "node:child_process";
import {realpath,stat,access} from "node:fs/promises";
import {constants} from "node:fs";
import path from "node:path";
import {minimalEnvironment,runProcess} from "../tools/process.js";
import {asObject,safeTerminal,byteLength} from "../core/limits.js";
import type {ExternalRequest,ExternalResult,ExternalStatus,ExternalUsage,ExternalEvent} from "./types.js";

const MAX_STREAM=2*1024*1024, MAX_FRAME=256*1024, MAX_EVENTS=1024, MAX_TEXT=64*1024;
const CONTROL=/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;
const MODEL=/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/u;
const ID=/^[A-Za-z0-9_.:-]{1,128}$/u;

async function checked(executable:string,cwd:string):Promise<{executable:string;cwd:string}>{
  const localAbsolute=(s:string)=>path.isAbsolute(s)&&!CONTROL.test(s)&&!s.startsWith("//")&&!s.startsWith("\\\\")&&(process.platform!=="win32"||/^[A-Za-z]:[\\/]/u.test(s));
  if(!localAbsolute(executable)||!localAbsolute(cwd))throw Error("Codex requires an absolute local executable and workspace directory");
  const root=await realpath(cwd);const file=await realpath(executable);
  if(!localAbsolute(root)||!localAbsolute(file))throw Error("Codex requires local resolved paths");
  const relation=path.relative(root,file);
  if(relation===""||(!relation.startsWith(".."+path.sep)&&relation!==".."&&!path.isAbsolute(relation)))throw Error("Codex executable must be installed outside the workspace");
  if(!(await stat(root)).isDirectory()||!(await stat(file)).isFile())throw Error("Codex executable or workspace is invalid");
  if(process.platform==="win32"&&!file.toLowerCase().endsWith(".exe"))throw Error("Use the installed native Codex .exe on Windows");
  await access(file,constants.X_OK);
  return {executable:file,cwd:root};
}

/** Fixed documented exec flags. No caller-controlled switches, extra shell, trust, or elevation. */
export function codexExecArgs(model?:string):string[]{
  if(model!==undefined&&!MODEL.test(model))throw Error("Invalid Codex model identifier");
  return ["exec","--json","--sandbox","read-only","--ephemeral","--ignore-user-config",
    "--no-subagents","--web-search","disabled","--disable","hooks","--disable","apps","--disable","plugins","--disable","multi_agent_v2",
    "-c",'approval_policy="never"',"--skip-git-repo-check",...(model?["--model",model]:[]),"-"];
}
/** Only for explicit user invocation; Vell never reads or supplies login credentials. */
export function codexLoginArgs(deviceAuth=false):string[]{return deviceAuth?["login","--device-auth"]:["login"];}

function stop(child:ReturnType<typeof spawn>):void{
  try{if(process.platform!=="win32"&&child.pid)process.kill(-child.pid,"SIGKILL");else child.kill("SIGKILL");}catch{}
  child.stdin?.destroy();child.stdout?.destroy();child.stderr?.destroy();child.unref();
}

function processExitOnly(executable:string,args:string[],cwd:string,signal?:AbortSignal):Promise<number|null>{
  if(signal?.aborted)return Promise.resolve(null);
  return new Promise(resolve=>{
    const child=spawn(executable,args,{cwd,env:minimalEnvironment(),shell:false,windowsHide:true,detached:process.platform!=="win32",stdio:"ignore"});
    let done=false;
    const settle=(code:number|null)=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener("abort",cancel);resolve(code);};
    const cancel=()=>{stop(child);settle(null);};
    const timer=setTimeout(cancel,5000);
    signal?.addEventListener("abort",cancel,{once:true});
    child.once("error",()=>settle(null));child.once("close",code=>settle(code));
  });
}

export async function codexStatus(executable:string,cwd:string,signal?:AbortSignal):Promise<ExternalStatus>{
  try{
    const config=await checked(executable,cwd);
    const r=await runProcess([config.executable,"--version"],config.cwd,{timeout:5000,limit:4096,...(signal?{signal}:{})});
    if(r.status!==0||r.truncated||r.timedOut)return {available:false,detail:"Codex version check failed"};
    const m=/^(?:codex(?:-cli)?)[ \t]+([0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9.-]+)?)$/u.exec(r.stdout.trim());
    if(!m?.[1])return {available:false,detail:"Installed executable did not report a recognized Codex CLI version"};
    // Do not capture login output: some versions include credential-identifying text.
    const code=await processExitOnly(config.executable,["login","status"],config.cwd,signal);
    if(code===0)return {available:true,version:m[1],authenticated:true,detail:"Codex reports credentials present; account eligibility and allowance are not verified"};
    if(code===1)return {available:true,version:m[1],authenticated:false,detail:"Codex did not report credentials; complete official codex login yourself"};
    return {available:true,version:m[1],detail:"Codex login status unavailable"};
  }catch{return {available:false,detail:"Codex executable/status unavailable"};}
}

type ParserState={thread?:string;started:boolean;completed:boolean;summary:string;fallback:string;usage?:ExternalUsage;finalSeen:boolean;events:number;finishedIds:Set<string>;activeIds:Set<string>;publicText:Map<string,{text:string;phase:unknown}>};
class CodexProtocolError extends Error {}

function protocol(condition:unknown):asserts condition{
  if(!condition)throw new CodexProtocolError("Malformed or incompatible Codex JSON event");
}
function count(value:unknown):number{
  protocol(typeof value==="number"&&Number.isSafeInteger(value)&&value>=0);return value;
}
function parseUsage(value:unknown):ExternalUsage{
  const r=asObject(value),input=count(r.input_tokens),output=count(r.output_tokens);
  if(r.cached_input_tokens===undefined)return {input,output};
  const cachedInput=count(r.cached_input_tokens);protocol(cachedInput<=input);
  return {input,output,cachedInput};
}

function consumeEvent(raw:unknown,state:ParserState,emit:(event:ExternalEvent)=>void):void{
  if(++state.events>MAX_EVENTS)throw new CodexProtocolError("Codex JSON event limit exceeded");
  const event=asObject(raw);
  if(event.type==="error"||event.type==="turn.failed")throw new CodexProtocolError("Codex reported a failed turn; provider details were not exposed");
  protocol(!state.completed);
  if(event.type==="thread.started"){
    protocol(!state.thread&&!state.started&&typeof event.thread_id==="string"&&ID.test(event.thread_id));
    state.thread=event.thread_id;emit({type:"session",id:event.thread_id});return;
  }
  if(event.type==="turn.started"){
    protocol(state.thread&&!state.started);state.started=true;emit({type:"status",text:"Codex turn started"});return;
  }
  protocol(state.started&&state.thread);
  if(event.type==="turn.completed"){
    state.usage=parseUsage(event.usage);
    protocol(state.activeIds.size===0&&state.publicText.size===0);
    state.completed=true;emit({type:"usage",usage:state.usage});return;
  }
  if(event.type!=="item.started"&&event.type!=="item.updated"&&event.type!=="item.completed")throw new CodexProtocolError("Unknown Codex event type; update Vell before using this CLI release");
  const item=asObject(event.item),phase=event.type;
  protocol(typeof item.id==="string"&&ID.test(item.id)&&typeof item.type==="string"&&!state.finishedIds.has(item.id));
  if(phase==="item.started"){protocol(!state.activeIds.has(item.id));state.activeIds.add(item.id);}
  if(phase==="item.completed"){state.activeIds.delete(item.id);state.finishedIds.add(item.id);}
  switch(item.type){
    case "agent_message":{
      protocol(typeof item.text==="string"&&byteLength(item.text)<=MAX_TEXT);
      // Public assistant messages may be delivered as cumulative item
      // snapshots or only as completed items. Never simulate missing deltas.
      const text=safeTerminal(item.text),kind=item.phase??null;
      if(kind!==null&&kind!=="final_answer"&&kind!=="commentary")throw new CodexProtocolError("Unknown Codex message phase");
      const previous=state.publicText.get(item.id);
      protocol(!previous||previous.phase===kind);
      if(previous&&!text.startsWith(previous.text))throw new CodexProtocolError("Codex revised an already streamed message; stopped without replay");
      const suffix=text.slice(previous?.text.length??0);
      if(suffix)emit({type:"text",text:suffix,id:item.id});
      if(phase==="item.completed"){
        state.publicText.delete(item.id);
        if(text.trim()&&kind==="final_answer"){state.summary=text;state.finalSeen=true;}
        else if(text.trim()&&kind===null)state.fallback=text;
      }else state.publicText.set(item.id,{text,phase:kind});
      break;
    }
    case "command_execution":{
      protocol(typeof item.status==="string"&&["in_progress","completed","failed","declined"].includes(item.status));
      if(phase==="item.started")emit({type:"tool",name:"Codex shell command",id:item.id,status:"started"});
      if(phase==="item.completed")emit({type:"tool",name:"Codex shell command",id:item.id,status:item.status==="completed"&&item.exit_code===0?"completed":"failed"});
      break;
    }
    case "reasoning":
      if(phase==="item.started"||phase==="item.completed")emit({type:"status",text:"Codex reported reasoning activity"});
      break;
    case "todo_list": case "plan_update":
      emit({type:"status",text:"Codex reported plan activity"});
      break;
    case "function_call_output":
      if(phase==="item.completed")emit({type:"status",text:"Codex returned a function result (details omitted)"});
      break;
    case "tool_call":
      if(phase==="item.started")emit({type:"tool",name:"Codex tool (details omitted)",id:item.id,status:"started"});
      // Generic tool items do not include a trusted success/failure field.
      if(phase==="item.completed")emit({type:"status",text:"Codex finished a tool event; outcome not reported"});
      break;
    case "error":
      if(phase==="item.completed")emit({type:"status",text:"Codex reported a non-terminal error/warning (details omitted)"});
      break;
    case "file_change":case "mcp_tool_call":case "web_search":case "hook_prompt":case "collab_tool_call":case "sub_agent_activity":
      throw new CodexProtocolError("Codex reported a capability outside the requested read-only integration; effects may already have occurred");
    default:throw new CodexProtocolError("Unknown Codex item type; update Vell before using this CLI release");
  }
}

export async function runCodex(request:ExternalRequest):Promise<ExternalResult>{
  const result:ExternalResult={ok:false,summary:"",exitCode:null};
  if(request.signal?.aborted)return {...result,cancelled:true,reason:"Codex request cancelled"};
  let config:{executable:string;cwd:string},args:string[];
  let timeout:number;
  try{
    if(typeof request.prompt!=="string"||!request.prompt.trim()||byteLength(request.prompt)>MAX_TEXT||request.prompt.includes("\0"))throw Error("Invalid Codex prompt");
    timeout=managedGenerationLimit(request.timeoutMs);if(timeout<100)throw Error("Invalid Codex timeout");
    args=codexExecArgs(request.model);
    config=await checked(request.executable,request.cwd);
  }catch(e){return {...result,reason:e instanceof Error&&/^(?:Invalid Codex|Use the installed|Codex requires|Codex executable)/u.test(e.message)?e.message:"Codex executable or workspace unavailable"};}
  if(request.signal?.aborted)return {...result,cancelled:true,reason:"Codex request cancelled"};
  return new Promise(resolve=>{
    const child=spawn(config.executable,args,{cwd:config.cwd,env:minimalEnvironment(),shell:false,windowsHide:true,detached:process.platform!=="win32",stdio:["pipe","pipe","pipe"]});
    const state:ParserState={started:false,completed:false,summary:"",fallback:"",finalSeen:false,events:0,finishedIds:new Set(),activeIds:new Set(),publicText:new Map()};
    let buffer=Buffer.alloc(0),bytes=0,done=false;
    const emit=(event:ExternalEvent)=>{try{request.onEvent?.(event);}catch{throw new CodexProtocolError("Codex event consumer failed");}};
    const finish=(exitCode:number|null,reason?:string,cancelled=false)=>{
      if(done)return;done=true;clearTimeout(timer);request.signal?.removeEventListener("abort",cancel);
      const summary=state.finalSeen?state.summary:state.fallback;
      const ok=exitCode===0&&!reason&&state.completed&&summary.trim().length>0;
      resolve({ok,summary,exitCode,...(ok?{}:{reason:reason??"Codex exited without a completed turn and final answer"}),...(state.thread?{sessionId:state.thread}:{}),...(state.usage?{usage:state.usage}:{}),...(cancelled?{cancelled:true}:{})});
    };
    const fail=(reason:string,cancelled=false)=>{if(done)return;stop(child);finish(null,reason,cancelled);};
    const cancel=()=>fail("Codex request cancelled; child effects may already have occurred",true);
    const timer=setTimeout(()=>fail("Codex request timed out; child effects may already have occurred"),timeout);
    request.signal?.addEventListener("abort",cancel,{once:true});
    const bounded=(n:number)=>{bytes+=n;if(bytes>MAX_STREAM){fail("Codex process output exceeds byte limit");return false;}return !done;};
    const parseLine=(line:Buffer)=>{
      if(line.length>MAX_FRAME)throw new CodexProtocolError("Codex JSON line exceeds byte limit");
      if(line.length===0)throw new CodexProtocolError("Empty Codex JSON line");
      const text=new TextDecoder("utf-8",{fatal:true}).decode(line);
      consumeEvent(JSON.parse(text),state,emit);
    };
    child.stdout.on("data",(data:Buffer)=>{
      if(!bounded(data.length))return;
      buffer=Buffer.concat([buffer,data]);
      try{
        let at:number;
        while((at=buffer.indexOf(10))>=0){parseLine(buffer.subarray(0,at));buffer=buffer.subarray(at+1);if(done)return;}
        if(buffer.length>MAX_FRAME)throw new CodexProtocolError("Codex JSON line exceeds byte limit");
      }catch(e){fail(e instanceof CodexProtocolError?e.message:"Malformed Codex JSON stream");}
    });
    child.stderr.on("data",(data:Buffer)=>{bounded(data.length);}); // Never expose diagnostic text or credentials.
    child.stdout.on("error",()=>fail("Codex output stream failed"));
    child.stderr.on("error",()=>fail("Codex diagnostic stream failed"));
    child.stdin.on("error",()=>fail("Codex input stream failed"));
    child.once("error",()=>fail("Cannot start Codex executable"));
    child.once("close",(code)=>{
      if(done)return;
      try{if(buffer.length)parseLine(buffer);}
      catch(e){finish(code,e instanceof CodexProtocolError?e.message:"Malformed Codex JSON stream");return;}
      finish(code,code!==0?"Codex process exited unsuccessfully; diagnostic details omitted":undefined);
    });
    child.stdin.end(request.prompt,"utf8");
  });
}
