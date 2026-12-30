#!/usr/bin/env node
// Deterministic ACP v1 fixture for the actual terminal UI. No network or real edits.
import {createInterface} from 'node:readline';
import {appendFileSync} from 'node:fs';
import path from 'node:path';
const record=path.join(process.cwd(),'acp-ui-events.jsonl');
const log=x=>appendFileSync(record,JSON.stringify(x)+'\n');
if(process.argv.includes('--version')){console.log('1.2.3');process.exit(0);}
if(process.argv[2]!=='acp')process.exit(5);
const write=m=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...m})+'\n');
const answer=(id,result)=>write({id,result});
const sessionId='session-fixture-1';
let current='fake/base',effort='low',promptId,permissionId,toolCallId,requestCount=0;
const config=()=>[{id:'model',name:'Model',type:'select',currentValue:current,options:[{value:'fake/base',name:'Base fixture'},{value:'fake/large',name:'Large fixture'}]},{id:'effort',name:'Effort',type:'select',currentValue:effort,options:[{value:'low',name:'Low'},{value:'high',name:'High'}]}];
const update=update=>write({method:'session/update',params:{sessionId,update}});
for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
 let m;try{m=JSON.parse(line)}catch{process.exit(7);}
 log(m);
 if(m.method==='initialize'){answer(m.id,{protocolVersion:1,agentCapabilities:{loadSession:true}});}
 else if(m.method==='session/new'){answer(m.id,{sessionId,configOptions:config()});}
 else if(m.method==='session/load'){current='fake/base';answer(m.id,{configOptions:config()});}
 else if(m.method==='session/set_config_option'){if(m.params.configId==='effort')effort=m.params.value;else current=m.params.value;answer(m.id,{configOptions:config()});}
 else if(m.method==='session/prompt'){
  promptId=m.id;permissionId='permission-'+(++requestCount);toolCallId='tool-'+requestCount;
  update({sessionUpdate:'tool_call',toolCallId,title:'Inspect fixture',kind:'read',status:'pending',rawInput:{path:'README.md'}});
  write({id:permissionId,method:'session/request_permission',params:{sessionId,toolCall:{toolCallId,title:'Inspect fixture',kind:'read',rawInput:{path:'README.md'}},options:[{optionId:'yes',name:'Allow once',kind:'allow_once'},{optionId:'no',name:'Reject once',kind:'reject_once'}]}});
 }else if(m.id===permissionId&&m.result){
  const allowed=m.result.outcome.optionId==='yes';
  update({sessionUpdate:'tool_call_update',toolCallId,status:allowed?'completed':'failed'});
  update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:allowed?'Fixture permission accepted.':'Fixture permission rejected.'}});
  answer(promptId,{stopReason:'end_turn'});
 }else if(m.method==='session/cancel'){break;}
 else if(m.id!==undefined){write({id:m.id,error:{code:-32601,message:'No such fixture method'}});}
}
