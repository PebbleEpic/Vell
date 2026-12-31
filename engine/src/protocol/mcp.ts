import {spawn, type ChildProcessWithoutNullStreams} from "node:child_process";
import {constants as fsConstants} from "node:fs";
import {access, lstat, mkdir, open, realpath, rename, unlink} from "node:fs/promises";
import {randomUUID} from "node:crypto";
import os from "node:os";
import path from "node:path";
import {minimalEnvironment} from "../tools/process.js";
import {asObject} from "../core/limits.js";

import {McpLineFramer} from "./mcp-framer.js";
import {MCP_MODERN,requestMeta,modernComplete,modernDiscover,modernError} from "./mcp-modern.js";

const FRAME_BYTES = 256 * 1024;
const TRAFFIC_BYTES = 2 * 1024 * 1024;
const CONFIG_BYTES = 256 * 1024;
const MAX_SERVERS = 32;
const MAX_TOOLS = 100;
const MAX_PAGES = 10;
const MAX_MESSAGES = 256;
const DEFAULT_TIMEOUT = 15000;
const CONNECTION_TIMEOUT = 45000;
const VERSIONS = new Set(["2025-11-25", "2025-06-18", "2025-03-26"]);
const NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/u;
const TOOL = /^[A-Za-z0-9_.-]{1,128}$/u;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;
const boundedString=(value:unknown,limit:number):value is string=>typeof value==="string"&&Buffer.byteLength(value)<=limit;
const own=(value:object,key:string)=>Object.hasOwn(value,key);
const inside=(root:string,target:string)=>{const rel=path.relative(root,target);return rel===""||(!rel.startsWith(".."+path.sep)&&rel!==".."&&!path.isAbsolute(rel));};

export type McpServerConfig = {name:string; command:string; args:string[]};
export type McpTool = {name:string; description?:string; inputSchema:Record<string,unknown>};
export type McpToolResult = {isError:boolean; content:{type:"text";text:string}[]; structuredContent?:unknown; omittedContent:number};
export type McpOptions = {timeoutMs?:number; signal?:AbortSignal};

export function validateMcpConfig(value:unknown):McpServerConfig {
  const x=asObject(value);
  if(Object.keys(x).some(k=>!["name","command","args"].includes(k))||
    typeof x.name!=="string"||!NAME.test(x.name)||
    !boundedString(x.command,4096)||!path.isAbsolute(x.command)||/^(?:\\\\|\/\/)/u.test(x.command)||
    (process.platform==="win32"&&!/^[A-Za-z]:[\\/]/u.test(x.command))||CONTROL.test(x.command)||
    !Array.isArray(x.args)||x.args.length>128||x.args.some(a=>!boundedString(a,4096)||CONTROL.test(a))||
    Buffer.byteLength(JSON.stringify(x.args))>32*1024) throw Error("Invalid MCP server configuration; use a named absolute executable and bounded argv");
  return {name:x.name,command:x.command,args:(x.args as string[]).slice()};
}

async function readConfigs(file:string):Promise<McpServerConfig[]> {
  let st;
  try{st=await lstat(file);}catch(e){if((e as NodeJS.ErrnoException).code==="ENOENT")return [];throw e;}
  if(!st.isFile()||st.isSymbolicLink()||st.nlink>1||st.size>CONFIG_BYTES)throw Error("Unsafe MCP configuration file");
  const f=await open(file,fsConstants.O_RDONLY|(fsConstants.O_NOFOLLOW??0));
  try {
    const s=await f.stat();
    if(s.dev!==st.dev||s.ino!==st.ino||!s.isFile()||s.nlink>1||s.size>CONFIG_BYTES)throw Error("MCP configuration changed");
    const buf=Buffer.alloc(CONFIG_BYTES+1);let n=0;
    while(n<buf.length){const r=await f.read(buf,n,buf.length-n,n);if(!r.bytesRead)break;n+=r.bytesRead;}
    if(n>CONFIG_BYTES)throw Error("MCP configuration exceeds byte limit");
    let body:Record<string,unknown>;
    try{body=asObject(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(buf.subarray(0,n))));}catch{throw Error("Invalid MCP configuration format");}
    if(body.version!==1||!Array.isArray(body.servers)||body.servers.length>MAX_SERVERS)throw Error("Invalid MCP configuration format");
    const list=body.servers.map(validateMcpConfig);
    if(new Set(list.map(s=>s.name.toLowerCase())).size!==list.length)throw Error("Duplicate MCP server name");
    return list;
  } finally {await f.close();}
}

