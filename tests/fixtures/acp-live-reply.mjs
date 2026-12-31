#!/usr/bin/env node
// Delayed, gated ACP reply. Never uses an actual external account/provider.
import {createInterface} from "node:readline";
import {existsSync,writeFileSync} from "node:fs";
import {setTimeout as sleep} from "node:timers/promises";
const sessionId="live-fixture-session";
const write=m=>process.stdout.write(JSON.stringify({jsonrpc:"2.0",...m})+"\n");
const answer=(id,result)=>write({id,result});
const update=update=>write({method:"session/update",params:{sessionId,update}});
const gate=async file=>{for(let i=0;i<250&&!existsSync(file);i++)await sleep(40);if(!existsSync(file))throw Error("fixture gate timed out");};
if(process.argv[2]==="--version"){console.log("1.2.3");process.exit(0);}
if(process.argv[2]!=="acp")process.exit(5);
for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
 const m=JSON.parse(line);
 if(m.method==="initialize")answer(m.id,{protocolVersion:1,agentCapabilities:{loadSession:true}});
 else if(m.method==="session/new")answer(m.id,{sessionId});
 else if(m.method==="session/load")answer(m.id,{});
 else if(m.method==="session/prompt"){
  writeFileSync("received-prompt","yes");
  update({sessionUpdate:"agent_thought_chunk",content:{type:"text",text:"PRIVATE_ACP_SENTINEL_NOT_FOR_DISPLAY"}});
  await gate("public-gate");
  update({sessionUpdate:"agent_message_chunk",content:{type:"text",text:"Partial ACP reply: **visible** before completion."}});
  await gate("finish-gate");
  update({sessionUpdate:"tool_call",toolCallId:"tool1",title:"read",kind:"read",status:"in_progress",rawInput:{filePath:"README.md"}});
  update({sessionUpdate:"tool_call_update",toolCallId:"tool1",status:"completed"});
  update({sessionUpdate:"agent_message_chunk",content:{type:"text",text:"Final ACP reply after the tool."}});
  writeFileSync("sent-finish","yes");answer(m.id,{stopReason:"end_turn"});
 }else if(m.method==="session/cancel")break;
 else if(m.id!==undefined)write({id:m.id,error:{code:-32601,message:"Unsupported"}});
}
