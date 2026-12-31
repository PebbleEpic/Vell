import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { createToolSelection } from "../dist/core/tool-selection.js";
import { schemas } from "../dist/tools/registry.js";
import { OpenAIProvider } from "../dist/providers/openai.js";
import { AnthropicProvider } from "../dist/providers/anthropic.js";

const require = createRequire(import.meta.url);
const { Tiktoken } = require("../vendor/tokenizer/lite.cjs");
const rankModule = require("../vendor/tokenizer/ranks/o200k_base.cjs");
const encoder = new Tiktoken(rankModule.default ?? rankModule, undefined, true);
const tokens = text => encoder.encode(text, [], []).length;
const bytes = text => Buffer.byteLength(text, "utf8");
const tasks = [
  { key:"local-edit", prompt:"Fix the parser bug in src/parser.ts and add a regression test", mode:"code", compact:true },
  { key:"local-inspection", prompt:"Read file src/index.ts", mode:"code", compact:true },
  { key:"local-verify", prompt:"Run the unit tests", mode:"auto", compact:true },
  { key:"git", prompt:"Inspect Git branches", mode:"code", compact:true },
  { key:"research", prompt:"Look up official documentation for React rendering", mode:"code", compact:true },
  { key:"mcp", prompt:"Use MCP to inspect the configured server tools", mode:"code", compact:true },
  { key:"lsp", prompt:"Find symbols using the local language server", mode:"code", compact:true },
  { key:"delegation", prompt:"Delegate a focused review task to a specialist", mode:"code", compact:true },
  { key:"read-only", prompt:"Inspect src/parser.ts", mode:"read-only", compact:true },
  { key:"broad", prompt:"Build a full app from scratch and verify everything", mode:"code", compact:false },
  { key:"ambiguous", prompt:"continue", mode:"code", compact:false },
  { key:"plan", prompt:"Inspect src/parser.ts", mode:"plan", compact:false },
];
test("capture exact adapter HTTP bodies and local BPE token counts across tool selection fixtures", async t=>{
  const requests=[];
  const server=createServer(async(req,res)=>{
    const chunks=[];
    for await(const chunk of req) chunks.push(chunk);
    const raw=Buffer.concat(chunks).toString("utf8");
    requests.push({raw,path:req.url});
    res.setHeader("content-type","application/json");
    if(req.url==="/v1/chat/completions")
      res.end(JSON.stringify({choices:[{message:{role:"assistant",content:"Fixture response"},finish_reason:"stop"}]}));
    else if(req.url==="/v1/messages")
      res.end(JSON.stringify({content:[{type:"text",text:"Fixture response"}],stop_reason:"end_turn"}));
    else {res.writeHead(404);res.end("{}")}
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve))});
  const endpoint=new URL("http://127.0.0.1:"+server.address().port+"/v1");
  const configs=[
    ["openai",new OpenAIProvider({name:"custom",model:"fixture",endpoint,key:"fixture",protocol:"openai",stream:false,timeout:10000})],
    ["anthropic",new AnthropicProvider({name:"anthropic-custom",model:"fixture",endpoint,key:"fixture",protocol:"anthropic",stream:false,timeout:10000})],
  ];
  const rows=[];
  for(const [protocol,provider] of configs){
    for(const task of tasks){
      const selected=createToolSelection({prompt:task.prompt,mode:task.mode,schemas,enabled:true});
      assert.equal(selected.compact,task.compact,task.key);
      const history=[{role:"system",content:"Fixture system instructions. Preserve approvals and permissions."},{role:"user",content:task.prompt}];
      const fullResult=await provider.complete(history,selected.full,()=>{});
      const full=requests.at(-1).raw;
      const compactResult=await provider.complete(history,selected.available,()=>{});
      const compact=requests.at(-1).raw;
      assert.equal(fullResult.text,compactResult.text);
      const fullReq=JSON.parse(full),compactReq=JSON.parse(compact);
      // Isolate tools as the only variable; request metadata and actual user
      // history are identical in the two real serialized HTTP requests.
      const {tools:fullTools,...fullRest}=fullReq;
      const {tools:compactTools,...compactRest}=compactReq;
      assert.deepEqual(fullRest,compactRest);
      const fullCount=fullTools.length,compactCount=compactTools.length;
      const fullBytes=bytes(full),compactBytes=bytes(compact);
      const fullBpe=tokens(full),compactBpe=tokens(compact);
      const fullSchema=JSON.stringify(fullTools),compactSchema=JSON.stringify(compactTools);
      const schemaBpeBefore=tokens(fullSchema),schemaBpeAfter=tokens(compactSchema);
      const row={protocol,task:task.key,fullCount,compactCount,fullBytes,compactBytes,fullBpe,compactBpe,
        fullSchemaBytes:bytes(fullSchema),compactSchemaBytes:bytes(compactSchema),schemaBpeBefore,schemaBpeAfter};
      rows.push(row);
      if(task.compact){
        assert.ok(compactBytes<fullBytes,JSON.stringify(row));
        assert.ok(compactBpe<fullBpe,JSON.stringify(row));
        assert.ok(schemaBpeAfter<schemaBpeBefore,JSON.stringify(row));
      }else{
        assert.equal(compact,full,task.key+" full fallback");
      }
    }
  }
  const aggregate=protocol=>{
    const subset=rows.filter(r=>r.protocol===protocol);
    const totals=subset.reduce((a,r)=>({beforeBytes:a.beforeBytes+r.fullBytes,afterBytes:a.afterBytes+r.compactBytes,
      beforeBpe:a.beforeBpe+r.fullBpe,afterBpe:a.afterBpe+r.compactBpe,
      beforeSchemaBytes:a.beforeSchemaBytes+r.fullSchemaBytes,afterSchemaBytes:a.afterSchemaBytes+r.compactSchemaBytes,
      beforeSchemaBpe:a.beforeSchemaBpe+r.schemaBpeBefore,afterSchemaBpe:a.afterSchemaBpe+r.schemaBpeAfter}),
      {beforeBytes:0,afterBytes:0,beforeBpe:0,afterBpe:0,beforeSchemaBytes:0,afterSchemaBytes:0,beforeSchemaBpe:0,afterSchemaBpe:0});
    const saved=(before,after)=>100*(before-after)/before;
    return {...totals,requestByteReduction:saved(totals.beforeBytes,totals.afterBytes),
      requestBpeReduction:saved(totals.beforeBpe,totals.afterBpe),schemaByteReduction:saved(totals.beforeSchemaBytes,totals.afterSchemaBytes),
      schemaBpeReduction:saved(totals.beforeSchemaBpe,totals.afterSchemaBpe)};
  };
  const aggregates={openai:aggregate("openai"),anthropic:aggregate("anthropic")};
  // This is a mixed representative controlled corpus, not a live LLM benchmark.
  // 10% is a regression guard against future accidental schema payload growth
  // or lost routing savings, not a global cost/latency improvement claim.
  for(const summary of Object.values(aggregates)){
    assert.ok(summary.requestByteReduction>10);
    assert.ok(summary.requestBpeReduction>10);
  }
  assert.equal(requests.length,48);
  t.diagnostic(JSON.stringify({adapterRequests:requests.length,aggregates,rows,
    tokenMethod:"Exact local o200k_base encoding of JSON body; diagnostic only for Anthropic and wire framing, not provider-billed input tokens."}));
});
