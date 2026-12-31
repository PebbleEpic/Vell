/** Pure display/data helpers for the terminal. Never infer provider capabilities. */
export type PickerItem={id:string;label:string;description?:string;group?:string};
export function compactNumber(n:number|null|undefined):string{
 if(n===null||n===undefined||!Number.isFinite(n)||n<0)return "—";
 if(n<1000)return Math.round(n).toLocaleString("en-US");
 return (n>=1_000_000?n/1_000_000:n/1000).toFixed(1).replace(/\.0$/,"")+(n>=1_000_000?"m":"k");
}
export function gauge(util:number|null|undefined):{bar:string;label:string;warning:boolean}{
 if(util===null||util===undefined||!Number.isFinite(util)||util<0)return {bar:"",label:"unknown",warning:false};
 const fill=Math.max(0,Math.min(5,Math.ceil(util*5)));
 return {bar:"▰".repeat(fill)+"▱".repeat(5-fill),label:Math.round(util*100)+"%",warning:util>=0.85};
}
/** Exact and substring matches first, then ordered subsequences; query words
 * must each match. Stable ties preserve the provider's original ranking. */
function scoreWord(text:string,word:string):number{
 if(text===word)return 10000;
 if(text.startsWith(word))return 7000;
 const i=text.indexOf(word);if(i>=0)return 5000-Math.min(i,1000);
 let j=0,first=-1,prev=-1,gaps=0;
 for(let k=0;k<text.length&&j<word.length;k++)if(text[k]===word[j]){
  if(first<0)first=k;if(prev>=0)gaps+=k-prev-1;prev=k;j++;
 }
 return j===word.length?Math.max(1,1000-gaps*4-first):-1;
}
export function fuzzyRank<T extends PickerItem>(items:readonly T[],query:string,boost?:(item:T)=>number,includeDescription=false):T[]{
 const words=query.toLowerCase().trim().split(/\s+/u).filter(Boolean).slice(0,12);
 return items.map((item,index)=>{
  const hay=[item.id,item.label,item.group??"",...(includeDescription?[item.description??""]:[])].join(" ").toLowerCase();let rating=boost?.(item)??0;
  for(const word of words){const score=Math.max(scoreWord(item.id.toLowerCase(),word),scoreWord(item.label.toLowerCase(),word),scoreWord(hay,word));if(score<0)return {item,index,rating:-1};rating+=score;}
  return {item,index,rating};
 }).filter(x=>x.rating>=0).sort((a,b)=>b.rating-a.rating||a.index-b.index).map(x=>x.item);
}
/** Enable SGR terminal mouse reporting on interactive non-dumb terminals. */
export function mouseEnabled(env:Record<string,string|undefined>=process.env,inputTTY=!!process.stdin.isTTY,outputTTY=!!process.stdout.isTTY):boolean{return inputTTY&&outputTTY&&env.TERM!=="dumb"&&env.VELL_MOUSE!=="0";}
export function safeNotice(message:string):string{
 // Raw internal UUIDs do not belong in routine transcript/status text.
 return message.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,"[saved session]");
}

import type {TransportEvent} from "@vell/engine/providers/index";
/** Only actual transport observations drive these labels. Never infer waiting
 * on private reasoning or imply an inference retry from a catalogue retry. */
export function transportActivityLabel(event:TransportEvent):string{
 switch(event.phase){
  case "attempt":return event.method==="GET"?(event.attempt>1?"Retrying catalogue connection":"Connecting to catalogue"):"Connecting to provider";
  case "retry_wait":return "Catalogue retry scheduled · "+Math.max(0,Math.round(event.delayMs))+"ms";
  case "headers":
   if(event.status===401)return "Credential rejected";
   if(event.status===403)return "Provider access denied";
   if(event.status===402)return "Billing or credits required";
   if(event.status===429)return "Rate limit or quota reached";
   if(event.status>=500)return "Provider temporarily unavailable";
   if(event.status>=400)return "Provider rejected request";
   return "Provider response received";
  case "body_end":return event.completion==="body_complete"?"Response received · processing":event.completion==="body_interrupted"?"Provider response interrupted":"Response stream closed";
 }
}
