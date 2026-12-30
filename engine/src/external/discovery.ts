import {access,lstat,realpath} from "node:fs/promises";
import {constants as fsFlags} from "node:fs";
import path from "node:path";

export const STANDALONE_AGENT_IDS=["opencode","antigravity","gemini","pi","copilot","cursor","aider","amp","qwen","kiro"] as const;
export type StandaloneAgentId=typeof STANDALONE_AGENT_IDS[number];
export function isStandaloneAgent(value:unknown):value is StandaloneAgentId{return STANDALONE_AGENT_IDS.some(id=>id===value);}
export type InstalledAgentCandidate={id:string;name:string;path:string;adapter:"codex"|"claude"|"opencode"|null;launchable:boolean;standalone:boolean;source:"path"|"common";command:string};
const names=Object.freeze([
  {id:"codex",name:"Codex",adapter:"codex" as const,commands:["codex"]},
  {id:"claude",name:"Claude Code",adapter:"claude" as const,commands:["claude"]},
  {id:"opencode",name:"OpenCode",adapter:"opencode" as const,commands:["opencode"]},
  {id:"antigravity",name:"Antigravity CLI",adapter:null,commands:["agy"]},
  {id:"gemini",name:"Gemini CLI",adapter:null,commands:["gemini"]},
  {id:"pi",name:"Pi",adapter:null,commands:["pi"]},
  {id:"copilot",name:"GitHub Copilot CLI",adapter:null,commands:["copilot"]},
  // Cursor documents cursor-agent as the backward-compatible CLI alias.
  // Bare "agent" is deliberately not probed because unrelated tools use it.
  {id:"cursor",name:"Cursor CLI",adapter:null,commands:["cursor-agent"]},
  {id:"aider",name:"Aider",adapter:null,commands:["aider"]},
  {id:"amp",name:"Amp",adapter:null,commands:["amp"]},
  {id:"qwen",name:"Qwen Code",adapter:null,commands:["qwen"]},
  {id:"kiro",name:"Kiro CLI",adapter:null,commands:["kiro-cli"]}
]);
/** The same bounded, first-party app catalog serves discovery and UI. */
export const INSTALLED_AGENT_ROWS=Object.freeze(names.map(({id,name,adapter})=>Object.freeze({id,name:id==="codex"?"ChatGPT / Codex":name,managed:adapter!==null})));
const safePath=(p:string)=>path.isAbsolute(p)&&!/^[\\\\]{2}/u.test(p)&&!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(p)&&p.length<=4096;
function inside(parent:string,child:string):boolean{
  const relative=path.relative(parent,child);
  return !relative||(!path.isAbsolute(relative)&&relative!==".."&&!relative.startsWith(".."+path.sep));
}
type Directory={directory:string;source:"path"|"common"};
function directories(env:NodeJS.ProcessEnv):Directory[]{
 const result:Directory[]=(env.PATH??env.Path??"").split(path.delimiter).filter(safePath).slice(0,128).map(directory=>({directory,source:"path"}));
 const add=(base:string|undefined,...parts:string[])=>{if(base&&safePath(base))result.push({directory:path.join(base,...parts),source:"common"});};
 const home=process.platform==="win32"?env.USERPROFILE:env.HOME;
 if(home&&safePath(home)){
  for(const dir of [[".local","bin"],[".opencode","bin"],[".bun","bin"],[".cargo","bin"],["bin"],["scoop","shims"]])add(home,...dir);
 }
 if(process.platform==="win32"){
  add(env.APPDATA,"npm");add(env.LOCALAPPDATA,"Microsoft","WinGet","Links");add(env.LOCALAPPDATA,"Microsoft","WindowsApps");
  // Official Antigravity CLI installer uses %LOCALAPPDATA%\agy\bin.
  add(env.LOCALAPPDATA,"agy","bin");
  // Native npm payloads, not the editable .cmd/PS1 wrapper. Exact known
  // locations only; metadata evidence is not a package authenticity check.
  for(const pkg of ["opencode-ai","@opencode/cli"]){
   add(env.APPDATA,"npm","node_modules",pkg,"bin");
   for(const arch of (process.arch==="arm64"?["arm64"]:process.arch==="x64"?["x64-baseline","x64"]:[]))add(env.APPDATA,"npm","node_modules",pkg,"node_modules","opencode-windows-"+arch,"bin");
  }
 }else{
  for(const directory of ["/usr/local/bin","/usr/bin","/opt/homebrew/bin","/opt/local/bin"])result.push({directory,source:"common"});
 }
 return result;
}
/** Metadata-only bounded discovery of PATH and common user install locations.
 * Never runs a candidate, reads credentials, marks it trusted or claims auth.
 * Ignore relative/current-project paths, symlinks into the project and UNC.
 * Prefer a native Windows executable over a discovered shell shim. */
export async function discoverInstalledAgents(workspace:string,env:NodeJS.ProcessEnv=process.env):Promise<InstalledAgentCandidate[]>{
  const root=await realpath(workspace);
  const suffixes=process.platform==="win32"?[".exe",".cmd",".bat",".ps1"]:[""];
  const candidates=new Map<string,InstalledAgentCandidate>();
  const visited=new Set<string>();
  for(const {directory:d,source} of directories(env)){
    let directory:string;try{directory=await realpath(d);if(!safePath(directory)||inside(root,directory)||!(await lstat(directory)).isDirectory())continue;}catch{continue;}
    if(visited.has(directory))continue;visited.add(directory);
    for(const entry of names){
      if(candidates.get(entry.id)?.launchable||candidates.get(entry.id)?.standalone)continue;
      for(const command of entry.commands){
       for(const ext of suffixes){
        try{
          const resolved=await realpath(path.join(directory,command+ext));
          if(inside(root,resolved)||!safePath(resolved))continue;
          const st=await lstat(resolved);if(!st.isFile())continue;
          await access(resolved,fsFlags.X_OK);
          const native=process.platform!=="win32"||path.extname(resolved).toLowerCase()===".exe";
          const candidate={id:entry.id,name:entry.name,adapter:entry.adapter,path:resolved,command,source,launchable:!!entry.adapter&&native,standalone:isStandaloneAgent(entry.id)&&native};
          if(!candidates.has(entry.id)||candidate.launchable||candidate.standalone)candidates.set(entry.id,candidate);
          if(native)break;
        }catch{/* no candidate */}
       }
      }
    }
    if(candidates.size===names.length&&[...candidates.values()].every(c=>c.launchable||c.standalone))break;
  }
  return [...candidates.values()].sort((a,b)=>a.id.localeCompare(b.id));
}
