import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {build} from "esbuild";
import stringWidth from "string-width";

const root=fileURLToPath(new URL("../",import.meta.url));
const buildOptions={
  bundle:true,platform:"node",format:"esm",write:false,logLevel:"silent",
  plugins:[{name:"engine-source",setup(b){
    b.onResolve({filter:/^@vell\/engine\//},({path:specifier})=>({
      path:path.join(root,"engine","src",specifier.slice("@vell/engine/".length)+".ts"),
    }));
  }}],
};
const bundled=await build({...buildOptions,entryPoints:[path.join(root,"src/vell/session-sidebar-model.ts")]});
const {sessionSidebarRows}=await import("data:text/javascript;base64,"+Buffer.from(bundled.outputFiles[0].contents).toString("base64"));

const defaults={width:35,height:38,title:"Audit request matching",workspace:"/home/developer/project",branch:"main",provider:"OpenAI",mode:"Code",model:"gpt-fixture",lines:[]};
const model=extra=>sessionSidebarRows({...defaults,...extra});
const entry=(rows,key)=>rows.find(r=>r.key===key)?.text;
const has=(rows,key)=>rows.some(r=>r.key===key);
const snapshot={used:1800,limit:128000,utilization:1800/128000,reserved:500,available:125700,limitSource:"fixture",source:"tokenizer",breakdown:{system:0,conversation:0,repository:0,tools:0,schemas:0,summary:0}};

test("rail exposes real workspace and identity, not IDs or ancestor paths",()=>{
  const rows=model({title:"Retry the build",workspace:"C:\\Users\\Private-owner\\Project\\",branch:"fix/ci"});
  assert.equal(entry(rows,"title"),"Retry the build");
  assert.equal(entry(rows,"workspace"),"Project");
  assert.equal(entry(rows,"branch"),"Branch · fix/ci");
  assert.equal(entry(rows,"provider-mode"),"OpenAI · Code");
  assert.equal(entry(rows,"model"),"gpt-fixture");
  assert(!JSON.stringify(rows).includes("Private-owner"));
  assert.equal(entry(model({workspace:"/"}),"workspace"),"/");
  assert.equal(entry(model({workspace:"C:\\"}),"workspace"),"C:\\");
  assert.equal(entry(model({title:"",workspace:"",branch:null,model:undefined}),"title"),"Untitled session");
  assert(!has(model({workspace:"",branch:null}),"project-head"));
});

test("token planning, actual provider usage, estimates and unknown limits stay distinct",()=>{
  const rows=model({snapshot,reportedUsage:{input:1831,output:0}});
  assert.equal(entry(rows,"window"),"≈1.8k / 128k · 1%");
  assert.equal(entry(rows,"source"),"Tokenizer + estimated framing");
  assert.match(entry(rows,"receipt"),/^Last report: 1.8k in · 0 out$/u);
  assert.equal(entry(model({snapshot:{...snapshot,source:"estimate",utilization:.92}}),"source"),"Estimated token count");
  assert.equal(model({snapshot:{...snapshot,utilization:.92}}).find(r=>r.key==="window").tone,"warning");
  const unknown=model({snapshot:{...snapshot,limit:null,utilization:.92,reportedInput:44}});
  assert.equal(entry(unknown,"window"),"≈1.8k tokens");
  assert.equal(entry(unknown,"unknown-window"),"Window not reported");
  assert(!unknown.some(r=>r.text.includes("%")));
  assert.equal(entry(unknown,"receipt"),"Last report: 44 in");
  assert(!has(model({snapshot}),"receipt"));
  assert(!has(model({snapshot,reportedUsage:{input:NaN,output:-1}}),"receipt"));
});

test("a managed session cannot inherit another provider's context or receipt",()=>{
  const props={managed:true,provider:"Codex",snapshot:{...snapshot,reportedInput:3000,reportedOutput:100}};
  assert.equal(entry(model(props),"window"),"Managed by Codex");
  assert(!has(model(props),"receipt"));
  assert(!has(model(props),"source"));
  assert(!model(props).some(r=>r.text.includes("%")));
  const observed=model({...props,reportedUsage:{input:0,output:3,scope:"session"}});
  assert.equal(entry(observed,"receipt"),"Session report: 0 in · 3 out");
});

