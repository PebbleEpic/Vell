#!/usr/bin/env node
// Deterministic local ACP protocol fixture, not an AI provider.
const fs=require("fs"),readline=require("readline"),path=require("path");
const send=m=>process.stdout.write(JSON.stringify({jsonrpc:"2.0",...m})+"\n");
const respond=(id,result)=>send({id,result});
const notify=update=>send({method:"session/update",params:{sessionId:"ses_fixture",update}});
const sessionFile=path.join(process.cwd(),".fixture-opencode-session");
let promptID,model="fixture/default",effort="default",marker;
const config=()=>[
 {id:"model",category:"model",type:"select",currentValue:model,options:[{value:"fixture/default",name:"Fixture default"},{group:"test",name:"Test",options:[{value:"fixture/other",name:"Fixture other"}]}]},
 {id:"effort",category:"thought_level",type:"select",currentValue:effort,options:[{value:"default",name:"Default"},{value:"high",name:"High"}]}
];
if(process.argv[2]==="--version"){console.log("2.1.0");process.exit(0);}
if(process.argv[2]==="auth"&&process.argv[3]==="login"){console.log("Official-login fixture only");process.exit(0);}
if(process.argv[2]!=="acp"||process.argv.length!==3||process.env.VELL_API_KEY||process.env.OPENAI_API_KEY)process.exit(3);
const log=method=>fs.appendFileSync(path.join(process.cwd(),".fixture-protocol-log"),JSON.stringify({pid:process.pid,method})+"\n");
log("spawn");
const rl=readline.createInterface({input:process.stdin});
rl.on("close",()=>log("close"));
rl.on("line",line=>{
 const m=JSON.parse(line),p=m.params??{};if(m.method)log(m.method);
 if(m.method==="initialize"){
  if(p.protocolVersion!==1||p.clientCapabilities.terminal!==false||p.clientCapabilities.fs.readTextFile!==false||p.clientCapabilities.fs.writeTextFile!==false)process.exit(4);
  respond(m.id,{protocolVersion:1,agentCapabilities:{loadSession:true,sessionCapabilities:{resume:{}}}});
 }else if(m.method==="session/new"){
  if(p.cwd!==process.cwd()||p.mcpServers.length||p.additionalDirectories.length)process.exit(5);
  fs.writeFileSync(sessionFile,"initial");respond(m.id,{sessionId:"ses_fixture",configOptions:config()});
 }else if(m.method==="session/resume"){
  if(!fs.existsSync(sessionFile)||p.sessionId!=="ses_fixture")process.exit(6);
  respond(m.id,{configOptions:config()});notify({sessionUpdate:"session_info_update",title:"Resumed"});
 }else if(m.method==="session/set_config_option"){
  if(p.configId==="model")model=p.value;else if(p.configId==="effort")effort=p.value;
  respond(m.id,{configOptions:config()});
 }else if(m.method==="session/prompt"){
  promptID=m.id;let text=p.prompt[0].text;
  if(text==="delayed live"){
   notify({sessionUpdate:"agent_thought_chunk",content:{type:"text",text:"PRIVATE_THOUGHT_NEVER_DISPLAY"}});
   setTimeout(()=>notify({sessionUpdate:"plan",entries:[{content:"Read the project",priority:"high",status:"in_progress"},{content:"Verify changes",priority:"medium",status:"pending"}]}),70);
   setTimeout(()=>notify({sessionUpdate:"tool_call",toolCallId:"live-read",title:"Read project",kind:"read",status:"in_progress",locations:[{path:"README.md"}]}),110);
   setTimeout(()=>notify({sessionUpdate:"session_info_update",_meta:{"opencode/compaction":{status:"started",messageId:"msg_fixture",reason:"auto"}}}),150);
   setTimeout(()=>notify({sessionUpdate:"agent_message_chunk",content:{type:"text",text:"First public fragment"}}),190);
   setTimeout(()=>notify({sessionUpdate:"tool_call_update",toolCallId:"live-read",status:"completed",rawOutput:"PRIVATE_TOOL_NEVER_DISPLAY"}),230);
   setTimeout(()=>notify({sessionUpdate:"session_info_update",_meta:{"opencode/compaction":{status:"completed",messageId:"msg_fixture",reason:"auto"}}}),260);
   setTimeout(()=>notify({sessionUpdate:"usage_update",used:1200,size:32768,cost:{amount:0.01,currency:"USD"}}),300);
   setTimeout(()=>{
    const line=JSON.stringify({jsonrpc:"2.0",method:"session/update",params:{sessionId:"ses_fixture",update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text:" plus final public fragment"}}}})+"\n";
    process.stdout.write(line.slice(0,30));setTimeout(()=>process.stdout.write(line.slice(30)),25);
   },340);
   setTimeout(()=>respond(m.id,{stopReason:"end_turn",usage:{inputTokens:17,outputTokens:8,totalTokens:25}}),500);
   return;
  }
  if(text==="auth fail"){send({id:m.id,error:{code:-32000,message:"not signed in"}});return;}
  if(text.startsWith("http ")){send({id:m.id,error:{code:-32000,message:"PRIVATE_PAYLOAD_NEVER_DISPLAY",data:{status:Number(text.slice(5))}}});return;}
  if(text==="retry"){
   notify({sessionUpdate:"session_info_update",_meta:{"opencode/retry":{attempt:2,nextRetryAt:"2026-12-30T21:00:00Z",error:{status:429,message:"PRIVATE_PAYLOAD_NEVER_DISPLAY"}}}});
   notify({sessionUpdate:"session_info_update",_meta:{"opencode/retry":null}});
  }
  if(text==="skill"){notify({sessionUpdate:"tool_call",toolCallId:"skill-1",title:"skill",kind:"other",status:"completed",rawInput:{name:"safe-skill",secret:"PRIVATE_PAYLOAD_NEVER_DISPLAY"}});}
  if(text==="malformed"){process.stdout.write("not-json\n");return;}
  if(text==="timeout"){return;}
  if(text==="limit"){process.stdout.write("a".repeat(1024*1024+1));return;}
  if(text==="foreign"){send({method:"session/update",params:{sessionId:"ses_foreign",update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text:"NEVER_DISPLAY"}}}});return;}
  if(text==="callback"){
   send({id:"read",method:"fs/read_text_file",params:{sessionId:"ses_fixture",path:"/nope"}});return;
  }
  if(text==="approve"||text==="deny"||text==="cancel approval"){
   marker=text;
   notify({sessionUpdate:"tool_call",toolCallId:"one",title:"Write fixture file",kind:"edit",status:"pending",rawInput:{path:"fixture.txt",content:"ok"}});
   send({id:"perm",method:"session/request_permission",params:{sessionId:"ses_fixture",toolCall:{toolCallId:"one"},options:[{optionId:"once",name:"Allow once",kind:"allow_once"},{optionId:"always",name:"Always",kind:"allow_always"},{optionId:"reject",name:"Reject",kind:"reject_once"}]}});
   return;
  }
  notify({sessionUpdate:"agent_thought_chunk",content:{type:"text",text:"NEVER_DISPLAY"}});
  const answer=text==="followup"?"resumed "+fs.readFileSync(sessionFile,"utf8"):"Fixture response · "+model+" · "+effort;
  fs.writeFileSync(sessionFile,text);
  notify({sessionUpdate:"agent_message_chunk",content:{type:"text",text:answer}});
  respond(m.id,{stopReason:"end_turn",usage:{inputTokens:17,outputTokens:8,totalTokens:25}});
 }else if(m.method==="session/cancel"){respond(promptID,{stopReason:"cancelled"});}
 else if(m.id==="read"){if(m.error?.code!==-32601)process.exit(7);notify({sessionUpdate:"agent_message_chunk",content:{type:"text",text:"Client callback denied"}});respond(promptID,{stopReason:"end_turn"});}
 else if(m.id==="perm"){
  const opt=m.result?.outcome;
  if(opt?.optionId==="always")process.exit(8);
  if(opt?.optionId==="once"){fs.writeFileSync("fixture.txt","approved");notify({sessionUpdate:"tool_call_update",toolCallId:"one",status:"completed"});}
  else if(opt?.optionId==="reject"){notify({sessionUpdate:"tool_call_update",toolCallId:"one",status:"failed"});}
  else if(opt?.outcome!=="cancelled")process.exit(9);
  if(marker!=="cancel approval"){notify({sessionUpdate:"agent_message_chunk",content:{type:"text",text:opt?.optionId==="once"?"Permission allowed":"Permission denied"}});respond(promptID,{stopReason:"end_turn"});}
 }
});
