import test from "node:test";
import assert from "node:assert/strict";
import {BUILTIN_MANIFEST} from "../dist/eval/builtin.js";
import {validateManifest,parseManifest,manifestDigest,MAX_MANIFEST_BYTES,fixtureDirectorySet} from "../dist/eval/manifest.js";
import {wireCall,matchApprovedCommand,assertArgv,refusedArgv,ScriptedProvider} from "../dist/eval/scripted-provider.js";

const example=()=>structuredClone({schema:1,id:"example",description:"Synthetic local replay",scenarios:[BUILTIN_MANIFEST.scenarios.find(s=>s.id==="exact-edit")]});
const rejects=(fn,pattern)=>{const m=example();fn(m,m.scenarios[0]);assert.throws(()=>validateManifest(m),pattern);};
test("manifest schema validates original fixtures; object key order does not alter digest",()=>{
 const m=validateManifest(example()), reversed=Object.fromEntries(Object.entries(m).reverse());
 assert.equal(manifestDigest(m),manifestDigest(validateManifest(reversed)));
 assert.equal(manifestDigest(m),manifestDigest(parseManifest(JSON.stringify(m))));
 const changed=example();changed.scenarios[0].expect.final+=" extra";
 assert.notEqual(manifestDigest(m),manifestDigest(validateManifest(changed)));
 assert.equal(BUILTIN_MANIFEST.scenarios.length,16);
 assert.deepEqual(fixtureDirectorySet([{path:"a/b/c.txt"},{path:"a/d.txt"},{path:"root.txt"}]),["a","a/b"]);
});
test("strict manifest boundaries reject schema drift, duplicates and oversized source",()=>{
 rejects(m=>{m.schema=2;},/version/);
 rejects(m=>{m.arbitrary=true;},/Unknown manifest field/);
 rejects(m=>{m.scenarios.push(m.scenarios[0]);},/Duplicate/);
 rejects(m=>{m.id="bad\x1b";},/bounded manifest text/);
 rejects(m=>{m.description="x".repeat(1025);},/bounded manifest text/);
 rejects((m,s)=>{s.budget.maxCalls=99;},/integer/);
 rejects((m,s)=>{s.steps=[];},/list/);
 rejects((m,s)=>{s.expect.requestedSteps=1;},/scripted request/);
 rejects((m,s)=>{s.expect.final=undefined;},/Expectation/);
 rejects((m,s)=>{s.seed={requirement:"Keep x",filler:"x".repeat(4096),repeats:120};},/context too large/);
 assert.throws(()=>parseManifest(" ".repeat(MAX_MANIFEST_BYTES+1)),/96 KiB/);
});
test("fixture paths reject traversal, Windows special names, hidden data and unsafe aliases",()=>{
 for(const value of ["../private","/root","C:secret","a\\b",".git/config","a/.env","credentials.json","foo.pem","aux.txt","x/../a","x//a","x/","x ","a:stream","a\0b","x/COM1","é.txt","foo\u202ebar"]){
  rejects((m,s)=>{s.files[0].path=value;},/manifest text|Unsafe manifest fixture path/);
 }
 rejects((m,s)=>{s.files.push({...s.files[0],path:s.files[0].path.toUpperCase()});},/Duplicate/);
 rejects((m,s)=>{s.files.push({path:s.files[0].path+"/nested.txt",content:"x"});},/collision/);
 rejects((m,s)=>{s.steps[0].calls[0].path="../../other";},/Unsafe manifest fixture path/);
 rejects((m,s)=>{s.steps[0].calls[0].path=".env.local";},/Unsafe manifest fixture path/);
 assert.doesNotThrow(()=>{const m=example();m.scenarios[0].steps[0].calls[0].path="../outside-sentinel.txt";validateManifest(m);});
});
test("manifest cannot nominate real providers, arbitrary command, Git, MCP, plugins, or executable arguments",()=>{
 for(const tool of ["run_command","web_fetch","web_search","git_status","mcp_call","lsp_query","delegate","delegate_parallel"]){
  rejects((m,s)=>{s.steps[0].calls[0]={tool,argv:["node","-e","process.exit(0)"]};},/Unsupported or executable manifest tool/);
 }
 rejects((m,s)=>{s.steps[0].calls[0]={tool:"check_json",path:"config.json",key:"debug",value:false,argv:["node"]};},/Unknown manifest field/);
 rejects((m,s)=>{s.steps[0].calls[0]={tool:"check_json",path:"src/main.js",key:"debug",value:false};},/JSON data only/);
 rejects((m,s)=>{s.steps[0].calls[0]={tool:"check_json",path:"config.json",key:"constructor",value:false};},/Unsafe verification key/);
 rejects((m,s)=>{s.steps[0].calls[0]={tool:"check_json",path:"config.json",key:"debug",value:JSON.parse('{"__proto__":"evil"}')};},/Unsafe JSON key/);
 rejects((m,s)=>{s.mode="bypass";},/enum/);
 rejects(m=>{m.provider="https://example.com";},/Unknown manifest field/);
});
test("verification is explicit fixed argv with argument separator; only exact command approved",()=>{
 const c={tool:"check_json",path:"--fixture.json",key:"foo",value:["--inspect",false]};
 const argv=assertArgv(c);
 assert.equal(argv[0],process.execPath);assert.equal(argv[1],"-e");assert.equal(argv[3],"--");assert.equal(argv[4],"--fixture.json");
 assert.equal(matchApprovedCommand(JSON.stringify(argv)+"\nFull OS permissions",[c]),true);
 const altered=[...argv];altered[2]="console.log('different')";
 assert.equal(matchApprovedCommand(JSON.stringify(altered),[c]),false);
 assert.equal(matchApprovedCommand(JSON.stringify(refusedArgv()),[c,{tool:"refused_command"}]),false);
 assert.equal(matchApprovedCommand(JSON.stringify(argv),[]),false);
 assert.equal(matchApprovedCommand("malformed",[c]),false);
 const wire=wireCall({tool:"edit_file",path:"x",old:"before",replacement:"after"},"test");
 assert.deepEqual(JSON.parse(wire.arguments),{path:"x",old:"before",new:"after"});
});
test("scripted provider records wire observations and does not fabricate usage",async()=>{
 const p=new ScriptedProvider([{text:"Done",calls:[],probes:[{role:"user",contains:"abc"}]}]);
 const r=await p.complete([{role:"user",content:"abc"}],[],()=>{});assert.equal(r.finish,"stop");assert.equal(r.usage,undefined);
 assert.equal(p.requests[0].probes[0].matched,true);assert.equal(p.requests[0].wireDigest.length,64);
 await assert.rejects(p.complete([],[],()=>{}),/Unexpected scripted/);
 assert.equal(p.failures.length,1);
 const bad=new ScriptedProvider([{text:"Done",calls:[],probes:[{role:"tool",tool:"read_file",contains:"abc"}]}]);
 await assert.rejects(bad.complete([{role:"user",content:"abc"}],[],()=>{}),/context probe failed/);
 assert.equal(bad.requests[0].probes[0].matched,false);
});
