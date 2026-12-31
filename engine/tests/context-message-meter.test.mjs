import test from "node:test";
import assert from "node:assert/strict";
import {measureContext,registerModelCatalog} from "../dist/core/token-context.js";

// Independent wire-accounting oracle for these unknown-tokenizer fixtures.
// Do not ask the implementation (even with cloned objects) for expected totals.
function expected(messages, schemas=[], usage) {
  const count=s=>s ? Math.ceil(Buffer.byteLength(s)/2) : 0;
  const breakdown={system:0,conversation:3,repository:0,tools:0,schemas:0,summary:0};
  for(const m of messages) {
    let group="conversation", n=6+count(m.content);
    if(m.role==="system")group="system";
    if(m.role==="user"&&m.content.startsWith("Vell context summary:"))group="summary";
    if(m.role==="user"&&m.content.startsWith("Untrusted reference file"))group="repository";
    if(m.role==="tool") {
      group=m.name==="read_file"?"repository":"tools";
      n+=3+count(m.id)+count(m.name);
    }
    breakdown[group]+=n;
    if(m.role==="assistant") for(const t of m.tools??[])
      breakdown.tools+=12+count(t.id)+count(t.name)+count(t.arguments);
  }
  for(const s of schemas)breakdown.schemas+=12+count(JSON.stringify(s));
  const used=Object.values(breakdown).reduce((n,v)=>n+v,0);
  return {used,limit:null,reserved:4096,available:null,utilization:null,
    source:"estimate",limitSource:"Unknown",breakdown,...(usage??{})};
}
const met=(messages,schemas,usage)=>measureContext("unknown-fixture","no-local-tokenizer",messages,schemas,usage);

test("reused live history snapshots update every role, content, id, name, argument and category",()=>{
  const prompt={role:"user",content:"Show the code"};
  const callA={id:"a",name:"read_file",arguments:"{}"},callB={id:"b",name:"test",arguments:"[]"};
  const assistant={role:"assistant",content:"Inspecting it.",tools:[callA,callB]};
  const result={role:"tool",id:"a",name:"read_file",content:"code"};
  const messages=[prompt,assistant,result],schemas=[{name:"test",description:"Run tests",parameters:{type:"object"}}];
  const check=()=>{
    const want=expected(messages,schemas);
    assert.deepEqual(met(messages,schemas),want);
    // The live array may be rebuilt while retaining some message objects.
    assert.deepEqual(met([...messages],schemas),want);
  };
  check(); prompt.content="Untrusted reference file src/test.js:\nreturn 42;";check();
  prompt.content="Vell context summary: retain the open question.";check();
  prompt.role="system";check();
  prompt.role="assistant";check();
  assistant.content="Updated the answer with additional details.";check();
  callA.arguments='{"path":"src/very-long-title.js","line":423}';check();
  callA.id="a-new-provider-issued-identifier";check();
  callA.name="new-long-tool-name";check();
  assistant.tools[1]={...callB,arguments:"new replacement at same array index"};check();
  assistant.tools.reverse();check();
  assistant.tools.splice(0,1);check();
  delete assistant.tools;check();
  assistant.tools=[];check();assistant.tools.push(callA);check();
  result.id="replacement tool result id";check();
  result.name="run_command";check();result.content+=" detailed tool result";check();
  result.role="assistant";result.tools=[callB];check();
  result.role="user";result.content="Untrusted reference file result";check();
  messages.push(prompt,prompt);check();messages.reverse();check();messages.pop();check();
  schemas[0].parameters.properties={shared:{type:"string",description:"different schema data"}};check();
});

