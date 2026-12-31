import type {Approve,ChangePreview,ToolCall,ToolSchema,Mode} from "../core/types.js";
import {asObject,boundedText,byteLength,LIMITS,stringField} from "../core/limits.js";
import {lstat} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {Workspace,replaceUnique} from "./workspace.js";
import type {runProcess} from "./process.js";
import type {RepositoryIndex} from "./repository-index.js";
import type {LspRequest} from "../protocol/lsp.js";
import {dependencySchemas} from "./dependency-graph-schema.js";
import type {CheckpointJournal} from "./checkpoint.js";
import {modeApproval,normalizeMode,toolsForMode} from "../core/mode-policy.js";
import {gitSchemas} from "./git-schema.js";
import {webSchemas} from "./web-schema.js";
import {changeSetSchema} from "./change-set-schema.js";
import {probePolicyNamespace,policyStateBase} from "../policy/probe.js";
import {freezeCanonicalSchema} from "../core/immutable-schema.js";
import {DELEGATE_ROLES} from "../core/delegation.js";
const S=(description:string)=>({type:"string",description});
const schema=(name:string,description:string,properties:Record<string,unknown>,required:string[]):ToolSchema=>({name,description,parameters:{type:"object",properties,required,additionalProperties:false}});
export const schemas:ToolSchema[]=[
  schema("update_plan","Track your own task plan. Status is your report, not proof of completion.",{items:{type:"array",maxItems:20,items:{type:"object",properties:{id:{type:"string"},title:{type:"string"},status:{type:"string",enum:["pending","active","done","blocked"]}},required:["id","title","status"],additionalProperties:false}}},["items"]),
  schema("delegate","Start a bounded isolated read-only specialist using the current provider. Requires approval and may incur model usage.",{role:{type:"string",enum:DELEGATE_ROLES},task:S("Focused task with relevant context, 8 KiB max")},["role","task"]),
  schema("delegate_parallel","Schedule independent read-only specialist jobs in a bounded DAG. Each content read requires approval. Additional provider requests may incur cost.",{jobs:{type:"array",minItems:1,maxItems:4,items:{type:"object",properties:{id:S("Unique job ID"),role:{type:"string",enum:DELEGATE_ROLES},task:S("Focused task"),dependsOn:{type:"array",items:{type:"string"},maxItems:3}},required:["id","role","task"],additionalProperties:false}},concurrency:{type:"integer",minimum:1,maximum:3}},["jobs"]),
  schema("apply_patch","Apply several unique non-overlapping exact replacements to one existing file after complete review.",{path:S("Project-relative file"),hunks:{type:"array",minItems:1,maxItems:16,items:{type:"object",properties:{old:S("Exact original fragment"),new:S("Replacement text")},required:["old","new"],additionalProperties:false}}},["path","hunks"]),
  schema("mcp_list","List tools on an explicitly user-configured local MCP server. Launches an approved executable with OS permissions.",{server:S("Configured server name")},["server"]),
  schema("mcp_call","Call a discovered tool on a user-configured local MCP server. Explicit execution permission required.",{server:S("Configured server"),tool:S("Discovered tool name"),arguments:{type:"object"}},["server","tool","arguments"]),
  schema("lsp_query","Inspect symbols, locations, references, implementation, type definition, hover or diagnostics using an explicitly configured local language server. Requires launch approval.",{path:S("Project-relative file"),action:{type:"string",enum:["symbols","definition","type-definition","implementation","references","hover","diagnostics"]},line:{type:"integer",minimum:0},character:{type:"integer",minimum:0},includeDeclaration:{type:"boolean",description:"References only; default true. False requests usages only."}},["path","action"]),
  schema("search_repository","Find file paths and heuristic declaration hints; refreshes bounded incremental index after user approval.",{query:S("Nonempty search"),directory:S("Project-relative directory or ."),kind:{type:"string",enum:["file","symbol","all"]}},["query","directory","kind"]),
  schema("get_plan","Read the current agent-reported plan.",{},[]),
  schema("project_brief","Retrieve task-relevant bounded project evidence after read approval, including scoped guidance as untrusted reference data. Exact excerpts are not executed.",{query:S("Focused project question or file path")},["query"]),
  schema("inspect_project","Inspect bounded root manifests, declared dependencies and candidate verification commands after read approval. Does not execute anything.",{},[]),
  schema("list_files","List safe project files and folders.",{path:S("Project-relative directory or .")},["path"]),
  schema("read_file","Read bounded UTF-8 project file with approval. For large files or targeted context, supply inclusive one-based startLine and endLine (max 200 lines).",{path:S("Project-relative file"),startLine:{type:"integer",minimum:1,maximum:2000000},endLine:{type:"integer",minimum:1,maximum:2000000}},["path"]),
  schema("search_text","Search literal text in bounded project tree with approval.",{path:S("Directory or ."),query:S("Literal search query")},["path","query"]),
  schema("edit_file","Replace one unique exact text fragment with approval.",{path:S("File"),old:S("Exact old text"),new:S("Replacement")},["path","old","new"]),
  schema("write_file","Create or replace a bounded UTF-8 file with approval.",{path:S("File"),content:S("Full replacement text")},["path","content"]),
  schema("make_directory","Create one absent directory with existing parent, after approval.",{path:S("Directory name")},["path"]),
  schema("run_command","Run explicit argv in project root. Full OS permissions, no shell by default, explicit approval.",{argv:{type:"array",items:{type:"string"},minItems:1,maxItems:128}},["argv"]),
  changeSetSchema,
  ...dependencySchemas,
  ...gitSchemas,
  ...webSchemas,
];
for(const definition of schemas)freezeCanonicalSchema(definition);
Object.freeze(schemas);
export type ToolResult={status:"ok"|"denied"|"error"|"cancelled";content:string};
/** Tool results must be byte-bounded without splitting UTF-8 or JSON. The
 * core boundedText helper is intended for display, not structured protocol data. */
