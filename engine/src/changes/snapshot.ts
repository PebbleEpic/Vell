import {constants} from "node:fs";
import {lstat,open,realpath} from "node:fs/promises";
import type {BigIntStats} from "node:fs";
import type {Workspace} from "../tools/workspace.js";
import {LIMITS} from "../core/limits.js";
import {hashText,type ObservedState} from "./model.js";

export type ExactSnapshot={text:string;hash:string;identity:string;fileKey:string};
export function abort(signal?:AbortSignal){if(signal?.aborted)throw Error("Change-set cancelled");}
export function fileIdentity(s:BigIntStats):string{
  return [s.dev,s.ino,s.size,s.mode,s.nlink,s.mtimeNs,s.ctimeNs].join(":");
}
export function fileKey(s:BigIntStats):string{return [s.dev,s.ino].join(":");}
/** Rename may change ctime without changing the inode, mode or data. This
 * identity is evidence linking a stage inode to its destination, not a
 * complete CAS token. Once promoted, use the full post-rename identity. */
export function renameIdentity(identity:string):string{return identity.split(":").slice(0,6).join(":");}
export async function inspectExact(absolute:string,signal?:AbortSignal):Promise<ExactSnapshot>{
  abort(signal);
  const start=await lstat(absolute,{bigint:true});
  if(!start.isFile()||start.isSymbolicLink()||start.nlink!==1n||start.size>BigInt(LIMITS.fileBytes)||await realpath(absolute)!==absolute)throw Error("Expected bounded, unlinked regular text file");
  const handle=await open(absolute,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
  try{
    const initial=await handle.stat({bigint:true});
    if(fileIdentity(start)!==fileIdentity(initial))throw Error("File changed while opening");
    const bytes=Buffer.alloc(Number(start.size)+1);let used=0;
    while(used<bytes.length){
      abort(signal);
      const r=await handle.read(bytes,used,bytes.length-used,used);
      if(!r.bytesRead)break;used+=r.bytesRead;
    }
    const end=await handle.stat({bigint:true}),named=await lstat(absolute,{bigint:true});
    if(BigInt(used)!==start.size||fileIdentity(start)!==fileIdentity(end)||fileIdentity(start)!==fileIdentity(named)||await realpath(absolute)!==absolute)throw Error("File changed while gathering change-set identity");
    // Unlike Workspace.read's display text, retain BOM and exact UTF-8 bytes.
    // A BOM inserted externally must never compare equal to a reviewed file.
    const text=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,used));
    if(!bytes.subarray(0,used).equals(Buffer.from(text,"utf8")))throw Error("Text did not round-trip exactly");
    abort(signal);
    return {text,hash:hashText(text),identity:fileIdentity(end),fileKey:fileKey(end)};
  }finally{await handle.close();}
}
export async function snapshot(workspace:Workspace,file:string,signal?:AbortSignal):Promise<ExactSnapshot>{
  const checked=await workspace.checked(file,"read"),found=await inspectExact(checked.absolute,signal),again=await workspace.checked(file,"read");
  if(checked.absolute!==again.absolute||fileIdentity(await lstat(again.absolute,{bigint:true}))!==found.identity)throw Error("File changed while verifying project path");
  return found;
}
export function sameSnapshot(a:ExactSnapshot,b:ExactSnapshot):boolean{
  return a.identity===b.identity&&a.hash===b.hash&&a.text===b.text;
}
export async function observe(workspace:Workspace,file:{path:string;beforeHash:string;afterHash:string}):Promise<ObservedState>{
  try{
    const actual=await snapshot(workspace,file.path);
    return {observation:actual.hash===file.beforeHash?"before":actual.hash===file.afterHash?"after":"other",observedHash:actual.hash,observedIdentity:actual.identity};
  }catch{return {observation:"unavailable"};}
}
