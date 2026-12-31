import {constants as flags,type BigIntStats} from "node:fs";
import {open,lstat} from "node:fs/promises";
import type {Workspace} from "./workspace.js";
import {byteLength} from "../core/limits.js";

/** Stable, bounded prefix scan; only selected whole lines are disclosed.
 * The existing workspace guards are not a race-proof OS sandbox. */
export const RANGE_LIMITS=Object.freeze({fileBytes:32*1024*1024,chunkBytes:64*1024,maxLines:200,maxLineNumber:2_000_000,wireBytes:24*1024});
export type LineRange={startLine:number;endLine:number};
export type RangeResult={kind:"line-range";path:string;startLine:number;endLine:number;lines:Array<{line:number;text:string;ending:"lf"|"crlf"|"none"}>;nextLine:number|null;eof:boolean;limited:boolean;scannedBytes:number};
const stamp=(v:BigIntStats)=>[v.dev,v.ino,v.mode,v.nlink,v.size,v.mtimeNs,v.ctimeNs].join(":");
function abort(signal?:AbortSignal){if(signal?.aborted)throw Error("File range read cancelled");}
export function parseRange(start:unknown,end:unknown):LineRange{
 if(typeof start!=="number"||typeof end!=="number"||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<1||end<start||end>RANGE_LIMITS.maxLineNumber||end-start+1>RANGE_LIMITS.maxLines)
  throw Error("Use an inclusive one-based startLine/endLine range of at most 200 lines");
 return {startLine:start,endLine:end};
}
export async function readLineRange(workspace:Workspace,relative:string,range:LineRange,signal?:AbortSignal):Promise<RangeResult>{
 const {startLine,endLine}=parseRange(range.startLine,range.endLine);abort(signal);
 const {absolute}=await workspace.checked(relative,"read"),named=await lstat(absolute,{bigint:true});
 const handle=await open(absolute,flags.O_RDONLY|(flags.O_NOFOLLOW??0));
 try{
  const st=await handle.stat({bigint:true});
  if(!st.isFile()||st.nlink!==1n||st.size>BigInt(RANGE_LIMITS.fileBytes)||stamp(st)!==stamp(named))throw Error("File is not an unchanged regular file within the 32 MiB range-read limit");
  const out:RangeResult={kind:"line-range",path:relative,startLine,endLine,lines:[],nextLine:null,eof:false,limited:false,scannedBytes:0};
  const decoder=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true});
  let offset=0,line=1,piece="",stop=false,hasPending=false,wire=0;
  const base=byteLength(JSON.stringify(out))+128; // conservative headroom for counters and flags
  const add=(text:string)=>{
   if(line<startLine||line>endLine)return;
   piece+=text;
   if(byteLength(piece)>RANGE_LIMITS.wireBytes)throw Error("A requested line exceeds the range output limit; use a narrower source representation");
  };
  const complete=(ending:"lf"|"none")=>{
   if(line>=startLine&&line<=endLine){
    const crlf=ending==="lf"&&piece.endsWith("\r");
    const row={line,text:crlf?piece.slice(0,-1):piece,ending:crlf?"crlf" as const:ending};
    const size=byteLength(JSON.stringify(row))+1;
    if(base+size>RANGE_LIMITS.wireBytes)throw Error("A requested line exceeds the range output limit; no partial line returned");
    if(base+wire+size>RANGE_LIMITS.wireBytes){out.limited=true;out.nextLine=line;stop=true;return;}
    out.lines.push(row);wire+=size;
   }
   piece="";hasPending=false;line++;
   if(line>endLine){out.nextLine=line;stop=true;}
  };
  function consume(text:string){
   if(text.includes("\0"))throw Error("Binary file prefix rejected");
   let from=0;
   while(!stop&&from<text.length){
    const nl=text.indexOf("\n",from);
    if(nl<0){const rest=text.slice(from);hasPending ||= rest.length>0;add(rest);break;}
    add(text.slice(from,nl));complete("lf");from=nl+1;
   }
  }
  const buf=Buffer.allocUnsafe(RANGE_LIMITS.chunkBytes);
  while(!stop&&offset<Number(st.size)){
   abort(signal);
   const {bytesRead}=await handle.read(buf,0,Math.min(buf.length,Number(st.size)-offset),offset);
   if(!bytesRead)throw Error("File changed during range read");
   offset+=bytesRead;consume(decoder.decode(buf.subarray(0,bytesRead),{stream:true}));
  }
  // EOF is confirmed only if all bytes were consumed and no unprocessed
  // records remain in the last chunk. A precise nextLine may still lead to
  // EOF, since the prefix scan deliberately does not inspect an unseen tail.
  if(!stop&&offset===Number(st.size)){
   consume(decoder.decode());
   if(!stop&&hasPending)complete("none");
   if(!out.limited){out.eof=true;out.nextLine=null;}
  }
  out.scannedBytes=offset;
  const final=await handle.stat({bigint:true}),verify=await workspace.checked(relative,"read"),latest=await lstat(verify.absolute,{bigint:true});
  if(verify.absolute!==absolute||stamp(st)!==stamp(final)||stamp(final)!==stamp(latest))throw Error("File changed during range read");
  abort(signal);return out;
 }finally{await handle.close();}
}
