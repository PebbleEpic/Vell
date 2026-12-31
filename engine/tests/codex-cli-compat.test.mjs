import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtemp,rm,realpath} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {codexExecArgs} from "../dist/external/codex.js";

// Opt-in local CLI parser probe only. No login/status, model inference or network
// request. Each invocation ends in --help. Never wrap the path in a shell.
const installed=process.env.VELL_TEST_CODEX_BINARY;
test("installed Codex accepts exact one-shot, new-thread, and resume option sets",{
 skip:!installed&&"Set VELL_TEST_CODEX_BINARY to the trusted installed native executable"
},async t=>{
 assert.ok(path.isAbsolute(installed));
 const exe=await realpath(installed),home=await mkdtemp(path.join(os.tmpdir(),"vell-parser-"));
 t.after(()=>rm(home,{recursive:true,force:true}));
 const env={PATH:process.env.PATH,HOME:home,CODEX_HOME:home,USERPROFILE:home,XDG_CONFIG_HOME:home};
 if(process.platform==="win32")for(const k of ["SYSTEMROOT","WINDIR","TEMP","TMP"])if(process.env[k])env[k]=process.env[k];
 const shell=(args)=>spawnSync(exe,args,{cwd:home,env,shell:false,timeout:10000,encoding:"utf8",maxBuffer:128*1024});
 const ver=shell(["--version"]);assert.equal(ver.status,0);t.diagnostic(ver.stdout.trim());
 for(const [label,args] of [["one-shot",codexExecArgs("fixture")],["native start",codexExecArgs("fixture",{cwd:home})],["exact resume",codexExecArgs("fixture",{cwd:home,resume:"12345678-1234-4000-8000-123456789abc"})]]){
  const r=shell([...args,"--help"]);assert.equal(r.status,0,label+": CLI rejected an adapter flag");
  assert.match(r.stdout,/Usage:/iu);if(label==="exact resume")assert.match(r.stdout,/codex exec resume/iu);
 }
});
