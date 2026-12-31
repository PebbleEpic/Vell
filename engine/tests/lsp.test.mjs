import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, mkdir, rm, stat, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Workspace } from "../dist/tools/workspace.js";
import { readLspConfig, runLsp } from "../dist/protocol/lsp.js";
import { runLspCommand } from "../dist/cli/lsp-command.js";

// Deterministic protocol fixture, not a production language analyzer.
// It records actual messages on an out-of-workspace transcript and responds
// through a real child process's byte streams, including split and coalesced
// frames, server requests, push diagnostics, and malformed responses.
const fixtureServer = String.raw`
import fs from "node:fs";
import {pathToFileURL} from "node:url";
import path from "node:path";
const [, , mode, transcript] = process.argv;
const record = (m) => fs.appendFileSync(transcript,JSON.stringify(m)+"\n");
const pos = (line,character)=>({line,character});
const range = (line,start,end)=>({start:pos(line,start),end:pos(line,end)});
const diagnostic = {range:range(0,0,3),severity:2,source:"fixture",code:17,message:"Fixture warning (not a real analyzer)",relatedInformation:[{location:{uri:"file:///credentials.txt",range:range(0,0,1)},message:"redact unrelated location"}]};
const frame = m=>{
  const body=Buffer.from(JSON.stringify({jsonrpc:"2.0",...m}),"utf8");
  return Buffer.concat([Buffer.from("Content-Length: "+body.length+"\r\nContent-Type: application/vscode-jsonrpc; charset = utf-8\r\n\r\n"),body]);
};
const send = (...messages)=>process.stdout.write(Buffer.concat(messages.map(frame)));
const respond = (id,result)=>send({id,result});
let input=Buffer.alloc(0), needed, opened;
function handle(m) {
  record(m);
  switch(m.method) {
    case "initialize": {
      if(mode==="hang") return;
      if(mode==="oversize") { process.stdout.write("Content-Length: 2000000\r\n\r\n"); return; }
      if(mode==="bad-header") { process.stdout.write("Content-Length: 1\r\nContent-Length: 2\r\n\r\nxx");return; }
      if(mode==="bad-encoding") { send({id:m.id,result:{capabilities:{positionEncoding:"utf-8"}}});return; }
      const capabilities={positionEncoding:"utf-16",textDocumentSync:{openClose:true,change:1},documentSymbolProvider:mode!=="unsupported",definitionProvider:true,hoverProvider:true,referencesProvider:mode!=="unsupported",implementationProvider:true,typeDefinitionProvider:true,workspaceSymbolProvider:mode!=="unsupported",...(mode==="pull"?{diagnosticProvider:{interFileDependencies:false,workspaceDiagnostics:false}}:{})};
      const buf=frame({id:m.id,result:{capabilities,serverInfo:{name:"fixture"}}});
      process.stdout.write(buf.subarray(0,11));
      setTimeout(()=>process.stdout.write(buf.subarray(11)),5);
      break;
    }
    case "initialized": {
      send({id:"settings",method:"workspace/configuration",params:{items:[{section:"secrets"}]}});
      break;
    }
    case "textDocument/didOpen": {
      opened=m.params.textDocument;
      send({id:"edit",method:"workspace/applyEdit",params:{edit:{changes:{[opened.uri]:[{range:range(0,0,3),newText:"BAD"}]}}}});
      if(mode==="push"||mode==="empty"){
        send({method:"textDocument/publishDiagnostics",params:{uri:opened.uri,version:2,diagnostics:[{...diagnostic,message:"stale"}]}},{method:"textDocument/publishDiagnostics",params:{uri:opened.uri,version:1,diagnostics:mode==="empty"?[]:[diagnostic]}});
      }
      break;
    }
    case "textDocument/documentSymbol": {
      if(mode==="request-hang") return;
      if(mode==="error") { send({id:m.id,error:{code:-32603,message:"secret from untrusted server"}}); break; }
      const name=opened?.text.match(/function (\w+)/)?.[1]??"absent";
      const symbols=[{name,kind:12,range:range(0,0,16),selectionRange:range(0,9,14),children:[{name:"child",kind:13,range:range(0,15,16),selectionRange:range(0,15,16)}]}];
      if(mode==="many") for(let i=0;i<150;i++) symbols.push({name:"sym"+i,kind:12,range:range(0,0,1),selectionRange:range(0,0,1)});
      respond(m.id,symbols);
      break;
    }
    case "workspace/symbol": {
      const location = {uri:pathToFileURL(path.join(process.cwd(),"src/other.ts")).href,range:range(0,0,3)};
      const symbol={name:m.params.query,kind:12,location,containerName:"Fixture",data:{private:"omit"}};
      if(mode==="malformed"){respond(m.id,{});break;}
      if(mode==="empty"){respond(m.id,null);break;}
      if(mode==="many"){respond(m.id,Array.from({length:120},(_,i)=>({...symbol,name:"sym"+i})));break;}
      respond(m.id,[symbol,{...symbol,location:{uri:location.uri}}, {...symbol,kind:999},
        {...symbol,location:{...location,uri:"file:///outside.ts"}},
        {...symbol,location:{...location,uri:pathToFileURL(path.join(process.cwd(),".env")).href}},
        {...symbol,location:{...location,uri:"https://example.invalid/private"}}]);break;
    }
    case "textDocument/references":{
      if(mode==="malformed"){respond(m.id,{});break;}
      if(mode==="empty"){respond(m.id,null);break;}
      const ref={uri:pathToFileURL(path.join(process.cwd(),"src/other.ts")).href,range:range(0,1,2)};
      respond(m.id,[...(m.params.context.includeDeclaration?[{uri:opened.uri,range:range(0,9,14)}]:[]),
        ref,{...ref,uri:"file:///outside.ts"},{targetUri:ref.uri,targetSelectionRange:ref.range}, {...ref,range:range(0,5,2)}]);break;
    }
    case "textDocument/typeDefinition":
    case "textDocument/implementation":
    case "textDocument/definition": {
      const target=pathToFileURL(path.join(process.cwd(),"src/other.ts")).href;
      respond(m.id,[
        {uri:target,range:range(0,0,3)},
        {targetUri:target,targetRange:range(0,0,5),targetSelectionRange:range(0,1,3)},
        {uri:"https://example.invalid/file",range:range(0,0,1)},
        {uri:"file:///outside.ts",range:range(0,0,1)},
        {uri:pathToFileURL(path.join(process.cwd(),".env")).href,range:range(0,0,1)},
        {uri:pathToFileURL(path.join(process.cwd(),"src/link.ts")).href,range:range(0,0,1)}
      ]);
      break;
    }
    case "textDocument/hover": {
      respond(m.id,{contents:{kind:"markdown",value:"**Hello** "+String.fromCodePoint(0x1f680)+String.fromCharCode(27)+"[31m"},range:range(0,0,3)});
      break;
    }
    case "textDocument/diagnostic": respond(m.id,{kind:"full",items:[diagnostic]});break;
    case "shutdown": respond(m.id,null);break;
    case "exit": process.exit(0);break;
  }
}
process.stdin.on("data",data=>{
  input=Buffer.concat([input,data]);
  while(true){
    if(needed===undefined){
      const end=input.indexOf("\r\n\r\n");
      if(end<0)return;
      needed=Number(input.subarray(0,end).toString("ascii").split(":")[1]);
      input=input.subarray(end+4);
    }
    if(input.length<needed)return;
    const m=JSON.parse(input.subarray(0,needed).toString("utf8"));
    input=input.subarray(needed);
    needed=undefined;
    handle(m);
  }
});
`;