/** Global, user-managed configuration only. Never consult project .mcp.json files. */
export class McpStore {
  private constructor(readonly directory:string, private readonly file:string) {}
  static async open(workspace:string,configDir=process.env.VELL_MCP_CONFIG_DIR??path.join(os.homedir(),".vell","config")):Promise<McpStore>{
    const root=await realpath(workspace);
    if(!path.isAbsolute(configDir)||inside(root,path.resolve(configDir)))throw Error("MCP configuration must be outside the workspace");
    let ancestor=path.resolve(configDir);const missing:string[]=[];
    for(;;){
      try{await lstat(ancestor);break;}catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT")throw e;}
      const parent=path.dirname(ancestor);if(parent===ancestor)throw Error("MCP configuration parent does not exist");
      missing.unshift(path.basename(ancestor));ancestor=parent;
    }
    const target=path.resolve(await realpath(ancestor),...missing);
    if(inside(root,target))throw Error("MCP configuration must be outside the workspace");
    await mkdir(configDir,{recursive:true,mode:0o700});
    const st=await lstat(configDir);
    if(!st.isDirectory()||st.isSymbolicLink())throw Error("Unsafe MCP configuration directory");
    const dir=await realpath(configDir);
    if(inside(root,dir))throw Error("MCP configuration must be outside the workspace");
    return new McpStore(dir,path.join(dir,"mcp.json"));
  }
  async list():Promise<McpServerConfig[]>{return await readConfigs(this.file);}
  async get(name:string):Promise<McpServerConfig>{
    if(!NAME.test(name))throw Error("Invalid MCP server name");
    const found=(await this.list()).find(x=>x.name===name);
    if(!found)throw Error("MCP server is not configured");
    return found;
  }
  private async mutate(fn:(servers:McpServerConfig[])=>McpServerConfig[]):Promise<void>{
    const lock=path.join(this.directory,".mcp.lock");
    let f;
    try{f=await open(lock,"wx",0o600);}catch(e){if((e as NodeJS.ErrnoException).code==="EEXIST")throw Error("MCP configuration is locked by another process");throw e;}
    const tmp=path.join(this.directory,".mcp-"+randomUUID()+".tmp");
    try{
      const updated=fn(await this.list());
      if(updated.length>MAX_SERVERS)throw Error("MCP server limit reached");
      const data=JSON.stringify({version:1,servers:updated},null,2)+"\n";
      if(Buffer.byteLength(data)>CONFIG_BYTES)throw Error("MCP configuration exceeds byte limit");
      const out=await open(tmp,"wx",0o600);
      try{await out.writeFile(data,"utf8");await out.sync();}finally{await out.close();}
      await rename(tmp,this.file);
    }finally{await unlink(tmp).catch(()=>{});await f.close();await unlink(lock).catch(()=>{});}
  }
  async add(config:McpServerConfig):Promise<void>{
    const validated=validateMcpConfig(config);
    await this.mutate(list=>{
      if(list.some(s=>s.name.toLowerCase()===validated.name.toLowerCase()))throw Error("MCP server already configured; remove it first");
      return [...list,validated].sort((a,b)=>a.name.localeCompare(b.name));
    });
  }
  async remove(name:string):Promise<void>{
    if(!NAME.test(name))throw Error("Invalid MCP server name");
    await this.mutate(list=>{if(!list.some(s=>s.name===name))throw Error("MCP server is not configured");return list.filter(s=>s.name!==name);});
  }
  async doctor():Promise<{name:string;executableAvailable:boolean}[]>{
    return Promise.all((await this.list()).map(async s=>{
      try{const canonical=await realpath(s.command);const info=await lstat(canonical);if(!info.isFile())throw Error("not executable");await access(canonical,fsConstants.X_OK);return {name:s.name,executableAvailable:true};}
      catch{return {name:s.name,executableAvailable:false};}
    }));
  }
}

type Pending={id:number;method:string;resolve:(value:unknown)=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>;abort:()=>void};
class ProbeTimeout extends Error {}
class RpcError extends Error {constructor(readonly code:number){super("MCP server returned JSON-RPC error "+code);}}

