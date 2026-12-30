import {constants as fsFlags} from "node:fs";
import {open,lstat} from "node:fs/promises";
import {asObject,byteLength,LIMITS} from "../core/limits.js";
import type {ApprovalRequest} from "../core/types.js";
import {Workspace,validRelative} from "./workspace.js";

export const PATCH_LIMITS=Object.freeze({hunks:16,fragmentBytes:8*1024,approvalBytes:32*1024});
export type PatchHunk={readonly index:number;readonly startLine:number;readonly startColumn:number;readonly endLine:number;readonly endColumn:number;readonly old:string;readonly new:string};
export type PreparedPatch={
  readonly path:string;
  readonly before:string;
  readonly after:string;
  readonly hunks:readonly PatchHunk[];
  readonly approval:Readonly<ApprovalRequest>;
  readonly summary:string;
};
type ParsedPatch={path:string;hunks:{old:string;new:string}[]};
type FileIdentity={dev:bigint;ino:bigint;size:bigint;mtimeNs:bigint;ctimeNs:bigint};
type Snapshot={text:string;identity:FileIdentity};
type PreparedState={workspace:Workspace;identity:FileIdentity;used:boolean};
const states=new WeakMap<PreparedPatch,PreparedState>();
// Serialize structured commits from this process. Other processes/tools are not
// participants in this lock; the underlying filesystem is not a transaction.
const active=new Set<string>();
const checkAbort=(signal?:AbortSignal)=>{if(signal?.aborted)throw Error("Patch cancelled before commit");};
function reviewable(s:string):boolean {
  return !/[\ud800-\udfff]/u.test(s)&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(s)&&!/\r(?!\n)/u.test(s);
}
function parse(input:unknown):ParsedPatch{
  const obj=asObject(input);
  if(Object.keys(obj).length!==2||!Object.hasOwn(obj,"path")||!Object.hasOwn(obj,"hunks"))throw Error("Expected path and hunks only");
  if(typeof obj.path!=="string"||!validRelative(obj.path))throw Error("Unsafe project-relative path");
  if(!Array.isArray(obj.hunks)||obj.hunks.length<1||obj.hunks.length>PATCH_LIMITS.hunks)throw Error("Expected 1–16 patch hunks");
  const hunks=obj.hunks.map(raw=>{
    const h=asObject(raw);
    if(Object.keys(h).length!==2||!Object.hasOwn(h,"old")||!Object.hasOwn(h,"new")||typeof h.old!=="string"||typeof h.new!=="string"||!h.old)throw Error("Each hunk needs a nonempty old fragment and new text");
    if(byteLength(h.old)>PATCH_LIMITS.fragmentBytes||byteLength(h.new)>PATCH_LIMITS.fragmentBytes||!reviewable(h.old)||!reviewable(h.new))throw Error("Hunk exceeds exact preview limit or contains hidden controls");
    if(h.old===h.new)throw Error("Patch hunk makes no change");
    return {old:h.old,new:h.new};
  });
  return {path:obj.path,hunks};
}
function identical(a:FileIdentity,b:FileIdentity):boolean {
  return a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
}
// Workspace.read decodes UTF-8 without retaining a BOM. Reject BOM files here
// instead of allowing the existing write routine to remove an unreviewed byte.
async function readExact(workspace:Workspace,path:string,signal?:AbortSignal):Promise<Snapshot>{
  checkAbort(signal);
  const {absolute}=await workspace.checked(path,"read");
  const file=await open(absolute,fsFlags.O_RDONLY|(fsFlags.O_NOFOLLOW??0));
  try{
    const stat=await file.stat({bigint:true});
    if(!stat.isFile()||stat.nlink!==1n||stat.size>BigInt(LIMITS.fileBytes))throw Error("Expected bounded unlinked regular text file");
    const bytes=Buffer.alloc(LIMITS.fileBytes+1);let length=0;
    while(length<bytes.length){
      checkAbort(signal);
      const result=await file.read(bytes,length,bytes.length-length,length);
      if(!result.bytesRead)break;
      length+=result.bytesRead;
    }
    if(length>LIMITS.fileBytes)throw Error("File grew beyond patch limit");
    const end=await file.stat({bigint:true});
    const verify=await workspace.checked(path,"read");
    const named=await lstat(verify.absolute,{bigint:true});
    if(!identical(stat,end)||!identical(end,named)||!named.isFile()||named.nlink!==1n||verify.absolute!==absolute||BigInt(length)!==end.size)throw Error("File changed while preparing or verifying patch");
    if(length>=3&&bytes[0]===0xef&&bytes[1]===0xbb&&bytes[2]===0xbf)throw Error("UTF-8 BOM files are not supported by the structured patch writer");
    const text=new TextDecoder("utf-8",{fatal:true}).decode(bytes.subarray(0,length));
    if(!reviewable(text))throw Error("File contains unreviewable controls");
    checkAbort(signal);
    return {text,identity:{dev:end.dev,ino:end.ino,size:end.size,mtimeNs:end.mtimeNs,ctimeNs:end.ctimeNs}};
  }finally{await file.close();}
}
function location(text:string,offset:number):{line:number;column:number}{
  let line=1,start=0;
  for(let i=0;i<offset;i++)if(text.charCodeAt(i)===10){line++;start=i+1;}
  return {line,column:Array.from(text.slice(start,offset)).length+1};
}
function splitCRLF(text:string,offset:number):boolean{
  return offset>0&&offset<text.length&&text[offset-1]==="\r"&&text[offset]==="\n";
}
// JSON quoting makes tabs, trailing spaces, CRLF and missing final newline
// explicit; escape additional format/line/paragraph separators for terminal
// visibility without changing the actual edit. Space is visible before quotes.
function quote(s:string):string{
  return JSON.stringify(s).replace(/[\p{Cf}\p{Zl}\p{Zp}\u00a0\u2000-\u200a\u202f\u205f\u3000]/gu,ch=>{
    const units=ch.split("").map(c=>"\\u"+c.charCodeAt(0).toString(16).padStart(4,"0"));return units.join("");
  });
}
export async function preparePatch(workspace:Workspace,input:unknown,signal?:AbortSignal):Promise<PreparedPatch>{
  const parsed=parse(input);
  const snap=await readExact(workspace,parsed.path,signal),before=snap.text;
  const located=parsed.hunks.map((h,index)=>{
    const start=before.indexOf(h.old);
    if(start<0)throw Error("Hunk "+(index+1)+" does not match the original file");
    if(before.indexOf(h.old,start+1)>=0)throw Error("Hunk "+(index+1)+" must match exactly once");
    const end=start+h.old.length;
    if(splitCRLF(before,start)||splitCRLF(before,end))throw Error("Hunk "+(index+1)+" splits a CRLF line ending");
    const from=location(before,start),to=location(before,end);
    const meta:PatchHunk=Object.freeze({index:index+1,startLine:from.line,startColumn:from.column,endLine:to.line,endColumn:to.column,old:h.old,new:h.new});
    return {start,end,meta};
  }).sort((a,b)=>a.start-b.start);
  for(let i=1;i<located.length;i++)if(located[i]!.start<located[i-1]!.end)throw Error("Patch hunks overlap");
  const parts:string[]=[];let offset=0;
  for(const item of located){parts.push(before.slice(offset,item.start),item.meta.new);offset=item.end;}
  parts.push(before.slice(offset));const after=parts.join("");
  if(byteLength(after)>LIMITS.fileBytes||!reviewable(after)||after.startsWith("\ufeff"))throw Error("Patched file exceeds limit or contains unreviewable controls/BOM");
  if(before===after)throw Error("Patch makes no net change");
  const hunks=Object.freeze(located.map(item=>item.meta));
  const detail=parsed.path+"\n"+hunks.length+" exact, non-overlapping "+(hunks.length===1?"hunk":"hunks")+" in the original file. End positions are exclusive; columns count Unicode code points.\n"+
    hunks.map(h=>"\nHunk "+h.index+" · "+h.startLine+":"+h.startColumn+" → "+h.endLine+":"+h.endColumn+
      "\nRemove "+quote(h.old)+"\nInsert "+quote(h.new)).join("\n");
  if(byteLength(detail)>PATCH_LIMITS.approvalBytes)throw Error("Patch exceeds complete approval preview limit; split it");
  const approval:Readonly<ApprovalRequest>=Object.freeze({title:"Apply structured patch",detail,risk:"write"});
  const prepared:PreparedPatch=Object.freeze({path:parsed.path,before,after,hunks,approval,summary:"Patched "+parsed.path+" ("+hunks.length+" "+(hunks.length===1?"hunk":"hunks")+")"});
  states.set(prepared,{workspace,identity:snap.identity,used:false});return prepared;
}
/** The caller must obtain a fresh, affirmative approval of prepared.approval
 * before calling this method. Commit never trusts caller-supplied replacement
 * content and can only be used once, even when the file becomes stale.
 */
export async function commitPatch(workspace:Workspace,prepared:PreparedPatch,signal?:AbortSignal):Promise<void>{
  const state=states.get(prepared);
  if(!state||state.workspace!==workspace||state.used)throw Error("Unknown, foreign or already used prepared patch");
  const key=JSON.stringify([workspace.root,process.platform==="win32"?prepared.path.toLowerCase():prepared.path]);
  if(active.has(key))throw Error("Another structured patch is committing to the same path");
  checkAbort(signal);
  state.used=true;active.add(key);
  try{
    const current=await readExact(workspace,prepared.path,signal);
    if(current.text!==prepared.before||!identical(state.identity,current.identity))throw Error("File changed while waiting for patch approval");
    checkAbort(signal);
    // Atomic single-file replacement through the existing workspace writer.
    // The workspace's last validation and rename are not a filesystem-wide CAS.
    await workspace.atomicWrite(prepared.path,prepared.before,prepared.after);
  }finally{active.delete(key);}
}
