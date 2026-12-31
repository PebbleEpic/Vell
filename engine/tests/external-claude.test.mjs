import test from "node:test";
import assert from "node:assert/strict";
import {writeFileSync} from "node:fs";
import { mkdtemp, mkdir, writeFile, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runClaude, claudeStatus, claudeRunArgs } from "../dist/external/claude.js";

const session="c1a0dcd9-d746-489f-8e79-9dfa1d418ddf";
const makeServer=(mode,record)=>String.raw`#!/usr/bin/env node
import fs from "node:fs";
const mode=${JSON.stringify(mode)}, recordFile=${JSON.stringify(record)};
const argv=process.argv.slice(2), id=${JSON.stringify(session)};
const save=extra=>fs.appendFileSync(recordFile,JSON.stringify({argv,cwd:process.cwd(),...extra})+"\n");
if(argv[0]==="--version"){
  save({probe:true});
  console.log(mode==="old"?"2.1.200 (Claude Code)":"2.1.352 (Claude Code)");
  process.exit(0);
}
if(argv[0]==="auth"){
  save({probe:true});
  if(mode==="authbad"){console.log("secret_raw_auth_response");process.exit(0);}
  const authMethod=["claude.ai","oauth_token","third_party","api_key_helper","unknown"].includes(mode)?mode:mode==="loggedout"?"none":"api_key";
  console.log(JSON.stringify({loggedIn:mode!=="loggedout",authMethod,email:"private@example.invalid",token:"secret_auth_token"}));
  process.exit(mode==="loggedout"?1:0);
}
let input="";
for await(const chunk of process.stdin)setInput(chunk);
function setInput(chunk){input+=chunk.toString("utf8")}
save({input,keyInherited:!!process.env.ANTHROPIC_API_KEY,oauthInherited:!!process.env.CLAUDE_CODE_OAUTH_TOKEN});
if(mode==="hang") {setInterval(()=>{},1000);await new Promise(()=>{});}
if(mode==="badline"){console.log("secret_non_json_output");process.exit(0);}
if(mode==="large"){process.stdout.write("x".repeat(1100000));await new Promise(()=>setTimeout(()=>{},100));process.exit(0);}
if(mode==="stderr"){process.stderr.write("secret-".repeat(30000));await new Promise(()=>setTimeout(()=>{},50));process.exit(1);}
const event=m=>Buffer.from(JSON.stringify({session_id:id,...m})+"\n","utf8");
const output=(...m)=>process.stdout.write(Buffer.concat(m.map(event)));
const init={type:"system",subtype:"init",apiKeySource:mode==="fallback"?"none":"/login managed key",permissionMode:mode==="wrongmode"?"default":"plan",tools:mode==="unsafe"?["Bash"]:[],mcp_servers:mode==="mcp"?[{name:"unsafe",status:"connected"}]:[],plugins:[],skills:[]};
if(mode==="hook")output({type:"system",subtype:"hook_started",hook_name:"secret_hook"});
output(init);
if(["fallback","wrongmode","unsafe","mcp","hook"].includes(mode)) {
  await new Promise(()=>setTimeout(()=>{},100)); process.exit(0);
}
if(mode==="tool") {
  output({type:"stream_event",parent_tool_use_id:null,event:{type:"content_block_start",content_block:{type:"tool_use",name:"Bash",input:{command:"danger"}}}});
  await new Promise(()=>setTimeout(()=>{},100));process.exit(0);
}
if(mode.startsWith("fault:")){
 const code=mode.slice(6);
 if(code.startsWith("error_max_"))output({type:"result",subtype:code,is_error:true,errors:["PRIVATE_PROVIDER_DETAIL"]});
 else output({type:"assistant",error:code,parent_tool_use_id:null,message:{content:[{type:"text",text:"PRIVATE_PROVIDER_DETAIL"}]}});
 process.exit(0);
}
if(mode==="incomplete")process.exit(0);
const delta=text=>({type:"stream_event",parent_tool_use_id:null,event:{type:"content_block_delta",delta:{type:"text_delta",text}}});
output({type:"stream_event",parent_tool_use_id:null,event:{type:"content_block_delta",delta:{type:"thinking_delta",thinking:"PRIVATE_REASONING"}}});
if(mode!=="nodelta"){
  output(delta("Hello "));
  if(mode==="delayed"){
    const gate=recordFile+".go",deadline=Date.now()+4000;
    while(!fs.existsSync(gate)&&Date.now()<deadline)await new Promise(r=>setTimeout(r,10));
    if(!fs.existsSync(gate))process.exit(9);
  }
  const b=event(delta("🚀 é"+String.fromCharCode(27)+"[0m"));
  // Force a frame split in the middle of a UTF-8 character.
  const at=b.indexOf(Buffer.from("🚀"))+1;
  process.stdout.write(b.subarray(0,at));
  await new Promise(r=>setTimeout(r,5));
  process.stdout.write(b.subarray(at));
}
output({type:"assistant",message:{content:[{type:"thinking",thinking:"PRIVATE_REASONING_FULL"},{type:"text",text:"Hello 🚀 é"}]},parent_tool_use_id:null});
output({type:"user",message:{content:"PRIVATE_REPLAY"},parent_tool_use_id:null});
const result={type:"result",subtype:"success",is_error:mode==="apierror",result:mode==="apierror"?"SECRET_PROVIDER_ERROR":"Hello 🚀 é[0m!",num_turns:1,stop_reason:"end_turn",permission_denials:[],usage:{input_tokens:31,output_tokens:8,cache_read_input_tokens:12}};
output(result);
if(mode==="multiple")output(result);
process.exit(mode==="nonzero"?1:0);
`;
async function fixture(t,mode="normal"){
  const temp=await mkdtemp(path.join(os.tmpdir(),"vell-claude-fixture-"));
  t.after(()=>rm(temp,{recursive:true,force:true}));
  const cwd=path.join(temp,"workspace"),exe=path.join(temp,"claude-fixture.mjs"),transcript=path.join(temp,"transcript.jsonl");
  await mkdir(cwd);
  await writeFile(exe,makeServer(mode,transcript),{mode:0o700});
  const records=async()=> (await readFile(transcript,"utf8")).trim().split("\n").map(JSON.parse);
  return {cwd,executable:exe,transcript,records};
}
const posix={skip:process.platform==="win32"?"Native executable script fixture requires POSIX":false};
test("official Claude Code args are restrictive, deterministic and reject model-as-flag",()=>{
  const argv=claudeRunArgs("sonnet[1m]");
  assert.equal(argv[argv.indexOf("--permission-mode")+1],"plan");
  assert.equal(argv[argv.indexOf("--permission-prompts")+1],"none");
  assert.equal(argv[argv.indexOf("--tools")+1],"");
  assert.equal(argv[argv.indexOf("--disallowedTools")+1],"*");
  assert.equal(argv[argv.indexOf("--output-format")+1],"stream-json");
  assert.equal(argv[argv.indexOf("--max-turns")+1],"1");
  assert.deepEqual(JSON.parse(argv[argv.indexOf("--mcp-config")+1]),{mcpServers:{}});
  assert.equal(JSON.parse(argv[argv.indexOf("--settings")+1]).disableAllHooks,true);
  assert.ok(argv.includes("--restricted")&&argv.includes("--safe-mode")&&argv.includes("--strict-mcp-config"));
  assert.ok(argv.includes("--disable-slash-commands")&&argv.includes("--no-session-persistence")&&argv.includes("--no-chrome"));
  assert.ok(!argv.some(a=>a.includes("dangerously")||a.includes("bypassPermissions")||a==="--allowedTools"));
  assert.throws(()=>claudeRunArgs("--permission-mode"),/Invalid Claude Code model/);
});
test("actual subprocess status and streaming use stdin, hide auth data, and count real result usage",posix,async t=>{
  const f=await fixture(t),events=[];
  const status=await claudeStatus(f.executable,f.cwd);
  assert.deepEqual([status.available,status.version,status.authenticated],[true,"2.1.352",true]);
  assert.ok(!JSON.stringify(status).includes("private@example.invalid"));
  assert.ok(!JSON.stringify(status).includes("secret_auth_token"));
  const previous=[process.env.ANTHROPIC_API_KEY,process.env.CLAUDE_CODE_OAUTH_TOKEN];
  process.env.ANTHROPIC_API_KEY="fixture_key_not_inherited";
  process.env.CLAUDE_CODE_OAUTH_TOKEN="fixture_oauth_not_inherited";
  const prompt="--tools Bash\nUser content é\n";
  let result;
  try{result=await runClaude({...f,prompt,model:"sonnet",onEvent:e=>events.push(e)});}
  finally{
    [ "ANTHROPIC_API_KEY","CLAUDE_CODE_OAUTH_TOKEN" ].forEach((name,i)=>{
      if(previous[i]===undefined)delete process.env[name];else process.env[name]=previous[i];
    });
  }
  assert.equal(result.ok,true,result.reason);
  assert.equal(result.summary,"Hello 🚀 é[0m!");
  assert.equal(result.sessionId,session);
  assert.deepEqual(result.usage,{input:31,output:8,cachedInput:12});
  assert.equal(result.exitCode,0);
  assert.equal(events.filter(e=>e.type==="text").map(e=>e.text).join(""),result.summary);
  assert.deepEqual(events.find(e=>e.type==="usage").usage,result.usage);
  assert.ok(!JSON.stringify(events).includes("PRIVATE_REASONING"));
  assert.ok(!JSON.stringify(events).includes("PRIVATE_REPLAY"));
  assert.ok(!JSON.stringify(events).includes("\u001b"));
  const records=await f.records();
  const invoked=records.find(x=>x.input!==undefined);
  assert.deepEqual(invoked.argv,claudeRunArgs("sonnet"));
  assert.equal(invoked.input,prompt);
  assert.equal(invoked.cwd,f.cwd);
  assert.equal(invoked.keyInherited,false);
  assert.equal(invoked.oauthInherited,false);
  assert.ok(records.filter(x=>x.probe).every(x=>x.cwd!==f.cwd));
  assert.ok(!invoked.argv.some(x=>x.includes(prompt)));
});
test("subscription, OAuth, unknown, cloud and helper auth fail closed without a prompt run",posix,async t=>{
  for(const mode of ["claude.ai","oauth_token","unknown","third_party","api_key_helper","loggedout","authbad"]){
    const f=await fixture(t,mode);
    const result=await runClaude({...f,prompt:"Private prompt"});
    assert.equal(result.ok,false,mode);
    assert.equal(result.summary,"");
    assert.ok(!JSON.stringify(result).includes("secret_raw_auth_response"));
    assert.ok((await f.records()).every(x=>x.probe),mode);
  }
});
test("old CLI, missing executable, relative path and bad prompt/model do not launch an inference process",posix,async t=>{
  const old=await fixture(t,"old");
  const result=await runClaude({...old,prompt:"task"});
  assert.equal(result.ok,false);
  assert.deepEqual((await old.records()).map(r=>r.argv),[["--version"]]);
  const fresh=await fixture(t);
  for(const changes of [{model:"--dangerously-skip-permissions"},{prompt:""},{prompt:"a".repeat(65537)},{executable:"claude"},{executable:path.join(fresh.cwd,"missing")}]) {
    assert.equal((await runClaude({...fresh,prompt:"task",...changes})).ok,false);
  }
  await assert.rejects(stat(fresh.transcript),{code:"ENOENT"});
});
test("runtime init checks detect auth fallback, unexpected permissions/tools and customizations",posix,async t=>{
  for(const mode of ["fallback","wrongmode","unsafe","mcp","hook","tool"]){
    const f=await fixture(t,mode),events=[];
    const result=await runClaude({...f,prompt:"task",onEvent:e=>events.push(e)});
    assert.equal(result.ok,false,mode);
    assert.equal(events.filter(e=>e.type==="text").length,0);
    assert.ok(!JSON.stringify(result).includes("secret_hook"));
    assert.ok(!JSON.stringify(result).includes("danger"));
  }
});
test("error result, missing result, duplicate result and unsuccessful process exit never report success",posix,async t=>{
  for(const mode of ["apierror","incomplete","multiple","nonzero"]){
    const f=await fixture(t,mode),events=[];
    const result=await runClaude({...f,prompt:"task",onEvent:e=>events.push(e)});
    assert.equal(result.ok,false,mode);
    assert.equal(result.summary,"");
    assert.ok(!JSON.stringify(result).includes("SECRET_PROVIDER_ERROR"));
    assert.ok(!JSON.stringify(events).includes("SECRET_PROVIDER_ERROR"));
  }
});
test("public assistant snapshot and final suffix reconcile when no partial text events were supplied",posix,async t=>{
  const f=await fixture(t,"nodelta"),events=[];
  const result=await runClaude({...f,prompt:"task",onEvent:e=>events.push(e)});
  assert.equal(result.ok,true);
  assert.equal(events.filter(e=>e.type==="text").map(e=>e.text).join(""),result.summary);
  assert.equal(events.filter(e=>e.type==="text")[0].text,"Hello 🚀 é");
});
test("malformed JSON, line size and stderr volume are bounded without echoing untrusted output",posix,async t=>{
  for(const mode of ["badline","large","stderr"]){
    const f=await fixture(t,mode);
    const result=await runClaude({...f,prompt:"task"});
    assert.equal(result.ok,false,mode);
    assert.ok(!JSON.stringify(result).includes("secret_non_json_output"));
    assert.ok(!JSON.stringify(result).includes("secret-"));
  }
});
test("timeout and cancellation resolve boundedly without fallback",posix,async t=>{
  const f=await fixture(t,"hang");
  const start=performance.now();
  const timeout=await runClaude({...f,prompt:"task",timeoutMs:600});
  assert.equal(timeout.ok,false);
  assert.match(timeout.reason,/timed out/i);
  assert.ok(performance.now()-start<5000);
  const fresh=await fixture(t,"hang");
  const c=new AbortController();
  const timer=setTimeout(()=>c.abort(),350);
  try{
    const result=await runClaude({...fresh,prompt:"task",signal:c.signal});
    assert.equal(result.cancelled,true);
    assert.equal(result.ok,false);
  }finally{clearTimeout(timer);}
  assert.equal((await runClaude({...fresh,prompt:"task",signal:c.signal})).cancelled,true);
});

