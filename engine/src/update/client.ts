/** Fixed-origin update metadata and download client. No provider credentials or project data. */
import {createHash} from "node:crypto";
import {readFile,lstat,realpath} from "node:fs/promises";
import {homedir} from "node:os";
import {basename,dirname,join,resolve} from "node:path";

export const RELEASES_PAGE="https://github.com/PebbleEpic/Vell/releases";
const LATEST_API="https://api.github.com/repos/PebbleEpic/Vell/releases/latest";
const MAX_METADATA=2*1024*1024;
export const MAX_DOWNLOAD=64*1024*1024;
export type ReleaseAsset={version:string;name:string;url:string;sha256:string;size:number};
export type UpdateCheck={status:"current"|"available"|"unavailable";currentVersion:string;latestVersion?:string;installable:boolean;detail:string;release?:ReleaseAsset};
const stable=/^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/u;
type Dict=Record<string,unknown>;
const object=(x:unknown):Dict|undefined=>x&&typeof x==="object"&&!Array.isArray(x)?x as Dict:undefined;
export function compareStableVersions(a:string,b:string):number{
  if(!stable.test(a)||!stable.test(b))throw Error("Only stable numeric release versions are supported.");
  const aa=a.split(".").map(Number),bb=b.split(".").map(Number);
  for(let i=0;i<3;i++){const delta=aa[i]!-bb[i]!;if(delta)return Math.sign(delta);}
  return 0;
}
export function automaticUpdateEnabled(save:boolean,checkUpdates?:boolean):boolean{
  return save&&checkUpdates!==false&&process.env.VELL_UPDATE_CHECK!=="0";
}
function canonicalAsset(version:string,tag:string){return RELEASES_PAGE+"/download/"+tag+"/Vell-"+version+"-User-Setup.zip";}
export function parseRelease(raw:unknown,currentVersion:string):UpdateCheck{
  const unavailable=(detail:string,latestVersion?:string):UpdateCheck=>({status:"unavailable",currentVersion,installable:false,detail,...(latestVersion?{latestVersion}:{})});
  if(!stable.test(currentVersion))return unavailable("Current release version is not a stable semantic version.");
  const r=object(raw);
  if(!r||r.draft!==false||r.prerelease!==false||typeof r.tag_name!=="string")return unavailable("No verified stable GitHub release metadata.");
  const tag=r.tag_name,version=tag.replace(/^v/u,"");
  if(!stable.test(version)||!(tag===version||tag==="v"+version))return unavailable("Latest release tag is not a stable version.");
  if(compareStableVersions(version,currentVersion)<=0)return {status:"current",currentVersion,latestVersion:version,installable:false,detail:version===currentVersion?"Vell is up to date.":"Installed Vell is newer than the latest stable release; no downgrade."};
  const name="Vell-"+version+"-User-Setup.zip";
  if(!Array.isArray(r.assets)||r.assets.length>1024)return unavailable("Release asset metadata is missing or exceeds limits.",version);
  const matches=r.assets.filter((a:unknown)=>object(a)?.name===name);
  const a=matches.length===1?object(matches[0]):undefined;
  const url=canonicalAsset(version,tag);
  if(!a||a.state!=="uploaded"||a.browser_download_url!==url||typeof a.size!=="number"||
     !Number.isSafeInteger(a.size)||a.size<1||a.size>MAX_DOWNLOAD||typeof a.digest!=="string"||!/^sha256:[a-f0-9]{64}$/u.test(a.digest)){
    return unavailable("A newer release exists, but its exact setup ZIP and GitHub SHA256 digest are not verified. Use the official release page.",version);
  }
  return {status:"available",currentVersion,latestVersion:version,installable:false,detail:"Verified stable release available.",release:{version,name,url,size:a.size,sha256:a.digest.slice(7)}};
}
function installLocation(version:string){
  if(!stable.test(version))return undefined;
  if(process.platform==="win32"){
    if(!process.env.LOCALAPPDATA)return undefined;
    return {root:join(process.env.LOCALAPPDATA,"Vell","releases",version),shim:join(process.env.LOCALAPPDATA,"Vell","bin","vell.cmd")};
  }
  if(process.platform==="linux"||process.platform==="darwin")return {root:join(homedir(),".local","share","vell","releases",version),shim:join(homedir(),".local","bin","vell")};
  return undefined;
}
const shellQuote=(s:string)=>"'"+s.replaceAll("'","'\"'\"'")+"'";
/** Only user-setup installations whose owned launcher still targets this exact
 * release may replace the launcher. Old releases cannot roll back newer ones. */
