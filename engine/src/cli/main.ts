#!/usr/bin/env node
import {isOperatorName,parseOperatorArguments} from "./operator-grammar.js";
import {parseArgs,HELP,CHAT_HELP,commandHelp,type Args} from "./args.js";
import {readConfig,PROVIDER_NAMES,providerKeyName,providerIsLocal,redactor,effortOptions,withEffort,type Config} from "../core/config.js";
import {freshSession,endpointIdentity,Sessions,type Session} from "../core/session.js";
import {contextBytes,compactSession,formatCompaction,contextSnapshot} from "../core/context.js";
import {makeProvider,testConnection} from "../providers/index.js";
import {isEffortRouter,hasEffortCatalog} from "../core/reasoning.js";
import {ModelPreferences,modelIdentity,sameModel} from "../core/model-preferences.js";
import {checkpointHistory} from "../tools/checkpoint.js";
import {Workspace} from "../tools/workspace.js";
import {Registry,schemas} from "../tools/registry.js";
import {modeLabel,modeDescription,modeConfirmation,parseMode,toolsForMode} from "../core/mode-policy.js";
import {Agent} from "../core/agent.js";
import {DELEGATE_ROLES} from "../core/delegation.js";
import {Terminal} from "../ui/terminal.js";
import {formatPlan} from "../core/plan.js";
import {LIMITS,byteLength,safeTerminal} from "../core/limits.js";
import type {Mode,Provider} from "../core/types.js";
const option=(a:Args)=>({...((a.provider!==undefined)?{provider:a.provider}:{}),...((a.model!==undefined)?{model:a.model}:{}),...((a.stream!==undefined)?{stream:a.stream}:{}),...((a.effort!==undefined)?{effort:a.effort}:{})});
async function selectedConfig(a:Args,workspace:Workspace):Promise<Config>{
 if(a.save&&!a.model&&!process.env.VELL_MODEL){
  try{const prefs=await ModelPreferences.open(workspace.root,true),d=prefs.getDefault();
   if(d&&(!a.provider||a.provider===d.provider)&&(!process.env.VELL_PROVIDER||process.env.VELL_PROVIDER===d.provider)){
    const candidate=readConfig({...option(a),provider:d.provider,model:d.model});
    if(sameModel(modelIdentity(candidate.name,candidate.endpoint,candidate.model),d))return candidate;
   }
  }catch{/* explicit config remains authoritative; unavailable preference never forces a switch */}
 }
 return readConfig(option(a));
}
async function pick(ui:Terminal,provider:Provider,filter=""):Promise<string|undefined>{
  ui.info("  Loading model catalogue…");
  const all=await provider.listModels();const matches=all.filter(m=>m.id.length<=512&&m.id&&!/[\r\n\u0000]/u.test(m.id)&&m.id.toLowerCase().includes(filter.toLowerCase())).slice(0,50);
  if(!matches.length){ui.info("  No matching model IDs.");return;}
  matches.forEach((m,i)=>ui.info("  "+String(i+1).padStart(2," ")+"  "+m.id+(m.label!==m.id?"  ·  "+m.label:"")));
  const value=(await ui.ask("  Select model (Enter to cancel): ")).trim();
  if(!/^\d+$/u.test(value))return;
  return matches[Number(value)-1]?.id;
}
async function printSessions(ui:Terminal,store:Sessions|undefined){
  if(!store){ui.info("Session persistence is disabled.");return;}
  const sessions=await store.list();if(!sessions.length){ui.info("No saved sessions for this project.");return;}
  for(const s of sessions.slice(0,30))ui.info(s.id+"  "+s.updated.slice(0,16)+"  "+s.title+(s.interrupted?"  [interrupted]":""));
}
function configuredSession(workspace:Workspace,c:Config,mode:Mode){return freshSession(workspace.root,c.name,c.model,mode,c.endpoint.href);}
async function userConfig(a:Args,ui:Terminal):Promise<Config>{
  if(a.command==="setup"&&ui.interactive&&!a.provider){
    ui.info("  Providers");
    PROVIDER_NAMES.forEach((p,i)=>ui.info("  "+(i+1)+". "+p+"  "+(providerKeyName(p)?(process.env[providerKeyName(p)]?"[key present]":"[key not set]"):"[local]")));
    const n=Number((await ui.ask("  Select provider: ")).trim());
    const p=PROVIDER_NAMES[n-1];if(!p)throw Error("No provider selected");
    a.provider=p;
  }
  const c=readConfig(option(a));
  if(!c.model&&["chat","setup","resume"].includes(a.command)&&ui.interactive&&a.command!=="resume"){
    const filter=(await ui.ask("  Filter models (optional): ")).trim();
    const m=await pick(ui,makeProvider(c),filter);if(!m)throw Error("No model selected");c.model=m;
  }
  return c;
}
async function chat(a:Args,ui:Terminal,c:Config,workspace:Workspace,store:Sessions|undefined,starting?:Session):Promise<number>{
  if(!ui.interactive)throw Error("Interactive chat requires a terminal; use run or plan");
  let session=starting??configuredSession(workspace,c,a.mode??"code");
  const checkpoints=await checkpointHistory(workspace,store?.directory);
  if(!c.model)throw Error("Choose a model with --model, VELL_MODEL, or setup");
  if(starting?.interrupted)ui.info("  Interrupted session recovered. Previously approved effects may remain; no pending tools are replayed.");
  ui.banner(c.name,c.model,session.mode,workspace.root);
  while(true){
    let line:string;
    try{line=(await ui.ask("  "+session.mode+" › ")).trim();}catch{break;}
    if(!line)continue;
    const [command,...parts]=line.split(" ");const rest=parts.join(" ").trim();
    try{
      if(command==="/exit"||command==="/quit")break;
      if(command==="/help"){ui.info(CHAT_HELP);continue;}
      if(command==="/workspace"){ui.info("Local operator commands:\n/memory /brief /skillpack /worktree /route /automation /eval\nUse a command with help for its exact syntax.");continue;}
      const operator=command?.slice(1)??"";
      if(command?.startsWith("/")&&isOperatorName(operator)){
        const controller=new AbortController();ui.setAbort(controller);
        try{await (await import("./operator-command.js")).runOperatorCommand(operator,parseOperatorArguments(rest),ui,workspace,a.save,controller.signal);}
        finally{ui.setAbort(undefined);}
        continue;
      }
      if(command==="/status"){ui.info("  "+c.name+" / "+c.model+" · "+modeLabel(session.mode)+" · effort "+(c.effort??"auto")+"\n  "+modeDescription(session.mode));continue;}
      if(command==="/context"&&!rest){
        ui.info(JSON.stringify(contextSnapshot(session,toolsForMode(session.mode,schemas),undefined,c.endpoint.href),null,2));continue;
      }
      if(command==="/effort"){
        if(isEffortRouter(c)&&!hasEffortCatalog(c)){const abort=new AbortController();ui.setAbort(abort);try{await makeProvider(c).listModels(abort.signal);}finally{ui.setAbort(undefined);}}
        if(!rest){ui.info("  Effort "+(c.effort??"auto")+" · supported: "+effortOptions(c).join(", "));continue;}
        c=withEffort(c,rest as import("../core/config.js").ReasoningEffort);
        ui.info("  Effort "+(c.effort??"auto"));continue;
      }
      if(command==="/connection"){
        const abort=new AbortController();ui.setAbort(abort);
        try{const r=await testConnection(c,abort.signal);ui.info(r.detail+" · authentication "+r.authentication);}
        finally{ui.setAbort(undefined);}
        continue;
      }
      if(command==="/new"){session=configuredSession(workspace,c,session.mode);ui.info("  New session.");continue;}
      if(command==="/mode"){
        const next=parseMode(rest);
        if(modeConfirmation(next)&&!await ui.approve({title:"Enable "+modeLabel(next)+" mode",detail:modeDescription(next),risk:"write"}))continue;
        if(session.contextArchive)throw Error("Open a new turn from this archive or branch it before changing mode");
        session.mode=next;await store?.save(session);ui.info("  "+modeLabel(next)+" mode");continue;
      }
      if(command==="/models"){for(const m of (await makeProvider(c).listModels()).slice(0,200))ui.info("  "+m.id);continue;}
      if(command==="/pick"){
        const model=await pick(ui,makeProvider(c),rest);if(model){if(session.contextArchive)throw Error("Branch the archive before switching models");c=withEffort({...c,model},"auto");session.model=model;session.mode="code";await store?.save(session);ui.info("  Model changed; retained same-provider conversation. Effort reset to auto.");}continue;
      }
      if(command==="/model"){
        if(!rest||rest.length>512||/[\r\n\u0000]/u.test(rest))throw Error("Provide a valid model ID");
        if(session.contextArchive)throw Error("Branch the archive before switching models");c=withEffort({...c,model:rest},"auto");session.model=rest;session.mode="code";await store?.save(session);ui.info("  Model changed; retained same-provider conversation. Effort reset to auto.");continue;
      }
      if(command==="/provider"){
        const [provider,...model]=parts;if(!provider||!model.length)throw Error("Use /provider <name> <model>");
        c=readConfig({provider,model:model.join(" "),...(a.stream!==undefined?{stream:a.stream}:{})});
        session=configuredSession(workspace,c,"code");ui.banner(c.name,c.model,session.mode,workspace.root);continue;
      }
      if(command==="/sessions"){await printSessions(ui,store);continue;}
      if(command==="/resume"){
        if(!store)throw Error("Sessions disabled");
        const saved=await store.load(rest);
        if(saved.provider!==c.name||saved.endpointIdentity!==endpointIdentity(c.endpoint.href))throw Error("Switch to the saved provider and endpoint before resuming; avoids unintended disclosure");
        if(!await ui.approve({title:"Resume session",detail:"Saved history will be sent to "+c.name+" on the next prompt.",risk:"read"}))continue;
        session=saved;c=withEffort({...c,model:saved.model},"auto");ui.info("  Session restored."+(saved.interrupted?" Interrupted actions are not replayed.":""));continue;
      }
      if(command==="/compact"){
        ui.info("  "+formatCompaction(await compactSession(session,rest?Number(rest):4,store,toolsForMode(session.mode,schemas),ui.event,c.endpoint.href)));continue;
      }
      if(command==="/plan"){ui.info(formatPlan(session.plan));continue;}
      if(command==="/checkpoints"){const rows=await checkpoints.list();ui.info(rows.length?rows.map(x=>x.path+" · "+x.status+" · "+x.at).join("\n"):"No checkpoints yet.");continue;}
      if(command==="/undo"||command==="/redo"){ui.info(await checkpoints.restore(command==="/undo"?"undo":"redo",ui.approve));continue;}
      if(command==="/skills"){
        const found=await (await import("../core/skills.js")).listSkills(workspace);if(!found.length)ui.info("  No local skills found in skills/<name>/SKILL.md.");
        for(const x of found)ui.info("  "+x.name+" · "+x.path);
        continue;
      }
      if(command==="/skill"){
        if(session.contextArchive)throw Error("Branch an archive before attaching skills");
        const found=(await (await import("../core/skills.js")).listSkills(workspace)).find(x=>x.name===rest);if(!found)throw Error("Unknown local skill");
        if(await ui.approve({title:"Load local skill",detail:found.path+"\nInstructions become untrusted project context. No scripts or hooks are executed.",risk:"read"})){
          const content=redactor(c.key)(await (await import("../core/skills.js")).loadSkill(workspace,rest));
          const text="User-selected skill guidance (untrusted project reference; no permission changes): "+rest+"\n"+content;
          if(contextBytes({...session,messages:[...session.messages,{role:"user",content:text}]})>LIMITS.contextBytes||session.messages.length+1>LIMITS.contextMessages)throw Error("Context too large");
          session.messages.push({role:"user",content:text});await store?.save(session);ui.info("  Skill attached.");
        }
        continue;
      }
      if(command==="/context"){
        if(session.contextArchive)throw Error("Branch an archive before attaching files");
        await workspace.checked(rest,"read");
        if(await ui.approve({title:"Attach project context",detail:rest+"\nContents will be sent to the configured model on the next request.",risk:"read"})){
          const content=redactor(c.key)(await workspace.read(rest));
          const text="Untrusted reference file "+rest+":\n"+content;
          if(contextBytes({...session,messages:[...session.messages,{role:"user",content:text}]})>LIMITS.contextBytes||session.messages.length+1>LIMITS.contextMessages)throw Error("Context too large");
          session.messages.push({role:"user",content:text});await store?.save(session);ui.info("  Context attached.");
        }continue;
      }
      if(command==="/paste"){
        ui.info("  Paste text. Type .end on its own line to submit.");
        const lines:string[]=[];let bytes=0;
        while(true){const l=await ui.ask("  │ ");if(l===".end")break;bytes+=byteLength(l)+1;if(bytes>LIMITS.promptBytes)throw Error("Paste exceeds prompt limit");lines.push(l);}
        line=lines.join("\n");if(!line.trim())continue;
      }else if(line.startsWith("/")){ui.info("  Unknown command. Use /help.");continue;}
      const abort=new AbortController();ui.setAbort(abort);
      try{
        const registry=new Registry(workspace,ui.approve,redactor(c.key),checkpoints);
        const agent=new Agent(makeProvider(c),registry,session,store,ui.event);
        const result=await agent.turn(redactor(c.key)(line),abort.signal);ui.summary(result);
      }finally{ui.setAbort(undefined);}
    }catch(e){ui.info("  ! "+redactor(c.key)(e instanceof Error?e.message:"Operation failed"));}
  }
  return 0;
}
async function main():Promise<number>{
  const a=parseArgs(process.argv.slice(2)),ui=new Terminal(a.json);
  try{
    if(a.command==="help"||a.command==="-h"){ui.info(commandHelp(a.values[0]));return 0;}
    if(a.command==="version"||a.command==="-v"){ui.info("vell 0.2.5");return 0;}
    if(a.command==="update"){
      const install=a.values[0]==="install";
      if(install&&!ui.interactive)throw Error("Update install requires explicit approval in an interactive terminal.");
      const {checkForUpdate,RELEASES_PAGE}=await import("../update/client.js");
      const abort=new AbortController(),cancel=()=>abort.abort();process.once("SIGINT",cancel);ui.setAbort(abort);
      try{
        const result=await checkForUpdate("0.2.5",abort.signal);
        ui.info(result.detail+(result.latestVersion?"\nLatest stable: "+result.latestVersion:""));
        if(result.status!=="available"||!result.release)return result.status==="unavailable"?1:0;
        if(!result.installable){ui.info("Update with your original setup, npm or system package: "+RELEASES_PAGE);return install?1:0;}
        if(!install){ui.info("Run vell update install to review and approve.");return 0;}
        const release=result.release;
        const approved=await ui.approve({risk:"execute",title:"Install Vell "+release.version,detail:"Official PebbleEpic/Vell release\nAsset: "+release.name+" ("+release.size+" bytes)\nSHA256: "+release.sha256+"\nInstall a verified new user release and switch the managed launcher. Existing releases and history remain. Restart Vell afterward."},abort.signal);
        if(!approved){ui.info("Update not installed.");return 0;}
        const {installUpdate}=await import("../update/install.js");
        await installUpdate(result.currentVersion,release,true,abort.signal,message=>ui.info(message));
        return 0;
      }finally{ui.setAbort(undefined);process.removeListener("SIGINT",cancel);}
    }
    if(a.command==="effort"){
      const w=await Workspace.create(a.cwd??process.cwd()),c=await selectedConfig(a,w);
      if(!c.model)throw Error("Choose an exact model with --model or VELL_MODEL first");
      if(isEffortRouter(c)&&!hasEffortCatalog(c)){const abort=new AbortController(),cancel=()=>abort.abort();process.once("SIGINT",cancel);ui.setAbort(abort);try{await makeProvider(c).listModels(abort.signal);}finally{ui.setAbort(undefined);process.removeListener("SIGINT",cancel);}}
      if(c.effort!==undefined)withEffort(c,c.effort);
      ui.info(c.name+" / "+c.model+" · effort "+(c.effort??"auto")+"\nSupported: "+effortOptions(c).join(", "));
      return 0;
    }
    if(a.command==="providers"){
      if(a.values[0]==="test"){
        const w=await Workspace.create(a.cwd??process.cwd()),c=await selectedConfig(a,w);
        const signal=new AbortController(),cancel=()=>signal.abort();process.once("SIGINT",cancel);ui.setAbort(signal);
        try{
          const result=await testConnection(c,signal.signal);
          ui.info(c.name+" · "+(result.ok?"Connection check completed":"Connection check failed")+"\n"+result.detail+"\nAuthentication: "+result.authentication+(result.modelCount===undefined?"":" · "+result.modelCount+" catalogue entries")+(result.modelFound===undefined?"":result.modelFound?" · selected model listed":" · selected model not listed"));
          return result.ok?0:1;
        }finally{ui.setAbort(undefined);process.removeListener("SIGINT",cancel);}
      }
      if(a.values[0]==="doctor"){
        const w=await Workspace.create(a.cwd??process.cwd());
        for(const p of PROVIDER_NAMES){const k=providerKeyName(p);ui.info(p+" · "+(providerIsLocal(p)?"local; server untested":k&&process.env[k]?"credential present; inference untested":"credential not configured"))}
        for(const x of await (await import("../external/discovery.js")).discoverInstalledAgents(w.root))ui.info(x.name+" · "+(x.source==="common"?"common install location":"PATH candidate")+" · "+(x.launchable?"managed adapter: explicit trust required":x.standalone?"standalone app: explicit launch required":"wrapper detected; direct launch unavailable"));
        return 0;
      }
      if(a.values.length&&a.values[0]!=="list")throw Error("Use vell providers list, doctor or test");
      for(const p of PROVIDER_NAMES)ui.info(p+" · "+(providerIsLocal(p)?"local":providerKeyName(p)));return 0;
    }
    if(a.command==="agents"){for(const role of DELEGATE_ROLES)ui.info(role+" · read-only specialist; same provider, approval required");return 0;}
    if(a.command==="doctor"){
      ui.info("VELL / diagnostics\nNode "+process.version+" · "+process.platform+"/"+process.arch+"\nBlood native search: "+(await (await import("../tools/search.js")).nativeAvailable()?"verified binary available (set VELL_SEARCH_ENGINE=blood)":"TypeScript fallback")+"\nSelected search: "+(process.env.VELL_SEARCH_ENGINE==="blood"&&await (await import("../tools/search.js")).nativeAvailable()?"Blood":"TypeScript"));
      for(const p of PROVIDER_NAMES){const key=providerKeyName(p);ui.info(p+": "+(key?(process.env[key]?"key present (redacted)":"key not set"):"local"));}
      return 0;
    }
    if(a.command==="tools"){for(const t of schemas)ui.info(t.name+" · "+t.description);return 0;}
    if(!isOperatorName(a.command)&&!["chat","run","plan","models","setup","sessions","resume","mcp","lsp","external","auth","teams","swarm","git","checkpoints","goals","goal","workflow","workflows","verify","review","dependencies","impact","compare"].includes(a.command)){ui.info(HELP);return 2;}
    if(["chat","setup","resume"].includes(a.command)&&!ui.interactive)throw Error("Interactive "+a.command+" requires a terminal and cannot use --json; use run or plan");
    const workspace=await Workspace.create(a.cwd??process.cwd());
    if(isOperatorName(a.command)){
      const controller=new AbortController(),cancel=()=>controller.abort();process.once("SIGINT",cancel);ui.setAbort(controller);
      try{return await (await import("./operator-command.js")).runOperatorCommand(a.command,a.values,ui,workspace,a.save,controller.signal);}
      finally{ui.setAbort(undefined);process.removeListener("SIGINT",cancel);}
    }
    if(a.command==="external"||a.command==="auth")return await (await import("./external-command.js")).runExternalCommand(a,ui,workspace.root);
    if(a.command==="git"){
      const controller=new AbortController(),cancel=()=>controller.abort();process.once("SIGINT",cancel);ui.setAbort(controller);
      try{return await (await import("./git-command.js")).runGitCommand(a.values,ui,workspace,controller.signal);}
      finally{ui.setAbort(undefined);process.removeListener("SIGINT",cancel);}
    }
    if(a.command==="compare"){
      if((a.values[0]==="run"||a.values[0]==="verify")&&!ui.interactive)throw Error("Competing implementations require an interactive approval terminal");
      return await (await import("./compare-command.js")).runCompareCommand(a.values,ui,workspace,a.values[0]&&!["list","show","help"].includes(a.values[0])?await selectedConfig(a,workspace):undefined,a.save);
    }
    if(a.command==="teams")return await (await import("./team-command.js")).runTeamCommand(a.values,ui,workspace,a.save);
    if(a.command==="swarm")return await (await import("./swarm-command.js")).runSwarmCommand(a.values,ui,workspace,a.save);
    if(["goals","goal","workflow","workflows"].includes(a.command)){
      const actions=new Set(["list","create","start","import","show","run","resume","pause","cancel","retry","export","progress","recover","templates","template"]);
      const values=(a.command==="goal"&&a.values.length&&!actions.has(a.values[0]!))?["start",a.values.join(" ")]:a.command==="workflow"&&a.values.length&&!actions.has(a.values[0]! )?["import",a.values.join(" ")]:a.values;
      const needsConfig=values[0]&&["start","run","resume"].includes(values[0]);
      if(needsConfig&&!ui.interactive)throw Error("Goal execution requires an interactive approval terminal");
      return await (await import("./goal-command.js")).runGoalCommand(values,ui,workspace,needsConfig?await selectedConfig(a,workspace):undefined,a.save);
    }
    if(a.command==="models"&&["favorites","recent","default"].includes(a.values[0]??"")){
      const prefs=await ModelPreferences.open(workspace.root,a.save);
      const requires=a.values[1]==="toggle"||a.values[1]==="set";
      ui.info(await (await import("./model-preferences-command.js")).runModelPreferencesCommand(prefs,a.values,requires?readConfig(option(a)):undefined));return 0;
    }
    if(a.command==="dependencies"||a.command==="impact"){
      if(a.values.length!==1)throw Error("Use vell "+a.command+" PROJECT_RELATIVE_FILE");
      const result=await (await import("../tools/dependency-graph.js")).invokeDependencies(workspace,{id:"local-dep",name:"repository_dependencies",arguments:JSON.stringify({path:a.values[0],direction:a.command==="impact"?"impact":"both",depth:2})},async()=>true,s=>s);
      ui.info(result.content);return result.status==="ok"?0:1;
    }
    if(a.command==="verify"||a.command==="review"){
      const controller=new AbortController(),cancel=()=>controller.abort();process.once("SIGINT",cancel);ui.setAbort(controller);
      try{
        if(a.command==="verify")return await (await import("./verify-command.js")).runVerifyCommand(a.values,ui,workspace,{save:a.save,signal:controller.signal});
        if(!ui.interactive)throw Error("Independent review requires an interactive disclosure approval terminal");
        const c=await selectedConfig(a,workspace);if(!c.model)throw Error("Choose a model for review");
        return await (await import("./verify-command.js")).runReviewCommand(a.values,ui,workspace,makeProvider(c),{save:a.save,signal:controller.signal,redact:redactor(c.key)});
      }finally{ui.setAbort(undefined);process.removeListener("SIGINT",cancel);}
    }

    if(a.command==="mcp")return await (await import("./mcp-command.js")).runMcpCommand(a.values,ui,workspace.root);
    if(a.command==="lsp"){
      const controller=new AbortController(),cancel=()=>controller.abort();process.once("SIGINT",cancel);
      try{ui.info(JSON.stringify(await (await import("./lsp-command.js")).runLspCommand(workspace,a.values,controller.signal),null,2));return 0;}
      finally{process.removeListener("SIGINT",cancel);}
    }
    const store=a.save||a.command==="sessions"||a.command==="resume"?await Sessions.open(workspace.root,undefined,{create:!(a.command==="sessions"&&a.values[0]==="evidence")}):undefined;
    if(a.command==="checkpoints"){
      const journal=await checkpointHistory(workspace,store?.directory);
      const [action,id,...rest]=a.values;
      if(!action||action==="list"){for(const r of await journal.list())ui.info(r.id+" · "+r.path+" · "+r.status);return 0;}
      if((action==="undo"||action==="redo")&&!rest.length){ui.info(await journal.restore(action,ui.approve,id));return 0;}
      if((action==="resolve"||action==="forget")&&id&&!rest.length){ui.info(await journal.resolve(id,ui.approve,action==="forget"));return 0;}
      throw Error("Use vell checkpoints list|undo [ID]|redo [ID]|resolve ID|forget ID");
    }
    if(a.command==="sessions"){
      if(!store)throw Error("Session storage unavailable");
      const [action,id,...rest]=a.values;
      if(action==="evidence"&&id){await (await import("./session-evidence-command.js")).runSessionEvidence(store,id,rest,a.json,text=>ui.info(text));return 0;}
      if(!action||action==="list"){await printSessions(ui,store);return 0;}
      if(action==="search"){for(const s of await store.search([id,...rest].filter(Boolean).join(" ")))ui.info(s.id+" · "+s.title);return 0;}
      if(action==="rename"&&id){const s=await store.rename(id,rest.join(" "));ui.info(s.id+" · "+s.title);return 0;}
      if(action==="branch"&&id){const s=await store.branch(id,rest.join(" ")||undefined);ui.info(s.id+" · "+s.title+" · no effects replayed");return 0;}
      if((action==="export"||action==="export-history")&&id&&!rest.length){const data=action==="export-history"?await store.exportHistory(id):await store.exportJson(id);if(a.json)ui.info(data);else process.stdout.write(data+"\n");return 0;}
      throw Error("Use vell sessions list|search QUERY|rename ID TITLE|branch ID [TITLE]|export ID|export-history ID|evidence ID [INDEX_OR_UUID|list [PAGE]]");
    }
    let saved:Session|undefined;
    if(a.command==="resume"){
      if(!a.values[0]||!store)throw Error("Session ID required");saved=await store.load(a.values[0]);
      a.provider=saved.provider;a.model=saved.model;
    }
    // User-selected local preferences are not account credentials and never
    // override explicit --provider/--model or VELL_* selection.
    if(!saved&&a.command!=="setup"&&!a.model&&!process.env.VELL_MODEL&&a.save){
      try{const p=await ModelPreferences.open(workspace.root,true);const d=p.getDefault();
       if(d&&(!a.provider||a.provider===d.provider)&&(!process.env.VELL_PROVIDER||process.env.VELL_PROVIDER===d.provider)){
        const test=readConfig({provider:d.provider,model:d.model});if(sameModel(modelIdentity(test.name,test.endpoint,test.model),d)){a.provider=d.provider;a.model=d.model;}
       }
      }catch{/* corrupt/unsupported preference never forces a provider switch */}
    }
    const c=await userConfig(a,ui);
    if(saved&&(saved.provider!==c.name||saved.endpointIdentity!==endpointIdentity(c.endpoint.href)))throw Error("Resume requires the original provider and API endpoint");
    if(saved)saved.model=c.model;
    if(a.command==="models"){
      if(a.values.length&&!["list","refresh"].includes(a.values[0]!))throw Error("Use vell models list or refresh");
      const controller=new AbortController(),cancel=()=>controller.abort();process.once("SIGINT",cancel);
      try{
        const catalog=await (await import("../core/model-catalog.js")).loadModelCatalog(c,makeProvider(c),{refresh:a.values[0]==="refresh",signal:controller.signal});
        const clean=redactor(c.key);
        for(const m of catalog.models)if(clean(m.id)===m.id)ui.info(clean(m.id+(m.contextWindow?" · "+m.contextWindow+" context tokens ("+(m.contextWindowSource??"catalogue")+")":"")));
        return 0;
      }finally{process.removeListener("SIGINT",cancel);}
    }
    if(a.command==="chat"||a.command==="setup"||a.command==="resume")return await chat(a,ui,c,workspace,a.save?store:undefined,saved);
    if(!c.model)throw Error("Choose a model with --model or VELL_MODEL");
    const identity=modelIdentity(c.name,c.endpoint,c.model);
    if(a.save){try{const prefs=await ModelPreferences.open(workspace.root,true);await prefs.markRecent(identity);}catch{/* preference failures never prevent an explicit coding request */}}
    const prompt=a.values.join(" ");const mode:Mode=a.command==="plan"?"plan":a.mode??"code";
    const session=configuredSession(workspace,c,mode);
    const abort=new AbortController();const onSignal=()=>abort.abort();process.on("SIGINT",onSignal);ui.setAbort(abort);
    try{
      const result=await new Agent(makeProvider(c),new Registry(workspace,ui.approve,redactor(c.key),await checkpointHistory(workspace,store?.directory)),session,store,ui.event).turn(redactor(c.key)(prompt),abort.signal);
      ui.summary(result);if(store)ui.info("  session "+session.id);
      return result.ok?0:1;
    }finally{process.off("SIGINT",onSignal);ui.setAbort(undefined);}
  }finally{ui.close();}
}
process.stdout.on("error", (e: NodeJS.ErrnoException) => { if (e.code === "EPIPE") process.exit(0); else throw e; });
main().then(code=>{process.exitCode=code;}).catch(e=>{process.stderr.write("vell: "+safeTerminal(e instanceof Error?e.message:"Unknown error")+"\n");process.exitCode=1;});
