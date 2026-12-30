import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,symlink,rm,chmod} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {discoverInstalledAgents,INSTALLED_AGENT_ROWS,STANDALONE_AGENT_IDS} from "../dist/external/discovery.js";
import {selectStandaloneAgent,standaloneEnvironment,openStandaloneAgent} from "../dist/external/standalone.js";
import {ExternalStore} from "../dist/external/store.js";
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

test("five additional CLI names are discovered without execution; all bind to exact scoped trust",async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),"vell-expanded-apps-"));t.after(()=>rm(root,{recursive:true,force:true}));
 const project=path.join(root,"project"),other=path.join(root,"other"),bin=path.join(root,"bin"),state=path.join(root,"state");
 await Promise.all([mkdir(project),mkdir(other),mkdir(bin)]);
 const extension=process.platform==="win32"?".exe":"";
 const pairs=[["cursor","cursor-agent"],["aider","aider"],["amp","amp"],["qwen","qwen"],["kiro","kiro-cli"]];
 for(const command of [...pairs.map(([,name])=>name),"agent","cursor","kiro"]){
  const file=path.join(bin,command+extension);await writeFile(file,"fixture metadata only");await chmod(file,0o700);
 }
 const env={PATH:bin,HOME:root,USERPROFILE:root};
 const store=await ExternalStore.open(project,state),isolated=await ExternalStore.open(other,state),discovered=await discoverInstalledAgents(project,env);
 assert.equal(INSTALLED_AGENT_ROWS.length,12);assert.equal(STANDALONE_AGENT_IDS.length,10);
 for(const [app,command] of pairs){
  const file=path.join(bin,command+extension),candidate=discovered.find(c=>c.id===app);
  assert.ok(candidate);assert.equal(candidate.path,file);assert.equal(candidate.adapter,null);assert.equal(candidate.standalone,true);
  assert.ok(INSTALLED_AGENT_ROWS.some(r=>r.id===app&&!r.managed));
  assert.doesNotThrow(()=>parseArgs(["external","open",app,file]));
  assert.throws(()=>parseArgs(["external","run",app,"task"]),/Usage/);
  const selected=await selectStandaloneAgent(app,file,project,env);
  const binding={app,kind:"standalone",executable:file,identity:selected.identity,workspaceIdentity:selected.cwdIdentity};
  assert.equal(await store.launchTrusted(binding),false);await store.grantLaunch(binding);
  assert.equal(await (await ExternalStore.open(project,state)).launchTrusted(binding),true);
  assert.equal(await isolated.launchTrusted(binding),false);
  await assert.rejects(store.grantLaunch({...binding,kind:"managed"}),/Unsupported external provider/);
  await writeFile(file,"replacement fixture metadata");
  const replacement=await selectStandaloneAgent(app,file,project,env);
  assert.equal(await store.launchTrusted({...binding,identity:replacement.identity}),false);
  await store.revokeLaunch(app);assert.equal(await store.launchTrusted(binding),false);
 }
 await rm(path.join(bin,"cursor-agent"+extension));
 assert.equal((await discoverInstalledAgents(project,env)).some(c=>c.id==="cursor"),false,"arbitrary agent/cursor GUI commands are not used as Cursor CLI");
});