test("sidebar phases come from observed events; running workers come before finished, IDs and arguments stay private",()=>{
  const lines=[
    {kind:"job",id:"run:first",title:"reviewer · claude-1",phase:"queued"},
    {kind:"tool",id:"read",name:"read_file",phase:"running",args:"PRIVATE_SUPPLIED_ARG",details:"HIDDEN"},
    {kind:"job",id:"run:third",title:"explorer · 698f0c3b-4cde-4bb3-8c0a-a5c636964e44",phase:"running"},
    {kind:"job",id:"run:first",title:"reviewer · claude-1",phase:"completed"},
    {kind:"job",id:"run:second",title:"explorer · opencode-2",phase:"running"},
    {kind:"tool",id:"read",name:"read_file",phase:"historical",args:"PRIVATE_SUPPLIED_ARG"},
    {kind:"user",text:"SUPER_PRIVATE_PROMPT"},
  ];
  const rows=model({activity:"Waiting for approval",lines});
  assert.equal(entry(rows,"state"),"Waiting for approval");
  assert.equal(entry(rows,"last-tool"),"Read · saved result");
  assert.equal(entry(rows,"tool-count"),"1 tool in view");
  assert.equal(entry(rows,"worker-0"),"OpenCode 2 · running");
  assert.equal(entry(rows,"worker-1"),"Explorer · running");
  assert.equal(entry(rows,"worker-2"),"Claude 1 · done");
  assert(!/PRIVATE|HIDDEN|698f0c3b|run:/.test(JSON.stringify(rows)));
  assert(!has(model({}),"workers-head"));
});

test("tiny and normal rails never overflow cell or height budget; no orphan headings",()=>{
  const lines=Array.from({length:6},(_,i)=>({kind:"job",id:String(i),title:"reviewer · claude-"+(i+1),phase:"running"}));
  const labeled={title:"界界👨‍👩‍👧‍👦👩🏻‍🔬".repeat(150)+"\nnot visible",model:"長".repeat(100),lines,snapshot,activity:"Busy"};
  for(const width of [0,1,4,7,17,31,32,35,80]){
    for(const height of [0,1,2,3,5,10,13,14,18,22,24,30,60]){
      const rows=model({...labeled,width,height});
      assert(rows.length<=height,`${width}×${height}: height overflow`);
      assert(!rows.some(r=>stringWidth(r.text)>Math.max(0,width-4)),`${width}×${height}: width overflow`);
      assert(!rows.some(r=>r.text.includes("\n")));
      assert.notEqual(rows.at(-1)?.tone,"heading");
      assert.notEqual(rows.at(-1)?.tone,"space");
      assert.equal(new Set(rows.map(r=>r.key)).size,rows.length);
    }
  }
  assert.deepEqual(model({...labeled,width:NaN}),[]);
  assert.deepEqual(model({...labeled,height:Infinity}),[]);
  assert.equal(entry(model({...labeled,height:38}),"more-workers"),"+3 more in view");
  assert.equal(entry(model({title:"\x1b[31mvisible\x1b[0m\nnot visible"}),"title"),"visible");
});

test("very long caller input cannot turn the rail into an unbounded log or display an invented phase",()=>{
  const lines=Array.from({length:1000},(_,i)=>({kind:"tool",id:"t"+i,name:"search_text",phase:i===999?"unknown_phase":"running"}));
  const rows=model({lines});
  assert.equal(entry(rows,"tool-count"),"200 tools in view");
  assert.equal(entry(rows,"last-tool"),"Search · status unknown");
  assert.equal(entry(model({lines:[]}),"state"),"Idle");
});

test("actual Ink rail fits the allocated rectangle beside the transcript",async()=>{
  const {render,Box,Text}=await import("ink");
  const {default:React}=await import("react");
  const {PassThrough}=await import("node:stream");
  const {stripVTControlCharacters}=await import("node:util");
  const compiled=await build({...buildOptions,entryPoints:[path.join(root,"src/vell/session-sidebar.tsx")],jsx:"automatic",
    plugins:[...buildOptions.plugins,{name:"public-ui-runtime",setup(b){b.onResolve({filter:/^(?:react(?:\/jsx-runtime)?|ink)$/},({path:s})=>({path:import.meta.resolve(s),external:true}));}}]});
  const {SessionSidebar}=await import("data:text/javascript;base64,"+Buffer.from(compiled.outputFiles[0].contents).toString("base64"));
  const stdout=new PassThrough(),stdin=new PassThrough(),stderr=new PassThrough(),chunks=[];
  Object.assign(stdout,{columns:75,rows:26,isTTY:false});
  stdout.on("data",chunk=>chunks.push(String(chunk)));stderr.resume();
  const frame=React.createElement(Box,{width:75,height:24,flexDirection:"row"},
    React.createElement(Box,{width:44},React.createElement(Text,null,"actual transcript")),
    React.createElement(SessionSidebar,{...defaults,width:31,height:24,snapshot,lines:[{kind:"job",title:"reviewer · claude-1",phase:"running"}]}));
  const app=render(frame,{stdout,stdin,stderr,debug:true,exitOnCtrlC:false,patchConsole:false,isScreenReaderEnabled:false});
  try{
    await new Promise(resolve=>setImmediate(resolve));
    const picture=stripVTControlCharacters(chunks.join("")).trimEnd().split("\n");
    assert.equal(picture.length,24);
    assert(picture.every(s=>stringWidth(s)<=75));
    assert.match(picture[0],/^actual transcript\s+│  Session/u);
    assert(picture.some(s=>s.includes("Claude 1 · running")));
    assert(picture.some(s=>s.includes("Branch · main")));
  }finally{
    app.unmount();app.cleanup();stdin.destroy();stdout.destroy();stderr.destroy();
  }
});
