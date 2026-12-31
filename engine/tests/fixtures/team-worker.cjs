#!/usr/bin/env node
// Local wire-protocol peer. No model, network, user credential, or external tool.
const fs=require("node:fs"),{randomUUID}=require("node:crypto"),readline=require("node:readline");
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const argv=process.argv.slice(2),id=randomUUID();
const log=(ev,extra={})=>fs.appendFileSync("workers.ndjson",JSON.stringify({ev,pid:process.pid,id,...extra})+"\n");
const emit=v=>process.stdout.write(JSON.stringify(v)+"\n");
const send=v=>emit({jsonrpc:"2.0",...v});
async function start(provider,prompt){
 log("start",{provider,prompt});
 const config=JSON.parse(fs.readFileSync("fixture-mode.json","utf8"));
 const until=Date.now()+8000;
 while(fs.readFileSync("workers.ndjson","utf8").trim().split("\n").map(JSON.parse).filter(r=>r.ev==="start").length<config.count){
   if(Date.now()>until)throw Error("concurrency barrier was not reached");await sleep(15);
 }
 if(config.hang){await new Promise(()=>setInterval(()=>{},200));}
}
if(argv[0]==="--version"){console.log("2.1.352 (Claude Code)");}
else if(argv[0]==="auth"){emit({loggedIn:true,authMethod:"api_key"});}
else if(argv[0]==="acp"){
 let pending;const lines=readline.createInterface({input:process.stdin});
 const notify=update=>send({method:"session/update",params:{sessionId:id,update}});
 const answer=text=>{notify({sessionUpdate:"agent_message_chunk",content:{type:"text",text}});send({id:pending,result:{stopReason:"end_turn",usage:{inputTokens:3,outputTokens:2}}});log("end");};
 lines.on("line",async line=>{
   const m=JSON.parse(line);
   if(m.method==="initialize")send({id:m.id,result:{protocolVersion:1,agentCapabilities:{}}});
   else if(m.method==="session/new"){log("new");send({id:m.id,result:{sessionId:id}});}
   else if(m.method==="session/prompt"){
     if(m.params.sessionId!==id)throw Error("not own session");
     pending=m.id;await start("opencode",m.params.prompt[0].text);
     const t={toolCallId:"read",title:"Read README",kind:"read",status:"pending",rawInput:{path:"README.md"}};
     notify({sessionUpdate:"tool_call",...t});
     send({id:99,method:"session/request_permission",params:{sessionId:id,toolCall:t,options:[{optionId:"yes",kind:"allow_once",name:"Allow once"},{optionId:"no",kind:"reject_once",name:"Deny"}]}});
   }else if(m.id===99){answer(m.result?.outcome?.optionId==="yes"?"Read permission approved":"Read permission denied");}
   else if(m.method==="session/cancel"){send({id:pending,result:{stopReason:"cancelled"}});}
   else throw Error("unexpected JSON-RPC request");
 });
}else{
 (async()=>{
  let prompt="";for await(const part of process.stdin)prompt+=part;
  if(!argv.includes("--restricted")||!argv.includes("--no-session-persistence"))throw Error("not a fresh restricted turn");
  await start("claude",prompt);
  emit({type:"system",subtype:"init",session_id:id,apiKeySource:"/login managed key",permissionMode:"plan",tools:[],mcp_servers:[],plugins:[],skills:[]});
  emit({type:"result",subtype:"success",is_error:false,session_id:id,result:"Claude fixture finished",usage:{input_tokens:4,output_tokens:2}});
  log("end");
 })().catch(e=>{console.error(e.message);process.exitCode=1;});
}