async function fixture(t, mode="normal", timeoutMs=5000) {
  const temp=await mkdtemp(path.join(os.tmpdir(),"vell-lsp-"));
  t.after(()=>rm(temp,{recursive:true,force:true}));
  const root=path.join(temp,"workspace"), source=path.join(root,"src"), server=path.join(temp,"server.mjs"), transcript=path.join(temp,"transcript.jsonl");
  await mkdir(source,{recursive:true});
  await writeFile(server,fixtureServer);
  await writeFile(path.join(source,"main.ts"),"function hello() {}\n// é 🚀\n");
  await writeFile(path.join(source,"other.ts"),"export const x=1;\n");
  await writeFile(path.join(root,".env"),"secret");
  if(process.platform!=="win32") await symlink(path.join(source,"other.ts"),path.join(source,"link.ts"));
  const workspace=await Workspace.create(root);
  const config={executable:process.execPath,args:[server,mode,transcript],timeoutMs};
  const messages=async()=> (await readFile(transcript,"utf8")).trim().split("\n").map(JSON.parse);
  return {root,workspace,config,transcript,messages};
}
test("LSP initializes, negotiates UTF-16, sends exact document, rejects workspace edits, shuts down",async t=>{
  const {root,workspace,config,messages}=await fixture(t);
  const result=await runLsp(workspace,config,{action:"symbols",path:"src/main.ts"});
  assert.equal(result.source,"language-server");
  assert.equal(result.capabilities.symbols,true);
  assert.equal(result.capabilities.positionEncoding,"utf-16");
  assert.deepEqual(result.result.map(x=>[x.name,x.parent]),[["hello",undefined],["child","hello"]]);
  assert.equal(result.shutdown,"graceful");
  assert.equal(result.truncated,false);
  const records=await messages();
  assert.deepEqual(records.filter(x=>x.method).map(x=>x.method),[
    "initialize","initialized","textDocument/didOpen","textDocument/documentSymbol",
    "textDocument/didClose","shutdown","exit",
  ]);
  const open=records.find(x=>x.method==="textDocument/didOpen").params.textDocument;
  assert.equal(open.languageId,"typescript");
  assert.equal(open.text,"function hello() {}\n// é 🚀\n");
  assert.equal(open.version,1);
  assert.deepEqual(records.find(x=>x.id==="settings").result,[null]);
  assert.equal(records.find(x=>x.id==="edit").result.applied,false);
  assert.equal(await readFile(path.join(root,"src/main.ts"),"utf8"),open.text);
});
test("definition normalizes Location and LocationLink and omits outside/secret/symlink results",async t=>{
  const {workspace,config,messages}=await fixture(t);
  const result=await runLsp(workspace,config,{action:"definition",path:"src/main.ts",position:{line:0,character:10}});
  assert.equal(result.result.length,2);
  assert.ok(result.result.every(x=>x.path==="src/other.ts"));
  assert.equal(result.truncated,true);
  assert.equal(result.shutdown,"graceful");
  assert.deepEqual((await messages()).find(x=>x.method==="textDocument/definition").params.position,{line:0,character:10});
});
test("hover preserves explicit Unicode content without terminal controls",async t=>{
  const {workspace,config}=await fixture(t);
  const result=await runLsp(workspace,config,{action:"hover",path:"src/main.ts",position:{line:1,character:3}});
  assert.match(result.result.contents[0].text,/Hello.*🚀/u);
  assert.ok(!result.result.contents[0].text.includes("\u001b"));
  assert.equal(result.result.contents[0].kind,"markdown");
  assert.equal(result.shutdown,"graceful");
});
test("pull diagnostics are requested only when advertised, with unrelated payload omitted",async t=>{
  const {workspace,config,messages}=await fixture(t,"pull");
  const result=await runLsp(workspace,config,{action:"diagnostics",path:"src/main.ts"});
  assert.equal(result.result.status,"reported");
  assert.equal(result.result.transport,"pull");
  assert.equal(result.result.items[0].source,"fixture");
  assert.ok(!JSON.stringify(result).includes("credentials.txt"));
  assert.ok((await messages()).some(x=>x.method==="textDocument/diagnostic"));
});
test("push diagnostics distinguish received empty reports from no report and ignore stale versions",async t=>{
  for(const mode of ["push","empty","absent"]){
    const {workspace,config}=await fixture(t,mode,1800);
    const result=await runLsp(workspace,config,{action:"diagnostics",path:"src/main.ts"});
    assert.equal(result.result.transport,"push");
    assert.equal(result.result.status,mode==="absent"?"not-reported":"reported");
    assert.equal(result.result.items.length,mode==="push"?1:0);
    if(mode==="push")assert.match(result.result.items[0].message,/Fixture warning/);
    assert.equal(result.shutdown,"graceful");
  }
});
test("unsupported capability stops before didOpen and rejects non-UTF16 servers",async t=>{
  const {workspace,config,messages}=await fixture(t,"unsupported");
  await assert.rejects(runLsp(workspace,config,{action:"symbols",path:"src/main.ts"}),/advertise/);
  const records=await messages();
  assert.ok(!records.some(x=>x.method==="textDocument/didOpen"));
  assert.ok(records.some(x=>x.method==="shutdown"));
  const bad=await fixture(t,"bad-encoding");
  await assert.rejects(runLsp(bad.workspace,bad.config,{action:"inspect"}),/UTF-16/);
});
test("invalid paths and coordinate/configuration errors do not launch the server",async t=>{
  const {workspace,config,transcript}=await fixture(t);
  for(const p of ["../outside",".env","/etc/passwd"]){
    await assert.rejects(runLsp(workspace,config,{action:"symbols",path:p}),/Unsafe project-relative path/);
  }
  await assert.rejects(runLsp(workspace,config,{action:"hover",path:"src/main.ts",position:{line:2,character:9}}),/outside document/);
  await assert.rejects(runLsp(workspace,config,{action:"hover",path:"src/main.ts",position:{line:1,character:6}}),/surrogate pair/);
  await assert.rejects(runLsp(workspace,{...config,executable:"node"},{action:"inspect"}),/absolute executable/);
  assert.throws(()=>readLspConfig({VELL_LSP_SERVER:process.execPath,VELL_LSP_ARGS:'["x",1]'}),/JSON array/);
  await assert.rejects(stat(transcript),{code:"ENOENT"});
});
test("framing bounds and server errors reject without relaying arbitrary error text",async t=>{
  for(const mode of ["oversize","bad-header"]){
    const {workspace,config}=await fixture(t,mode);
    await assert.rejects(runLsp(workspace,config,{action:"inspect"}),/Invalid or oversized LSP framing/);
  }
  const {workspace,config}=await fixture(t,"error");
  await assert.rejects(runLsp(workspace,config,{action:"symbols",path:"src/main.ts"}),{message:"Language server returned JSON-RPC error -32603"});
});
test("language server timeout and cancellation terminate pending operations", async t=>{
  const hang=await fixture(t,"hang",500);
  await assert.rejects(runLsp(hang.workspace,hang.config,{action:"inspect"}),/timed out/);
  const slow=await fixture(t,"request-hang",5000);
  const controller=new AbortController();
  let timer;
  try {
    timer=setTimeout(()=>controller.abort(),200);
    await assert.rejects(runLsp(slow.workspace,slow.config,{action:"symbols",path:"src/main.ts"},controller.signal),/cancelled/);
  } finally {clearTimeout(timer)}
});
test("symbol result cap is explicit and CLI list actually checks explicit configuration", async t=>{
  const {workspace,config}=await fixture(t,"many");
  const result=await runLsp(workspace,config,{action:"symbols",path:"src/main.ts"});
  assert.equal(result.result.length,100);
  assert.equal(result.truncated,true);
  const prev={};
  for(const name of ["VELL_LSP_SERVER","VELL_LSP_ARGS","VELL_LSP_LANGUAGE","VELL_LSP_TIMEOUT_MS"]){prev[name]=process.env[name];delete process.env[name]}
  try{
    assert.equal((await runLspCommand(workspace,["list"])).configured,false);
    process.env.VELL_LSP_SERVER=config.executable;
    process.env.VELL_LSP_ARGS=JSON.stringify(config.args);
    assert.equal((await runLspCommand(workspace,["list"])).available,true);
    assert.equal((await runLspCommand(workspace,["inspect"])).capabilities.symbols,true);
    await assert.rejects(runLspCommand(workspace,["hover","src/main.ts","-1","0"]),/zero-based decimal/);
  }finally{
    for(const [k,v]of Object.entries(prev)){if(v===undefined)delete process.env[k];else process.env[k]=v}
  }
});

