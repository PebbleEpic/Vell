/** Fail-closed per-turn admission. Reserve a whole parent batch before any
 * proposed journal row or approval; child operations consume the same limits.
 * This is an execution-request budget, not an estimate of provider billing. */
import {createHash} from "node:crypto";
import {canonicalArguments,type TurnBudget} from "./budgets.js";
import type {ToolCall,Usage} from "./types.js";

export const toolIdentity=(name:string,args:Record<string,unknown>)=>
 createHash("sha256").update(name+"\0"+canonicalArguments(args)).digest("hex");

export type Admission={identity:string;ordinal:number};
export class TurnAdmission{
 private readonly repeats=new Map<string,number>();
 private readonly denied=new Set<string>();
 private calls=0;
 private requests=0;
 constructor(private readonly limit:TurnBudget){}
 get requestCount(){return this.requests;}
 get callCount(){return this.calls;}
 /** Specialists leave a request available for the parent to consume their
  * report. Already-in-flight requests may still report usage afterward. */
 claimRequest(child=false):void{
  if(this.requests>=this.limit.maxSteps-(child?1:0))throw Error("Shared model request budget reached");
  this.requests++;
 }
 /** Tools returned on the last admitted parent request cannot be used in a
  * subsequent model reply, so never execute such a batch. */
 reserveBatch(calls:readonly {call:ToolCall;args:Record<string,unknown>}[]):Admission[]{
  if(this.requests>=this.limit.maxSteps)throw Error("Model request budget reached; no tool batch executed");
  if(this.calls+calls.length>this.limit.maxCalls)throw Error("Tool call budget reached; no tool batch executed");
  const seen=new Set<string>(),out:Admission[]=[];
  for(const [i,{call,args}] of calls.entries()){
   const identity=toolIdentity(call.name,args);
   if(this.denied.has(identity))throw Error("Repeated denied action blocked; no tool batch executed");
   if(seen.has(identity))throw Error("Duplicate operation in tool batch; no tools executed");
   if((this.repeats.get(identity)??0)>=3)throw Error("Repeated identical tool loop blocked; no tool batch executed");
   seen.add(identity);out.push({identity,ordinal:this.calls+i+1});
  }
  // Commit budget reservations only after every call passes.
  for(const {identity} of out)this.repeats.set(identity,(this.repeats.get(identity)??0)+1);
  this.calls+=out.length;
  return out;
 }
 claimChildTool():void{
  if(this.calls>=this.limit.maxCalls)throw Error("Shared tool call budget reached");
  this.calls++;
 }
 recordDenial(identity:string){this.denied.add(identity);}
}

/** Safe accounting for both parent and child receipts. Optional cache counts
 * aren't additional billed input; retain only counts consistent with input. */
export function addUsage(total:Usage,receipt:Usage):Usage{
 const n=(x:unknown)=>typeof x==="number"&&Number.isSafeInteger(x)&&x>=0;
 if(!receipt||!n(receipt.input)||!n(receipt.output)||!n(total.input+total.output+receipt.input+receipt.output))throw Error("Invalid provider usage; no tools executed");
 return {input:total.input+receipt.input,output:total.output+receipt.output};
}
