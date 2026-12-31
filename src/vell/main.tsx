import React from "react";
import {render} from "./ink-adapter.js";
import {Console} from "./ui.js";
import {activateTheme,initialTheme} from "./theme.js";
import {readThemePreference} from "@vell/engine/core/appearance";
import {parseArgs,HELP} from "@vell/engine/cli/args";
import {readConfig,providerKeyName,PROVIDER_NAMES} from "@vell/engine/core/config";
import {Workspace} from "@vell/engine/tools/workspace";
import {ModelPreferences,modelIdentity,sameModel} from "@vell/engine/core/model-preferences";
import {Sessions,freshSession,endpointIdentity} from "@vell/engine/core/session";
import {spawn} from "node:child_process";
import {ExternalStore,type LaunchBinding,type RecoveredConversation} from "@vell/engine/external/store";
import {openStandaloneAgent,type StandaloneSelection} from "@vell/engine/external/standalone";
import {fileURLToPath} from "node:url";
function delegate(){
 return new Promise<number>((resolve,reject)=>{const child=spawn(process.execPath,[fileURLToPath(new URL("../engine/dist/cli/main.js",import.meta.url)),...process.argv.slice(2)],{stdio:"inherit",shell:false});child.on("error",reject);child.on("exit",c=>resolve(c??1));});
}
process.stdout.on("error", e=>{if((e as NodeJS.ErrnoException).code==="EPIPE")process.exit(0);else throw e;});
const args=parseArgs(process.argv.slice(2));
if(args.command==="help"||args.command==="-h"){process.stdout.write(HELP.replace("VELL / 0.2.4","VELL / 0.2.4")+"\nInteractive: arrow model/provider selection · masked API key · Ctrl+X P commands · Ctrl+X B sidebar · Ctrl+O tool details · PgUp/PgDn transcript · Shift+Enter newline.\n");}
else if(args.command==="version"||args.command==="-v"){process.stdout.write("vell 0.2.4\n");}
else if(!process.stdin.isTTY||!process.stdout.isTTY||args.json||!["chat","setup","resume"].includes(args.command)){process.exitCode=await delegate();}
else{
 try{
  let savedAppearance:string|undefined;try{savedAppearance=await readThemePreference(args.save);}catch{/* Invalid preference cannot block startup. */}
  const appearance=initialTheme(process.env.VELL_THEME,savedAppearance);activateTheme(appearance);
  const workspace=await Workspace.create(args.cwd??process.cwd());
  const store=args.save?await Sessions.open(workspace.root):undefined;
  let preferences:ModelPreferences,preferenceError:string|undefined;
  try{preferences=await ModelPreferences.open(workspace.root,args.save);}catch{preferenceError="Saved model preferences could not be read safely; using temporary preferences.";preferences=await ModelPreferences.open(workspace.root,false);}
  let c:any=null,s:any=null,initialManaged:LaunchBinding|undefined,initialRecovery:RecoveredConversation|undefined,standalone:StandaloneSelection|undefined;
  if(args.command==="chat"&&!args.provider&&!args.model&&!process.env.VELL_PROVIDER&&!process.env.VELL_MODEL&&args.save)try{initialManaged=await (await ExternalStore.open(workspace.root)).preferredManaged();}catch{/* never restore invalid trust */}

  if(initialManaged?.app==="opencode")try{initialRecovery=await (await ExternalStore.open(workspace.root)).recoverConversation(initialManaged);}catch{initialRecovery={state:"blocked",runs:[],reason:"Saved OpenCode continuation could not be validated. Use /new after reviewing your work."};}
  if(args.command==="resume"){
   if(!args.values[0]||!store)throw Error("Session id required");
   s=await store.load(args.values[0]);
   c=readConfig({provider:s.provider,model:s.model,...(args.stream!==undefined?{stream:args.stream}:{}),...(args.effort?{effort:args.effort}:{})});if(s.endpointIdentity!==endpointIdentity(c.endpoint.href))throw Error("Saved endpoint changed.");
  }else if(args.command!=="setup"&&!initialManaged){
   const base={...(args.provider?{provider:args.provider}:{}),...(args.model?{model:args.model}:{}),...(args.stream!==undefined?{stream:args.stream}:{}),...(args.effort?{effort:args.effort}:{})};
   const preferred=preferences.getDefault();
   if(preferred&&!args.model&&!process.env.VELL_MODEL&&(!args.provider||args.provider===preferred.provider)&&(!process.env.VELL_PROVIDER||process.env.VELL_PROVIDER===preferred.provider)){
    try{const candidate=readConfig({...base,provider:preferred.provider,model:preferred.model});if(sameModel(modelIdentity(candidate.name,candidate.endpoint,candidate.model),preferred))c=candidate;}catch{/* never silently switch to an unavailable saved provider */}
   }
   if(!c)try{c=readConfig(base);}catch{/* interactive setup */}
   if(c?.model){try{modelIdentity(c.name,c.endpoint,c.model);s=freshSession(workspace.root,c.name,c.model,args.mode??"code",c.endpoint.href);}catch{c=null;s=null;}}
  }
  const instance=await render(<Console workspace={workspace} store={store} initialConfig={c} initialSession={s} options={args} preferences={preferences} preferenceError={preferenceError} initialManaged={initialManaged} initialRecovery={initialRecovery} initialAppearance={appearance} onStandalone={selection=>{standalone=selection;}}/>,{patchConsole:false,exitOnCtrlC:false});
  await instance.waitUntilExit();
  if(standalone)process.exitCode=await openStandaloneAgent(standalone);
 }catch(e){process.stderr.write("vell: "+(e instanceof Error?e.message:"startup failed")+"\n");process.exitCode=1;}
}
