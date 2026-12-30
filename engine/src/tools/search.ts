import { fileURLToPath } from "node:url";
import { access,readFile } from "node:fs/promises";
import { constants } from "node:fs";
import { createHash } from "node:crypto";
import { LIMITS } from "../core/limits.js";
import { runProcess } from "./process.js";
export type SearchFile={path:string;text:string};
export type Hit={path:string;line:number;text:string};
export type SearchResult={hits:Hit[];truncated:boolean;engine:"blood"|"typescript"};
const nativeBinary=fileURLToPath(new URL("../../native/bin/vell-core-linux-x64",import.meta.url));
const nativeManifest=fileURLToPath(new URL("../../native/bin/SHA256",import.meta.url));
function capUtf8(s:string,n:number):string{const buf=Buffer.from(s);if(buf.length<=n)return s;let end=n;while(end>0&&(buf[end]!&0xc0)===0x80)end--;return buf.subarray(0,end).toString("utf8");}
export function searchTS(files:SearchFile[],query:string,limit=LIMITS.maxMatches,signal?:AbortSignal):SearchResult{
  const active=()=>{if(signal?.aborted)throw Error("Project search cancelled");};active();
  if(typeof query!=="string"||!query||query.length>1024||!Number.isSafeInteger(limit)||limit<1||limit>LIMITS.maxMatches)throw Error("Invalid search query or limit");
  const hits:Hit[]=[];let truncated=false;
  outer:for(const f of files){
    active();let n=0;for(const raw of f.text.split("\n")){n++;if(n%256===0)active();const line=raw.endsWith("\r")?raw.slice(0,-1):raw;if(!line.includes(query))continue;
      if(hits.length>=limit){truncated=true;break outer;}
      hits.push({path:f.path,line:n,text:capUtf8(line,1000)});
    }
  }
  active();return {hits,truncated,engine:"typescript"};
}
export async function nativeAvailable():Promise<boolean>{
  if(process.platform!=="linux"||process.arch!=="x64"||process.env.VELL_NO_NATIVE==="1")return false;
  try{
    await access(nativeBinary,constants.X_OK);
    const expected=(await readFile(nativeManifest,"utf8")).trim();
    return /^[0-9a-f]{64}$/u.test(expected)&&createHash("sha256").update(await readFile(nativeBinary)).digest("hex")===expected;
  }catch{return false;}
}
export async function search(files:SearchFile[],query:string,cwd:string,signal?:AbortSignal):Promise<SearchResult>{
  if(signal?.aborted)throw Error("Project search cancelled");
  if(!query||query.length>1024)throw Error("Invalid search query");
  if(process.env.VELL_SEARCH_ENGINE==="blood"&&await nativeAvailable()){
    try{
      const result=await runProcess([nativeBinary],cwd,{stdin:JSON.stringify({files,query,limit:LIMITS.maxMatches}),limit:512*1024,timeout:10_000,...(signal?{signal}:{})});
      if(result.status!==0||result.truncated||result.timedOut)throw Error("Native search failed");
      const v=JSON.parse(result.stdout);
      if(!Array.isArray(v.hits)||v.hits.length>LIMITS.maxMatches||typeof v.truncated!=="boolean")throw Error("Bad native reply");
      const sources=new Map(files.map(f=>[f.path,f.text])),lines=new Map<string,string[]>(),seen=new Set<string>();
      for(const h of v.hits as Hit[]){
        if(!h||typeof h.path!=="string"||!sources.has(h.path)||!Number.isInteger(h.line)||h.line<1||typeof h.text!=="string")throw Error("Bad native hit");
        let rows=lines.get(h.path);if(!rows){rows=sources.get(h.path)!.split("\n");lines.set(h.path,rows);}
        const raw=rows[h.line-1],line=raw?.endsWith("\r")?raw.slice(0,-1):raw,id=h.path+"\0"+h.line;
        if(line===undefined||!line.includes(query)||capUtf8(line,1000)!==h.text||seen.has(id))throw Error("Native hit does not match inspected source");
        seen.add(id);
      }
      if(signal?.aborted)throw Error("Project search cancelled");
      return {hits:v.hits,truncated:v.truncated,engine:"blood"};
    }catch(e){if(signal?.aborted)throw e;/* Safe original TypeScript fallback. */}
  }
  return searchTS(files,query,LIMITS.maxMatches,signal);
}
