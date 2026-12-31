/** Local operator inspection only. Do not add this to model context or the tool registry. */
import type {Sessions,ToolEvidenceRef} from "./session.js";

export const EVIDENCE_LIMITS=Object.freeze({ancestors:8,historyBytes:4*1024*1024,rows:16,pageBytes:4096,pageLines:64});
type Row=ToolEvidenceRef & {index:number;bytes:number};
type Bounds={sessionId:string;snapshots:number;olderHistoryNotScanned:boolean};
export type EvidenceIndex=Bounds & {type:"session_evidence_list";page:number;pages:number;referenceCount:number;unavailableOnPage:number;rows:Row[]};
export type EvidencePage=Bounds & {type:"session_evidence_page";record:Row;page:number;pages:number;startByte:number;endByteExclusive:number;firstLine:number|null;lastLine:number|null;continuedFromPreviousLine:boolean;continuesOnNextPage:boolean;text:string};
export type EvidenceResult=EvidenceIndex|EvidencePage;

/** Ascending creation order in the retained snapshots, independent of files' directory order.
 * Existing indices do not move when a new result is appended. Use IDs across history-window changes. */
async function scope(store:Sessions,sessionId:string){
  const current=await store.load(sessionId);
  const ancestors=await store.contextAncestors(current,EVIDENCE_LIMITS.ancestors,EVIDENCE_LIMITS.historyBytes,true);
  const ordered=[...ancestors].reverse().concat(current);
  const seen=new Map<string,ToolEvidenceRef>();
  for(const snapshot of ordered)for(const ref of snapshot.toolEvidence??[]){
    const prior=seen.get(ref.id);
    if(prior&&(ref.name!==prior.name||ref.callId!==prior.callId))throw Error("Conflicting saved evidence references");
    if(!prior)seen.set(ref.id,ref);
  }
  const oldest=ordered[0]!;
  return {current,refs:[...seen.values()],bounds:{sessionId,snapshots:ordered.length,olderHistoryNotScanned:!!oldest.contextArchiveId||!!oldest.omittedMessages}};
}
function positive(value:string|undefined,kind:string):number{
  if(!value||!/^\d{1,7}$/u.test(value)||value[0]==="0")throw Error(`Use a positive whole ${kind} starting at 1`);
  return Number(value);
}
/** Compute byte offsets while respecting complete UTF-8 code points. Prefer newline
 * boundaries, split a pathological long line, and cap both bytes and lines even for blank lines. */
function pageOf(text:string,requested:number){
  const data=Buffer.from(text,"utf8");
  let start=0,line=1,page=0;
  let selected:Omit<EvidencePage,keyof Bounds|"type"|"record"|"pages"|"page">|undefined;
  do{
    const maximum=Math.min(data.length,start+EVIDENCE_LIMITS.pageBytes);
    let stop=maximum;
    while(stop<data.length&&(data[stop]!&0xc0)===0x80)stop--;
    // Don't split a CRLF at the cap. On a very long line a single CR can safely start the next page.
    if(stop<data.length&&data[stop-1]===13&&data[stop]===10)stop--;
    let breaks=0,lastBreak=-1;
    for(let i=start;i<stop;i++)if(data[i]===10){
      lastBreak=i+1;if(++breaks===EVIDENCE_LIMITS.pageLines){stop=lastBreak;break;}
    }
    if(stop<data.length&&lastBreak>start)stop=lastBreak;
    page++;
    if(page===requested){
      selected={startByte:start,endByteExclusive:stop,firstLine:data.length?line:null,lastLine:data.length?line+breaks-(data[stop-1]===10?1:0):null,
        continuedFromPreviousLine:start>0&&data[start-1]!==10,continuesOnNextPage:stop<data.length&&data[stop-1]!==10,text:data.toString("utf8",start,stop)};
    }
    line+=breaks;start=stop;
  }while(start<data.length);
  if(!selected)throw Error(`Evidence has ${page} page${page===1?"":"s"}; choose 1–${page}`);
  return {...selected,page:requested,pages:page};
}

export async function inspectSessionEvidence(store:Sessions,sessionId:string,selector?:string,pageValue?:string):Promise<EvidenceResult>{
  const page=pageValue===undefined?1:positive(pageValue,"page number");
  const {current,refs,bounds}=await scope(store,sessionId);
  if(selector===undefined||selector==="list"){
    const pages=Math.max(1,Math.ceil(refs.length/EVIDENCE_LIMITS.rows));
    if(page>pages)throw Error(`Evidence index has ${pages} page${pages===1?"":"s"}; choose 1–${pages}`);
    const rows:Row[]=[];let unavailableOnPage=0;
    const end=refs.length-(page-1)*EVIDENCE_LIMITS.rows;
    for(let i=end-1;i>=Math.max(0,end-EVIDENCE_LIMITS.rows);i--){
      const ref=refs[i]!;
      // Read sequentially and retain metadata only. Missing, incompatible or damaged
      // records are counted, never rendered as valid evidence or used for their content.
      try{const content=await store.toolEvidence(current,ref);rows.push({...ref,index:i+1,bytes:Buffer.byteLength(content)});}
      catch{unavailableOnPage++;}
    }
    return {...bounds,type:"session_evidence_list",page,pages,referenceCount:refs.length,unavailableOnPage,rows};
  }
  const index=/^\d+$/u.test(selector)?positive(selector,"evidence index")-1:refs.findIndex(r=>r.id===selector);
  const ref=refs[index];
  if(!ref)throw Error("No matching evidence in this session’s inspected history; list its evidence first");
  let content:string;
  try{content=await store.toolEvidence(current,ref);}catch{throw Error("Evidence is unavailable or does not match this session");}
  return {...bounds,type:"session_evidence_page",record:{...ref,index:index+1,bytes:Buffer.byteLength(content)},...pageOf(content,page)};
}
