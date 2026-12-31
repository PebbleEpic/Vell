import {runProcess as revised} from '../dist/tools/process.js';
import {pathToFileURL} from 'node:url';
import path from 'node:path';
import {performance} from 'node:perf_hooks';
import {readdir,readFile} from 'node:fs/promises';
const baselinePath=process.argv[2];
if(!baselinePath||process.platform!=='linux')throw Error('Usage on Linux: node engine/tests/process-benchmark.mjs /trusted/previous/engine/dist/tools/process.js');
// The caller explicitly supplies a trusted, locally built baseline. No fetching
// packages, shell commands or third-party code is performed by this benchmark.
const {runProcess:baseline}=await import(pathToFileURL(path.resolve(baselinePath)).href);
if(typeof baseline!=='function')throw Error('Baseline does not export runProcess');
const runners={baseline,revised};
const root=process.cwd();
const median=xs=>{const sorted=[...xs].sort((a,b)=>a-b);return sorted[Math.floor(xs.length/2)];};
const round=x=>Math.round(x*100)/100;
const scenarios={
  immediate:{code:"console.log('ok')",count:30,validate:r=>r.status===0&&r.stdout==='ok\n'},
  workload200ms:{code:"setTimeout(()=>process.stdout.write('ok'),200)",count:12,validate:r=>r.status===0&&r.stdout==='ok'},
  output1MiB:{code:"process.stdout.write('x'.repeat(1024*1024))",count:12,limit:2*1024*1024,validate:r=>r.status===0&&r.stdout.length===1024*1024}
};
const results={};
for(const [name,scenario] of Object.entries(scenarios)){
  const argv=[process.execPath,'-e',scenario.code],values={baseline:[],revised:[]};
  for(const run of Object.values(runners))for(let i=0;i<3;i++)await run(argv,root,{limit:scenario.limit});
  for(let i=0;i<scenario.count;i++){
    for(const key of i%2?['revised','baseline']:['baseline','revised']){
      const start=performance.now();
      const r=await runners[key](argv,root,{limit:scenario.limit});
      if(!scenario.validate(r))throw Error('bad result '+name+' '+key);
      values[key].push(performance.now()-start);
    }
  }
  results[name]={trialsPerVersion:scenario.count,baselineMedianMs:round(median(values.baseline)),revisedMedianMs:round(median(values.revised)),
    baselineMinMs:round(Math.min(...values.baseline)),revisedMinMs:round(Math.min(...values.revised)),
    baselineMaxMs:round(Math.max(...values.baseline)),revisedMaxMs:round(Math.max(...values.revised))};
}
async function groupRSS(pid){
  const stat=(await readFile('/proc/'+pid+'/stat','utf8')).trim();
  const group=Number(stat.slice(stat.lastIndexOf(')')+1).trim().split(/\s+/)[2]);
  let kb=0,count=0;
  for(const candidate of await readdir('/proc')){
    if(!/^\d+$/.test(candidate))continue;
    try{
      const status=await readFile('/proc/'+candidate+'/stat','utf8'),parts=status.slice(status.lastIndexOf(')')+1).trim().split(/\s+/);
      if(Number(parts[2])!==group||parts[0]==='Z')continue;
      const body=await readFile('/proc/'+candidate+'/status','utf8');
      const n=Number(/^VmRSS:\s+(\d+)\s+kB$/m.exec(body)?.[1]);
      if(!Number.isFinite(n))continue;
      kb+=n;count++;
    }catch{}
  }
  return {kb,count};
}
const memory={};
for(const [key,run] of Object.entries(runners)){
  const samples=[];
  for(let i=0;i<5;i++){
    let sample;
    const r=await run([process.execPath,'-e',"console.log(process.pid);setTimeout(()=>{},350)"],root,{onOutput:(_,s)=>{const pid=Number(s.trim());if(Number.isSafeInteger(pid)&&pid>0&&!sample)sample=groupRSS(pid);}});
    if(r.status!==0||!sample)throw Error('failed memory trial');
    samples.push(await sample);
  }
  memory[key]={samples:5,medianGroupRSSMiB:round(median(samples.map(s=>s.kb))/1024),memberCounts:samples.map(s=>s.count)};
}
console.log(JSON.stringify({node:process.version,platform:process.platform,arch:process.arch,results,memory},null,2));
