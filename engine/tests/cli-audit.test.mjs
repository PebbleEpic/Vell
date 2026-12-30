import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,readFile,rm,access,copyFile,chmod} from "node:fs/promises";
import {spawn,spawnSync} from "node:child_process";
import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {createServer} from "node:http";
import {once} from "node:events";
import {parseArgs} from "../dist/cli/args.js";

const root=fileURLToPath(new URL("../../",import.meta.url)),launch=path.join(root,"launch.mjs"),engine=path.join(root,"engine","dist","cli","main.js");
const managedFixture=path.join(root,"tests","fixtures","managed-codex.mjs");
const key="cli-audit-provider-credential-000123";
const groups=["chat","setup","run","plan","models","sessions","resume","providers","agents","external","auth","teams","goal","goals","workflow","workflows","dependencies","impact","verify","review","compare","tools","git","checkpoints","mcp","lsp","doctor","version"];
function cleanEnv(extra={}){
  // Explicitly do not inherit real account keys, project configs, or provider defaults.
  const keep=new Set(["PATH","SYSTEMROOT","WINDIR","COMSPEC","PATHEXT","TEMP","TMP","TMPDIR","LANG","LC_ALL","TERM","NUMBER_OF_PROCESSORS"]);
  return {...Object.fromEntries(Object.entries(process.env).filter(([k,v])=>keep.has(k.toUpperCase())&&v!==undefined)),...extra};
}
async function fixture(t){
  const base=await mkdtemp(path.join(os.tmpdir(),"vell-cli-audit-"));t.after(()=>rm(base,{recursive:true,force:true}));
  const cwd=path.join(base,"project"),home=path.join(base,"home"),state=path.join(base,"state"),external=path.join(base,"external"),mcp=path.join(base,"mcp"),goals=path.join(base,"goals");
  await mkdir(cwd);await mkdir(home);
  const env=cleanEnv({HOME:home,USERPROFILE:home,VELL_STATE_DIR:state,VELL_EXTERNAL_STATE_DIR:external,VELL_MCP_CONFIG_DIR:mcp,VELL_GOAL_DIR:goals,NO_COLOR:"1",VELL_MAX_STEPS:"4",VELL_STREAM:"0"});
  const call=(args,opts={})=>spawnSync(process.execPath,[opts.entry??launch,"--cwd",cwd,...args],{env:{...env,...opts.env},encoding:"utf8",timeout:10_000,maxBuffer:1024*1024,...(opts.input!==undefined?{input:opts.input}:{})});
  return {base,cwd,home,state,external,mcp,goals,env,call};
}
function good(result,match){assert.equal(result.status,0,result.stderr+"\n"+result.stdout);if(match)assert.match(result.stdout,match);}
function bad(result,match){assert.notEqual(result.status,0,result.stdout+"\n"+result.stderr);assert.equal(result.signal,null);if(match)assert.match(result.stdout+result.stderr,match);}
function events(text){return text.trim().split("\n").filter(Boolean).map(JSON.parse);}
async function modelFixture(t){
  const requests=[];const writes=new Map();let lastMode="";
  const server=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);const raw=Buffer.concat(chunks).toString();
    let body;try{body=raw?JSON.parse(raw):null;}catch{body=null;}
    requests.push({method:req.method,url:req.url,auth:req.headers.authorization,body});
    res.setHeader("content-type","application/json");
    if(req.url==="/v1/models"){
      res.end(JSON.stringify({data:[{id:"fixture-model",name:"Fixture model"},{id:"fixture-second",name:"Fixture second"},{id:key,name:"Do not leak credential echo"}]}));return;
    }
    if(req.url!=="/v1/chat/completions"||!body){res.statusCode=404;res.end(JSON.stringify({error:{message:"Unexpected fixture route"}}));return;}
    const user=body.messages.findLast(m=>m.role==="user")?.content??"";
    const tool=body.messages.findLast(m=>m.role==="tool");
    let message={role:"assistant",content:"Actual HTTP fixture response"},finish="stop";
    if(!tool&&(String(user).includes("EDIT")||String(user).includes("SHELL"))){
      const shell=String(user).includes("SHELL");lastMode=shell?"shell":"edit";
      message={role:"assistant",content:null,tool_calls:[{id:"fixture_call",type:"function",function:{name:shell?"run_command":"write_file",arguments:JSON.stringify(shell?{argv:[process.execPath,"-e","require('node:fs').writeFileSync('shell-executed.txt','bad')"]}:{path:"changed.txt",content:"verified fixture edit"})}}]};finish="tool_calls";
    }else if(tool){writes.set(lastMode,String(tool.content));message={role:"assistant",content:"Fixture observed tool result"};}
    res.end(JSON.stringify({choices:[{finish_reason:finish,message}],usage:{prompt_tokens:12,completion_tokens:5}}));
  });
  server.listen(0,"127.0.0.1");await once(server,"listening");t.after(()=>new Promise(resolve=>server.close(resolve)));
  const env={VELL_PROVIDER:"custom",VELL_BASE_URL:"http://127.0.0.1:"+server.address().port+"/v1",VELL_API_KEY:key,VELL_MODEL:"fixture-model"};
  return {env,requests,writes};
}
function asyncCall(f,args,env={}){
  return new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[launch,"--cwd",f.cwd,...args],{env:{...f.env,...env},stdio:["ignore","pipe","pipe"],windowsHide:true});
    const out=[],err=[];const timer=setTimeout(()=>{child.kill("SIGKILL");reject(Error("CLI fixture timed out: "+args.join(" ")));},12_000);
    child.stdout.on("data",x=>out.push(x));child.stderr.on("data",x=>err.push(x));child.on("error",reject);
    child.on("close",(status,signal)=>{clearTimeout(timer);resolve({status,signal,stdout:Buffer.concat(out).toString(),stderr:Buffer.concat(err).toString()});});
  });
}
function git(cwd,...args){return spawnSync("git",["-c","user.name=Vell fixture","-c","user.email=fixture@example.com","-c","commit.gpgsign=false",...args],{cwd,encoding:"utf8",timeout:2000});}

