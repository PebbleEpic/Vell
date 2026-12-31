import {inspectSessionEvidence,type EvidenceResult} from "../core/session-evidence.js";
import type {Sessions} from "../core/session.js";

// Escape control and direction characters rather than allowing archived output to
// set a terminal title, forge a second header, or change the visual reading order.
const inert=(v:string,field=false)=>v.replace(field?/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/gu:/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/gu,c=>"\\u"+c.charCodeAt(0).toString(16).padStart(4,"0"));
function human(result:EvidenceResult):string{
  const note=result.olderHistoryNotScanned?"Some older history is unavailable or outside the inspection window.":"";
  if(result.type==="session_evidence_list"){
    return ["Saved tool output · "+result.referenceCount+" reference"+(result.referenceCount===1?"":"s")+" · page "+result.page+"/"+result.pages,
      ...result.rows.map(r=>`${r.index}. ${inert(r.name,true)} · ${r.bytes} B · ${r.id}`),
      ...(result.referenceCount===0?["No archived tool output in the inspected history."]:[]),
      ...(result.unavailableOnPage?[`${result.unavailableOnPage} reference(s) on this page could not be verified.`]:[]),
      note,...(result.rows.length?[`Open: vell sessions evidence ${result.sessionId} ${result.rows[0]!.id}`]:[]),
      ...(result.page<result.pages?[`More records: vell sessions evidence ${result.sessionId} list ${result.page+1}`]:[])].filter(Boolean).join("\n");
  }
  const r=result.record;
  const range=result.firstLine===null?"empty":`line${result.firstLine===result.lastLine?"":"s"} ${result.firstLine}${result.firstLine===result.lastLine?"":"–"+result.lastLine}`;
  const data=result.text.replace(/\r\n/gu,"\n").split("\n");
  // Ignore the empty sentinel after a terminating newline; preserve actual blank lines.
  if(result.text.endsWith("\n"))data.pop();
  return [`${inert(r.name,true)} · ${inert(r.callId,true)} · page ${result.page}/${result.pages}`,
    `${range} · bytes [${result.startByte}, ${result.endByteExclusive}) of ${r.bytes}${result.continuedFromPreviousLine||result.continuesOnNextPage?" · partial line":""}`,
    ...(result.text.length?data.map(line=>"  │ "+inert(line)):[]),note,
    ...(result.page<result.pages?[`Next: vell sessions evidence ${result.sessionId} ${r.id} ${result.page+1}`]:[])].filter(Boolean).join("\n");
}
export async function runSessionEvidence(store:Sessions,sessionId:string,args:string[],json:boolean,info:(text:string)=>void){
  const result=await inspectSessionEvidence(store,sessionId,args[0],args[1]);
  if(json){
    // Keep NDJSON machine-readable and lossless without emitting raw C1 or bidi controls.
    const encoded=JSON.stringify(result).replace(/[\u007f-\u009f\u2028-\u202e\u2066-\u2069]/gu,c=>"\\u"+c.charCodeAt(0).toString(16).padStart(4,"0"));
    process.stdout.write(encoded+"\n");
  }else info(human(result));
}
