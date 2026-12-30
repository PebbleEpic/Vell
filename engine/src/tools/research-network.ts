// Public documentation transport, intentionally not a browser or generic HTTP client.
import {lookup} from "node:dns/promises";
import {request as httpsRequest,type RequestOptions} from "node:https";
import type {ClientRequest,IncomingMessage} from "node:http";
import {isIP} from "node:net";
import {checkServerIdentity} from "node:tls";
import {byteLength} from "../core/limits.js";

export const PAGE_INPUT_LIMIT=512*1024;
export type PinnedPage={mime:string,text:string};
export type IPv4Resolver=(host:string)=>Promise<readonly string[]>;
export type PageRequest=(url:URL,address:string,signal:AbortSignal)=>Promise<PinnedPage>;

export function publicURL(value:string):URL {
  if(typeof value!=="string"||!value||byteLength(value)>2048||/[\s\\\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value)||!/^https:\/\//iu.test(value))throw Error("Supply an explicit public HTTPS URL (without whitespace)");
  let u:URL;try{u=new URL(value);}catch{throw Error("Invalid public HTTPS URL");}
  const host=u.hostname.toLowerCase();
  if(u.protocol!=="https:"||u.username||u.password||u.port||host.endsWith(".")||isIP(host)||host.startsWith("[")||!host.includes(".")||host.length>253)
    throw Error("Public DNS hostname on HTTPS port 443 required; credentials, IP literals and other ports are not allowed");
  if(host.split(".").some(s=>!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(s))||
      /\.(?:localhost|local|localdomain|internal|intranet|lan|home|corp|test|invalid|example|onion|arpa)$/iu.test(host))
    throw Error("Local or reserved hostname is not allowed");
  for(const name of u.searchParams.keys())if(/^(?:access[_-]?token|auth(?:orization)?|api[_-]?key|secret|password|session(?:id)?|signature|token|x-amz-(?:credential|security-token|signature)|sig)$/iu.test(name))
    throw Error("Credential-like URL query parameter is not allowed");
  u.hash="";return u;
}
export function isPublicIPv4(address:string):boolean {
  if(isIP(address)!==4)return false;
  const [a,b,c]=address.split(".").map(Number);
  if(a===undefined||b===undefined||c===undefined)return false;
  // Conservative deny-list of IANA special-purpose, RFC1918, link-local,
  // benchmarking, documentation, multicast, reserved and transition networks.
  if(a===0||a===10||a===127||a>=224||(a===100&&b>=64&&b<=127)||(a===169&&b===254)||(a===172&&b>=16&&b<=31))return false;
  if(a===192&&((b===0&&(c===0||c===2))||b===168||(b===88&&c===99)||(b===31&&c===196)||(b===52&&c===193)||(b===175&&c===48)))return false;
  if(a===198&&(b===18||b===19||b===51&&c===100))return false;
  if(a===203&&b===0&&c===113)return false;
  return true;
}
export const resolveIPv4:IPv4Resolver=async host=>(await lookup(host,{family:4,all:true,verbatim:true})).map(x=>x.address);
function cancellation<T>(p:Promise<T>,signal:AbortSignal):Promise<T>{
  return new Promise((resolve,reject)=>{
    if(signal.aborted){p.catch(()=>{});reject(Error("Network operation cancelled"));return;}
    const stop=()=>reject(Error("Network operation cancelled"));
    signal.addEventListener("abort",stop,{once:true});
    p.then(resolve,reject).finally(()=>signal.removeEventListener("abort",stop)).catch(()=>{});
  });
}
export async function pickPublicAddress(url:URL,resolver:IPv4Resolver,signal:AbortSignal):Promise<string>{
  let result:readonly string[];
  try{result=await cancellation(resolver(url.hostname),signal);}catch{throw Error(signal.aborted?"Network operation cancelled":"DNS resolution failed for the approved public hostname; check your network connection");}
  if(!result.length||result.length>32||result.some(ip=>!isPublicIPv4(ip)))throw Error("DNS did not resolve exclusively to permitted public IPv4 addresses");
  if(signal.aborted)throw Error("Network operation cancelled");
  return result[0]!;
}
export function pinnedOptions(url:URL,address:string,signal:AbortSignal):RequestOptions{
  if(!isPublicIPv4(address))throw Error("Resolved address rejected");
  // Numeric connection target avoids a second DNS query and rebinding. Explicit
  // SNI and certificate verification still authenticate the user's DNS hostname.
  return {protocol:"https:",hostname:address,port:443,path:url.pathname+url.search,method:"GET",
    servername:url.hostname,checkServerIdentity:(_host,cert)=>checkServerIdentity(url.hostname,cert),
    rejectUnauthorized:true,agent:false,family:4,signal,maxHeaderSize:16*1024,
    headers:{Host:url.host,Accept:"text/html, text/plain, text/markdown, application/xhtml+xml","Accept-Encoding":"identity","User-Agent":"Vell-Documentation-Reader/0.8"}};
}
type Connector=(options:RequestOptions,callback:(response:IncomingMessage)=>void)=>ClientRequest;
/** Injectable connector for deterministic protocol fixtures; the actual runtime
 * always uses Node HTTPS with the pinned numeric target. No environment override. */
export function createPinnedRequester(connect:Connector=httpsRequest):PageRequest{return (url,address,signal)=>new Promise((resolve,reject)=>{
  const req=connect(pinnedOptions(url,address,signal),res=>{
    const fail=(message:string)=>{reject(Error(message));res.destroy();req.destroy();};
    res.on("error",()=>reject(Error("Public page read failed")));
    // Deliberately do not follow even public-to-public redirects: a redirect
    // target is a new disclosure that must be explicitly approved.
    if(res.statusCode!==200){fail("Page returned HTTP "+(res.statusCode??"unknown")+"; redirects are not followed");return;}
    const type=String(res.headers["content-type"]??"").toLowerCase();
    const mime=type.split(";")[0]?.trim()??"";
    if(!["text/html","text/plain","text/markdown","application/xhtml+xml"].includes(mime)){fail("Page is not a supported text/documentation format");return;}
    const charset=/charset\s*=\s*["']?([^;"'\s]+)/iu.exec(type)?.[1];
    if(charset&&!["utf-8","utf8","us-ascii"].includes(charset)){fail("Page character encoding is not supported (UTF-8 only)");return;}
    if(res.headers["content-encoding"]&&res.headers["content-encoding"]!=="identity"){fail("Compressed page responses are not supported");return;}
    const length=res.headers["content-length"];
    if(length&&(!/^\d+$/u.test(length)||Number(length)>PAGE_INPUT_LIMIT)){fail("Page exceeds the response size limit");return;}
    let bytes=0;const chunks:Buffer[]=[];
    res.on("data",(raw:Buffer)=>{
      const chunk=Buffer.from(raw);bytes+=chunk.byteLength;
      if(bytes>PAGE_INPUT_LIMIT){fail("Page exceeds the response size limit");return;}
      chunks.push(chunk);
    });
    res.on("end",()=>{
      try{resolve({mime,text:new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks))});}
      catch{reject(Error("Page returned malformed UTF-8"));}
    });
    res.on("aborted",()=>reject(Error("Public page response interrupted")));
  });
  req.on("error",()=>reject(Error("Public HTTPS connection failed")));
  req.end();
});}
export const requestPinned:PageRequest=createPinnedRequester();
