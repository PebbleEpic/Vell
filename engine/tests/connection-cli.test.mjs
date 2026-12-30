import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {spawn} from "node:child_process";
import {mkdtemp,rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
const launcher=fileURLToPath(new URL("../../launch.mjs",import.meta.url));
async function run(args,env,cwd){
 return await new Promise((resolve,reject)=>{
  const p=spawn(process.execPath,[launcher,...args],{cwd,env,windowsHide:true,shell:false,stdio:["ignore","pipe","pipe"]});
  let stdout="",stderr="";p.stdout.on("data",b=>stdout+=b);p.stderr.on("data",b=>stderr+=b);p.once("error",reject);p.once("close",code=>resolve({code,stdout,stderr}));
 });
}
test("real CLI connection diagnostic performs metadata GET and never starts a model request",async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),"vell-connect-"));t.after(()=>rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:50}));
 const seen=[];const key="private-fixture-key-connection";
 const server=http.createServer((req,res)=>{seen.push({method:req.method,url:req.url,auth:req.headers.authorization});
  res.setHeader("content-type","application/json");if(req.headers.authorization==="Bearer "+key&&req.method==="GET"){
   res.end(JSON.stringify({data:[{id:"fixture-model"}]}));
  }else{res.statusCode=401;res.end(JSON.stringify({error:"unauthorized fixture"}));}
 });
 await new Promise(r=>server.listen(0,"127.0.0.1",r));t.after(()=>new Promise(r=>server.close(r)));
 const env={...process.env,VELL_PROVIDER:"custom",VELL_BASE_URL:"http://127.0.0.1:"+server.address().port+"/v1",VELL_API_KEY:key,VELL_MODEL:"fixture-model",VELL_STATE_DIR:path.join(root,"state"),VELL_REASONING_EFFORT:"auto"};
 const result=await run(["providers","test","--json","--no-save"],env,root);assert.equal(result.code,0,result.stderr+result.stdout);
 assert.ok(seen.length>0);assert.ok(seen.every(x=>x.method==="GET"));assert.doesNotMatch(result.stdout+result.stderr,/private-fixture-key-connection/);
 const denied=await run(["providers","test","--json","--no-save"],{...env,VELL_API_KEY:"bad-fixture-key"},root);
 assert.notEqual(denied.code,0);assert.match(denied.stdout+denied.stderr,/401|authenticat|credential/i);assert.doesNotMatch(denied.stdout+denied.stderr,/bad-fixture-key/);
 const prior=seen.length;
 const effort=await run(["effort","--no-save"],env,root);assert.equal(effort.code,0,effort.stderr+effort.stdout);assert.match(effort.stdout,/auto/i);assert.equal(seen.length,prior);
 const invalid=await run(["effort","--effort","invalid"],env,root);assert.notEqual(invalid.code,0);assert.equal(seen.length,prior);
});
