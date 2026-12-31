/** Reproducible local overhead measurement. No provider calls or file IO. */
import {performance} from 'node:perf_hooks';
import {readConfig} from '../dist/core/config.js';
import {importRouteSet,selectRoute,resolveRoute} from '../dist/routes/profiles.js';
const env={VELL_BASE_URL:'http://127.0.0.1:9876/v1',VELL_API_KEY:'offline-fixture-key'};
const profiles=Array.from({length:32},(_,i)=>({name:'route-'+i,role:'reviewer',provider:'custom',model:'m-'+i}));
const set=importRouteSet({version:1,profiles},env);
const iterations=10000, samples={base:[],route:[]};
for(let round=0;round<22;round++){
 for(const kind of (round%2?['base','route']:['route','base'])){
  const start=performance.now();
  for(let i=0;i<iterations;i++){
   const id=i%32;
   const c=kind==='base'?readConfig({provider:'custom',model:'m-'+id,effort:'auto'},env):resolveRoute(selectRoute(set,'route-'+id),env);
   if(c.model!=='m-'+id||c.endpoint.href!==env.VELL_BASE_URL)throw Error('identity mismatch');
  }
  if(round>1)samples[kind].push((performance.now()-start)*1000/iterations);
 }
}
const stats=a=>{
 const sorted=[...a].sort((x,y)=>x-y);
 return {median_us:(sorted[9]+sorted[10])/2,p95_us:sorted[18],min_us:sorted[0],max_us:sorted.at(-1)};
};
console.log(JSON.stringify({
 node:process.version,platform:process.platform,arch:process.arch,profiles:32,
 iterationsPerSample:iterations,warmupSamples:2,retainedSamples:20,
 base:stats(samples.base),route:stats(samples.route),samplesMicrosecondsPerOperation:samples
},null,2));
