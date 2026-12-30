import {McpStore, withMcpServer} from "../protocol/mcp.js";
import {safeTerminal,boundedText} from "../core/limits.js";

const HELP=[
  "vell mcp list",
  "vell mcp add NAME -- ABSOLUTE_EXECUTABLE [ARG ...]",
  "vell mcp remove NAME",
  "vell mcp doctor",
  "vell mcp inspect NAME",
  "",
  "Only inspect starts a configured subprocess. The server runs with your OS permissions.",
  "Use verified local executables; project MCP files are never loaded."
].join("\n");

export async function runMcpCommand(values:string[],ui:{info(text:string):void},cwd:string):Promise<number>{
  const [action,...args]=values;
  if(!action||action==="help"){ui.info(HELP);return 0;}
  const store=await McpStore.open(cwd);
  if(action==="list"&&args.length===0){
    const entries=await store.list();
    ui.info(entries.length?entries.map(e=>e.name+" · "+safeTerminal(e.command)+" ("+e.args.length+" arguments)").join("\n"):"No user-configured MCP servers.");
    return 0;
  }
  if(action==="add"&&args.length>=2){
    const [name,command,...argv]=args;
    await store.add({name:name!,command:command!,args:argv});
    ui.info("Configured "+safeTerminal(name!)+"; no subprocess started. Use inspect to discover tools.");
    return 0;
  }
  if(action==="remove"&&args.length===1){
    await store.remove(args[0]!);ui.info("Removed "+safeTerminal(args[0]!)+"; no subprocess started.");return 0;
  }
  if(action==="doctor"&&args.length===0){
    const checked=await store.doctor();
    ui.info(checked.length?checked.map(x=>x.name+" · "+(x.executableAvailable?"Executable accessible (not launched)":"Executable not accessible")).join("\n"):"No user-configured MCP servers.");
    return checked.some(x=>!x.executableAvailable)?1:0;
  }
  if(action==="inspect"&&args.length===1){
    const config=await store.get(args[0]!);
    const controller=new AbortController(),cancel=()=>controller.abort();
    process.once("SIGINT",cancel);
    try{
      const result=await withMcpServer(config,cwd,{signal:controller.signal},async client=>({protocolVersion:client.protocolVersion,tools:await client.listTools()}));
      ui.info(safeTerminal("MCP "+config.name+" · "+result.protocolVersion+" · "+result.tools.length+" tools"));
      ui.info(boundedText(result.tools.map(t=>t.name+(t.description?" · "+safeTerminal(t.description).replace(/[\r\n\t]/gu," "):"")).join("\n"),32768));
      return 0;
    }finally{process.removeListener("SIGINT",cancel);}
  }
  ui.info(HELP);return 2;
}