test("registry language-server approval and strict validation reach the real protocol fixture",async t=>{
 const {Registry}=await import("../dist/tools/registry.js");
 const f=await fixture(t),env={VELL_LSP_SERVER:f.config.executable,VELL_LSP_ARGS:JSON.stringify(f.config.args),VELL_LSP_TIMEOUT_MS:"5000"};
 for(const [k,v] of Object.entries(env)){const before=process.env[k];process.env[k]=v;t.after(()=>{if(before===undefined)delete process.env[k];else process.env[k]=before;});}
 const call=args=>({id:"registry-lsp",name:"lsp_query",arguments:JSON.stringify(args)});
 const denied=new Registry(f.workspace,async()=>false,x=>x);denied.setMode("bypass");
 assert.equal((await denied.invoke(call({action:"symbols",path:"src/main.ts"}))).status,"denied");await assert.rejects(readFile(f.transcript));
 const approvals=[];const r=new Registry(f.workspace,async req=>{approvals.push(req);return true},x=>x);
 assert.equal((await r.invoke(call({action:"symbols",path:"src/main.ts",line:0,character:0}))).status,"error");
 assert.equal((await r.invoke(call({action:"definition",path:"src/main.ts",line:1_000_001,character:0}))).status,"error");assert.equal(approvals.length,0);
 const phases=[],result=await r.invoke(call({action:"symbols",path:"src/main.ts"}),undefined,p=>phases.push(p));
 assert.equal(result.status,"ok",result.content);const data=JSON.parse(result.content);assert.equal(data.source,"language-server");assert.equal(data.shutdown,"graceful");
 assert.deepEqual(data.result.map(x=>x.name),["hello","child"]);assert.deepEqual(phases,["awaiting_approval","running"]);
 assert.equal(approvals[0].risk,"execute");assert.match(await readFile(f.transcript,"utf8"),/textDocument\/documentSymbol/);
 assert.equal(await readFile(path.join(f.root,"src/main.ts"),"utf8"),"function hello() {}\n// é 🚀\n");
});
test("registry LSP stalled request is an actual timeout and closes or terminates fixture",async t=>{
 const {Registry}=await import("../dist/tools/registry.js");
 const f=await fixture(t,"request-hang"),env={VELL_LSP_SERVER:f.config.executable,VELL_LSP_ARGS:JSON.stringify(f.config.args),VELL_LSP_TIMEOUT_MS:"500"};
 for(const [k,v] of Object.entries(env)){const before=process.env[k];process.env[k]=v;t.after(()=>{if(before===undefined)delete process.env[k];else process.env[k]=before;});}
 const r=new Registry(f.workspace,async()=>true,x=>x);
 const result=await r.invoke({id:"stall",name:"lsp_query",arguments:JSON.stringify({action:"symbols",path:"src/main.ts"})});
 assert.equal(result.status,"error",result.content);assert.match(result.content,/timed out|timeout/iu);
 const requests=(await f.messages()).filter(x=>x.method==="textDocument/documentSymbol");assert.equal(requests.length,1);
});


