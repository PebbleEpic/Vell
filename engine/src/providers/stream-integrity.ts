import type {Usage} from "../core/types.js";
import {protocolFailure} from "./http.js";

const identityText=(v:unknown):v is string=>typeof v==="string"&&v.trim()===v&&v.length>0&&v.length<=512&&!/[\p{Cc}\p{Cf}]/u.test(v);
/** Transport-visible declarations, not a proof of actual model weights.
 * Ordinary compatible adapters may omit IDs/model or resolve model aliases;
 * any declarations present within this one request must remain consistent.
 * Strict route mode additionally requires exact model identity before data. */
export class ResponseIdentity{
 #model:string|undefined;
 #id:string|undefined;
 constructor(private readonly response:Response,private readonly selected:string,private readonly strict:boolean){}
 observe(value:Record<string,unknown>,requireModel=this.strict):void{
  if(Object.hasOwn(value,"model")){
   if(!identityText(value.model))throw protocolFailure(this.response,"Invalid provider response model identity","identity");
   if(this.strict&&value.model!==this.selected)
    throw protocolFailure(this.response,"Route response did not identify the exact requested model","identity");
   if(this.#model!==undefined&&this.#model!==value.model)
    throw protocolFailure(this.response,"Provider response model changed within one request","identity");
   this.#model=value.model;
  }
  if(requireModel&&this.#model===undefined)throw protocolFailure(this.response,"Route response did not identify the exact requested model","identity");
  if(Object.hasOwn(value,"id")){
   if(!identityText(value.id))throw protocolFailure(this.response,"Invalid provider response ID","identity");
   if(this.#id!==undefined&&this.#id!==value.id)throw protocolFailure(this.response,"Provider response ID changed within one request","identity");
   this.#id=value.id;
  }
 }
}
const counters=["input","output","cachedInput","cacheWriteInput"] as const;
/** Reported counts refer to the same server response. A drifting/decreasing
 * cumulative report cannot replace prior evidence with a smaller total.
 * Missing counters remain unknown, not zero. Never add partial snapshots. */
export class UsageLedger{
 #last:Usage|undefined;
 constructor(private readonly response:Response){}
 observe(next:Usage|undefined):void{
  if(!next)return;
  for(const key of counters){
   const v=next[key],prior=this.#last?.[key];
   if(v!==undefined&&(!Number.isSafeInteger(v)||v<0))throw protocolFailure(this.response,"Invalid provider cumulative usage");
   if(v!==undefined&&prior!==undefined&&v<prior)throw protocolFailure(this.response,"Provider cumulative usage decreased");
  }
  // Optional cache fields reported earlier must not be silently omitted by a
  // later partial accounting frame. The required total counts are current.
  const merged={...this.#last,...next};
  if((merged.cachedInput??0)+(merged.cacheWriteInput??0)>merged.input)throw protocolFailure(this.response,"Provider cache accounting exceeds total input");
  this.#last=merged;
 }
 get current():Usage|undefined{return this.#last?{...this.#last}:undefined;}
}
export function isToolId(value:unknown):value is string{
 return identityText(value)&&value.length<=256;
}
export function isToolName(value:unknown):value is string{
 return typeof value==="string"&&/^[A-Za-z0-9_-]{1,128}$/u.test(value);
}
/** Parse JSON arguments as a complete object. Repeated or truncated partial
 * documents, arrays, primitives, and oversized arguments must not dispatch. */
export function validToolArguments(value:string,maxBytes:number):boolean{
 if(Buffer.byteLength(value)>maxBytes)return false;
 try{const parsed:unknown=JSON.parse(value);return !!parsed&&typeof parsed==="object"&&!Array.isArray(parsed);}
 catch{return false;}
}