test("actual launcher renders credential-free help for all advertised command families, JSON help/version and native shell entry",async t=>{
  const f=await fixture(t);
  for(const name of groups){
    const result=f.call(["--cwd",path.join(f.base,"missing"),"help",name]);
    good(result,new RegExp("vell "+name+"(?:\\s|$)"));
  }
  good(f.call(["git","--help"]),/git.*diff.*stage/);good(f.call(["lsp","-h"]),/UTF16CHAR0/);good(f.call(["mcp","help"]),/ABSOLUTE_EXECUTABLE/);
  const version=f.call(["--json","--version"]);good(version);assert.match(events(version.stdout)[0].text,/vell \d+\.\d+\.\d+/);
  const direct=f.call(["--json","--help"],{entry:engine});good(direct);assert.match(events(direct.stdout)[0].text,/VELL/);
  const json=f.call(["--json","help","goals"]);good(json);assert.match(events(json.stdout)[0].text,/goals/);
  if(process.platform!=="win32"){
    const shell=spawnSync(path.join(root,"vell"),["version"],{cwd:f.cwd,env:f.env,encoding:"utf8",timeout:3000});
    good(shell,/vell \d+\.\d+\.\d+/);
  }
  for(const p of [f.state,f.external,f.mcp,f.goals])await assert.rejects(access(p));
});
test("real entrypoint rejects malformed operands, no-save mutations and interactive JSON before state/config initialization",async t=>{
  const f=await fixture(t);
  const malformed=[
    ["run"],["plan"," "],["chat","forgotten prompt"],["setup","extra"],["resume","id","extra"],
    ["--no-save","resume","id"],["--provider","custom","resume","id"],["providers","doctor","extra"],["providers","fake"],
    ["agents","extra"],["doctor","extra"],["tools","extra"],["models","list","extra"],["models","recent","x"],["models","favorites","toggle","extra"],
    ["sessions","list","extra"],["sessions","rename","id"],["sessions","export","id","x"],["--no-save","sessions","branch","id"],
    ["checkpoints","list","id"],["checkpoints","undo","id","x"],["--no-save","checkpoints","undo"],
    ["external","bad"],["external","status","codex","ignored"],["external","add","codex"],["external","run","grok","x"],
    ["auth","login","codex","invalid"],["mcp","add","incomplete"],["mcp","list","x"],["lsp","hover","a.ts","-1","2"],["lsp","diagnostics","a.ts","x"],
    ["teams","run","team.json","x"],["goals","list","x"],["goals","retry","id"],["workflows","templates","x"],["workflow","a.json","b.json"],
    ["compare","invent","x"],["compare","run"],["dependencies"],["impact","a","b"],["verify","latest","extra"],
    ["--json","chat"],["--json","setup"],["--json","resume","id"],["--unknown-option"],["--mode","invalid","run","q"]
  ];
  for(const args of malformed)bad(f.call(args));
  for(const p of [f.state,f.external,f.mcp,f.goals])await assert.rejects(access(p));
  for(const args of [["compare","run","task"],["goals","start","task"],["review","task"]])bad(f.call(args),/interactive/);
  assert.deepEqual(parseArgs(["mcp","add","test","--","/absolute/node","-h","--version"]).values,["add","test","/absolute/node","-h","--version"]);
  assert.deepEqual(parseArgs(["run","--","--help","-v"]).values,["--help","-v"]);
});
test("local diagnostics, preference queries and missing configured agents do not invent live access",async t=>{
  const f=await fixture(t);
  good(f.call(["providers"]),/openai/);good(f.call(["providers","doctor"]),/credential not configured/);good(f.call(["doctor"]),/diagnostics/);good(f.call(["agents"]),/reviewer/);good(f.call(["tools"]),/read_file/);
  good(f.call(["external","discover"]),/candidate|No supported/);good(f.call(["external","list"]),/not configured/);
  bad(f.call(["auth","status","codex"]),/configured|available|executable/i);
  bad(f.call(["external","inspect","missing"]));
  good(f.call(["mcp","list"]),/No user-configured/);good(f.call(["mcp","doctor"]),/No user-configured/);bad(f.call(["mcp","inspect","missing"]),/not configured/);
  good(f.call(["lsp","list"]),/"configured": false/);bad(f.call(["lsp","inspect"]),/VELL_LSP_SERVER/);
  good(f.call(["models","favorites"]),/No favorite/);good(f.call(["models","recent"]),/No recently/);good(f.call(["models","default"]),/No project/);
  bad(f.call(["models","favorites","toggle"]),/API_KEY|model|provider/i);
  good(f.call(["models","default","clear"]),/cleared/);
  good(f.call(["sessions","list"]),/No saved/);good(f.call(["checkpoints","list"]));
  good(f.call(["goals","list"]),/No saved/);good(f.call(["goals","templates"]),/·/);good(f.call(["workflows","list"]),/No saved/);
  good(f.call(["compare","list"]),/No saved/);bad(f.call(["compare","show","bad"]));
  bad(f.call(["verify","latest"]),/No saved/);
  assert.doesNotMatch(f.call(["providers","doctor"],{env:{OPENAI_API_KEY:key}}).stdout,new RegExp(key));
});
test("actual HTTP provider catalog, literal prompts, native code/plan/bypass policy, and JSON event integrity",async t=>{
  const f=await fixture(t),m=await modelFixture(t);
  const catalog=await asyncCall(f,["models","list"],m.env);good(catalog,/fixture-model/);assert.doesNotMatch(catalog.stdout,new RegExp(key));assert.equal(m.requests[0].url,"/v1/models");good(await asyncCall(f,["models","refresh"],m.env),/fixture-second/);
  const literal=await asyncCall(f,["--no-save","--json","run","--","--help","-v"],m.env);good(literal);assert.ok(events(literal.stdout).some(x=>x.type==="text"&&x.text.includes("Actual HTTP fixture")));assert.equal(m.requests.at(-1).body.messages.at(-1).content,"--help -v");
  const denied=await asyncCall(f,["--no-save","--json","run","EDIT"],m.env);
  // The fixture may conclude a model turn even after the tool is denied. Tool
  // outcomes and real filesystem evidence, not exit zero alone, prove denial.
  good(denied);assert.ok(events(denied.stdout).some(x=>x.type==="tool"&&x.phase==="denied"));await assert.rejects(access(path.join(f.cwd,"changed.txt")));
  const plan=await asyncCall(f,["--no-save","--json","plan","EDIT"],m.env);bad(plan);await assert.rejects(access(path.join(f.cwd,"changed.txt")));
  const bypass=await asyncCall(f,["--no-save","--json","--mode","bypass","run","EDIT"],m.env);good(bypass);assert.equal(await readFile(path.join(f.cwd,"changed.txt"),"utf8"),"verified fixture edit");
  const shell=await asyncCall(f,["--no-save","--json","--mode","bypass","run","SHELL"],m.env);good(shell);assert.ok(events(shell.stdout).some(x=>x.type==="tool"&&x.phase==="denied"));await assert.rejects(access(path.join(f.cwd,"shell-executed.txt")));
  assert.ok(m.requests.every(r=>r.auth==="Bearer "+key));assert.doesNotMatch(denied.stdout+denied.stderr+shell.stdout,new RegExp(key));
});
test("real native session save, rename, branch, search and export; model preferences remain local",async t=>{
  const f=await fixture(t),m=await modelFixture(t);
  const run=await asyncCall(f,["run","Inspect the local fixture"],m.env);good(run,/Actual HTTP fixture response/);
  assert.doesNotMatch(run.stdout,/Response complete/);
  const list=f.call(["sessions","list"]);good(list);const id=/[a-f0-9]{8}-[a-f0-9-]{27}/u.exec(list.stdout)?.[0];assert.ok(id,list.stdout);
  good(f.call(["sessions","rename",id,"audit session"]),/audit session/);
  good(f.call(["sessions","search","audit"]),/audit session/);
  const exported=f.call(["sessions","export",id]);good(exported);const record=JSON.parse(exported.stdout);assert.equal(record.id,id);assert.match(JSON.stringify(record.messages),/Inspect the local fixture/);
  const history=f.call(["sessions","export-history",id]);good(history);assert.equal(JSON.parse(history.stdout).kind,"context-history");
  good(f.call(["sessions","branch",id,"audit branch"]),/no effects replayed/);good(f.call(["sessions","list"]),/audit branch/);
  const count=m.requests.length;
  good(f.call(["models","favorites","toggle"],{env:m.env}),/Added favorite/);good(f.call(["models","favorites"]),/fixture-model/);
  good(f.call(["models","default","set"],{env:m.env}),/default saved/);good(f.call(["models","default"]),/fixture-model/);
  good(f.call(["models","recent"]),/fixture-model/);
  good(f.call(["--no-save","models","favorites","toggle"],{env:m.env}),/Temporary/);good(f.call(["models","favorites"]),/fixture-model/);
  good(f.call(["models","default","clear"]),/cleared/);assert.equal(m.requests.length,count);
});
test("actual local Git inspection and denied consequential actions, dependency/impact and verification commands",async t=>{
  const f=await fixture(t);
  await writeFile(path.join(f.cwd,"a.ts"),'import { b } from "./b";\nexport const a = b;\n');await writeFile(path.join(f.cwd,"b.ts"),"export const b=1;\n");
  good(git(f.cwd,"init","-q","-b","main"));good(git(f.cwd,"add","a.ts","b.ts"));good(git(f.cwd,"commit","-qm","baseline"));
  await writeFile(path.join(f.cwd,"b.ts"),"export const b=2;\n");await writeFile(path.join(f.cwd,"untracked.txt"),"change");
  good(f.call(["git","status"]),/untracked.txt/);good(f.call(["git","branches"]),/main/);good(f.call(["git","history","1"]),/baseline/);
  good(f.call(["git","show","HEAD","b.ts"]),/baseline/);good(f.call(["git","blame","b.ts","1","1"]),/b=/);
  good(f.call(["git","diff","b.ts"]),/b=2/);good(f.call(["git","diff","--staged"]),/No staged|staged/i);good(f.call(["git","remotes"]));
  bad(f.call(["git","stage","b.ts"]),/denied/i);assert.equal(git(f.cwd,"diff","--cached","--name-only").stdout,"");
  bad(f.call(["git","branch-create","new-local"]),/denied/i);assert.doesNotMatch(git(f.cwd,"branch").stdout,/new-local/);
  bad(f.call(["git","commit","test"]),/eligible|staged|commit|index/i);
  good(f.call(["dependencies","a.ts"]),/b\.ts/);good(f.call(["impact","b.ts"]),/a\.ts/);
  await writeFile(path.join(f.cwd,"package.json"),JSON.stringify({scripts:{test:"node -e \"require('node:fs').writeFileSync('headless-run.txt','bad')\""}}));
  const verification=f.call(["--no-save","verify","test"]);bad(verification,/denied/);await assert.rejects(access(path.join(f.cwd,"headless-run.txt")));
  bad(f.call(["--no-save","verify","latest"]),/No-save/);
});
test("actual goal lifecycle local state and headless refusal of execution/import, compare and teams",async t=>{
  const f=await fixture(t);
  const created=f.call(["goals","create","Improve documented fixture"]);good(created,/Goal created/);const id=/Goal created · ([a-f0-9]{8})/u.exec(created.stdout)?.[1];assert.ok(id);
  good(f.call(["goals","show",id]),/Improve documented fixture/);good(f.call(["goals","progress",id]),/Budget/);
  const exp=f.call(["goals","export",id]);good(exp);const workflow=JSON.parse(exp.stdout);assert.ok(workflow.stages.length>0);
  good(f.call(["goals","templates"]),/·/);const template=f.call(["goals","templates"]).stdout.split(" · ")[0].trim();good(f.call(["goals","template",template,"Review fixture"]),/Goal created/);
  bad(f.call(["goals","run",id]),/interactive/);bad(f.call(["goals","resume",id]),/interactive/);bad(f.call(["goals","retry",id,"inspect"]),/interactive/);bad(f.call(["goals","recover",id]),/interactive/);
  await writeFile(path.join(f.cwd,"workflow.json"),JSON.stringify(workflow));
  bad(f.call(["workflow","workflow.json"]),/interactive/);bad(f.call(["workflows","import","workflow.json"]),/interactive/);
  good(f.call(["goals","pause",id]));good(f.call(["goals","cancel",id]));good(f.call(["goals","list"]),/cancel/i);
  bad(f.call(["--no-save","goals","create","do not save"]),/no-save/);
  bad(f.call(["compare","run","objective"]),/interactive/);bad(f.call(["compare","verify","objective"]),/interactive/);
  bad(f.call(["teams","run","missing.json"]),/interactive/);
});
test("actual MCP subprocess inspect, list and safe remove, no automatic subprocess execution for configuration",async t=>{
  const f=await fixture(t),script=path.join(f.base,"mcp-fixture.mjs"),marker=path.join(f.base,"mcp-ran.txt");
  await writeFile(script,String.raw`
import readline from "node:readline";import fs from "node:fs";
fs.writeFileSync(process.argv[2],"started");
const r=readline.createInterface({input:process.stdin});
r.on("line",line=>{
 const x=JSON.parse(line),send=result=>console.log(JSON.stringify({jsonrpc:"2.0",id:x.id,result}));
 if(x.method==="initialize")send({protocolVersion:"2025-11-25",serverInfo:{name:"fixture",version:"1"},capabilities:{tools:{}}});
 if(x.method==="tools/list")send({tools:[{name:"fixture_tool",description:"actual fixture tool",inputSchema:{type:"object"}}]});
});r.on("close",()=>process.exit(0));
`);
  good(f.call(["mcp","add","fixture","--",process.execPath,script,marker]),/Configured/);await assert.rejects(access(marker));
  good(f.call(["mcp","list"]),/fixture/);good(f.call(["mcp","doctor"]),/accessible/);await assert.rejects(access(marker));
  good(f.call(["mcp","inspect","fixture"]),/fixture_tool/);assert.equal(await readFile(marker,"utf8"),"started");
  good(f.call(["mcp","remove","fixture"]),/Removed/);bad(f.call(["mcp","inspect","fixture"]),/not configured/);
});
test("actual LSP CLI requests use framed local server fixture for inspect, symbols, definition, hover and diagnostics",async t=>{
  const f=await fixture(t),script=path.join(f.base,"lsp-fixture.mjs");await writeFile(path.join(f.cwd,"main.ts"),"export const hello = 1;\n");
  await writeFile(script,String.raw`
import fs from "node:fs";import {pathToFileURL} from "node:url";import path from "node:path";
let b=Buffer.alloc(0),len;
const pos={line:0,character:0},end={line:0,character:5},range={start:pos,end};
const uri=pathToFileURL(path.join(process.cwd(),"main.ts")).href;
function send(id,result){const p=Buffer.from(JSON.stringify({jsonrpc:"2.0",id,result}));process.stdout.write(Buffer.concat([Buffer.from("Content-Length: "+p.length+"\r\n\r\n"),p]));}
function handle(x){
if(x.method==="initialize")send(x.id,{capabilities:{positionEncoding:"utf-16",textDocumentSync:{openClose:true,change:1},documentSymbolProvider:true,definitionProvider:true,hoverProvider:true,diagnosticProvider:{interFileDependencies:false,workspaceDiagnostics:false}}});
else if(x.method==="textDocument/documentSymbol")send(x.id,[{name:"hello",kind:13,range,selectionRange:range}]);
else if(x.method==="textDocument/definition")send(x.id,{uri,range});
else if(x.method==="textDocument/hover")send(x.id,{contents:"fixture hover",range});
else if(x.method==="textDocument/diagnostic")send(x.id,{kind:"full",items:[{range,severity:2,message:"fixture diagnostic"}]});
else if(x.method==="shutdown")send(x.id,null);else if(x.method==="exit")process.exit(0);
}
process.stdin.on("data",c=>{b=Buffer.concat([b,c]);for(;;){if(len===undefined){const at=b.indexOf("\r\n\r\n");if(at<0)return;len=Number(b.subarray(0,at).toString().split(":")[1]);b=b.subarray(at+4);}
if(b.length<len)return;const x=JSON.parse(b.subarray(0,len));b=b.subarray(len);len=undefined;handle(x);}});
`);
  const env={VELL_LSP_SERVER:process.execPath,VELL_LSP_ARGS:JSON.stringify([script]),VELL_LSP_TIMEOUT_MS:"1000"};
  good(f.call(["lsp","list"],{env}),/"available": true/);
  good(f.call(["lsp","inspect"],{env}),/capabilities/);good(f.call(["lsp","symbols","main.ts"],{env}),/hello/);
  good(f.call(["lsp","definition","main.ts","0","0"],{env}),/main.ts/);good(f.call(["lsp","hover","main.ts","0","0"],{env}),/fixture hover/);
  good(f.call(["lsp","diagnostics","main.ts"],{env}),/fixture diagnostic/);
  bad(f.call(["lsp","definition","../outside","0","0"],{env}),/unsafe|relative|path/i);
});
test("actual managed Codex fixture: explicit configuration, status, stdin request, run record, no-save and unsupported provider paths",{skip:process.platform==="win32"},async t=>{
  const f=await fixture(t),exe=path.join(f.base,"codex-fixture.mjs");await copyFile(managedFixture,exe);await chmod(exe,0o700);
  good(f.call(["external","add","codex",exe]),/Configured/);
  good(f.call(["external","list"]),/configured/);const auth=f.call(["auth","status","codex"]);good(auth,/authenticated/);assert.doesNotMatch(auth.stdout,/fixture-auth-secret/);
  const status=f.call(["external","status","codex"]);good(status,/authenticated/);
  bad(f.call(["auth","login","codex"]),/interactive/);bad(f.call(["auth","login","claude"]),/Claude Code/);
  good(f.call(["external","run","codex","-"],{input:"Actual stdin fixture request"}),/Managed fixture result/);
  const prompts=await readFile(path.join(f.base,"fixture-prompts.jsonl"),"utf8");assert.match(prompts,/Actual stdin fixture request/);
  const runs=f.call(["external","runs"]);good(runs,/completed/);const id=/[a-f0-9]{8}-[a-f0-9-]{27}/u.exec(runs.stdout)?.[0];assert.ok(id,runs.stdout);
  good(f.call(["external","inspect",id]),/completed/);
  const privateRun=f.call(["--no-save","external","run","codex","Private fixture request"]);good(privateRun,/Managed fixture result/);assert.doesNotMatch(privateRun.stdout,/Managed run/);
  good(f.call(["external","remove","codex"]),/Removed/);bad(f.call(["external","run","codex","missing"]));
});