test("references sends exact context flag and keeps only file locations within workspace",async t=>{
  const f=await fixture(t);
  for(const includeDeclaration of [undefined,true,false]){
    const r=await runLsp(f.workspace,f.config,{action:"references",path:"src/main.ts",position:{line:0,character:10},includeDeclaration});
    assert.deepEqual(r.result.map(x=>x.path),includeDeclaration===false?["src/other.ts"]:["src/main.ts","src/other.ts"]);
    assert.equal(r.shutdown,"graceful");assert.equal(r.truncated,true);
    assert.deepEqual((await f.messages()).filter(x=>x.method==="textDocument/references").at(-1).params.context,{includeDeclaration:includeDeclaration??true});
  }
});
test("implementation and type definition share LocationLink filtering without raw paths",async t=>{
  const f=await fixture(t);
  for(const [action,method] of [["implementation","implementation"],["type-definition","typeDefinition"]]){
    const r=await runLsp(f.workspace,f.config,{action,path:"src/main.ts",position:{line:0,character:10}});
    assert.deepEqual(r.result.map(x=>x.path),["src/other.ts","src/other.ts"]);
    assert.equal(r.truncated,true);assert.equal(r.shutdown,"graceful");
    assert.ok((await f.messages()).some(x=>x.method==="textDocument/"+method));
  }
});
test("workspace symbols drop unresolved, invalid and private locations without leaking server data",async t=>{
  for(const anchor of [undefined,"src/main.ts"]){
    const f=await fixture(t),r=await runLsp(f.workspace,f.config,{action:"workspace-symbols",query:"Widget",path:anchor});
    assert.equal(r.truncated,true);assert.equal(r.result.length,1);
    assert.deepEqual(Object.keys(r.result[0]).sort(),["name","kind","container","path","range"].sort());
    assert.equal(r.result[0].name,"Widget");assert.equal(r.result[0].path,"src/other.ts");
    const messages=await f.messages();
    assert.equal(messages.filter(m=>m.method==="textDocument/didOpen").length,anchor?1:0);
    assert.deepEqual(messages.find(m=>m.method==="workspace/symbol").params,{query:"Widget"});
    assert.equal(r.shutdown,"graceful");
  }
});
test("workspace symbol cap, null and malformed lists are explicit",async t=>{
  for(const mode of ["many","empty","malformed"]){
    const f=await fixture(t,mode),req={action:"workspace-symbols",query:"item"};
    if(mode==="malformed")await assert.rejects(runLsp(f.workspace,f.config,req),/Malformed/);
    else {const r=await runLsp(f.workspace,f.config,req);assert.equal(r.result.length,mode==="many"?100:0);assert.equal(r.truncated,mode==="many");}
  }
});
test("reject unsupported navigation before any document text is sent",async t=>{
  const f=await fixture(t,"unsupported");
  for(const req of [{action:"references",path:"src/main.ts",position:{line:0,character:0}},{action:"workspace-symbols",query:"A",path:"src/main.ts"}]){
    await assert.rejects(runLsp(f.workspace,f.config,req),/advertise/);
    assert.ok(!(await f.messages()).some(m=>m.method==="textDocument/didOpen"||m.method==="workspace/symbol"));
  }
});
test("check positions, anchor and query bounds before launching the server",async t=>{
  const f=await fixture(t);
  for(const query of ["", "   ", "a".repeat(513), "a\n"]){
    await assert.rejects(runLsp(f.workspace,f.config,{action:"workspace-symbols",query}),/query/);
  }
  await assert.rejects(runLsp(f.workspace,f.config,{action:"workspace-symbols",query:"widget",path:".env"}),/Unsafe/);
  await assert.rejects(runLsp(f.workspace,f.config,{action:"references",path:"src/main.ts",position:{line:0,character:0},includeDeclaration:"yes"}),/boolean/);
  await assert.rejects(stat(f.transcript),{code:"ENOENT"});
});
test("registry validates references options and preserves explicit execute approval",async t=>{
  const {Registry}=await import("../dist/tools/registry.js"),f=await fixture(t);
  for(const [k,v] of Object.entries({VELL_LSP_SERVER:f.config.executable,VELL_LSP_ARGS:JSON.stringify(f.config.args)})){
    const before=process.env[k];process.env[k]=v;t.after(()=>{if(before===undefined)delete process.env[k];else process.env[k]=before;});
  }
  const invoke=(reg,args)=>reg.invoke({id:"test",name:"lsp_query",arguments:JSON.stringify(args)});
  const base={action:"references",path:"src/main.ts",line:0,character:10};
  const requests=[];let permit=false;
  const r=new Registry(f.workspace,async req=>{requests.push(req);return permit},x=>x);r.setMode("bypass");
  for(const args of [{...base,includeDeclaration:"no"},{...base,action:"implementation",includeDeclaration:false},{action:"workspace-symbols",path:"src/main.ts"}])
    assert.equal((await invoke(r,args)).status,"error");
  assert.equal(requests.length,0);
  assert.equal((await invoke(r,base)).status,"denied");await assert.rejects(stat(f.transcript),{code:"ENOENT"});
  permit=true;
  const response=await invoke(r,{...base,includeDeclaration:false});
  assert.equal(response.status,"ok",response.content);
  assert.deepEqual(JSON.parse(response.content).result.map(x=>x.path),["src/other.ts"]);
  assert.equal(requests.length,2);assert.equal(requests[1].risk,"execute");
});
