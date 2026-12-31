import {McpStore, withMcpServer} from "../protocol/mcp.js";
import type {Approve} from "../core/types.js";
import {asObject,safeTerminal,boundedText} from "../core/limits.js";

const HELP=[
  "vell mcp list",
  "vell mcp add NAME -- ABSOLUTE_EXECUTABLE [ARG ...]",
  "vell mcp remove NAME",
  "vell mcp doctor",
  "vell mcp inspect NAME",
  "vell mcp call NAME TOOL JSON_OBJECT",
  "",
  "Only inspect or an approved call starts a configured subprocess. The server runs with your OS permissions.",
  "Use verified local executables; project MCP files are never loaded."
].join("\n");

type McpUi={info(text:string):void; interactive?:boolean; approve?:Approve; setAbort?(controller:AbortController|undefined):void};
async function operation(ui:McpUi,outer:AbortSignal|undefined,run:(signal:AbortSignal)=>Promise<number>):Promise<number>{
  const controller=new AbortController(),cancel=()=>controller.abort();
  const signal=outer?AbortSignal.any([outer,controller.signal]):controller.signal;
  if(signal.aborted){ui.info("MCP operation cancelled before launch.");return 130;}
  process.once("SIGINT",cancel);ui.setAbort?.(controller);
  try{return await run(signal);}
  catch(e){if(!signal.aborted)throw e;ui.info("MCP operation cancelled; a dispatched tool may already have executed.");return 130;}
  finally{ui.setAbort?.(undefined);process.removeListener("SIGINT",cancel);}
}

export async function runMcpCommand(values:string[],ui:McpUi,cwd:string,outerSignal?:AbortSignal):Promise<number>{
  const [action,...args]=values;
  if(!action||action==="help"){ui.info(HELP);return 0;}
  if(action==="call"){
    if(args.length!==3){ui.info("Usage: vell mcp call NAME TOOL JSON_OBJECT");return 2;}
    if(!ui.interactive || !ui.approve){ui.info("Tool calls need an interactive terminal for one-time approval. Nothing was launched.");return 2;}
    const [server,tool,raw]=args as [string,string,string];
    if(Buffer.byteLength(raw)>32*1024){ui.info("MCP arguments exceed 32 KiB.");return 2;}
    let argumentsObject:Record<string,unknown>;
    try{argumentsObject=asObject(JSON.parse(raw));}catch{ui.info("Tool arguments must be a single JSON object.");return 2;}
    const [{Registry},{Workspace},{redactExternal}]=await Promise.all([import("../tools/registry.js"),import("../tools/workspace.js"),import("../external/runtime.js")]);
    // Reuse the agent's permission boundary, including project policy, instead
    // of adding a second unreviewed route to a configured OS executable.
    const getApproval=ui.approve;
    const review:Approve=(req,signal)=>getApproval({...req,detail:req.detail.replace(/Its output is untrusted and will be sent to your configured model\.$/u,
      "Its output is untrusted and will be displayed locally. Vell will not send it to a model.")},signal);
    const registry=new Registry(await Workspace.create(cwd),review,redactExternal);
    return await operation(ui,outerSignal,async signal=>{
      const result=await registry.invoke({id:"local-mcp-call",name:"mcp_call",arguments:JSON.stringify({server,tool,arguments:argumentsObject})},signal,undefined,true);
      ui.info(safeTerminal(result.content));
      return result.status==="ok"?0:result.status==="denied"?2:result.status==="cancelled"?130:1;
    });
  }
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
    return await operation(ui,outerSignal,async signal=>{
      const result=await withMcpServer(config,cwd,{signal},async client=>({protocolVersion:client.protocolVersion,tools:await client.listTools()}));
      ui.info(safeTerminal("MCP "+config.name+" · "+result.protocolVersion+" · "+result.tools.length+" tools"));
      ui.info(boundedText(result.tools.map(t=>t.name+(t.description?" · "+safeTerminal(t.description).replace(/[\r\n\t]/gu," "):"")).join("\n"),32768));
      return 0;
    });
  }
  ui.info(HELP);return 2;
}