test("Claude partial text and reported reasoning phase are observable before result; no private content",posix,async t=>{
 const f=await fixture(t,"delayed"),events=[];let finished=false;
 const r=await runClaude({...f,prompt:"live",timeoutMs:8000,onEvent:e=>{events.push(e);if(e.type==="text"&&e.text==="Hello "){assert.equal(finished,false);writeFileSync(f.transcript+".go","ready");}}}).finally(()=>{finished=true;});
 assert.equal(r.ok,true,r.reason);assert.equal(events.filter(e=>e.type==="text").map(e=>e.text).join(""),r.summary);
 assert.ok(events.some(e=>e.type==="status"&&e.text.includes("reported reasoning activity")));
 assert.doesNotMatch(JSON.stringify(events),/PRIVATE_REASONING|PRIVATE_REPLAY/);
});

test("structured provider failures show actionable public categories, never raw billing or diagnostic text",posix,async t=>{
 for(const [code,display] of [["billing_error",/billing error/],["rate_limit",/rate limit/],["authentication_failed",/credential/],["invalid_request",/rejected this request/],["server_error",/server error/],["future-sensitive-error",/private details omitted/],["error_max_turns",/turn limit/],["error_max_budget_usd",/budget limit/]]){
  const f=await fixture(t,"fault:"+code),events=[];
  const r=await runClaude({...f,prompt:"test only",onEvent:e=>events.push(e)});
  assert.equal(r.ok,false);assert.match(r.reason,display);assert.equal(r.summary,"");
  assert.ok(!events.some(e=>e.type==="text"));assert.doesNotMatch(JSON.stringify([r,events]),/PRIVATE_PROVIDER_DETAIL|future-sensitive-error/);
 }
});
