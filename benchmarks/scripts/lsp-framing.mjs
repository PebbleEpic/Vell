// Synthetic isolated decoder benchmark, *not* a language-server latency benchmark.
// USB/network/pipe delivery varies. Inputs model one large response split into equal chunks.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { LspFrameReader } from '../../engine/dist/protocol/lsp-framing.js';

const body = Buffer.from(JSON.stringify({jsonrpc:'2.0',id:1,result:'x'.repeat(256*1024)}));
const wire = Buffer.concat([Buffer.from('Content-Length: '+body.length+'\r\n\r\n'),body]);
function measure(parts, upgraded) {
  let output, count=0, pending=Buffer.alloc(0), length, end;
  const reader = upgraded ? new LspFrameReader(8192,1024*1024) : undefined;
  const start=performance.now();
  for(const part of parts){
    if(reader){ reader.push(part,b=>{output=b;count++}); continue; }
    // Concatenating accumulator surrogate for the previous algorithm; does not
    // charge baseline for re-parsing every header while waiting for the body.
    pending=Buffer.concat([pending,part]);
    if(length===undefined){
      const i=pending.indexOf('\r\n\r\n'); if(i<0)continue;
      end=i+4; length=Number(pending.subarray(0,i).toString().split(':')[1]);
    }
    if(pending.length>=end+length){output=pending.subarray(end,end+length);count++;}
  }
  const elapsed=performance.now()-start;
  assert.equal(count,1); assert(output?.equals(body));
  return elapsed;
}
const median=a=>[...a].sort((x,y)=>x-y)[Math.floor(a.length/2)];
const rows=[256,1024,16384,wire.length].map(width=>{
  const parts=[];for(let i=0;i<wire.length;i+=width)parts.push(wire.subarray(i,i+width));
  for(let i=0;i<2;i++){measure(parts,true);measure(parts,false);}
  const before=[],after=[];
  for(let i=0;i<15;i++){
    if(i%2){after.push(measure(parts,true));before.push(measure(parts,false));}
    else{before.push(measure(parts,false));after.push(measure(parts,true));}
  }
  const digits=n=>Number(n.toFixed(5));
  return {chunkBytes:width,chunks:parts.length,trials:before.length,accumulatorMedianMs:digits(median(before)),incrementalMedianMs:digits(median(after)),accumulatorMs:before.map(digits),incrementalMs:after.map(digits)};
});
console.log(JSON.stringify({scope:'One 256 KiB JSON payload; decoder-only; baseline is a conservative concatenating accumulator surrogate, not the complete previous release.',bodyBytes:body.length,platform:process.platform,arch:process.arch,node:process.version,rows},null,2));