export class McpClient {
  private readonly child:ChildProcessWithoutNullStreams;
  private readonly timeoutMs:number;
  private readonly signal:AbortSignal|undefined;
  private pending:Pending|undefined;
  private sequence=0;
  private readonly framer=new McpLineFramer(FRAME_BYTES);
  private timedOutProbeId:number|undefined;
  private era:"probe"|"legacy"|"modern"="probe";
  private bytes=0;
  private sentBytes=0;
  private messages=0;
  private failure:Error|undefined;
  private closing=false;
  private exited=false;
  private readonly exitPromise:Promise<void>;
  private knownTools=new Map<string,McpTool>();
  private catalogueChanged=false;
  private toolCapability=false;
  protocolVersion="";
  private constructor(config:McpServerConfig,cwd:string,opts:McpOptions){
    const valid=validateMcpConfig(config);
    const timeout=opts.timeoutMs??DEFAULT_TIMEOUT;
    if(!Number.isSafeInteger(timeout)||timeout<100||timeout>60000)throw Error("Invalid MCP timeout");
    this.timeoutMs=timeout;const deadline=AbortSignal.timeout(CONNECTION_TIMEOUT);
    this.signal=opts.signal?AbortSignal.any([deadline,opts.signal]):deadline;
    if(this.signal?.aborted)throw Error("MCP operation cancelled");
    this.child=spawn(valid.command,valid.args,{cwd,env:minimalEnvironment(),shell:false,detached:process.platform!=="win32",windowsHide:true,stdio:["pipe","pipe","pipe"]});
    this.exitPromise=new Promise(resolve=>{this.child.once("close",()=>{this.exited=true;resolve();});});
    this.child.on("error",()=>this.fail(Error("MCP server could not start")));
    this.child.on("close",()=>{if(!this.closing)this.fail(Error("MCP server exited unexpectedly; outcome may be unknown"));});
    this.child.stdin.on("error",()=>{if(!this.closing)this.fail(Error("MCP stdin failed; outcome may be unknown"));});
    this.child.stdout.on("error",()=>this.fail(Error("MCP stdout failed")));
    this.child.stderr.on("error",()=>this.fail(Error("MCP stderr failed")));
    this.child.stdout.on("data",(data:Buffer)=>this.consume(data));
    this.child.stderr.on("data",(data:Buffer)=>this.count(data.length));
  }
  static async connect(config:McpServerConfig,cwd:string,opts:McpOptions={}):Promise<McpClient>{
    const client=new McpClient(config,cwd,opts);
    try{
      // One child per explicit launch. A silent pre-initialize legacy server is
      // probed briefly on this same pipe; an effect is never sent twice.
      try {
        const res=await client.request("server/discover",{_meta:requestMeta()});
        client.toolCapability=modernDiscover(res);
        client.protocolVersion=MCP_MODERN; client.era="modern";
        return client;
      } catch(e) {
        if (!(e instanceof ProbeTimeout) && !(e instanceof RpcError && !modernError(e.code))) throw e;
      }
      client.era="legacy";
      const res=asObject(await client.request("initialize",{protocolVersion:"2025-11-25",capabilities:{},clientInfo:{name:"vell-mcp",version:"2"}}));
      if(typeof res.protocolVersion!=="string"||!VERSIONS.has(res.protocolVersion))throw Error("Unsupported MCP protocol version");
      const caps=asObject(res.capabilities), server=asObject(res.serverInfo);
      if(typeof server.name!=="string"||typeof server.version!=="string")throw Error("Invalid MCP server identity");
      client.protocolVersion=res.protocolVersion;
      if(own(caps,"tools")){asObject(caps.tools);client.toolCapability=true;}
      client.write({jsonrpc:"2.0",method:"notifications/initialized"});
      return client;
    }catch(e){await client.close();throw e;}
  }
  private count(size:number):boolean{
    this.bytes+=size;
    if(this.bytes>TRAFFIC_BYTES){this.fail(Error("MCP traffic exceeds byte limit"));return false;}
    return !this.failure;
  }
  private consume(data:Buffer):void{
    if(this.closing||!this.count(data.length))return;
    try{
      this.framer.feed(data,line=>{
        if(this.failure)throw this.failure;
        if(++this.messages>MAX_MESSAGES)throw Error("MCP message limit exceeded");
        const decoded=new TextDecoder("utf-8",{fatal:true}).decode(line);
        this.receive(asObject(JSON.parse(decoded)));
      });
    }catch(e){this.fail(e instanceof Error&&e.message.startsWith("MCP ")?e:Error("Malformed MCP message"));}
  }
  private receive(msg:Record<string,unknown>):void{
    if(msg.jsonrpc!=="2.0")throw Error("MCP message lacks JSON-RPC 2.0");
    if(own(msg,"method")){
      if(typeof msg.method!=="string"||own(msg,"result")||own(msg,"error"))throw Error("MCP malformed request");
      if(own(msg,"id")){
        if(this.era!=="legacy")throw Error("MCP server request forbidden without a legacy handshake");
        const id=msg.id;if(typeof id!=="string"&&typeof id!=="number")throw Error("MCP invalid server request ID");
        if(msg.method==="ping")this.write({jsonrpc:"2.0",id,result:{}});
        else this.write({jsonrpc:"2.0",id,error:{code:-32601,message:"Method not supported"}});
      }else{
        if(msg.method==="notifications/tools/list_changed"){this.catalogueChanged=true;this.knownTools.clear();}
        if(msg.method==="notifications/cancelled"){
          const params=asObject(msg.params);
          if(this.pending&&params.requestId===this.pending.id)this.fail(Error("MCP server cancelled request; outcome may be unknown"));
        }
      }
      return;
    }
    // A delayed legacy error for an expired discovery probe can race with
    // initialize. Only drop that exact non-modern error, once. A late modern
    // success or modern error invalidates the legacy assumption: stop.
    if(this.timedOutProbeId!==undefined && msg.id===this.timedOutProbeId){
      this.timedOutProbeId=undefined;
      const e=own(msg,"error") && !own(msg,"result") ? asObject(msg.error) : undefined;
      if(e && Number.isSafeInteger(e.code) && typeof e.message==="string" && !modernError(e.code as number))return;
      throw Error("MCP late discovery response conflicts with legacy negotiation");
    }
    if(!this.pending||msg.id!==this.pending.id||own(msg,"result")===own(msg,"error"))throw Error("MCP unexpected or malformed response");
    if(own(msg,"error")){
      const e=asObject(msg.error);
      if(typeof e.code!=="number"||!Number.isInteger(e.code)||typeof e.message!=="string")throw Error("MCP malformed error");
      this.settle(undefined,new RpcError(e.code));return;
    }
    this.settle(msg.result);
  }
  private write(value:unknown):void{
    if(this.failure||this.closing)throw this.failure??Error("MCP connection closed");
    const data=JSON.stringify(value)+"\n",length=Buffer.byteLength(data);
    this.sentBytes+=length;
    if(length>FRAME_BYTES||this.sentBytes>TRAFFIC_BYTES)throw Error("MCP outbound message exceeds byte limit");
    this.child.stdin.write(data,(e)=>{if(e&&!this.closing)this.fail(Error("MCP write failed; outcome may be unknown"));});
  }
  private settle(result?:unknown,error?:Error):void{
    const p=this.pending;if(!p)return;this.pending=undefined;
    clearTimeout(p.timer);this.signal?.removeEventListener("abort",p.abort);
    if(error)p.reject(error);else p.resolve(result);
  }
  private fail(error:Error):void{
    if(this.failure)return;this.failure=error;this.settle(undefined,error);
    this.child.stdin.destroy();
    this.terminate("SIGKILL");
  }
  private terminate(signal:NodeJS.Signals):void{
    try {if(this.child.pid&&process.platform!=="win32")process.kill(-this.child.pid,signal);else if(!this.exited)this.child.kill(signal);}catch{}
  }
  private request(method:string,params:Record<string,unknown>={}):Promise<unknown>{
    if(this.failure||this.closing)return Promise.reject(this.failure??Error("MCP connection closed"));
    if(this.pending)return Promise.reject(Error("Concurrent MCP requests are not supported"));
    if(this.signal?.aborted)return Promise.reject(Error("MCP operation cancelled"));
    return new Promise((resolve,reject)=>{
      const id=++this.sequence;
      const stop=(reason:string)=>{
        if(!this.pending||this.pending.id!==id)return;
        if(method==="server/discover" && reason==="request timed out"){
          this.timedOutProbeId=id;
          this.settle(undefined,new ProbeTimeout("MCP discovery timed out"));
          return;
        }
        if(method!=="initialize"){
          try{this.write({jsonrpc:"2.0",method:"notifications/cancelled",params:{requestId:id,reason}});}catch{}
        }
        // Do not retry effects on timeout/cancel. The wrapper closes the process.
        this.settle(undefined,Error("MCP "+reason+"; outcome may be unknown"));
        this.failure=Error("MCP "+reason);
      };
      const abort=()=>stop("request cancelled");
      const timer=setTimeout(()=>stop("request timed out"),method==="server/discover"?Math.min(1500,this.timeoutMs):this.timeoutMs);
      this.pending={id,method,resolve,reject,timer,abort};
      this.signal?.addEventListener("abort",abort,{once:true});
      try{this.write({jsonrpc:"2.0",id,method,params:this.era==="modern"?{...params,_meta:requestMeta()}:params});}catch(e){this.fail(e instanceof Error?e:Error("MCP write failed"));}
    });
  }
  async listTools():Promise<McpTool[]>{
    if(!this.toolCapability)throw Error("MCP server did not advertise tools");
    const found=new Map<string,McpTool>(),cursors=new Set<string>();
    let cursor:string|undefined;
    this.catalogueChanged=false;this.knownTools.clear();
    for(let page=0;page<MAX_PAGES;page++){
      const result=asObject(await this.request("tools/list",cursor!==undefined?{cursor}:{}));
      if(this.era==="modern")modernComplete(result,true);
      if(!Array.isArray(result.tools))throw Error("Invalid MCP tool catalogue");
      for(const raw of result.tools){
        const t=asObject(raw),schema=asObject(t.inputSchema);
        if(typeof t.name!=="string"||!TOOL.test(t.name)||found.has(t.name)||schema.type!=="object"||
          (t.description!==undefined&&!boundedString(t.description,4096))||Buffer.byteLength(JSON.stringify(schema))>32*1024)throw Error("Invalid or duplicate MCP tool definition");
        const tool={name:t.name,inputSchema:schema,...(typeof t.description==="string"?{description:t.description}:{})};
        found.set(t.name,tool);if(found.size>MAX_TOOLS)throw Error("MCP tool catalogue exceeds limit");
      }
      if(result.nextCursor===undefined){
        if(this.catalogueChanged)throw Error("MCP tool catalogue changed while listing; inspect again");
        this.knownTools=found;return [...found.values()].map(t=>structuredClone(t));
      }
      if(!boundedString(result.nextCursor,1024)||!result.nextCursor||cursors.has(result.nextCursor))throw Error("Invalid MCP pagination cursor");
      cursor=result.nextCursor;cursors.add(cursor);
    }
    throw Error("MCP tool catalogue exceeds page limit");
  }
  async callTool(name:string,args:Record<string,unknown>):Promise<McpToolResult>{
    if(this.catalogueChanged||!this.knownTools.has(name))throw Error("MCP tool must be discovered on this connection before invocation");
    asObject(args);
    if(Buffer.byteLength(JSON.stringify(args))>32*1024)throw Error("MCP arguments exceed byte limit");
    const result=asObject(await this.request("tools/call",{name,arguments:args}));
    if(this.era==="modern")modernComplete(result,false);
    if(!Array.isArray(result.content)||result.content.length>128||(result.isError!==undefined&&typeof result.isError!=="boolean"))throw Error("Malformed MCP tool result");
    const content:McpToolResult["content"]=[];let omittedContent=0;
    for(const raw of result.content){
      const block=asObject(raw);
      if(block.type==="text"&&typeof block.text==="string")content.push({type:"text",text:block.text});
      else if(typeof block.type==="string")omittedContent++;
      else throw Error("Malformed MCP content block");
    }
    return {isError:result.isError===true,content,omittedContent,...(result.structuredContent!==undefined?{structuredContent:this.era==="modern"?result.structuredContent:asObject(result.structuredContent)}:{})};
  }
  async close():Promise<void>{
    if(this.closing)return;this.closing=true;
    this.settle(undefined,Error("MCP connection closed; outcome may be unknown"));
    this.child.stdin.end();
    const pause=async(ms:number)=>{let timer:ReturnType<typeof setTimeout>|undefined;try{await Promise.race([this.exitPromise,new Promise<void>(resolve=>{timer=setTimeout(resolve,ms);})]);}finally{if(timer)clearTimeout(timer);}};
    await pause(300);
    if(!this.exited){this.terminate("SIGTERM");await pause(300);}
    if(!this.exited){this.terminate("SIGKILL");await pause(300);}
    this.child.stdout.destroy();this.child.stderr.destroy();this.child.stdin.destroy();
    this.child.unref();
  }
}

/** The caller must obtain explicit approval BEFORE this launches a process. */
export async function withMcpServer<T>(config:McpServerConfig,cwd:string,opts:McpOptions,fn:(client:McpClient)=>Promise<T>):Promise<T>{
  const client=await McpClient.connect(config,cwd,opts);
  try{return await fn(client);}finally{await client.close();}
}
