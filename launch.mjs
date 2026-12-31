#!/usr/bin/env node
// The terminal renderer is intentionally lazy; headless commands share the same
// runtime in-process rather than launching a second Node interpreter.
import {parseArgs,HELP,commandHelp} from "./engine/dist/cli/args.js";
// Ink/Chalk honors FORCE_COLOR, but its vendored detector does not honor NO_COLOR.
// Apply the explicit opt-out before dynamically loading the interactive renderer.
if(process.env.NO_COLOR!==undefined||process.env.TERM==="dumb")process.env.FORCE_COLOR="0";
process.stdout.on("error",e=>{if(e.code==="EPIPE")process.exit(0);else throw e;});
try{
  const args=parseArgs(process.argv.slice(2));
  if(args.command==="version"||args.command==="-v"){
    const text="vell 0.2.4";process.stdout.write((args.json?JSON.stringify({type:"info",text}):text)+"\n");
  }else if(args.command==="help"||args.command==="-h"){
    const text=args.values[0]?commandHelp(args.values[0]):HELP+"\nInteractive: arrow model/provider selection · masked API key · Ctrl+X T theme · Ctrl+X P commands · Ctrl+O tool details · PgUp/PgDn transcript · Shift+Enter newline.";
    process.stdout.write((args.json?JSON.stringify({type:"info",text}):text)+"\n");
  }
  else if(process.stdin.isTTY&&process.stdout.isTTY&&!args.json&&["chat","setup","resume"].includes(args.command))await import("./dist/vell.mjs");
  else await import("./engine/dist/cli/main.js");
}catch(e){process.stderr.write("vell: "+String(e instanceof Error?e.message:"Startup failed").replace(/[\u0000-\u001f\u007f-\u009f]/gu,"")+"\n");process.exitCode=1;}
