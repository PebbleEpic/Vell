import type {Emit,ToolCall} from "../core/types.js";
import {ProviderError} from "./http.js";

/** Exact credential redaction across arbitrary UTF-16 string fragments.
 * KMP tracks a possible key prefix; already safe characters are emitted
 * without buffering the whole response. No heuristic text or fake deltas. */
export class CredentialStreamRedactor{
 private readonly table:Int32Array;
 private readonly marker:string;
 private pendingLength=0;
 constructor(private readonly key:string){
  this.table=new Int32Array(key.length);
  for(let i=1,matched=0;i<key.length;i++){
   while(matched&&key[i]!==key[matched])matched=this.table[matched-1]!;
   if(key[i]===key[matched])matched++;
   this.table[i]=matched;
  }
  // A delimiter absent from the key prevents replacement boundaries from
  // accidentally reconstituting the key, even for unusual short test keys.
  const normal="[REDACTED]";
  if(!key.includes("[")&&!key.includes("]")&&!normal.includes(key))this.marker=normal;
  else {
   let delimiter="█";
   for(let i=0x2500;key.includes(delimiter);i++)delimiter=String.fromCharCode(i);
   const candidate=delimiter+"REDACTED"+delimiter;
   this.marker=candidate.includes(key)?delimiter.repeat(3):candidate;
  }
 }
 push(chunk:string):string{
  if(!this.key)return chunk;
  const prior=this.pendingLength,parts:string[]=[];
  let matched=prior,segment=0;
  // The retained characters are exactly key[0..prior). Represent them by
  // length, never concatenate or repeatedly copy a long candidate prefix.
  const slice=(start:number,end:number):string=>
   (start<prior?this.key.slice(start,Math.min(end,prior)):"")+
   (end>prior?chunk.slice(Math.max(0,start-prior),end-prior):"");
  for(let i=0;i<chunk.length;i++){
   while(matched&&chunk[i]!==this.key[matched])matched=this.table[matched-1]!;
   if(chunk[i]===this.key[matched])matched++;
   if(matched===this.key.length){
    const end=prior+i+1;
    parts.push(slice(segment,end-matched),this.marker);
    segment=end;matched=0;
   }
  }
  const safeEnd=prior+chunk.length-matched;
  parts.push(slice(segment,safeEnd));
  this.pendingLength=matched;
  return parts.join("");
 }
 /** A successful terminal reply proves the remaining prefix isn't a complete
  * echoed credential. On interruption discard it rather than exposing a
  * potentially secret partial prefix. */
 finish(success:boolean):string{
  const suffix=success?this.key.slice(0,this.pendingLength):"";
  this.pendingLength=0;return suffix;
 }
}

export class CompletionPrivacy{
 private readonly filter:CredentialStreamRedactor;
 private visible="";
 constructor(private readonly key:string,private readonly emit:Emit){
  this.filter=new CredentialStreamRedactor(key);
 }
 private publish(text:string){
  if(text){this.visible+=text;this.emit({type:"text",text});}
 }
 push(fragment:string):void{this.publish(this.filter.push(fragment));}
 finish(success:boolean):string{this.publish(this.filter.finish(success));return this.visible;}
 get text():string{return this.visible;}
 /** Reject, rather than redact, a complete executable call containing the
  * current API key. Rewriting arguments would change the reviewed action.
  * Check serialized *and* decoded values/keys, including nested JSON and
  * escaped Unicode or slash characters. */
 validateTools(calls:readonly ToolCall[]):void{
  if(!this.key)return;
  const forbidden=(s:string)=>s.includes(this.key);
  for(const call of calls){
   if(forbidden(call.id)||forbidden(call.name)||forbidden(call.arguments))
    throw new ProviderError("Provider tool batch contains configured credential; no tools executed");
   let value:unknown;
   try{value=JSON.parse(call.arguments);}catch{throw new ProviderError("Invalid complete tool arguments");}
   const pending:unknown[]=[value];
   while(pending.length){
    const part=pending.pop();
    if(typeof part==="string"){
     if(forbidden(part))throw new ProviderError("Provider tool batch contains configured credential; no tools executed");
    }else if(part&&typeof part==="object"){
     if(Array.isArray(part)){for(const child of part)pending.push(child);}
     else for(const [key,child] of Object.entries(part)){
      if(forbidden(key))throw new ProviderError("Provider tool batch contains configured credential; no tools executed");
      pending.push(child);
     }
    }
   }
  }
 }
}
