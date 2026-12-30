/** Reproducible local meter benchmark. No model calls. Run in a fresh Node process. */
import {performance} from "node:perf_hooks";
import {measureContext} from "../dist/core/token-context.js";
const endpoint="https://api.openai.com/v1";
const messages=[{role:"system",content:"Work on the requested project and verify changes."}];
for(let i=0;i<40;i++){
  messages.push({role:"user",content:"Inspect module "+i+" and preserve unrelated functionality."});
  messages.push({role:"assistant",content:("Inspect the dependency graph, verify files, and document errors. ").repeat(25)+"Module "+i});
}
const measure=()=>measureContext("openai","gpt-4o",messages,[],undefined,endpoint);
const before=process.memoryUsage().rss/1024/1024;
const start=performance.now(),snapshot=measure(),coldMs=performance.now()-start;
const rss=process.memoryUsage().rss/1024/1024;
const times=[];
for(let i=0;i<30;i++){const t=performance.now();const s=measure();times.push(performance.now()-t);if(s.used!==snapshot.used)throw Error("unstable token count");}
times.sort((a,b)=>a-b);
console.log(JSON.stringify({node:process.version,platform:process.platform,arch:process.arch,messages:messages.length,
  bytes:Buffer.byteLength(JSON.stringify(messages)),localPlanningTokens:snapshot.used,source:snapshot.source,
  coldMs:+coldMs.toFixed(3),warmMedianMs:+times[Math.floor(times.length/2)].toFixed(3),warmSamples:times.length,
  rssBeforeMiB:+before.toFixed(2),rssAfterColdMiB:+rss.toFixed(2),
  caveat:"Local BPE content count plus estimated framing; RSS is single-process point sample, no provider inference."},null,2));
