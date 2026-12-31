import {constants as flags,type BigIntStats} from "node:fs";
import {lstat,opendir,open,realpath,type FileHandle} from "node:fs/promises";
import path from "node:path";
import {Workspace,validRelative} from "./workspace.js";
import {sensitiveIndexPath} from "./index-privacy.js";
import {checkIndexSignal,orderedBatch} from "./index-batch.js";

export const fileIdentity=(st:BigIntStats)=>[st.dev,st.ino,st.mode,st.nlink,st.size,st.mtimeNs,st.ctimeNs].join(":");
const dirIdentity=(st:BigIntStats)=>[st.dev,st.ino,st.mode,st.mtimeNs,st.ctimeNs].join(":");
const directoryOk=(st:BigIntStats)=>st.isDirectory()&&!st.isSymbolicLink();
const regular=(st:BigIntStats)=>st.isFile()&&!st.isSymbolicLink()&&st.nlink===1n&&st.size<=BigInt(Number.MAX_SAFE_INTEGER);
export type IndexCandidate={path:string;name:string;directory:boolean;size:number;identity:string};
export type DirectoryScan={children:IndexCandidate[];visited:number;skipped:number;truncated:boolean};
export class DirectoryScanError extends Error{
 constructor(readonly visited:number,cause:unknown){super(cause instanceof Error?cause.message:"Index directory scan failed",{cause});}
}
type NameEntry={path:string;name:string;directory:boolean};
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
function samePath(a:string,b:string):boolean{return process.platform==="win32"?a.toLowerCase()===b.toLowerCase():a===b;}
/**
 * Linux: pin each validated directory; enumerate via the procfd path and
 * lstat descendants relative to that descriptor. Never enumerate an
 * unverified descriptor, and discard the listing if the named directory
 * identity or modification/change time differs at completion.
 * Other platforms retain checked-before/after and per-candidate validation.
 * Defense in depth, not a kernel sandbox against hostile local users.
 */
export async function scanIndexDirectory(workspace:Workspace,relative:string,maxEntries:number,signal?:AbortSignal):Promise<DirectoryScan>{
 checkIndexSignal(signal);
 if(!validRelative(relative,true)||sensitiveIndexPath(relative))throw Error("Unsafe project-relative path");
 if(!Number.isSafeInteger(maxEntries)||maxEntries<1||maxEntries>10000)throw Error("Invalid index entry bound");
 const checked=await workspace.checked(relative,"directory"),initial=await lstat(checked.absolute,{bigint:true});
 if(!directoryOk(initial))throw Error("Index directory replaced");
 let handle:FileHandle|undefined,anchor=checked.absolute;
 const names:NameEntry[]=[];let visited=0,skipped=0,truncated=false;
 try{
  if(process.platform==="linux"){
   handle=await open(checked.absolute,flags.O_RDONLY|flags.O_DIRECTORY|flags.O_NOFOLLOW);
   const pinned=await handle.stat({bigint:true});
   anchor="/proc/self/fd/"+handle.fd;
   if(!directoryOk(pinned)||dirIdentity(initial)!==dirIdentity(pinned)||!samePath(await realpath(anchor),checked.absolute))
    throw Error("Unverified directory descriptor");
  }
  const listing=await opendir(anchor,{bufferSize:64});
  for await(const child of listing){
   checkIndexSignal(signal);
   if(visited>=maxEntries){truncated=true;break;}
   visited++;
   const p=relative==="."?child.name:relative+"/"+child.name;
   if(!validRelative(p)||sensitiveIndexPath(p)||child.isSymbolicLink()||!(child.isFile()||child.isDirectory())){
    skipped++;continue;
   }
   names.push({path:p,name:child.name,directory:child.isDirectory()});
  }
  names.sort((a,b)=>compare(a.path,b.path));
  const examined=await orderedBatch(names,async(entry):Promise<IndexCandidate|null>=>{
   checkIndexSignal(signal);
   try{
    // Descriptor-scoped lstat never follows a final symlink. On platforms
    // without descriptor anchors retain Workspace.checked per candidate.
    const absolute=handle?path.join(anchor,entry.name):(await workspace.checked(entry.path,entry.directory?"directory":"read")).absolute;
    const st=await lstat(absolute,{bigint:true});
    if(entry.directory?!directoryOk(st):!regular(st))return null;
    return {...entry,size:Number(st.size),identity:fileIdentity(st)};
   }catch{checkIndexSignal(signal);return null;}
  },signal);
  const verify=await workspace.checked(relative,"directory"),final=await lstat(verify.absolute,{bigint:true});
  if(!directoryOk(final)||!samePath(verify.absolute,checked.absolute)||dirIdentity(initial)!==dirIdentity(final))
   throw Error("Index directory changed during scan");
  if(handle){
   if(dirIdentity(await handle.stat({bigint:true}))!==dirIdentity(final)||!samePath(await realpath(anchor),verify.absolute))
    throw Error("Pinned index directory changed during scan");
  }
  const children=examined.filter((x):x is IndexCandidate=>x!==null);
  skipped+=examined.length-children.length;
  if(examined.length!==children.length)truncated=true;
  checkIndexSignal(signal);return {children,visited,skipped,truncated};
 }catch(error){checkIndexSignal(signal);throw new DirectoryScanError(visited,error);}
 finally{await handle?.close();}
}
/** Final identity validation for returned evidence and cold reads. */
export async function candidateCurrent(workspace:Workspace,candidate:IndexCandidate,signal?:AbortSignal):Promise<boolean>{
 checkIndexSignal(signal);
 try{
  const checked=await workspace.checked(candidate.path,candidate.directory?"directory":"read");
  const st=await lstat(checked.absolute,{bigint:true});
  return (candidate.directory?directoryOk(st):regular(st))&&fileIdentity(st)===candidate.identity;
 }catch{checkIndexSignal(signal);return false;}
}
