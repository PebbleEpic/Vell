import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,symlink,rm,chmod} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {discoverInstalledAgents} from "../dist/external/discovery.js";
import {selectStandaloneAgent,standaloneEnvironment,openStandaloneAgent} from "../dist/external/standalone.js";
import {parseArgs} from "../dist/cli/args.js";

test("common install discovery is metadata only and maps agy to Antigravity CLI",async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),"vell-standalone-"));t.after(()=>rm(root,{recursive:true,force:true}));
 const project=path.join(root,"project"),home=path.join(root,"home"),bin=path.join(home,".local","bin");
 await mkdir(project);await mkdir(bin,{recursive:true});
 const suffix=process.platform==="win32"?".exe":"",paths=[];
 for(const name of ["agy","opencode","gemini","pi","copilot"]){
  const target=path.join(bin,name+suffix);await writeFile(target,"metadata only; not runnable");await chmod(target,0o700);paths.push(target);
 }
 const env={PATH:project,HOME:home,USERPROFILE:home};
 const result=await discoverInstalledAgents(project,env);
 const agy=result.find(c=>c.id==="antigravity");
 assert.equal(agy.command,"agy");assert.equal(agy.path,paths[0]);assert.equal(agy.source,"common");
 assert.equal(agy.adapter,null);assert.equal(agy.launchable,false);assert.equal(agy.standalone,true);
 for(const id of ["opencode","gemini","pi","copilot"])assert.equal(result.find(x=>x.id===id)?.standalone,true);
 const selected=await selectStandaloneAgent("antigravity",agy.path,project,env);assert.equal(selected.candidate.path,agy.path);
 await assert.rejects(selectStandaloneAgent("opencode",agy.path,project,env),/No matching/);
 await assert.rejects(selectStandaloneAgent("antigravity",path.basename(agy.path),project,env),/absolute/);
 if(!process.stdin.isTTY)await assert.rejects(openStandaloneAgent(selected,env),/interactive terminal/);
});
test("standalone child environment excludes credentials, launch flags and relative PATH",()=>{
 const env=standaloneEnvironment({PATH:[".","node_modules/.bin",path.resolve(os.tmpdir())].join(path.delimiter),HOME:os.homedir(),TERM:"xterm",XDG_CONFIG_HOME:path.resolve(os.tmpdir()),VELL_API_KEY:"fake-secret",OPENAI_API_KEY:"fake-key",GEMINI_API_KEY:"fake-key",NODE_OPTIONS:"--require=a.js",OPENCODE_CONFIG:"malicious",GITHUB_TOKEN:"fake-token",ANTHROPIC_AUTH_TOKEN:"fake"});
 assert.equal(env.HOME,os.homedir());assert.equal(env.TERM,"xterm");assert.equal(env.PATH,path.resolve(os.tmpdir()));
 for(const key of ["VELL_API_KEY","OPENAI_API_KEY","GEMINI_API_KEY","NODE_OPTIONS","OPENCODE_CONFIG","GITHUB_TOKEN","ANTHROPIC_AUTH_TOKEN"])assert.equal(env[key],undefined);
});
test("external open CLI grammar rejects managed IDs, other operands and injection flags",()=>{
 assert.deepEqual(parseArgs(["external","open","antigravity","/trusted/agy"]).values,["open","antigravity","/trusted/agy"]);
 for(const args of [["external","open","codex","/trusted/codex"],["external","open","antigravity"],["external","open","antigravity","/trusted/agy","--","--auto"],["external","open","unknown","/trusted/unknown"]])assert.throws(()=>parseArgs(args),/Usage:/);
});
