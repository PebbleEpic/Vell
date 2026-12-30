import {discoverInstalledAgents,STANDALONE_AGENT_IDS} from "../external/discovery.js";
import {spawn} from "node:child_process";
import {selectStandaloneAgent,openStandaloneAgent,standaloneEnvironment} from "../external/standalone.js";
import {minimalEnvironment} from "../tools/process.js";
import {safeTerminal,byteLength} from "../core/limits.js";
import {codexLoginArgs} from "../external/codex.js";
import {ExternalStore} from "../external/store.js";
import {externalProvider,externalDisclosure,managedStatus,runManaged,EXTERNAL_PROVIDERS} from "../external/runtime.js";
import type {ExternalEvent} from "../external/types.js";
import type {Args} from "./args.js";
import type {Terminal} from "../ui/terminal.js";

export const EXTERNAL_HELP=[
 "vell external discover                       Find PATH/common-install candidates without launching or trusting them",
 "vell external open ID ABSOLUTE_EXE           Open detected standalone agent in this terminal (approved)",
 "Standalone app IDs: "+STANDALONE_AGENT_IDS.join(", "),
 "vell external list                           Show configured executable paths (no process launch)",
 "vell external add codex|claude|opencode ABSOLUTE_EXE    Trust an explicit installed executable",
 "vell external remove codex|claude|opencode              Remove Vell configuration only",
 "vell external status codex|claude|opencode              Probe official version/auth status",
 "vell external run codex|claude|opencode PROMPT          Start one managed, restricted external turn",
 "vell external runs                            List persisted managed run records",
 "vell external inspect RUN_ID                   View private managed run record",
 "vell auth status codex|claude|opencode                  Probe official auth status",
 "vell auth login opencode                      Start official OpenCode login (interactive)",
 "vell auth login codex [device]                 Start official user-controlled Codex login (interactive)",
 "Managed Claude Code bridge requires documented API-key auth. OpenCode uses ACP. Antigravity, Gemini, Pi, Copilot, Cursor CLI, Aider, Amp, Qwen Code and Kiro CLI are standalone handoffs only.",
 "External processes are not Vell's native provider API; configure trusted executables and --no-save disables Vell journaling but external applications may still persist sessions."
].join("\n");
function showEvent(ui:Terminal,event:ExternalEvent){
 if(event.type==="text")ui.event({type:"text",text:event.text});
 else if(event.type==="status")ui.info("[external] "+event.text);
 else if(event.type==="tool")ui.info("[external tool] "+event.name+" · "+event.status);
 else if(event.type==="session")ui.info("[external session] "+event.id);
 else if(event.type==="usage")ui.event({type:"usage",usage:{input:event.usage.input,output:event.usage.output}});
}
async function officialLogin(executable:string,cwd:string,deviceAuth=false,opencode=false):Promise<number>{
 if(!process.stdin.isTTY||!process.stdout.isTTY)throw Error("Official login requires your interactive terminal");
 // Direct user-controlled login; no capture or proxying of browser authorization.
 return await new Promise((resolve,reject)=>{
  const child=spawn(executable,opencode?["auth","login"]:codexLoginArgs(deviceAuth),{cwd,stdio:"inherit",shell:false,windowsHide:false,env:opencode?standaloneEnvironment():minimalEnvironment()});
  child.on("error",()=>reject(Error("Could not start official login")));
  child.on("close",(code)=>resolve(code??1));
 });
}
export async function runExternalCommand(a:Args,ui:Terminal,cwd:string):Promise<number>{
 const [action,providerValue,...rest]=a.values;
 if(!action||action==="help"){ui.info(EXTERNAL_HELP);return 0;}
 if(a.command==="external"&&action==="discover"&&!providerValue){
  const candidates=await discoverInstalledAgents(cwd);
  ui.info(candidates.length?candidates.map(c=>c.name+" · "+c.path+" · "+(c.launchable?"managed candidate; explicit trust required":c.standalone?"standalone; external open "+c.id+" <path>": "wrapper; select native executable")).join("\n"):"No supported PATH or common-install candidates found.");
  return 0;
 }
 if(a.command==="external"&&action==="open"&&rest.length===1){
  if(!ui.interactive||a.json)throw Error("Standalone agent launch requires an interactive terminal");
  const selected=await selectStandaloneAgent(providerValue,rest[0]!,cwd);
  if(!await ui.approve({title:"Open standalone "+selected.candidate.name,risk:"execute",detail:"Executable: "+selected.candidate.path+"\nWorkspace: "+selected.cwd+"\nThis hands the terminal to the installed application, with its own authentication, configuration and permissions. Vell will not capture prompts, responses, credentials or control tools. The application may save sessions, read/edit files, or incur usage. No Vell/API key environment variables are forwarded."})){ui.info("Standalone launch declined");return 1;}
  ui.close();
  return await openStandaloneAgent(selected);
 }
 const store=await ExternalStore.open(cwd);
 if(a.command==="external"&&action==="list"&&!providerValue){
  const entries=await store.listExecutables();for(const name of EXTERNAL_PROVIDERS){
   const entry=entries.find(e=>e.provider===name);ui.info(name+" · "+(entry?entry.executable+" (configured; unprobed)":"not configured"));
  }return 0;
 }
 if(a.command==="external"&&action==="runs"&&!providerValue){
  const runs=await store.listRuns();for(const r of runs)ui.info(r.id+" · "+r.provider+" · "+r.status);return 0;
 }
 if(a.command==="external"&&action==="inspect"&&providerValue&&!rest.length){ui.info(JSON.stringify(await store.loadRun(providerValue),null,2));return 0;}
 const provider=externalProvider(providerValue);
 if(a.command==="external"&&action==="add"&&rest.length===1){
   const c=await store.setExecutable(provider,rest[0]!);ui.info("Configured "+c.provider+" · "+c.executable+" (no process launched)");return 0;
 }
 if(a.command==="external"&&action==="remove"&&!rest.length){
  ui.info(await store.removeExecutable(provider)?"Removed Vell configuration; official account unchanged":"Not configured");return 0;
 }
 if(action==="status"&&!rest.length){
  const controller=new AbortController(),cancel=()=>controller.abort();process.once("SIGINT",cancel);try{
   const status=await managedStatus(store,provider,cwd,controller.signal);ui.info(JSON.stringify(status,null,2));return status.available?0:1;
  }finally{process.removeListener("SIGINT",cancel);}
 }
 if(a.command==="auth"&&action==="login"&&(rest.length===0||(rest.length===1&&rest[0]==="device"))){
  if(provider!=="codex"&&provider!=="opencode")throw Error("Sign in to official Claude Code directly; for Vell's bridge use supported API/cloud authentication. Consumer subscriptions are not bridged.");
  if(a.json)throw Error("Official login cannot run in JSON mode");
  const config=await store.getExecutable(provider);if(!config)throw Error("Configure trusted Codex executable first");
  if(provider==="opencode"){if(!ui.interactive||!await ui.approve({title:"Open official OpenCode login",risk:"execute",detail:"Executable: "+config.executable+"\nUses official login in your own terminal, with no captured credentials."}))return 1;ui.close();}
  ui.info("Starting official "+provider+" login. Vell does not capture credentials.");
  return await officialLogin(config.executable,cwd,rest[0]==="device",provider==="opencode");
 }
 if(a.command==="external"&&action==="run"&&rest.length){
  let prompt=rest.join(" ");
  if(prompt==="-"){const chunks:Buffer[]=[];let n=0;for await(const chunk of process.stdin){const data=Buffer.from(chunk);n+=data.length;if(n>16*1024)throw Error("Prompt exceeds 16 KiB");chunks.push(data);}prompt=Buffer.concat(chunks).toString("utf8");}
  if(!prompt.trim()||byteLength(prompt)>16*1024)throw Error("Managed prompt is empty or exceeds 16 KiB");
  const controller=new AbortController(),cancel=()=>controller.abort();process.once("SIGINT",cancel);
  try{
   const config=await store.getExecutable(provider);
   if(provider==="opencode"){
    if(!config)throw Error("Configure trusted OpenCode executable first");
    if(!ui.interactive)throw Error("OpenCode ACP requires interactive permission review");
    if(!await ui.approve({title:"Launch OpenCode ACP and send prompt",risk:"execute",detail:externalDisclosure(provider)+"\nExecutable: "+config.executable+"\nWorkspace: "+cwd+"\nPrompt:\n"+prompt},controller.signal)){ui.info("OpenCode launch declined");return 1;}
   }
   ui.info(externalDisclosure(provider));let streamed=false;
   const result=await runManaged({store,cwd,provider,prompt,...(a.model?{model:a.model}:{}),...(provider==="opencode"?{approve:ui.approve,expectedExecutable:config!.executable,...(a.effort&&a.effort!=="auto"?{effort:a.effort}:{})}:{}),signal:controller.signal,save:a.save,onEvent:e=>{if(e.type==="text")streamed=true;showEvent(ui,e);}});
   if(!streamed&&result.summary)ui.info(result.summary);
   ui.info(result.ok?"External response complete":"External response stopped · "+(result.reason??"unknown failure"));
   if(result.runId)ui.info("Managed run "+result.runId);
   return result.ok?0:1;
  }finally{process.removeListener("SIGINT",cancel);}
 }
 ui.info(EXTERNAL_HELP);return 2;
}
