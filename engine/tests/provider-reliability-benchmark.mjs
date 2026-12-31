import {performance} from "node:perf_hooks";
import {createServer} from "node:http";
import {once} from "node:events";
import {readConfig} from "../dist/core/config.js";
import {makeProvider,lastCompletedTransport} from "../dist/providers/index.js";
let mode="normal",wire=0;
const server=createServer((req,res)=>{
 req.resume();
 req.on("end",()=>{
  const n=++wire;
  res.setHeader("content-type","application/json");
  if((mode==="retry-zero"||mode==="retry-default")&&n===1){
   res.statusCode=503;if(mode==="retry-zero")res.setHeader("retry-after","0");
   res.end("{}");return;
  }
  if(mode==="retry-long"){
   res.statusCode=503;res.setHeader("retry-after","120");res.end("{}");return;
  }
  if(mode==="post-error"){
   res.statusCode=429;res.setHeader("retry-after","0");res.end("{}");return;
  }
  res.end(JSON.stringify(req.method==="GET"?{data:[{id:"benchmark-model"}]}:
   {id:"response",model:"benchmark-model",choices:[{message:{content:"ok"},finish_reason:"stop"}],
    usage:{prompt_tokens:8,completion_tokens:2}}));
 });
});
server.listen(0,"127.0.0.1");await once(server,"listening");
const c=readConfig({provider:"custom",model:"benchmark-model",stream:false},{VELL_BASE_URL:"http://127.0.0.1:"+server.address().port+"/v1"});
const adapter=makeProvider(c),samples={};
try{
 for(const scenario of ["normal-get","normal-post","retry-zero","retry-default","retry-long","post-error"]){
  const count=scenario==="retry-default"?7:32;
  const sample=[];let totalWireRequests=0;
  for(let i=-2;i<count;i++){
   mode=scenario.startsWith("normal")?"normal":scenario;wire=0;
   const start=performance.now();let error;
   try{
    if(scenario.endsWith("post")||scenario==="post-error")await adapter.complete([{role:"user",content:"fixture"}],[],()=>{});
    else await adapter.listModels();
   }catch(e){error=e;}
   const elapsed=performance.now()-start;
   const expected=mode==="retry-zero"||mode==="retry-default"?2:1;
   if(wire!==expected)throw Error("Unexpected request count "+scenario+": "+wire);
   if(!!error!==(scenario==="retry-long"||scenario==="post-error"))throw Error("Unexpected outcome "+scenario);
   if(i>=0){sample.push(elapsed);totalWireRequests+=wire;}
  }
  const sorted=[...sample].sort((a,b)=>a-b);
  const median=(sorted[Math.floor((sorted.length-1)/2)]+sorted[Math.ceil((sorted.length-1)/2)])/2;
  samples[scenario]={runs:count,totalWireRequests,medianMs:median,p95Ms:sorted[Math.ceil(sorted.length*.95)-1],minMs:sorted[0],maxMs:sorted.at(-1)};
 }
 console.log(JSON.stringify({node:process.version,platform:process.platform,arch:process.arch,conditions:"localhost HTTP, warm process, 2 discarded warmups/scenario, deterministic JSON; no inference",samples},null,2));
}finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
