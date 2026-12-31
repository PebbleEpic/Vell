import {lstat} from "node:fs/promises";
import type {BigIntStats} from "node:fs";
import type {Workspace} from "../tools/workspace.js";
import {LIMITS} from "../core/limits.js";
import {hashText,type ObservedState} from "./model.js";

export type ExactSnapshot={text:string;hash:string;identity:string;fileKey:string};
export function abort(signal?:AbortSignal){if(signal?.aborted)throw Error("Change-set cancelled");}
function identity(s:BigIntStats):string{
  return [s.dev,s.ino,s.size,s.mode,s.nlink,s.mtimeNs,s.ctimeNs].join(":");
}
export async function snapshot(workspace:Workspace,file:string,signal?:AbortSignal):Promise<ExactSnapshot>{
  abort(signal);
  const checked=await workspace.checked(file,"read"),start=await lstat(checked.absolute,{bigint:true});
  const text=await workspace.read(file,LIMITS.fileBytes,signal),verified=await workspace.checked(file,"read"),end=await lstat(verified.absolute,{bigint:true});
  if(!start.isFile()||start.nlink!==1n||checked.absolute!==verified.absolute||identity(start)!==identity(end))
    throw Error("File changed while gathering change-set identity");
  abort(signal);
  return {text,hash:hashText(text),identity:identity(end),fileKey:[end.dev,end.ino].join(":")};
}
export function sameSnapshot(a:ExactSnapshot,b:ExactSnapshot):boolean{
  return a.identity===b.identity&&a.text===b.text;
}
export async function observe(workspace:Workspace,file:{path:string;beforeHash:string;afterHash:string}):Promise<ObservedState>{
  try{
    const actual=await snapshot(workspace,file.path);
    return {observation:actual.hash===file.beforeHash?"before":actual.hash===file.afterHash?"after":"other",observedHash:actual.hash};
  }catch{return {observation:"unavailable"};}
}
