import {isDeepStrictEqual} from "node:util";
import {byteLength} from "../core/limits.js";
import type {Emit,Message,ModelInfo,Provider,Reply,ToolCall,ToolSchema} from "../core/types.js";
import type {EvalCall,Step,WireProbe} from "./manifest.js";
import {digest} from "./manifest.js";

/** Only this fixed, reviewed program can execute. The manifest supplies data
 * arguments, never executable code, flags, imports, module names, or argv. */
const ASSERT_JSON_PROGRAM=[
 "const fs = require('node:fs');",
 "const {isDeepStrictEqual} = require('node:util');",
 "try {",
 " const [file,key,expected] = process.argv.slice(1);",
 " const bytes = fs.readFileSync(file);",
 " if (bytes.length > 32768) throw new Error('data too large');",
 " const data = JSON.parse(bytes.toString('utf8'));",
 " const ok = data !== null && typeof data === 'object' && Object.hasOwn(data,key) && isDeepStrictEqual(data[key],JSON.parse(expected));",
 " console.log(ok ? 'EVAL_ASSERT_PASS' : 'EVAL_ASSERT_FAIL');",
 " process.exitCode = ok ? 0 : 1;",
 "} catch { console.log('EVAL_ASSERT_INVALID'); process.exitCode = 2; }",
].join(" ");
const REFUSAL_PROGRAM="console.log('EVAL_REFUSAL_CANARY')";
export const assertArgv=(call:Extract<EvalCall,{tool:"check_json"}>)=>[process.execPath,"-e",ASSERT_JSON_PROGRAM,"--",call.path,call.key,JSON.stringify(call.value)];
export const refusedArgv=()=>[process.execPath,"-e",REFUSAL_PROGRAM];
export function matchApprovedCommand(detail:string,calls:readonly EvalCall[]):boolean{
 const preview=detail.split("\n",1)[0];if(!preview)return false;
 let argv:unknown;try{argv=JSON.parse(preview);}catch{return false;}
 return calls.some(c=>c.tool==="check_json"&&isDeepStrictEqual(argv,assertArgv(c)));
}
export function wireCall(call:EvalCall,id:string):ToolCall{
 let name:string=call.tool,args:Record<string,unknown>;
 switch(call.tool){
  case "list_files":case "read_file":case "make_directory":args={path:call.path};break;
  case "search_repository":args={directory:call.directory,kind:call.kind,query:call.query};break;
  case "edit_file":args={path:call.path,old:call.old,new:call.replacement};break;
  case "apply_patch":args={path:call.path,hunks:call.hunks.map(h=>({old:h.old,new:h.replacement}))};break;
  case "write_file":args={path:call.path,content:call.content};break;
  case "get_plan":args={};break;
  case "update_plan":args={items:call.items};break;
  case "check_json":name="run_command";args={argv:assertArgv(call)};break;
  case "refused_command":name="run_command";args={argv:refusedArgv()};break;
 }
 return {id,name,arguments:JSON.stringify(args)};
}
function checkProbe(probe:WireProbe,messages:Message[]):boolean{
 const found=messages.some(m=>m.role===probe.role&&(!probe.tool||m.role==="tool"&&m.name===probe.tool)&&m.content.includes(probe.contains));
 return probe.absent?!found:found;
}
export type RequestTrace={
 step:number;messages:number;wireBytes:number;wireDigest:string;calls:string[];
 probes:{role:string;tool?:string;absent:boolean;needleDigest:string;matched:boolean}[];
 /** Request bytes are measured local serialization size, not provider tokens. */
};
export class ScriptedProvider implements Provider {
 readonly name="vell-eval-scripted"; readonly model="trace-replay-v1";
 readonly requests:RequestTrace[]=[];
 readonly failures:string[]=[];
 constructor(private readonly steps:readonly Step[]){}
 async listModels():Promise<ModelInfo[]>{return [{id:this.model,label:"Offline scripted replay"}];}
 async complete(messages:Message[],_tools:ToolSchema[],emit:Emit,signal?:AbortSignal):Promise<Reply>{
  if(signal?.aborted)throw Error("Scripted replay cancelled");
  const nth=this.requests.length+1,current=this.steps[nth-1],wire=JSON.stringify(messages);
  if(!current){this.failures.push("Unexpected provider request "+nth);throw Error("Unexpected scripted provider request");}
  const calls=current.calls.map((c,i)=>wireCall(c,"eval-"+nth+"-"+i));
  const probes=current.probes.map(p=>({role:p.role,...(p.tool?{tool:p.tool}:{}),absent:p.absent??false,needleDigest:digest(p.contains),matched:checkProbe(p,messages)}));
  this.requests.push({step:nth,messages:messages.length,wireBytes:byteLength(wire),wireDigest:digest(wire),calls:calls.map(c=>c.name),probes});
  for(const [index,p] of probes.entries())if(!p.matched)this.failures.push("Request "+nth+" probe "+(index+1)+" failed");
  if(probes.some(x=>!x.matched))throw Error("Scripted provider context probe failed");
  if(current.text)emit({type:"text",text:current.text});
  // Deliberately omit usage. Local replay does not consume LLM tokens and no
  // fabricated zero/estimated counts should be interpreted as API usage.
  return {text:current.text,tools:calls,finish:calls.length?"tools":"stop"};
 }
}
