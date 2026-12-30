import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,readFile,writeFile,rm,lstat,chmod,symlink,link,rename} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {promisify} from "node:util";
import {execFile,spawnSync} from "node:child_process";
import {ModelPreferences,modelIdentity,sameModel,preferenceKey,MODEL_PREFERENCE_LIMITS} from "../dist/core/model-preferences.js";

const exec=promisify(execFile);
const stateName="model-preferences.v1.json",lockName="model-preferences.v1.lock";
const a=modelIdentity("openai","https://api.openai.com/v1","model-a"),
  b=modelIdentity("openrouter","https://openrouter.ai/api/v1","model-a"),
  c=modelIdentity("custom","http://127.0.0.1:9999/v1","model-a");
async function fixture(t){
  const base=await mkdtemp(path.join(os.tmpdir(),"vell-model-pref-"));
  t.after(()=>rm(base,{recursive:true,force:true}));
  const one=path.join(base,"project-one"),two=path.join(base,"project-two"),state=path.join(base,"state");
  await mkdir(one);await mkdir(two);
  return {base,one,two,state,file:path.join(state,stateName),lock:path.join(state,lockName)};
}
const ids=list=>list.map(preferenceKey);

test("favorites and recent selections persist, per-project defaults remain independent",async t=>{
  const f=await fixture(t),first=await ModelPreferences.open(f.one,true,f.state);
  assert.equal(await first.toggleFavorite(a),true);
  assert.equal(await first.toggleFavorite(b),true);
  await first.markRecent(a);await first.markRecent(b);await first.markRecent(a);
  await first.setDefault(a);
  const reopened=await ModelPreferences.open(f.one,true,f.state);
  assert.deepEqual(ids(reopened.snapshot().favorites),ids([b,a]));
  assert.deepEqual(ids(reopened.snapshot().recent),ids([a,b]));
  assert.deepEqual(reopened.getDefault(),a);
  const second=await ModelPreferences.open(f.two,true,f.state);
  assert.equal(second.getDefault(),null);assert.ok(second.isFavorite(a));
  await second.setDefault(c);
  assert.deepEqual((await ModelPreferences.open(f.two,true,f.state)).getDefault(),c);
  assert.deepEqual((await ModelPreferences.open(f.one,true,f.state)).getDefault(),a);
  await second.setDefault(null);
  assert.equal((await ModelPreferences.open(f.two,true,f.state)).getDefault(),null);
  assert.equal(await reopened.toggleFavorite(a),false);
  assert.deepEqual((await ModelPreferences.open(f.one,true,f.state)).snapshot().favorites,[b]);
});
test("endpoint normalization and tuple identity distinguish provider, endpoint and model exactly",()=>{
  const x=modelIdentity("custom","https://example.test:443/v1/","model|with|pipe");
  const same=modelIdentity("custom",new URL("https://example.test/v1"),"model|with|pipe");
  const changed=modelIdentity("custom","https://example.test/v2","model|with|pipe");
  assert.ok(sameModel(x,same));assert.ok(!sameModel(x,changed));assert.ok(!sameModel(a,b));assert.ok(!sameModel(a,null));
  assert.notEqual(preferenceKey(x),preferenceKey(changed));
  assert.throws(()=>modelIdentity("external:codex","https://example.test/v1","model"),/native model ID/);
  assert.throws(()=>modelIdentity("custom","https://user:password@example.test/v1","model"),/credentials/);
  assert.throws(()=>modelIdentity("custom","https://example.test/v1?secret=hidden","model"),/credentials/);
  assert.throws(()=>modelIdentity("custom","http://example.test/v1","model"),/HTTPS/);
  assert.throws(()=>modelIdentity("openai","https://api.openai.com/v1","sk-proj-"+("a".repeat(50))),/not a credential/);
  assert.throws(()=>modelIdentity("openai","https://api.openai.com/v1","model\u001b"),/native model ID/);
});
test("saved file is bounded, private, explicit identity only; returned snapshots are detached",async t=>{
  const f=await fixture(t),prefs=await ModelPreferences.open(f.one,true,f.state);
  const ref=modelIdentity("custom","http://localhost:8765/private-endpoint","model-name");
  await prefs.toggleFavorite(ref);await prefs.markRecent(ref);await prefs.setDefault(ref);
  const data=await readFile(f.file,"utf8"),json=JSON.parse(data),stat=await lstat(f.file);
  assert.ok(!data.includes("private-endpoint"));assert.ok(!data.includes("http"));assert.ok(!data.includes(f.one));
  assert.deepEqual(Object.keys(json).sort(),["favorites","projects","recent","version"]);
  assert.deepEqual(Object.keys(json.favorites[0]).sort(),["endpointIdentity","model","provider"]);
  assert.ok(stat.size<MODEL_PREFERENCE_LIMITS.bytes);
  if(process.platform!=="win32")assert.equal(stat.mode&0o077,0);
  const snapshot=prefs.snapshot();snapshot.favorites[0].model="mutated";snapshot.recent.length=0;snapshot.projectDefault.model="mutated";
  assert.equal(prefs.snapshot().favorites[0].model,"model-name");assert.equal(prefs.snapshot().recent.length,1);assert.equal(prefs.getDefault().model,"model-name");
  await assert.rejects(prefs.toggleFavorite({...ref,key:"must-not-store"}),/Invalid model preference state/);
  assert.ok(!(await readFile(f.file,"utf8")).includes("must-not-store"));
});
test("no-save mode neither reads nor creates state; memory changes stay session-local",async t=>{
  const f=await fixture(t),prefs=await ModelPreferences.open(f.one,false,f.state);
  await prefs.toggleFavorite(a);await prefs.markRecent(b);await prefs.setDefault(c);
  assert.ok(prefs.isFavorite(a));assert.deepEqual(prefs.getDefault(),c);
  await assert.rejects(lstat(f.state),/ENOENT/);
  assert.deepEqual((await ModelPreferences.open(f.one,false,f.state)).snapshot(),{favorites:[],recent:[],projectDefault:null});
  // Corrupt disk state should not be consulted even if it exists.
  await mkdir(f.state,{mode:0o700});await writeFile(f.file,"invalid",{mode:0o600});
  const memory=await ModelPreferences.open(f.one,false,f.state);
  await memory.toggleFavorite(b);assert.equal(await readFile(f.file,"utf8"),"invalid");
});
test("recent selections have stable order, deduplicate and retain configured bound",async t=>{
  const f=await fixture(t),prefs=await ModelPreferences.open(f.one,false,f.state);
  const models=Array.from({length:MODEL_PREFERENCE_LIMITS.recent+5},(_,i)=>modelIdentity("openai","https://api.openai.com/v1","m"+i));
  for(const m of models)await prefs.markRecent(m);
  assert.deepEqual(ids(prefs.snapshot().recent),ids(models.slice(-MODEL_PREFERENCE_LIMITS.recent).reverse()));
  await prefs.markRecent(models[0]);await prefs.markRecent(models[0]);
  assert.equal(prefs.snapshot().recent.length,MODEL_PREFERENCE_LIMITS.recent);assert.deepEqual(prefs.snapshot().recent[0],models[0]);
});
test("favorites and defaults reject overflow instead of silently evicting explicit choices",async t=>{
  const f=await fixture(t),prefs=await ModelPreferences.open(f.one,false,f.state);
  const models=Array.from({length:MODEL_PREFERENCE_LIMITS.favorites},(_,i)=>modelIdentity("openai","https://api.openai.com/v1","choice"+i));
  for(const m of models)await prefs.toggleFavorite(m);
  await assert.rejects(prefs.toggleFavorite(a),/favorites limit reached/);
  assert.equal(prefs.snapshot().favorites.length,MODEL_PREFERENCE_LIMITS.favorites);
  assert.ok(prefs.isFavorite(models[0]));assert.equal(await prefs.toggleFavorite(models[0]),false);assert.equal(await prefs.toggleFavorite(a),true);
});
test("concurrent instances merge mutations from the latest private state, no stale overwrite",async t=>{
  const f=await fixture(t),one=await ModelPreferences.open(f.one,true,f.state),two=await ModelPreferences.open(f.two,true,f.state);
  await Promise.all([one.toggleFavorite(a),two.toggleFavorite(b),one.setDefault(a),two.setDefault(c)]);
  await one.refresh();await two.refresh();
  assert.ok(one.isFavorite(a)&&one.isFavorite(b));assert.ok(two.isFavorite(a)&&two.isFavorite(b));
  assert.deepEqual(one.getDefault(),a);assert.deepEqual(two.getDefault(),c);
});
test("cross-process writer lock preserves all explicit favorites",async t=>{
  const f=await fixture(t),module=new URL("../dist/core/model-preferences.js",import.meta.url).href;
  const child=`import {ModelPreferences,modelIdentity} from ${JSON.stringify(module)};
const p=await ModelPreferences.open(process.argv[1],true,process.argv[2]);
await p.toggleFavorite(modelIdentity("openai","https://api.openai.com/v1",process.argv[3]));`;
  await Promise.all(Array.from({length:6},(_,i)=>exec(process.execPath,["--input-type=module","-e",child,f.one,f.state,"process-"+i],{timeout:5000})));
  const prefs=await ModelPreferences.open(f.one,true,f.state);
  assert.deepEqual(prefs.snapshot().favorites.map(x=>x.model).sort(),Array.from({length:6},(_,i)=>"process-"+i));
  await assert.rejects(lstat(f.lock),/ENOENT/);
});
test("corrupt or unknown schema fails closed without overwrite or disclosure",async t=>{
  const f=await fixture(t);await mkdir(f.state,{mode:0o700});
  for(const value of ["not json",JSON.stringify({version:1,favorites:[],recent:[],projects:{},extraCredential:"sensitive example"}),JSON.stringify({version:2,favorites:[],recent:[],projects:{}})]){
    await writeFile(f.file,value,{mode:0o600});
    await assert.rejects(ModelPreferences.open(f.one,true,f.state),err=>{
      assert.ok(!err.message.includes("sensitive example"));return /model preference/i.test(err.message);
    });
    assert.equal(await readFile(f.file,"utf8"),value);
  }
});
test("unsafe links and nonprivate preference files are rejected",async t=>{
  if(process.platform==="win32"){t.skip("POSIX symlink/hardlink and mode guard");return;}
  const f=await fixture(t);await mkdir(f.state,{mode:0o700});
  const outside=path.join(f.base,"outside.json"),data='{"version":1,"favorites":[],"recent":[],"projects":{}}';
  await writeFile(outside,data,{mode:0o600});await symlink(outside,f.file);
  await assert.rejects(ModelPreferences.open(f.one,true,f.state),/Unsafe/);
  await rm(f.file);await link(outside,f.file);
  await assert.rejects(ModelPreferences.open(f.one,true,f.state),/Unsafe/);
  await rm(f.file);await writeFile(f.file,data,{mode:0o644});
  await chmod(f.file,0o644);
  await assert.rejects(ModelPreferences.open(f.one,true,f.state),/Unsafe/);
  assert.equal(await readFile(outside,"utf8"),data);
});
test("directory substitution during a session cannot modify a different directory",async t=>{
  const f=await fixture(t),prefs=await ModelPreferences.open(f.one,true,f.state);
  const alternate=path.join(f.base,"old-state");await rename(f.state,alternate);await mkdir(f.state,{mode:0o700});
  await assert.rejects(prefs.toggleFavorite(a),/directory changed/);
  await assert.rejects(lstat(f.file),/ENOENT/);
});
test("stale published locks recover only after confirming original process is absent",async t=>{
  const f=await fixture(t),prefs=await ModelPreferences.open(f.one,true,f.state);
  const gone=spawnSync(process.execPath,["-e","void 0"],{timeout:3000});
  if(gone.status!==0||!gone.pid){t.skip("Could not create a completed child process");return;}
  try{process.kill(gone.pid,0);t.skip("PID still exists or reused");return;}
  catch(e){if(e.code!=="ESRCH"){t.skip("Could not prove process absence");return;}}
  await writeFile(f.lock,JSON.stringify({version:1,pid:gone.pid,created:Date.now()-60_000,nonce:"0".repeat(32)}),{mode:0o600});
  assert.equal(await prefs.toggleFavorite(a),true);
  await assert.rejects(lstat(f.lock),/ENOENT/);
  assert.ok((await ModelPreferences.open(f.one,true,f.state)).isFavorite(a));
});
test("explicit CLI preference commands read and clear without config or credentials",async t=>{
  const {runModelPreferencesCommand}=await import("../dist/cli/model-preferences-command.js");
  const f=await fixture(t),prefs=await ModelPreferences.open(f.one,true,f.state);
  const config={name:"custom",endpoint:new URL("http://127.0.0.1:9999/v1"),model:"model-a",get key(){throw Error("Credential must never be read");}};
  assert.equal(await runModelPreferencesCommand(prefs,["favorites"]),"No favorite models.");
  assert.match(await runModelPreferencesCommand(prefs,["favorites","toggle"],config),/Added favorite/);
  assert.match(await runModelPreferencesCommand(prefs,["favorites"]),/custom \/ model-a/);
  assert.match(await runModelPreferencesCommand(prefs,["recent"]),/No recently selected/);
  assert.match(await runModelPreferencesCommand(prefs,["default","set"],config),/default saved/);
  assert.match(await runModelPreferencesCommand(prefs,["default"]),/Project model default: custom/);
  assert.equal(await runModelPreferencesCommand(prefs,["default","clear"]),"Project model default cleared.");
  assert.equal(await runModelPreferencesCommand(prefs,["default"]),"No project model default.");
  await assert.rejects(runModelPreferencesCommand(prefs,["default","set"]),/explicit native model/);
});
test("simultaneous stale-lock recovery never removes a live contender's lock",async t=>{
  const f=await fixture(t);await ModelPreferences.open(f.one,true,f.state);
  const gone=spawnSync(process.execPath,["-e","void 0"],{timeout:3000});
  if(gone.status!==0||!gone.pid){t.skip("Could not create completed child");return;}
  try{process.kill(gone.pid,0);t.skip("PID reused");return;}
  catch(e){if(e.code!=="ESRCH"){t.skip("Could not prove process absence");return;}}
  await writeFile(f.lock,JSON.stringify({version:1,pid:gone.pid,created:Date.now()-60_000,nonce:"1".repeat(32)}),{mode:0o600});
  const one=await ModelPreferences.open(f.one,true,f.state),two=await ModelPreferences.open(f.two,true,f.state);
  await Promise.all([one.toggleFavorite(a),two.toggleFavorite(b),one.setDefault(a),two.setDefault(c)]);
  const snapshot=(await ModelPreferences.open(f.one,true,f.state)).snapshot();
  assert.deepEqual(snapshot.favorites.map(preferenceKey).sort(),[a,b].map(preferenceKey).sort());
  await assert.rejects(lstat(f.lock),/ENOENT/);
});
test("headless no-save mutations are honestly reported as temporary",async t=>{
  const {runModelPreferencesCommand}=await import("../dist/cli/model-preferences-command.js");
  const f=await fixture(t),prefs=await ModelPreferences.open(f.one,false,f.state);
  const config={name:"custom",endpoint:new URL("http://127.0.0.1:9999/v1"),model:"model-a"};
  assert.match(await runModelPreferencesCommand(prefs,["default","set"],config),/Temporary.*Not saved/);
  assert.match(await runModelPreferencesCommand(prefs,["favorites","toggle"],config),/Temporary only/);
  assert.match(await runModelPreferencesCommand(prefs,["default","clear"]),/disk preferences unchanged/);
  await assert.rejects(lstat(f.state),/ENOENT/);
});