export async function isManagedInstallation(version:string):Promise<boolean>{
  try{
    const loc=installLocation(version),entry=process.argv[1];
    if(!loc||!entry||basename(entry)!=="launch.mjs")return false;
    const root=await realpath(dirname(resolve(entry))),expected=resolve(loc.root);
    const eq=(a:string,b:string)=>process.platform==="win32"?a.toLowerCase()===b.toLowerCase():a===b;
    if(!eq(root,expected)||!eq(await realpath(loc.root),expected))return false;
    const stat=await lstat(loc.shim);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>8192)return false;
    const node=await realpath(process.execPath),script=join(root,"launch.mjs");
    const text=await readFile(loc.shim,"utf8");
    if(process.platform==="win32")return text===["@echo off","rem Vell managed launcher v1","setlocal DisableDelayedExpansion",`"${node}" "${script}" %*`,"exit /b %errorlevel%",""].join("\r\n");
    return text==="#!/bin/sh\n# Vell managed user launcher v1\nexec "+shellQuote(node)+" "+shellQuote(script)+' "$@"\n';
  }catch{return false;}
}
const signalFor=(ms:number,signal?:AbortSignal)=>signal?AbortSignal.any([signal,AbortSignal.timeout(ms)]):AbortSignal.timeout(ms);
type Fetch=typeof fetch;
async function boundedBody(r:Response,max:number,signal:AbortSignal):Promise<Buffer>{
  const len=r.headers.get("content-length");
  if(len!==null&&(!/^\d{1,12}$/u.test(len)||Number(len)>max))throw Error("Update response exceeds size limit.");
  if(!r.body)throw Error("Empty update response.");
  const reader=r.body.getReader();let size=0;const chunks:Buffer[]=[];
  try{
    while(true){signal.throwIfAborted();const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>max)throw Error("Update response exceeds size limit.");chunks.push(Buffer.from(value));}
    return Buffer.concat(chunks,size);
  }finally{await reader.cancel().catch(()=>{});}
}
export async function checkForUpdate(currentVersion:string,signal?:AbortSignal,request:Fetch=fetch):Promise<UpdateCheck>{
  try{
    const stop=signalFor(8000,signal);
    const r=await request(LATEST_API,{redirect:"error",signal:stop,headers:{accept:"application/vnd.github+json","user-agent":"Vell-Update","x-github-api-version":"2022-11-28"}});
    if(!r.ok){await r.body?.cancel().catch(()=>{});throw Error("Release metadata unavailable (HTTP "+r.status+").");}
    const parsed=parseRelease(JSON.parse((await boundedBody(r,MAX_METADATA,stop)).toString("utf8")),currentVersion);
    if(parsed.status==="available"){parsed.installable=await isManagedInstallation(currentVersion);if(!parsed.installable)parsed.detail+=" This installation must be updated using its original package or setup method.";}
    return parsed;
  }catch{return {status:"unavailable",currentVersion,installable:false,detail:"Could not verify the official release. Try again later or visit "+RELEASES_PAGE+"."};}
}
export function validateAsset(asset:ReleaseAsset){
  if(!stable.test(asset.version)||asset.name!=="Vell-"+asset.version+"-User-Setup.zip"||
    ![canonicalAsset(asset.version,asset.version),canonicalAsset(asset.version,"v"+asset.version)].includes(asset.url)||
    !Number.isSafeInteger(asset.size)||asset.size<1||asset.size>MAX_DOWNLOAD||! /^[a-f0-9]{64}$/u.test(asset.sha256))throw Error("Unverified release asset.");
}
const allowedRedirect=(url:URL)=>url.protocol==="https:"&&!url.username&&!url.password&&!url.port&&!url.hash&&
  ["release-assets.githubusercontent.com","objects.githubusercontent.com"].includes(url.hostname)&&
  /^\/github-production-release-asset(?:-[a-z0-9]+)?\//u.test(url.pathname);
export async function downloadRelease(asset:ReleaseAsset,signal?:AbortSignal,request:Fetch=fetch):Promise<Buffer>{
  validateAsset(asset);
  const stop=signalFor(90_000,signal);let url=asset.url;
  for(let redirects=0;redirects<=3;redirects++){
    const r=await request(url,{redirect:"manual",signal:stop,headers:{accept:"application/octet-stream","user-agent":"Vell-Update"}});
    if([301,302,303,307,308].includes(r.status)){
      const location=r.headers.get("location");await r.body?.cancel().catch(()=>{});
      if(!location||redirects===3)throw Error("Too many or invalid release redirects.");
      const next=new URL(location,url);if(!allowedRedirect(next))throw Error("Release download redirected to an untrusted location.");url=next.href;continue;
    }
    if(!r.ok){await r.body?.cancel().catch(()=>{});throw Error("Release download failed (HTTP "+r.status+").");}
    const bytes=await boundedBody(r,asset.size,stop);
    if(bytes.length!==asset.size||createHash("sha256").update(bytes).digest("hex")!==asset.sha256)throw Error("Release size or SHA256 verification failed. Nothing installed.");
    return bytes;
  }
  throw Error("Release download did not complete.");
}