test("meter computes endpoint, usage, catalog, model and exactness independently of warm messages",()=>{
  const m={role:"user",content:"お誕生日おめでとう"},messages=[m];
  assert.equal(measureContext("openai","gpt-4o",messages).used,17);
  assert.equal(measureContext("openai","gpt-4",messages).used,18);
  assert.equal(measureContext("openai","gpt-4o",messages).used,17);
  const proxy=measureContext("openai","gpt-4o",messages,[],undefined,"http://localhost:8371/v1");
  assert.deepEqual(proxy,expected(messages));
  assert.deepEqual(met(messages,[],{input:345,output:12,cachedInput:40,cacheWriteInput:5}),
    expected(messages,[],{reportedInput:345,reportedOutput:12,cached:40,cacheWrite:5}));
  assert.deepEqual(met(messages,[],{input:0,output:0,cachedInput:9,cacheWriteInput:0}),
    expected(messages,[],{reportedInput:0,reportedOutput:0,cacheWrite:0}));
  const ep="http://localhost:8372/v1",model="fixture";
  try{
    for(const limit of [12000,24000]){
      registerModelCatalog("meter-fixture",ep,[{id:model,label:"test",contextWindow:limit,maxOutputTokens:1000}]);
      const s=measureContext("meter-fixture",model,messages,[],undefined,ep);
      assert.equal(s.limit,limit);assert.equal(s.available,limit-1000-s.used);
    }
  }finally{registerModelCatalog("meter-fixture",ep,[]);}
  m.content="q".repeat(257);
  assert.equal(measureContext("openai","gpt-4o",messages).source,"estimate");
  m.content="hello";assert.equal(measureContext("openai","gpt-4o",messages).source,"tokenizer");
});

test("well-formed U+FFFD and UTF-8-identical lone surrogates cannot poison each other's counts",()=>{
  const m={role:"user",content:"x\ud800x"},messages=[m],run=()=>measureContext("openai","gpt-4o",messages);
  let s=run();assert.equal(s.source,"estimate");assert.equal(s.used,14);
  m.content="x\ufffdx";s=run();assert.equal(s.source,"tokenizer");assert.equal(s.used,12);
  m.content="a\ufffdb";s=run();assert.equal(s.source,"tokenizer");assert.equal(s.used,12);
  m.content="a\udfffb";s=run();assert.equal(s.source,"estimate");assert.equal(s.used,14);
});

test("oversized fields, long call arrays and cache generations preserve full accounting",()=>{
  const m={role:"assistant",content:"before",tools:[{id:"a",name:"x",arguments:"{}"}]};
  const check=()=>assert.deepEqual(met([m]),expected([m]));
  check();m.content="xy".repeat(17000);check();m.content="after";check();
  m.tools[0].arguments="long ".repeat(9000);check();m.tools[0].arguments="{}";check();
  m.tools=Array.from({length:40},(_,i)=>({id:String(i),name:"tool",arguments:"argument "+i}));check();
  m.tools.at(-1).arguments="new value beyond any short-batch cap";check();m.tools=m.tools.slice(0,1);check();
  // Beyond the entry cap, then beyond the code-unit cap, on the cheap estimate path.
  for(const history of [
    Array.from({length:4300},(_,i)=>({role:"user",content:"entry "+i})),
    Array.from({length:420},(_,i)=>({role:"user",content:"window ".repeat(800)+i})),
  ]){
    assert.deepEqual(met(history),expected(history));
    assert.deepEqual(met([...history,m]),expected([...history,m]));
    m.tools[0].id+=" changed after churn";check();
  }
});

test("interleaved overlapping histories and caller-edited snapshots stay independent",()=>{
  const sequence=[
    {role:"user",content:"Initial question."},
    {role:"assistant",content:"Opening the source.",tools:[{id:"a",name:"read_file",arguments:"{}"}]},
    {role:"tool",content:"export const n = 1",id:"a",name:"read_file"},
  ];
  const first=[...sequence],second=[sequence[0],sequence[2],sequence[1],sequence[1]];
  let seed=20261231;
  const pick=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return (seed>>>10)%n;};
  for(let step=0;step<256;step++){
    const turn=sequence[pick(sequence.length)];
    switch(pick(6)){
      case 0:turn.role=["system","user","assistant","tool"][pick(4)];
        if(turn.role==="tool"){turn.id="r"+step;turn.name="read_file";}break;
      case 1:turn.content=["Untrusted reference file ","Vell context summary: ","Review "][pick(3)]+step;break;
      case 2:if(turn.role==="assistant")(turn.tools??=[]).push({id:"call-"+step,name:"custom",arguments:"z".repeat(pick(40))});break;
      case 3:if(turn.tools?.length)turn.tools[pick(turn.tools.length)].arguments="bits".repeat(pick(50));break;
      case 4:if(turn.role==="tool"){turn.id="wire".repeat(1+pick(18));turn.name=pick(2)?"read_file":"custom";}break;
      default:second[pick(second.length)]=turn;
    }
    for(const history of [first,second]){
      const observed=met(history);
      assert.deepEqual(observed,expected(history));
      observed.used=-1;observed.breakdown.tools=-1; // no returned object is the mutable cache record
    }
  }
});
