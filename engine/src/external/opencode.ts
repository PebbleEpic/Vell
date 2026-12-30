/** ACP v1 bridge for the official installed OpenCode CLI. The executable and
 * its project/global configuration are trusted by the user, not sandboxed.
 * Only explicit, per-request allow_once decisions are sent by this client. */
import {spawn,type ChildProcessWithoutNullStreams} from "node:child_process";
import {lstat,realpath,mkdtemp,rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {byteLength,safeTerminal,boundedText} from "../core/limits.js";
import {runProcess} from "../tools/process.js";
import {standaloneEnvironment} from "./standalone.js";
import type {ExternalRequest,ExternalResult,ExternalStatus,ExternalUsage} from "./types.js";
type Obj=Record<string,unknown>;
const obj=(x:unknown):Obj|undefined=>x!==null&&typeof x==="object"&&!Array.isArray(x)?x as Obj:undefined;
const str=(x:unknown):x is string=>typeof x==="string";
const id=(x:unknown):x is string=>str(x)&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u.test(x);
const count=(x:unknown):x is number=>typeof x==="number"&&Number.isSafeInteger(x)&&x>=0;
const wireId=(x:unknown):x is string|number=>id(x)||count(x);
const limits={wire:4*1024*1024,line:1024*1024,frames:8192,answer:128*1024,stderr:128*1024,permission:12*1024,requests:128,tools:256,timeout:120_000,maxTimeout:300_000};
const errorText=(raw:unknown):string=>{
 const e=obj(raw);return e?.code===-32000||obj(e?.data)?.errorName==="auth_required"?"OpenCode authentication required; run vell auth login opencode, then retry":"OpenCode ACP request failed"+(typeof e?.code==="number"?" (code "+e.code+")":"");
};
const failed=(reason:string,exitCode:number|null=null,cancelled=false):ExternalResult=>({ok:false,summary:"",exitCode,reason,...(cancelled?{cancelled:true}:{})});
function knownSecret(text:string):boolean{return Object.entries(process.env).some(([k,v])=>/(?:_API_KEY|_AUTH_TOKEN|_ACCESS_TOKEN|_SECRET|_TOKEN)$/u.test(k)&&!!v&&v.length>=8&&text.includes(v));}
/** Metadata only: never promote raw tool input/output, raw command strings,
 * diffs, file contents or opaque extras into the transcript. The path is
 * agent-reported, not independently verified. */
const toolKinds:Readonly<Record<string,string>>={read:"Read",edit:"Edit",delete:"Delete",move:"Move",search:"Search",execute:"Run",think:"Tool",fetch:"Fetch",switch_mode:"Mode",other:"Tool"};
function metadataString(raw:unknown,max=512):string|undefined{
 if(!str(raw)||!raw.trim()||/[\p{Cc}\p{Cf}]/u.test(raw)||safeTerminal(raw)!==raw||knownSecret(raw)||/(?:authorization[:=]|bearer\s|(?:api[_-]?key|password|secret|access[_-]?token)\s*[:=]|(?:sk-|ghp_|gho_|github_pat_|xox[baprs]-)[A-Za-z0-9_-]{12,})/iu.test(raw))return;
 return boundedText(raw.trim(),max);
}
function toolMetadata(call:Obj,status:string):{name:string;target?:string;detail:string}{
 const kind=str(call.kind)&&Object.hasOwn(toolKinds,call.kind)?call.kind:"other";
 const name=toolKinds[kind]??"Tool",input=obj(call.rawInput);
 const locations=Array.isArray(call.locations)?call.locations.slice(0,8).map(obj):[];
 const paths:string[]=[];
 const add=(value:unknown,line?:unknown)=>{const file=metadataString(value);if(!file||/^\w+:\/\//u.test(file)||file.includes("?")||file.includes("#"))return;const entry=file+(count(line)?":"+line:"");if(!paths.includes(entry)&&paths.length<8)paths.push(entry);};
 for(const location of locations)add(location?.path,location?.line);
 if(["read","edit","delete","move","search"].includes(kind))for(const key of ["filePath","file_path","path","directory","filename","file","source","destination"])add(input?.[key]);
 if(kind==="execute")add(input?.cwd??input?.workdir);
 const title=kind!=="execute"&&kind!=="think"?metadataString(call.title,144):undefined;
 const usefulTitle=title&&title.toLowerCase()!==kind&&title.toLowerCase()!==name.toLowerCase()&&title!=="OpenCode tool"&&!paths.includes(title)?title:undefined;
 const target=paths[0]??usefulTitle;
 const detail=["OpenCode · agent-reported "+kind+" tool","Status: "+status,...(usefulTitle?["Title: "+usefulTitle]:[]),...(paths.length?paths.map(p=>"Location: "+p):["Location: not provided by OpenCode"]),...(count(input?.offset)?["Offset: "+input.offset]:[]),...(count(input?.limit)?["Limit: "+input.limit]:[]),"Raw input and output are not displayed. This is bounded metadata, not independently verified evidence."].join("\n");
 return {name,...(target?{target}:{}),detail:boundedText(detail,4096)};
}
async function validate(executable:string,cwd:string):Promise<[string,string]>{
 if(!path.isAbsolute(executable)||!path.isAbsolute(cwd)||safeTerminal(executable)!==executable||/[\p{Cc}\p{Cf}]/u.test(executable))throw Error("Select a trusted absolute installed OpenCode executable");
 const exe=await realpath(executable),root=await realpath(cwd);
 if(!(await lstat(exe)).isFile()||!(await lstat(root)).isDirectory()||(process.platform==="win32"&&path.extname(exe).toLowerCase()!==".exe"))throw Error("OpenCode requires a regular installed executable and workspace; Windows shell wrappers are unsupported");
 return [exe,root];
}
export async function opencodeStatus(executable:string,cwd:string,signal?:AbortSignal):Promise<ExternalStatus>{
 let scratch:string|undefined;
 try{
  const [exe]=await validate(executable,cwd);scratch=await mkdtemp(path.join(os.tmpdir(),"vell-opencode-status-"));
  const version=await runProcess([exe,"--version"],scratch,{timeout:10_000,limit:4096,...(signal?{signal}:{})});
  const match=/^(\d{1,5}\.\d{1,5}\.\d{1,5})(?:[-+][A-Za-z0-9.-]{1,40})?$/u.exec(version.stdout.trim());
  if(version.status!==0||version.timedOut||version.truncated||!match)return {available:false,detail:"OpenCode version could not be verified"};
  return {available:true,version:match[1]!,detail:"Installed version verified; ACP/auth/model access not yet checked. Sign in through vell auth login opencode."};
 }catch{return {available:false,detail:signal?.aborted?"OpenCode status cancelled":"OpenCode status unavailable"};}
 finally{if(scratch)await rm(scratch,{recursive:true,force:true}).catch(()=>{});}
}

type Pending={resolve:(value:Obj)=>void;reject:(error:Error)=>void};
type ConfigOption={id:string;current?:string;values:{id:string;label?:string}[]};
function configOption(raw:unknown,key:string):ConfigOption|undefined{
 if(!Array.isArray(raw))return;
 const opt=raw.map(obj).find(v=>v?.id===key&&v.type==="select");
 if(!opt||!Array.isArray(opt.options))return;
 const values:{id:string;label?:string}[]=[];const seen=new Set<string>();
 const collect=(entries:unknown[],depth=0)=>{if(depth>1)return;for(const value of entries.slice(0,1024)){
  const x=obj(value);if(!x)continue;
  if(Array.isArray(x.options)){collect(x.options,depth+1);continue;}
  if(str(x.value)&&x.value.length<=512&&safeTerminal(x.value)===x.value&&!/[\p{Cc}\p{Cf}]/u.test(x.value)&&!seen.has(x.value)&&values.length<1024){
   seen.add(x.value);values.push({id:x.value,...(str(x.name)?{label:boundedText(safeTerminal(x.name),256)}:{})});
  }
 }};
 collect(opt.options);
 return {id:key,...(str(opt.currentValue)?{current:opt.currentValue}:{}),values};
}
class ACP {
 private buf=Buffer.alloc(0);private seen=0;private frames=0;private stderr=0;private next=0;
 private pending=new Map<number,Pending>();private serverIds=new Set<string>();private toolCalls=new Map<string,Obj>();private safeToolMetadata=new Map<string,ReturnType<typeof toolMetadata>>();
 private permissionIds=new Map<string,string|number>();private permissionQueue=Promise.resolve();private permissionCount=0;private activePermissions=0;
 private stopped:Error|undefined;private closed=false;private prompting=false;private replaying=false;
 private sessionId:string|undefined;private sessionConfig:unknown;private answer="";private answerBytes=0;
 private readonly abort=new AbortController();private readonly closePromise:Promise<number|null>;
 private readonly timer:ReturnType<typeof setTimeout>;private readonly onAbort:()=>void;
 private finished=false;private cancelled=false;private timedOut=false;
 constructor(private readonly child:ChildProcessWithoutNullStreams,private readonly request:ExternalRequest,timeout:number){
  this.closePromise=new Promise(resolve=>child.once("close",(code)=>{this.closed=true;if(this.buf.length&&!this.stopped)this.fail(Error("Incomplete OpenCode ACP frame"));if(!this.finished)this.fail(Error("OpenCode exited before verified completion"));resolve(code);}));
  child.once("error",()=>this.fail(Error("Could not start configured OpenCode executable")));
  child.stdin.on("error",()=>{if(!this.finished)this.fail(Error("OpenCode ACP input closed"));});
  child.stdout.on("data",(chunk:Buffer)=>{try{this.consume(chunk)}catch(e){this.fail(e instanceof Error?e:Error("Malformed OpenCode ACP output"));}});
  child.stderr.on("data",(chunk:Buffer)=>{this.stderr+=chunk.length;if(this.stderr>limits.stderr)this.fail(Error("OpenCode diagnostic output exceeded limit"));});
  this.onAbort=()=>{this.cancelled=true;this.cancel("Cancelled by user");};
  request.signal?.addEventListener("abort",this.onAbort,{once:true});
  this.timer=setTimeout(()=>{this.timedOut=true;this.cancel("OpenCode ACP time limit reached");},timeout);
  if(request.signal?.aborted)this.onAbort();
 }
 private fail(e:Error):void{
  if(this.stopped)return;this.stopped=e;this.abort.abort();
  for(const p of this.pending.values())p.reject(e);this.pending.clear();
 }
 private send(value:Obj):void{
  if(this.closed||this.child.stdin.destroyed)throw Error("OpenCode ACP input closed");
  const line=JSON.stringify({jsonrpc:"2.0",...value})+"\n";
  if(byteLength(line)>limits.line||this.child.stdin.writableLength>limits.line)throw Error("OpenCode ACP request exceeded limit");
  this.child.stdin.write(line);
 }
 private call(method:string,params:Obj):Promise<Obj>{
  if(this.stopped)return Promise.reject(this.stopped);
  const reqId=++this.next;
  return new Promise((resolve,reject)=>{this.pending.set(reqId,{resolve,reject});try{this.send({id:reqId,method,params});}catch(e){this.pending.delete(reqId);reject(e);}});
 }
 private cancel(reason:string):void{
  for(const [key,reqId] of this.permissionIds){try{this.send({id:reqId,result:{outcome:{outcome:"cancelled"}}});}catch{}this.permissionIds.delete(key);}
  if(this.sessionId&&this.prompting)try{this.send({method:"session/cancel",params:{sessionId:this.sessionId}});}catch{}
  this.fail(Error(reason));
 }
 private consume(chunk:Buffer):void{
  if(this.stopped)return;
  this.seen+=chunk.length;if(this.seen>limits.wire)throw Error("OpenCode ACP output exceeded limit");
  this.buf=Buffer.concat([this.buf,chunk]);
  for(;;){
   const end=this.buf.indexOf(10);if(end<0){if(this.buf.length>limits.line)throw Error("OpenCode ACP frame exceeded limit");return;}
   if(end>limits.line||++this.frames>limits.frames)throw Error("OpenCode ACP frame limit exceeded");
   const line=this.buf.subarray(0,end);this.buf=this.buf.subarray(end+1);
   let parsed:unknown;
   try{const text=new TextDecoder("utf-8",{fatal:true}).decode(line);if(!text.trim())continue;parsed=JSON.parse(text);}catch{throw Error("Malformed OpenCode ACP JSON frame");}
   const m=obj(parsed);if(!m||m.jsonrpc!=="2.0")throw Error("Invalid OpenCode ACP message");
   if(str(m.method)){
    if(m.id!==undefined){if(!wireId(m.id))throw Error("Invalid ACP request identifier");this.serverRequest(m.id,m.method,m.params);}
    else if(m.method==="session/update")this.update(m.params);
    continue;
   }
   if(!count(m.id)||!(this.pending.has(m.id))||((m.result===undefined)===(m.error===undefined)))throw Error("Unexpected OpenCode ACP response");
   const p=this.pending.get(m.id)!;this.pending.delete(m.id);
   if(m.error!==undefined)p.reject(Error(errorText(m.error)));
   else{const result=obj(m.result);if(!result){p.reject(Error("Invalid OpenCode ACP result"));throw Error("Invalid OpenCode ACP result");}p.resolve(result);}
  }
 }
 private serverRequest(reqId:string|number,method:string,raw:unknown):void{
  const key=typeof reqId+":"+reqId;if(this.serverIds.has(key)||this.serverIds.size>=limits.requests)throw Error("Repeated or excessive ACP server requests");
  this.serverIds.add(key);
  if(method!=="session/request_permission"){
   this.send({id:reqId,error:{code:-32601,message:"Client callback not supported"}});return;
  }
  if(++this.permissionCount>limits.requests)throw Error("External permission limit exceeded");
  // Serialise human decisions, even if OpenCode emits concurrent requests.
  this.activePermissions++;this.permissionIds.set(key,reqId);
  this.permissionQueue=this.permissionQueue.then(async()=>{
   const p=obj(raw),call=obj(p?.toolCall);
   const options=Array.isArray(p?.options)?p.options.map(obj):[];
   const once=options.filter(x=>x?.kind==="allow_once"&&id(x.optionId));
   const reject=options.filter(x=>x?.kind==="reject_once"&&id(x.optionId));
   const allIds=options.map(x=>x?.optionId);
   const safeReject=reject.length===1&&allIds.length<=16&&allIds.every(id)&&new Set(allIds).size===allIds.length;
   let accepted=false;
   const prior=call&&id(call.toolCallId)?this.toolCalls.get(call.toolCallId):undefined;
   const full=call?{...prior,...call}:undefined;
   let detail=full?JSON.stringify(full,null,2):"";
   const valid=!!full&&this.prompting&&p?.sessionId===this.sessionId&&id(full.toolCallId)&&
     (full.rawInput!==undefined&&full.rawInput!==null||Array.isArray(full.locations)&&full.locations.length>0||Array.isArray(full.content)&&full.content.length>0)&&
     once.length===1&&safeReject&&byteLength(detail)<=limits.permission&&safeTerminal(detail)===detail&&!knownSecret(detail);
   if(valid&&this.request.approve&&!this.abort.signal.aborted){
    const risk=full!.kind==="read"||full!.kind==="search"?"read":full!.kind==="edit"||full!.kind==="delete"||full!.kind==="move"?"write":"execute";
    try{accepted=await this.request.approve({title:"OpenCode requests permission once",risk,detail:"Agent-supplied operation (not independently verified):\n"+detail},this.abort.signal);}catch{accepted=false;}
   }
   if(this.closed||!this.permissionIds.has(key))return;
   this.permissionIds.delete(key);
   const outcome=this.abort.signal.aborted||!this.prompting||!safeReject?{outcome:"cancelled"}: {outcome:"selected",optionId:accepted&&valid?once[0]!.optionId:reject[0]!.optionId};
   try{this.send({id:reqId,result:{outcome}});}catch(e){this.fail(Error("OpenCode permission response failed"));}
  }).catch(()=>this.fail(Error("OpenCode permission handling failed"))).finally(()=>{this.activePermissions--;});
 }
 private update(raw:unknown):void{
  const p=obj(raw),u=obj(p?.update);if(!p||!u||!id(p.sessionId)||!str(u.sessionUpdate))throw Error("Malformed ACP update");
  if(this.sessionId&&p.sessionId!==this.sessionId)throw Error("OpenCode reported an unrelated session");
  if(this.replaying)return; // session/load can replay the entire saved history
  if(u.sessionUpdate==="config_option_update"){this.sessionConfig=u.configOptions;this.emitModels();return;}
  if(!this.prompting)return;
  if(u.sessionUpdate==="agent_message_chunk"){
   const content=obj(u.content);if(content?.type!=="text"||!str(content.text))return;
   // Child transcript chunks are not merged into the parent response.
   if(obj(u._meta)?.["opencode/child-session"]!==undefined)return;
   this.answerBytes+=byteLength(content.text);if(this.answerBytes>limits.answer)throw Error("OpenCode answer exceeded limit");
   this.answer+=content.text;this.request.onEvent?.({type:"text",text:content.text});return;
  }
  if(u.sessionUpdate==="tool_call"||u.sessionUpdate==="tool_call_update"){
   if(!id(u.toolCallId))throw Error("Invalid ACP tool call identifier");
   if(!this.safeToolMetadata.has(u.toolCallId)&&this.safeToolMetadata.size>=limits.tools)throw Error("OpenCode tool limit exceeded");
   const old=this.toolCalls.get(u.toolCallId),merged={...old,...u};
   // Retain only the bounded operation preview, not arbitrary tool output.
   delete merged.rawOutput;
   if(byteLength(JSON.stringify(merged))<=limits.permission)this.toolCalls.set(u.toolCallId,merged);
   else this.toolCalls.delete(u.toolCallId);
   const state=merged.status==="completed"||merged.status==="failed"||merged.status==="pending"||merged.status==="in_progress"?merged.status:undefined;
   const status=state==="completed"?"completed":state==="failed"?"failed":"started";
   const prior=this.safeToolMetadata.get(u.toolCallId),statusLabel=state??"unspecified";
   const metadata=prior&&!merged.kind&&!merged.title&&!merged.rawInput&&!merged.locations?{...prior,detail:prior.detail.replace(/^Status: .*$/mu,"Status: "+statusLabel)}:toolMetadata(merged,statusLabel);
   this.safeToolMetadata.set(u.toolCallId,metadata);
   this.request.onEvent?.({type:"tool",id:u.toolCallId,...metadata,...(state?{state}:{}),status});
  }
  // No agent_thought_chunk, raw tool output, debug metadata or private reasoning.
 }
 private emitModels():void{
  const models=configOption(this.sessionConfig,"model"),efforts=configOption(this.sessionConfig,"effort");
  if(models)this.request.onEvent?.({type:"models",models:models.values,...(models.current?{currentModel:models.current}:{}),...(efforts?{efforts:efforts.values,...(efforts.current?{currentEffort:efforts.current}:{})}:{})});
 }
 async run(cwd:string):Promise<ExternalResult>{
  let result:ExternalResult;
  try{
   const initialization=await this.call("initialize",{protocolVersion:1,clientCapabilities:{fs:{readTextFile:false,writeTextFile:false},terminal:false},clientInfo:{name:"vell",version:"1"}});
   if(initialization.protocolVersion!==1)throw Error("OpenCode did not negotiate ACP protocol v1");
   const caps=obj(initialization.agentCapabilities);
   const setup={cwd,mcpServers:[],additionalDirectories:[]};
   let session:Obj;
   if(this.request.sessionId){
    if(!id(this.request.sessionId))throw Error("Invalid OpenCode continuation session");
    this.sessionId=this.request.sessionId;
    if(obj(obj(caps?.sessionCapabilities)?.resume))session=await this.call("session/resume",{...setup,sessionId:this.sessionId});
    else if(caps?.loadSession===true){this.replaying=true;session=await this.call("session/load",{...setup,sessionId:this.sessionId});this.replaying=false;}
    else throw Error("This OpenCode installation does not support continuation; start a new session explicitly");
    if(session.sessionId!==undefined&&session.sessionId!==this.sessionId)throw Error("OpenCode resumed an unexpected session");
   }else{
    session=await this.call("session/new",setup);if(!id(session.sessionId))throw Error("OpenCode did not return a session identifier");this.sessionId=session.sessionId;
   }
   this.sessionConfig=session.configOptions??this.sessionConfig;this.request.onEvent?.({type:"session",id:this.sessionId});this.emitModels();
   for(const [key,value] of [["model",this.request.model],["effort",this.request.effort]] as const){
    if(value===undefined)continue;const option=configOption(this.sessionConfig,key);
    if(!option?.values.some(v=>v.id===value))throw Error("OpenCode did not advertise requested "+key+"; choose its default or an advertised value");
    if(option.current!==value){
     const changed=await this.call("session/set_config_option",{sessionId:this.sessionId,configId:key,value});
     this.sessionConfig=changed.configOptions;if(configOption(this.sessionConfig,key)?.current!==value)throw Error("OpenCode did not confirm requested "+key);
     this.emitModels();
    }
   }
   this.request.onEvent?.({type:"status",text:"Connected to OpenCode ACP; external permissions and account apply"});
   this.prompting=true;
   const answer=await this.call("session/prompt",{sessionId:this.sessionId,prompt:[{type:"text",text:this.request.prompt}]});
   this.prompting=false;
   if(this.activePermissions>0)throw Error("OpenCode ended with unresolved permission requests");
   if(answer.stopReason==="cancelled"){this.cancelled=true;throw Error("OpenCode cancelled the turn");}
   if(answer.stopReason!=="end_turn")throw Error("OpenCode stopped before completing the turn");
   const raw=obj(answer.usage);const usage:ExternalUsage|undefined=raw&&count(raw.inputTokens)&&count(raw.outputTokens)?{input:raw.inputTokens,output:raw.outputTokens}:undefined;
   if(usage)this.request.onEvent?.({type:"usage",usage});
   result={ok:true,summary:this.answer,exitCode:null,sessionId:this.sessionId,...(usage?{usage}:{})};
  }catch(e){if(this.prompting)this.cancel("OpenCode turn stopped");result=failed(this.timedOut?"OpenCode ACP time limit reached":this.cancelled?"Cancelled":e instanceof Error?e.message:"OpenCode ACP failed",null,this.cancelled);}
  finally{this.finished=true;this.abort.abort();clearTimeout(this.timer);this.request.signal?.removeEventListener("abort",this.onAbort);}
  // Closing stdin is the documented ACP shutdown. Give cancellation a short
  // grace period, then terminate only this child if still alive. No global PID
  // search, no claim of killing grandchildren or providing OS confinement.
  if(!this.closed)this.child.stdin.end();
  const wait=(ms:number)=>Promise.race([this.closePromise,new Promise<undefined>(resolve=>setTimeout(resolve,ms))]);
  let code=await wait(800);
  if(code===undefined){this.child.kill("SIGTERM");code=await wait(500);}
  if(code===undefined){this.child.kill("SIGKILL");code=await wait(500);}
  if(code===undefined){this.child.stdout.destroy();this.child.stderr.destroy();this.child.unref();return failed("OpenCode process cleanup could not be confirmed",null,this.cancelled);}
  if(result.ok&&(code!==0||this.stopped))return failed("OpenCode exited abnormally after the response",code,this.cancelled);
  return {...result,exitCode:code};
 }
}
export async function runOpenCode(request:ExternalRequest):Promise<ExternalResult>{
 const timeout=request.timeoutMs??limits.timeout;
 if(!Number.isSafeInteger(timeout)||timeout<1||timeout>limits.maxTimeout||!request.prompt.trim()||byteLength(request.prompt)>16*1024)return failed("Invalid OpenCode ACP bounds");
 if(request.signal?.aborted)return failed("Cancelled before launch",null,true);
 try{
  const [exe,cwd]=await validate(request.executable,request.cwd);
  const child=spawn(exe,["acp"],{cwd,env:standaloneEnvironment(),shell:false,windowsHide:true,stdio:["pipe","pipe","pipe"]});
  return await new ACP(child,request,timeout).run(cwd);
 }catch{return failed("OpenCode ACP launch failed",null,!!request.signal?.aborted);}
}
