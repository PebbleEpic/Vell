import type {Emit,Message,Provider,ToolCall,Usage,ChangePreview,ToolSchema} from "./types.js";
import type {Session,Sessions} from "./session.js";
import {historyBytes,validatedHistory,endpointIdentity} from "./session.js";
import {beginTurn,contextMessages,contextSnapshot,maintainContext,fitsContext,minimumToolResult,resultReserve,fitToolResult,RESULT_HEADROOM_BYTES} from "./context.js";
import {ProviderError,type FailureDetails} from "../providers/http.js";
import {modelContextLimit} from "./token-context.js";
import {createToolSelection,TOOL_DISCOVERY_NAME} from "./tool-selection.js";
import {asObject,byteLength,LIMITS} from "./limits.js";
import {parsePlan,formatPlan} from "./plan.js";
import {createHash,randomUUID} from "node:crypto";
import {performance} from "node:perf_hooks";
import {turnBudget,canonicalArguments,type TurnBudget} from "./budgets.js";
import {DELEGATE_ROLES,runDelegation,type DelegateRole} from "./delegation.js";
import {runDelegationBatch,validateDelegationJobs} from "./scheduler.js";
import {Registry,schemas} from "../tools/registry.js";
export type TurnResult={ok:boolean;steps:number;inputTokens:number;outputTokens:number;reason?:string;providerFailure?:FailureDetails;toolOutcomes:{ok:number;denied:number;error:number;cancelled:number}};
export function validateCalls(calls:ToolCall[],declared:readonly ToolSchema[]=schemas):void{
  const ids=new Set<string>();
  if(!Array.isArray(calls)||calls.length>LIMITS.maxToolCalls)throw Error("Too many tool calls");
  for(const c of calls){
    if(!c||typeof c.id!=="string"||!c.id.trim()||c.id.length>256||/[\p{Cc}\p{Cf}]/u.test(c.id)||ids.has(c.id)||!declared.some(x=>x.name===c.name)||typeof c.arguments!=="string"||byteLength(c.arguments)>LIMITS.promptBytes)throw Error("Invalid, duplicate or unknown tool call");
    try{
      const args=asObject(JSON.parse(c.arguments)),def=(c.name===TOOL_DISCOVERY_NAME?declared:schemas).find(x=>x.name===c.name)!;
      const props=asObject(def.parameters.properties),required=def.parameters.required as string[];
      if(Object.keys(args).some(k=>!Object.hasOwn(props,k))||required.some(k=>!Object.hasOwn(args,k)))throw Error("Tool argument shape mismatch");
    }catch{throw Error("Invalid tool argument JSON or schema shape");}ids.add(c.id);
  }
}
export class Agent {
  constructor(private provider:Provider,private readonly registry:Registry,readonly session:Session,private readonly store:Sessions|undefined,private readonly emit:Emit,private readonly budget:TurnBudget=turnBudget()){}
  async turn(prompt:string,externalSignal?:AbortSignal):Promise<TurnResult>{
    if(!prompt.trim()||byteLength(prompt)>LIMITS.promptBytes)throw Error("Prompt is empty or too large");
    if(this.provider.name!==this.session.provider||this.provider.model!==this.session.model||(this.provider.endpoint!==undefined&&endpointIdentity(this.provider.endpoint)!==this.session.endpointIdentity))
      throw Error("Provider or model does not match this session. Start a new session or authorize a context handoff.");
    if(externalSignal?.aborted)throw Error("Cancelled before starting turn");
    const endpoint=this.provider.endpoint;
    const selection=createToolSelection({prompt,mode:this.session.mode,schemas,history:this.session.messages});
    let available=selection.available;
    await beginTurn(this.session,prompt,this.store,available,this.emit,endpoint);
    this.registry.setMode(this.session.mode);
    let history=this.session.messages,lastUsage:Usage|undefined,calibrationMargin=0;
    const wireHistory=()=>contextMessages({...this.session,messages:history});
    const wireBytes=()=>historyBytes(wireHistory());
    const measured=()=>{
      const discovery=available.some(tool=>tool.name===TOOL_DISCOVERY_NAME);
      const snapshot=contextSnapshot({...this.session,messages:history},available,lastUsage,endpoint);
      this.emit({type:"context",phase:"measured",snapshot:{...snapshot,
        toolScope:{advertised:available.length-(discovery?1:0),modeAvailable:selection.full.length,discovery,schemaTokens:snapshot.breakdown.schemas}}});
    };
    let steps=0,inputTokens=0,outputTokens=0,callCount=0,delegations=0;
    const deadline=AbortSignal.timeout(this.budget.maxWallMs);
    const signal=externalSignal?AbortSignal.any([externalSignal,deadline]):deadline;
    const repeats=new Map<string,number>(),denials=new Set<string>();
    const toolOutcomes={ok:0,denied:0,error:0,cancelled:0};
    const turnId=randomUUID();
    const budgetCheck=()=>{
      if(signal.aborted)throw Error(deadline.aborted?"Turn time budget reached":"Cancelled");
      if(inputTokens+outputTokens>=this.budget.maxReportedTokens)throw Error("Reported token budget reached");
    };
    try{
      for(steps=1;steps<=this.budget.maxSteps;steps++){
        budgetCheck();
        // A discovery request expands capabilities only for the next request.
        // Context accounting for the current batch uses the exact prior set.
        available=selection.available;
        if(steps>1&&await maintainContext(this.session,this.store,available,this.emit,endpoint,calibrationMargin))history=this.session.messages;
        if(!fitsContext({...this.session,messages:history},available,endpoint,true,calibrationMargin))throw Error("Context budget reached. /compact or /new");
        const requestMeasure=contextSnapshot(this.session,available,undefined,endpoint);
        measured();
        this.emit({type:"request",step:steps,provider:this.provider.name,model:this.provider.model});
        const returned=await this.provider.complete(structuredClone(wireHistory()),structuredClone(available),event=>{
          if(event.type==="text"){const safe=this.registry.redactText(event.text);if(safe)this.emit({...event,text:safe});}
          else this.emit(event);
        },signal);
        // The native adapter is not permitted to mutate durable history or a
        // returned tool batch after validation. Clone the bounded response.
        const reply=structuredClone(returned);
        if(!reply||typeof reply.text!=="string"||!Array.isArray(reply.tools)||!["stop","tools","incomplete"].includes(reply.finish))throw Error("Invalid provider response; no tools executed");
        if(reply.usage&&(!Number.isSafeInteger(reply.usage.input)||reply.usage.input<0||!Number.isSafeInteger(reply.usage.output)||reply.usage.output<0||!Number.isSafeInteger(inputTokens+outputTokens+reply.usage.input+reply.usage.output)))throw Error("Invalid provider usage; no tools executed");
        if(reply.usage){inputTokens+=reply.usage.input;outputTokens+=reply.usage.output;lastUsage=reply.usage;
          // Observed server overhead from the completed request is a safety
          // margin only; never relabel prior reported usage as live context.
          if(requestMeasure.limit!==null&&Number.isSafeInteger(reply.usage.input))
            calibrationMargin=Math.max(calibrationMargin,Math.max(0,reply.usage.input-requestMeasure.used));
          this.emit({type:"usage",usage:reply.usage});}else lastUsage=undefined;
        measured();
        budgetCheck();
        if(reply.finish==="incomplete")throw Error("Incomplete provider response; no partial tools executed");
        if(reply.tools.some(c=>!c||!available.some(s=>s.name===c.name)))throw Error("Unexpected tool calls in "+this.session.mode+" mode or outside this request schema set; no tools executed");
        validateCalls(reply.tools,available);
        // Never mutate tool semantics to remove a credential: reject the
        // entire batch before an approval, journal write or execution.
        if(reply.tools.some(c=>this.registry.redactText(c.id)!==c.id||this.registry.redactText(c.name)!==c.name||this.registry.redactArguments(c.arguments)!==JSON.stringify(JSON.parse(c.arguments))))
          throw Error("Tool arguments contain protected credential text or cannot be safely reviewed; no tools executed");
        if(reply.finish==="tools"&&!reply.tools.length)throw Error("Provider finished with missing tool calls");
        if(reply.finish==="stop"&&reply.tools.length)throw Error("Inconsistent provider finish reason; tools not executed");
        const publicText=this.registry.redactText(reply.text);
        const assistant:Message=reply.tools.length?{role:"assistant",content:publicText,tools:reply.tools}:{role:"assistant",content:publicText};
        // Count exact serialized bytes, including escaped text and arguments.
        // Reject an entire oversized batch before any approval or side effect.
        if(historyBytes([...wireHistory(),assistant])+resultReserve(reply.tools)+(reply.tools.length?RESULT_HEADROOM_BYTES:0)>LIMITS.contextBytes||wireHistory().length+1+reply.tools.length+(reply.tools.length?1:0)>LIMITS.contextMessages||(reply.tools.length>0&&!fitsContext({...this.session,messages:[...history,assistant,...reply.tools.map(c=>minimumToolResult(c.id,c.name))]},available,endpoint,true,calibrationMargin)))
          throw Error("Response/tool arguments exceed remaining context budget");
        if(!reply.tools.length){
          if(!reply.text.trim())throw Error("Empty assistant response");
          history.push(assistant);this.session.interrupted=false;await this.store?.save(this.session);measured();
          return {ok:true,steps,inputTokens,outputTokens,toolOutcomes};
        }
        history.push(assistant);
        for(const [index,call] of reply.tools.entries()){
          budgetCheck();
          if(++callCount>this.budget.maxCalls)throw Error("Tool call budget reached");
          const fingerprint=createHash("sha256").update(call.name+"\0"+canonicalArguments(JSON.parse(call.arguments))).digest("hex");
          const count=(repeats.get(fingerprint)??0)+1;repeats.set(fingerprint,count);
          if(denials.has(fingerprint))throw Error("Repeated denied action blocked");
          if(count>3)throw Error("Repeated identical tool loop blocked");
          const eventId=turnId+":"+steps+":"+callCount;
          const started=performance.now();
          let changePreview:ChangePreview|undefined;
          const emitTool=(phase:"proposed"|"awaiting_approval"|"running"|"done"|"denied"|"error"|"cancelled",detail:string,durationMs?:number,change?:ChangePreview)=>{
            if(change)changePreview={...change,path:this.registry.redactText(change.path),before:change.before===null?null:this.registry.redactText(change.before),after:this.registry.redactText(change.after)};
            this.emit({type:"tool",name:call.name,id:eventId,phase,detail,arguments:this.registry.redactArguments(call.arguments),...(durationMs===undefined?{}:{durationMs}),...(changePreview?{change:changePreview}:{})});
          };
          const j={id:call.id,name:call.name,status:"proposed" as const,at:new Date().toISOString()};
          this.session.journal.push(j);if(this.session.journal.length>256)this.session.journal.shift();
          await this.store?.save(this.session);
          emitTool("proposed","Queued");
          let result:Awaited<ReturnType<Registry["invoke"]>>={status:"error",content:"Invalid tool call"};
          const special=["get_plan","update_plan","delegate","delegate_parallel",TOOL_DISCOVERY_NAME].includes(call.name);
          const restriction=special?await this.registry.reviewSpecialPolicy(call,signal,(phase,detail)=>emitTool(phase,detail),call.name.startsWith("delegate")):null;
          if(restriction)result=restriction;
          else if(call.name===TOOL_DISCOVERY_NAME){emitTool("running","Discovering available tool groups");result=selection.expand(call.arguments);}
          else if(call.name==="get_plan"){emitTool("running","Reading task plan");result={status:"ok",content:formatPlan(this.session.plan)};}
          else if(call.name==="update_plan"){
            emitTool("running","Updating task plan");
            try{this.session.plan=parsePlan(asObject(JSON.parse(call.arguments)).items);result={status:"ok",content:formatPlan(this.session.plan)};}
            catch(e){result={status:"error",content:e instanceof Error?e.message:"Invalid plan"};}
          }else if(call.name==="delegate_parallel"){
            const args=asObject(JSON.parse(call.arguments));let jobs:ReturnType<typeof validateDelegationJobs>|undefined;
            try{jobs=validateDelegationJobs(args.jobs);if(args.concurrency!==undefined&&(!Number.isInteger(args.concurrency)||Number(args.concurrency)<1||Number(args.concurrency)>3))throw Error("Invalid concurrency");}
            catch(e){jobs=undefined;result={status:"error",content:e instanceof Error?e.message:"Invalid specialist graph"};}
            if(!jobs){/* validation error already set */}
            else if(delegations+jobs.length>4)result={status:"error",content:"Shared specialist budget reached"};
            else {
              emitTool("awaiting_approval","Parallel specialist graph");
              const yes=await this.registry.approveDelegation("parallel batch",JSON.stringify(jobs,null,2),signal,jobs.length).catch(e=>{if(signal.aborted)return false;throw e;});
              const postApproval=yes&&!signal.aborted?await this.registry.recheckApprovedPolicy(call):null;
              if(signal.aborted)result={status:"cancelled",content:"Cancelled before delegation"};
              else if(postApproval)result=postApproval;
              else if(!yes)result={status:"denied",content:"Parallel delegation denied"};
              else {
                delegations+=jobs.length;
                const report=await runDelegationBatch({jobs,provider:this.provider,signal,concurrency:typeof args.concurrency==="number"?args.concurrency:2,
                  redact:s=>this.registry.redactText(s),
                  beforeRequest:()=>budgetCheck(),beforeTool:()=>{budgetCheck();if(++callCount>this.budget.maxCalls)throw Error("Shared tool call budget reached");},
                  onUsage:u=>{inputTokens+=u.input;outputTokens+=u.output;this.emit({type:"usage",usage:u});budgetCheck();},
                  invoke:(child,childSignal,jobId)=>this.registry.invoke(child,childSignal,(phase,detail)=>emitTool(phase,jobId+" · "+detail),true),
                  onEvent:e=>{if(e.type==="job"){this.emit({type:"job",batchId:eventId,jobId:e.jobId,role:e.role,status:e.status,...(e.durationMs===undefined?{}:{durationMs:e.durationMs}),...(e.reason?{reason:e.reason}:{})});}else if(e.event.type==="request")emitTool("running",e.jobId+" · provider request "+e.event.step);}
                });
                result={status:signal.aborted?"cancelled":report.ok?"ok":report.jobs.some(j=>j.report?.reason==="User denied tool")?"denied":"error",content:JSON.stringify(report)};
              }
            }
          }else if(call.name==="delegate"){
            const args=asObject(JSON.parse(call.arguments));const role=args.role as DelegateRole,task=args.task;
            if(!DELEGATE_ROLES.includes(role)||typeof task!=="string"||!task.trim()||byteLength(task)>8192)result={status:"error",content:"Invalid specialist role or task"};
            else if(delegations>=4)result={status:"error",content:"Specialist budget reached"};
            else {
              emitTool("awaiting_approval","Delegate "+role);
              const yes=await this.registry.approveDelegation(role,task,signal).catch(e=>{if(signal.aborted)return false;throw e;});
              const postApproval=yes&&!signal.aborted?await this.registry.recheckApprovedPolicy(call):null;
              if(signal.aborted)result={status:"cancelled",content:"Cancelled before delegation"};
              else if(postApproval)result=postApproval;
              else if(!yes)result={status:"denied",content:"Delegation denied by user. Do not retry or bypass."};
              else {
                delegations++;
                const report=await runDelegation({provider:this.provider,role,task,signal,
                  redact:s=>this.registry.redactText(s),
                  onUsage:u=>{inputTokens+=u.input;outputTokens+=u.output;this.emit({type:"usage",usage:u});budgetCheck();},
                  invoke:(child,childSignal)=>{
                    budgetCheck();if(++callCount>this.budget.maxCalls)throw Error("Shared tool call budget reached");
                    return this.registry.invoke(child,childSignal,(phase,detail)=>emitTool(phase,role+" · "+detail),true);
                  },
                  onEvent:e=>{budgetCheck();if(e.type==="request")emitTool("running",role+" · model request "+e.step);else if(e.phase!=="running")emitTool("running",role+" · "+e.name+" "+e.phase);}
                });
                result={status:signal.aborted?"cancelled":report.ok?"ok":report.reason==="User denied tool"?"denied":"error",content:JSON.stringify(report)};
              }
            }
          }else result=await this.registry.invoke(call,signal,(phase,detail,change)=>emitTool(phase,detail,undefined,change));
          const durationMs=Math.max(0,Math.round(performance.now()-started));
          this.session.journal[this.session.journal.length-1]={...j,status:result.status,durationMs};
          toolOutcomes[result.status]++;
          if(result.status==="denied")denials.add(fingerprint);
          const remaining=LIMITS.contextBytes-wireBytes()-RESULT_HEADROOM_BYTES-resultReserve(reply.tools.slice(index+1));
          const following=reply.tools.slice(index+1).map(c=>minimumToolResult(c.id,c.name));
          const knownLimit=modelContextLimit(this.session.provider,this.session.model,endpoint??this.session.endpointIdentity)!==null;
          const message=fitToolResult(call.id,call.name,result.content,remaining,knownLimit?m=>fitsContext({...this.session,messages:[...history,m,...following]},available,endpoint,true,calibrationMargin):undefined);
          const shortened=message.content!==result.content;
          history.push(message);
          emitTool(result.status==="ok"?"done":result.status,result.content,durationMs);
          if(shortened){
            if(this.store){
              // Evidence is durably preserved outside the active model context;
              // failure stops the turn and the recovery path still saves the
              // actual outcome and clipped result instead of claiming success.
              if((this.session.toolEvidence??[]).length>=256)throw Error("Tool evidence reference limit; compact this session");
              try{
                const ref=await this.store.archiveToolResult(this.session,call.id,call.name,result.content);
                this.session.toolEvidence=[...(this.session.toolEvidence??[]),ref];
              }catch{throw Error("Full tool output could not be archived; clipped result and actual status retained");}
              this.emit({type:"warning",text:"Tool output shortened to fit context; full bounded result saved."});
            }else this.emit({type:"warning",text:"Tool output shortened to fit context; actual outcome retained in journal. No save enabled."});
          }
          await this.store?.save(this.session);measured();
        }
      }
      throw Error("Agent step limit reached");
    }catch(e){
      // Preserve completed batches; incomplete calls must never be invoked again on resume.
      this.session.messages=validatedHistory(history);
      this.session.interrupted=true;
      let reason=this.registry.redactText(e instanceof Error?e.message:"Unknown turn failure");
      const providerFailure=e instanceof ProviderError?e.failure:undefined;
      if(providerFailure?.method==="POST"&&providerFailure.requestMayHaveBeenSent)
        reason+=" · Request may have reached the provider; no automatic replay";
      else if(providerFailure?.kind==="cancelled")reason+=" · Request cancelled";

      try{await this.store?.save(this.session);}
      catch(saveError){reason+="; recovery save failed: "+this.registry.redactText(saveError instanceof Error?saveError.message:"storage error");}
      this.emit({type:"warning",text:reason+". Already-approved effects are not undone."});
      return {ok:false,steps:Math.min(steps,this.budget.maxSteps),inputTokens,outputTokens,reason,...(providerFailure?{providerFailure}:{}),toolOutcomes};
    }
  }
}