function outputText(s:string,limit=LIMITS.toolOutputBytes):string{
  const bytes=Buffer.from(s);if(bytes.length<=limit)return s;
  const mark="\n[output truncated]";let end=Math.max(0,limit-byteLength(mark));
  while(end>0&&(bytes[end]!&0xc0)===0x80)end--;
  return bytes.subarray(0,end).toString("utf8")+mark;
}
function redactValue(value:unknown,redact:(s:string)=>string,depth=0):unknown{
  if(depth>64)throw Error("Tool result nesting exceeds redaction limit");
  if(typeof value==="string")return redact(value);
  if(Array.isArray(value))return value.map(v=>redactValue(v,redact,depth+1));
  if(value&&typeof value==="object"){
    const result:Record<string,unknown>=Object.create(null) as Record<string,unknown>;
    for(const [key,v] of Object.entries(value)){const safe=redact(key);if(Object.hasOwn(result,safe))throw Error("Tool result redaction would collide keys");result[safe]=redactValue(v,redact,depth+1);}
    return result;
  }
  return value;
}
function jsonResult(value:unknown,redact:(s:string)=>string,fields:string[]=[],status:ToolResult["status"]="ok"):ToolResult{
  const sanitized=redactValue(value,redact),raw=JSON.stringify(sanitized);
  if(typeof raw==="string"&&byteLength(raw)<=LIMITS.toolOutputBytes)return {status,content:raw};
  if(sanitized&&typeof sanitized==="object"&&!Array.isArray(sanitized)){
    const copy=sanitized as Record<string,unknown>;
    // Keep complete rows, retain their actual shape and explicitly mark
    // omitted rows. Never emit a corrupt prefix of a serialized object.
    copy.truncated=true;
    for(;;){
      const candidate=JSON.stringify(copy);
      if(byteLength(candidate)<=LIMITS.toolOutputBytes)return {status,content:candidate};
      const key=fields.filter(k=>Array.isArray(copy[k])&&(copy[k] as unknown[]).length>0)
        .sort((a,b)=>byteLength(JSON.stringify(copy[b]))-byteLength(JSON.stringify(copy[a])))[0];
      if(!key)break;
      const rows=copy[key] as unknown[];copy[key]=rows.slice(0,Math.floor(rows.length/2));
    }
  }
  return {status:"error",content:JSON.stringify({error:"Tool output exceeds display limit; the operation may have executed. Inspect a narrower result rather than assuming failure or retrying an effect.",truncated:true})};
}
function commandResult(value:Awaited<ReturnType<typeof runProcess>>,redact:(s:string)=>string,failure?:string):ToolResult{
  const data={...value,stdout:redact(value.stdout),stderr:redact(value.stderr),...(failure?{error:outputText(redact(failure),1024)}:{})};
  let body=JSON.stringify(data);
  // Escape-heavy output may fit the raw process cap but exceed the JSON
  // result cap. Retain exit status and flags while shortening text safely.
  while(byteLength(body)>LIMITS.toolOutputBytes){
    const field=byteLength(data.stdout)>=byteLength(data.stderr)?"stdout":"stderr";
    const points=Array.from(data[field]);
    if(!points.length)break;
    data[field]=points.slice(0,Math.floor(points.length/2)).join("");data.truncated=true;body=JSON.stringify(data);
  }
  return {status:data.termination.reason==="cancelled"?"cancelled":data.status===0&&!data.timedOut&&!data.truncated&&!data.cleanupUnconfirmed&&!failure&&data.termination.reason==="completed"?"ok":"error",content:body};
}
class PolicyChangedError extends Error{}
const denied=():ToolResult=>({status:"denied",content:"Action denied by user. Do not retry or bypass."});
function reviewable(s:string):boolean {
  return !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(s)&&!/\r(?!\n)/u.test(s);
}
const indexes=new WeakMap<Workspace,RepositoryIndex>();
export class Registry{
  private mode:Mode="code";
  constructor(readonly workspace:Workspace,private readonly approve:Approve,private readonly redact:(s:string)=>string,private readonly checkpoints?:CheckpointJournal){}
  setMode(mode:Mode):void{this.mode=normalizeMode(mode);}
  redactText(s:string){return this.redact(s);}
  redactArguments(s:string){try{return JSON.stringify(redactValue(JSON.parse(s),this.redact));}catch{return "[invalid or unreviewable arguments omitted]";}}
  async approveDelegation(role:string,task:string,signal?:AbortSignal,jobs=1):Promise<boolean>{
    return await this.approve({title:"Delegate "+role,detail:"Read-only specialist work, up to "+(4*jobs)+" additional model requests. Each content read still requires approval. Task:\n"+this.redact(task),risk:"read"},signal)&&!signal?.aborted;
  }
  private async policyGate(call:ToolCall):Promise<{blocked:ToolResult|null;review:boolean}>{
    const base=policyStateBase();
    if(await probePolicyNamespace(base)==="absent")return {blocked:null,review:false};
    const {loadProjectPolicy}=await import("../policy/index.js");
    const policy=await loadProjectPolicy(this.workspace,base);
    const decision=policy.decide(call.name,call.arguments);
    const blocked=decision.action==="deny";
    if(this.checkpoints?.persistent&&!(await policy.recordDecision(call.name,decision,blocked?"not-executed":decision.action==="review"?"review-requested":"unknown")))
      return {blocked:{status:"denied",content:"Project policy audit unavailable; no operation executed."},review:false};
    return {blocked:blocked?{status:"denied",content:"Project policy denied this tool; no operation executed."}:null,review:decision.action==="review"};
  }
  /** Re-read policy following a human approval; a new denial is not covered
   * by the preceding approval and must never execute. */
  async recheckApprovedPolicy(call:ToolCall):Promise<ToolResult|null>{
    await this.workspace.verifyRoot();
    const current=await this.policyGate(call);
    return current.blocked;
  }
  private approvalFor(call:ToolCall):Approve{
    return async(request,signal)=>{
      const yes=await this.approve(request,signal);
      if(!yes||signal?.aborted)return false;
      const blocked=await this.recheckApprovedPolicy(call);
      if(blocked)throw new PolicyChangedError(blocked.content);
      return !signal?.aborted;
    };
  }
  async reviewSpecialPolicy(call:ToolCall,signal:AbortSignal,onPhase:(phase:"awaiting_approval"|"running",detail:string)=>void,alreadyReviewed=false):Promise<ToolResult|null>{
    if(signal.aborted)return {status:"cancelled",content:"Cancelled before execution"};
    await this.workspace.verifyRoot();
    const gate=await this.policyGate(call);if(gate.blocked)return gate.blocked;
    if(gate.review&&!alreadyReviewed){
      onPhase("awaiting_approval","Project policy review");
      const yes=await this.approve({title:"Project policy: "+call.name,detail:this.redactArguments(call.arguments),risk:"read"},signal);
      if(signal.aborted)return {status:"cancelled",content:"Cancelled before execution"};
      if(!yes)return denied();
      const blocked=await this.recheckApprovedPolicy(call);if(blocked)return blocked;
    }
    return null;
  }
  async invoke(call:ToolCall,signal?:AbortSignal,onPhase:(phase:"awaiting_approval"|"running",detail:string,change?:ChangePreview)=>void=()=>{},forceReview=false):Promise<ToolResult>{
    let effectStarted=false;
    try{
      if(signal?.aborted)return {status:"cancelled",content:"Cancelled before execution"};
      if(byteLength(call.arguments)>LIMITS.promptBytes)throw Error("Tool arguments too large");
      const a=asObject(JSON.parse(call.arguments));
      const definition=schemas.find(x=>x.name===call.name);if(!definition)throw Error("Unknown tool");
      if(!toolsForMode(this.mode,schemas).some(x=>x.name===call.name))throw Error("Tool unavailable in this mode");
      const properties=asObject(definition.parameters.properties);
      if(Object.keys(a).some(k=>!Object.hasOwn(properties,k)))throw Error("Unknown tool argument");
      const required=definition.parameters.required;if(Array.isArray(required)&&required.some(k=>typeof k==="string"&&!Object.hasOwn(a,k)))throw Error("Missing required tool argument");
      await this.workspace.verifyRoot();
      const policyGate=await this.policyGate(call);if(policyGate.blocked)return policyGate.blocked;
      forceReview=forceReview||policyGate.review;
      const approval=this.approvalFor(call);
      const active=()=>{if(signal?.aborted)throw Error("Cancelled before execution");};
      const checkedResult=(result:ToolResult)=>{active();return result;};
      const text=(s:string)=>checkedResult({status:"ok",content:outputText(this.redact(s))});
      const json=(value:unknown,fields:string[]=[],status:ToolResult["status"]="ok")=>checkedResult(jsonResult(value,this.redact,fields,status));
      // Git and web are separate permission domains. Their raw approvals are
      // always reviewed, including when mode is Auto or Bypass.
      if(dependencySchemas.some(s=>s.name===call.name))return await (await import("./dependency-graph.js")).invokeDependencies(this.workspace,call,approval,this.redact,signal,onPhase);
      if(gitSchemas.some(s=>s.name===call.name))return await (await import("./git.js")).invokeGit(this.workspace,call,approval,this.redact,signal,onPhase);
      if(webSchemas.some(s=>s.name===call.name))return await (await import("./web.js")).invokeWeb(this.workspace,call,approval,this.redact,signal,onPhase);
      const permit=async(title:string,detail:string,risk:"read"|"write"|"execute",change?:ChangePreview)=>{
        if(signal?.aborted)throw Error("Cancelled before execution");
        if(!forceReview&&modeApproval(this.mode,call.name)==="allow"){
          onPhase("running",title+" · "+this.mode+" policy",change);active();await this.workspace.verifyRoot();active();return true;
        }
        onPhase("awaiting_approval",title,change);
        const yes=await approval({title,detail,risk,...(change?{change}:{})},signal);
        if(signal?.aborted)throw Error("Cancelled before execution");
        if(yes){onPhase("running",title,change);active();await this.workspace.verifyRoot();active();}return yes;
      };
      switch(call.name){
        case "project_brief":{
          const query=stringField(a,"query",4096);
          const {buildProjectBrief,formatProjectBrief,validateBriefQuery}=await import("../intelligence/project-brief.js");
          validateBriefQuery(query);
          if(!await permit("Project evidence brief","Scan a bounded set of project files for: "+this.redact(query)+"\nMatching excerpts and scoped guidance will be sent to the configured model as untrusted source data. No command or network operation is executed by this tool.","read"))return denied();
          const brief=await buildProjectBrief(this.workspace,query,signal?{signal}:{});
          return text(formatProjectBrief(brief,24*1024).text);
        }
        case "inspect_project":{
          if(!await permit("Inspect project manifests","Root manifest metadata and declared dependency ranges will be sent to the configured model. No scripts run.","read"))return denied();
          return json(await (await import("./project-profile.js")).inspectProject(this.workspace,signal),["declaredDependencies","verificationCandidates","files","notes"]);
        }
        case "list_files":{
          const p=stringField(a,"path",1024);
          if(forceReview){await this.workspace.checked(p,"directory");}
          if(forceReview&&!await permit("List project paths",p+"\nPaths will be sent to the configured model.","read"))return denied();
          onPhase("running","Listing project paths");active();return json(await this.workspace.list(p,250,signal),["files"]);
        }
        case "search_repository":{
          const directory=stringField(a,"directory",1024),query=stringField(a,"query",1024),kind=a.kind;
          if(!query.trim()||(kind!=="file"&&kind!=="symbol"&&kind!=="all"))throw Error("Invalid index query");
          await this.workspace.checked(directory,"directory");
          if(!await permit("Repository index",JSON.stringify({directory,query,kind})+"\nPaths and declaration hints will be sent to your model.","read"))return denied();
          let index=indexes.get(this.workspace);if(!index){index=new (await import("./repository-index.js")).RepositoryIndex(this.workspace);indexes.set(this.workspace,index);}
          return json(await index.search({query,directory,kind},signal),["hits"]);
        }
        case "read_file":{
          const p=stringField(a,"path",1024);await this.workspace.checked(p,"read");
          const ranged=a.startLine!==undefined||a.endLine!==undefined;
          if(ranged){
            const {parseRange,readLineRange}=await import("./range-read.js");
            const range=parseRange(a.startLine,a.endLine);
            if(!await permit("Read file lines",p+" · lines "+range.startLine+"–"+range.endLine+"\nOnly the selected lines are returned to your configured model. Bounded UTF-8 prefix scan; no edits.","read"))return denied();
            const result=await readLineRange(this.workspace,p,range,signal);
            // A custom redactor can expand text, so never let generic row
            // truncation silently invalidate pagination metadata.
            return json(result);
          }
          if(!await permit("Read file",p+"\nContent will be sent to your configured model.","read"))return denied();
          return text(await this.workspace.read(p,LIMITS.fileBytes,signal));
        }
        case "search_text":{
          const p=stringField(a,"path",1024),q=stringField(a,"query",1024);if(!q)throw Error("Empty query");
          await this.workspace.checked(p,"directory");
          if(!await permit("Search project",JSON.stringify({path:p,query:q})+"\nMatching lines will be sent to your model.","read"))return denied();
          const collected=await this.workspace.collect(p,signal);active();const r=await (await import("./search.js")).search(collected.files,q,this.workspace.root,signal);
          return json({...r,truncated:r.truncated||collected.truncated},["hits"]);
        }
        case "apply_changes":{
          effectStarted=true;
          const result=await (await import("./change-set.js")).applyChanges(this.workspace,a,approval,{save:this.checkpoints?.persistent===true,...(signal?{signal}:{}),redact:this.redact,onStatus:(phase,detail)=>onPhase(phase,detail)});
          return jsonResult(result,this.redact,["files"],result.status==="applied"?"ok":result.status==="denied"?"denied":result.status==="cancelled"?"cancelled":"error");
        }
        case "apply_patch":{
          const {preparePatch,commitPatch}=await import("./patch.js");
          const patch=await preparePatch(this.workspace,a,signal);
          const change:ChangePreview|undefined=byteLength(patch.before)+byteLength(patch.after)<=32*1024?{path:patch.path,kind:"replace",before:patch.before,after:patch.after}:undefined;
          if(!await permit(patch.approval.title,patch.approval.detail,"write",change))return denied();
          const apply=()=>{active();effectStarted=true;return commitPatch(this.workspace,patch,signal);};
          const recorded=this.checkpoints?await this.checkpoints.mutate(patch.path,patch.before,patch.after,apply):(await apply(),false);
          return text(patch.summary+(recorded?" · checkpoint saved":""));
        }
        case "mcp_list":case "mcp_call":{
          const server=stringField(a,"server",128),isCall=call.name==="mcp_call",tool=isCall?stringField(a,"tool",256):"",args=isCall?asObject(a.arguments):{};
          if(!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/u.test(server)||(isCall&&!/^[A-Za-z0-9_.-]{1,128}$/u.test(tool)))throw Error("Invalid MCP server or tool name");
          // Lookup must not create absent user configuration before approval.
          const configured=process.env.VELL_MCP_CONFIG_DIR??path.join(os.homedir(),".vell","config");
          try{if(!(await lstat(configured)).isDirectory())throw Error("MCP configuration unavailable");}
          catch{throw Error("MCP server is not configured");}
          const {McpStore,withMcpServer}=await import("../protocol/mcp.js");
          const config=await (await McpStore.open(this.workspace.root)).get(server);
          const preview=JSON.stringify({server,cwd:this.workspace.root,command:config.command,args:config.args,...(isCall?{tool,arguments:args}:{})});
          if(byteLength(preview)>32*1024||!reviewable(preview))throw Error("MCP request too large to review");
          if(!await permit(isCall?"MCP tool call":"Launch MCP for discovery",preview+"\nLocal server runs with your OS permissions. Its output is untrusted and will be sent to your configured model.","execute"))return denied();
          effectStarted=true;const result=await withMcpServer(config,this.workspace.root,{...(signal?{signal}:{})},async client=>{
            const tools=await client.listTools();if(!isCall)return {isError:false,tools};
            return await client.callTool(tool,args);
          });
          return json(result,isCall?["content"]:["tools"],result.isError?"error":"ok");
        }
        case "lsp_query":{
          const {readLspConfig,runLsp}=await import("../protocol/lsp.js");
          const config=readLspConfig();if(!config)throw Error("No explicit local language server configured");
          const path=stringField(a,"path",1024),action=a.action;await this.workspace.checked(path,"read");
          let request:LspRequest;
          if(a.includeDeclaration!==undefined&&(action!=="references"||typeof a.includeDeclaration!=="boolean"))throw Error("includeDeclaration is a boolean for references only");
          if((action==="symbols"||action==="diagnostics")&&a.line===undefined&&a.character===undefined)request={action,path};
          else if((action==="definition"||action==="implementation"||action==="type-definition"||action==="references"||action==="hover")&&typeof a.line==="number"&&Number.isSafeInteger(a.line)&&a.line>=0&&a.line<=1_000_000&&typeof a.character==="number"&&Number.isSafeInteger(a.character)&&a.character>=0&&a.character<=1_000_000)request={action,path,position:{line:a.line,character:a.character},...(action==="references"&&typeof a.includeDeclaration==="boolean"?{includeDeclaration:a.includeDeclaration}:{})};
          else throw Error("Invalid LSP action or position");
          const preview=JSON.stringify({cwd:this.workspace.root,executable:config.executable,args:config.args,request});
          if(byteLength(preview)>32*1024||!reviewable(preview))throw Error("LSP request too large to review");
          if(!await permit("Start language server",preview+"\nLocal server runs with your OS permissions; file contents and results may be exposed.","execute"))return denied();
          effectStarted=true;return json(await runLsp(this.workspace,config,request,signal),["result"]);
        }
        case "edit_file":{
          const p=stringField(a,"path",1024),old=stringField(a,"old"),next=stringField(a,"new");
          const prior=await this.workspace.read(p,LIMITS.fileBytes,signal);const after=replaceUnique(prior,old,next);
          if(byteLength(after)>LIMITS.fileBytes||byteLength(old)>16*1024||byteLength(next)>16*1024||!reviewable(old)||!reviewable(next))throw Error("Edit exceeds complete preview limit or contains hidden controls; split it");
          if(!await permit("Edit file",p+"\n--- remove ---\n"+boundedText(old,16*1024)+"\n--- insert ---\n"+boundedText(next,16*1024),"write",{path:p,kind:"fragment",before:old,after:next}))return denied();
          const apply=()=>{if(signal?.aborted)throw Error("Cancelled before write");effectStarted=true;return this.workspace.atomicWrite(p,prior,after);};
          const recorded=this.checkpoints?await this.checkpoints.mutate(p,prior,after,apply):(await apply(),false);
          return text("Edited "+p+(recorded?" · checkpoint saved":""));
        }
        case "write_file":{
          const p=stringField(a,"path",1024),content=stringField(a,"content");
          const target=await this.workspace.checked(p,"write");const before=target.exists?await this.workspace.read(p,LIMITS.fileBytes,signal):null;
          if(byteLength(content)>32*1024||!reviewable(content)||(before!==null&&(byteLength(before)>32*1024||!reviewable(before))))throw Error("Use smaller exact edits for large files or remove hidden controls");
          if(!await permit("Write file",p+"\n--- before ---\n"+(before??"<new file>")+"\n--- after ---\n"+content,"write",{path:p,kind:before===null?"create":"replace",before,after:content}))return denied();
          const apply=()=>{if(signal?.aborted)throw Error("Cancelled before write");effectStarted=true;return this.workspace.atomicWrite(p,before,content);};
          const recorded=this.checkpoints?await this.checkpoints.mutate(p,before,content,apply):(await apply(),false);
          return text("Wrote "+p+(recorded?" · checkpoint saved":""));
        }
        case "make_directory":{
          const p=stringField(a,"path",1024);await this.workspace.checked(p,"mkdir");
          if(!await permit("Create directory",p,"write"))return denied();
          active();effectStarted=true;await this.workspace.makeDirectory(p);return text("Created "+p);
        }
        case "run_command":{
          if(!Array.isArray(a.argv)||!a.argv.length||typeof a.argv[0]!=="string"||!a.argv[0].trim()||a.argv.length>128||a.argv.some(x=>typeof x!=="string"||!reviewable(x)||/[\r\n]/u.test(x)))throw Error("Invalid argv");
          const argv=a.argv as string[];
          if(!await permit("Execute command",JSON.stringify(argv)+"\nFull OS permissions; output sent to model. 30 s timeout.","execute"))return denied();
          let live="",last=0;
          const incomplete={stdout:"",stderr:""};
          const {runProcess,ProcessError}=await import("./process.js");
          effectStarted=true;try{const result=await runProcess(argv,this.workspace.root,{...(signal?{signal}:{}),onOutput:(stream,text)=>{
            // Publish complete lines, not partial chunks: a configured secret
            // split across OS chunks is still redacted before any display.
            incomplete[stream]+=text;
            const end=incomplete[stream].lastIndexOf("\n");if(end<0)return;
            const lines=incomplete[stream].slice(0,end+1);incomplete[stream]=incomplete[stream].slice(end+1);
            live=(live+(stream==="stderr"?"[stderr] ":"")+this.redact(lines)).slice(-8192);
            const now=Date.now();if(now-last>=120){last=now;onPhase("running",this.redact(live));}
          }});
          return commandResult(result,this.redact);
          }catch(error){
            if(error instanceof ProcessError&&error.result)return commandResult(error.result,this.redact,error.message);
            throw error;
          }
        }
        default:throw Error("Unknown tool");
      }
    }catch(e){return {status:signal?.aborted?"cancelled":e instanceof PolicyChangedError?"denied":"error",content:outputText(this.redact((e instanceof Error?e.message:"Tool failed")+(signal?.aborted&&effectStarted?" · Started operations may have effects; inspect actual state instead of automatically retrying.":"")))};}
  }
}
