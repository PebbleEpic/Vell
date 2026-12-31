import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,access} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {runProcess} from "../dist/tools/process.js";

// The child holds the fixture cwd and schedules an observable late effect.
// The parent remains alive; separate tests also cover a leader exiting before its descendants.
// A passing test requires the actual effect to be absent, not just a killed
// parent or a retry of the temporary-directory cleanup.
const descendant="console.log('DESCENDANT_READY');setTimeout(()=>require('node:fs').writeFileSync('late.txt','orphan'),1400)";
const parent="const {spawn}=require('node:child_process');spawn(process.execPath,['-e',"+JSON.stringify(descendant)+"],{stdio:['ignore','inherit','inherit'],windowsHide:true});setInterval(()=>{},1000)";
for(const mode of ["timeout","cancel"]){
 test("process tree "+mode+" prevents descendant effects and releases cwd",async t=>{
  if(process.platform==="win32")return t.skip("Windows has no native Job Object supervisor; direct-child handling is tested separately");
  const root=await mkdtemp(path.join(os.tmpdir(),"vell-tree-"));
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:6,retryDelay:50}));
  const ctl=new AbortController();let ready=false;
  const pending=runProcess([process.execPath,"-e",parent],root,{timeout:mode==="timeout"?650:4000,signal:ctl.signal,onOutput:(stream,text)=>{
   if(stream==="stdout"&&text.includes("DESCENDANT_READY")){ready=true;if(mode==="cancel")ctl.abort();}
  }});
  if(mode==="cancel")await assert.rejects(pending,/Command cancelled/);
  else{const r=await pending;assert.equal(r.timedOut,true);assert.equal(r.status,null);assert.notEqual(r.cleanupUnconfirmed,true,"process-tree cleanup must be confirmed for the fixture");}
  assert.equal(ready,true,"descendant must actually have started");
  await new Promise(resolve=>setTimeout(resolve,1550));
  await assert.rejects(access(path.join(root,"late.txt")),e=>e.code==="ENOENT");
  await rm(root,{recursive:true,force:true,maxRetries:6,retryDelay:50});
 });
}
