import {spawn} from "node:child_process";
import {lstat,realpath} from "node:fs/promises";
import path from "node:path";
import {discoverInstalledAgents,isStandaloneAgent,type InstalledAgentCandidate} from "./discovery.js";
import {minimalEnvironment} from "../tools/process.js";

/** This is a terminal handoff, not an inference API. No prompts, arguments,
 * credential values or Vell state are sent to the external app. */
export function standaloneEnvironment(source:NodeJS.ProcessEnv=process.env):NodeJS.ProcessEnv{
 const env=minimalEnvironment(source);
 // Preserve platform configuration locations and terminal presentation only.
 // Do not inherit API keys, tokens, NODE_OPTIONS or project-controlled flags.
 const allowed=new Set(["APPDATA","LOCALAPPDATA","PROGRAMDATA","XDG_CONFIG_HOME","XDG_DATA_HOME","XDG_CACHE_HOME","XDG_STATE_HOME","TERM","COLORTERM","TERM_PROGRAM","NO_COLOR"]);
 for(const [k,v] of Object.entries(source))if(v!==undefined&&allowed.has(k.toUpperCase()))env[k]=v;
 for(const k of Object.keys(env))if(k.toUpperCase()==="PATH"){
  env[k]=env[k]!.split(path.delimiter).filter(p=>path.isAbsolute(p)&&!/[\p{Cc}\p{Cf}]/u.test(p)).join(path.delimiter);
 }
 return env;
}
export type StandaloneSelection={candidate:InstalledAgentCandidate;cwd:string;identity:string;cwdIdentity:string};
function identity(st:Awaited<ReturnType<typeof lstat>>):string{return [st.dev,st.ino,st.size,st.mtimeMs,st.ctimeMs,st.mode].join(":");}
export async function selectStandaloneAgent(id:unknown,executable:string,cwd:string,env:NodeJS.ProcessEnv=process.env):Promise<StandaloneSelection>{
 if(!isStandaloneAgent(id))throw Error("Unsupported standalone agent");
 if(!path.isAbsolute(executable)||executable.length>4096||/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(executable))throw Error("Specify the exact absolute executable printed by external discover");
 const root=await realpath(cwd);
 const candidate=(await discoverInstalledAgents(root,env)).find(c=>c.id===id&&c.path===executable&&c.standalone);
 if(!candidate)throw Error("No matching standalone executable; run vell external discover and choose its native executable");
 const st=await lstat(candidate.path);
 if(!st.isFile()||await realpath(candidate.path)!==candidate.path)throw Error("Standalone executable changed; rediscover it");
 const dir=await lstat(root);if(!dir.isDirectory())throw Error("Workspace is not a directory");
 return {candidate,cwd:root,identity:identity(st),cwdIdentity:[dir.dev,dir.ino].join(":")};
}
export async function openStandaloneAgent(selected:StandaloneSelection,env:NodeJS.ProcessEnv=process.env):Promise<number>{
 if(!process.stdin.isTTY||!process.stdout.isTTY)throw Error("Standalone agent launch requires an interactive terminal");
 // Re-resolve after the user's approval. Same-path binary replacement or
 // workspace directory swap fails rather than silently launching another file.
 const current=await selectStandaloneAgent(selected.candidate.id,selected.candidate.path,selected.cwd,env);
 if(current.identity!==selected.identity||current.cwdIdentity!==selected.cwdIdentity)throw Error("Executable or workspace changed; review the new candidate");
 return await new Promise((resolve,reject)=>{
  const child=spawn(current.candidate.path,[],{cwd:current.cwd,stdio:"inherit",shell:false,windowsHide:false,env:standaloneEnvironment(env)});
  // Terminal Ctrl+C reaches both foreground processes. Keep Vell alive to
  // return the external application's observed exit status, without trapping
  // or simulating its own prompts.
  const interrupt=()=>{};process.on("SIGINT",interrupt);
  const cleanup=()=>process.removeListener("SIGINT",interrupt);
  child.once("error",()=>{cleanup();reject(Error("Could not launch selected standalone agent"));});
  child.once("close",(code,signal)=>{cleanup();resolve(code??(signal==="SIGINT"?130:1));});
 });
}
