import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Workspace} from '../dist/tools/workspace.js';
import {runRouteCommand} from '../dist/cli/route-command.js';
async function cli(t,interactive=true){
 const root=await mkdtemp(path.join(os.tmpdir(),'vell-route-cli-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const project=path.join(root,'project');await mkdir(project);
 const env={VELL_STATE_DIR:path.join(root,'state'),VELL_BASE_URL:'http://127.0.0.1:9876/v1',VELL_API_KEY:'cli-fixture-secret'};
 for(const [k,v] of Object.entries(env)){
  const previous=process.env[k];process.env[k]=v;
  t.after(()=>{if(previous===undefined)delete process.env[k];else process.env[k]=previous;});
 }
 await writeFile(path.join(project,'routes.json'),JSON.stringify({version:1,profiles:[{name:'demo',role:'general',provider:'custom',model:'example'}]}));
 const workspace=await Workspace.create(project),output=[],approvals=[];
 let allow=true;
 const ui={interactive,info:s=>output.push(s),approve:async r=>{approvals.push(r);return allow;},event:()=>{},setAbort:()=>{}};
 return {ui,workspace,output,approvals,approve:v=>{allow=v;},run:(args,save=true)=>runRouteCommand(args,ui,workspace,save)};
}
test('CLI help, empty list, and invalid command/arity are explicit',async t=>{
 const c=await cli(t);
 assert.equal(await c.run(['help']),0);assert.match(c.output.at(-1),/import PROJECT_RELATIVE_JSON/);
 assert.equal(await c.run(['list']),0);assert.match(c.output.at(-1),/No configured routes/);
 await assert.rejects(()=>c.run(['unknown']),/vell route/);
 await assert.rejects(()=>c.run(['show']),/vell route/);
 await assert.rejects(()=>c.run(['remove','missing']),/Unknown route/);
});
test('CLI import replacement requires approval and does not save when denied',async t=>{
 const c=await cli(t);c.approve(false);
 assert.equal(await c.run(['import','routes.json']),1);
 assert.equal(await c.run(['list']),0);
 assert.match(c.output.at(-1),/No configured routes/);
 assert.match(c.approvals[0].detail,/No provider requests are sent/);
});
test('CLI import, list, show and removal use the same persistent route',async t=>{
 const c=await cli(t);
 assert.equal(await c.run(['import','routes.json']),0);
 assert.equal(await c.run(['list']),0);assert.match(c.output.at(-1),/demo.*custom\/example/);
 assert.equal(await c.run(['show','demo']),0);assert.match(c.output.at(-1),/Endpoint identity/);
 assert.equal(c.output.some(v=>v.includes('cli-fixture-secret')),false);
 assert.equal(await c.run(['remove','demo']),0);
 await assert.rejects(()=>c.run(['show','demo']),/Unknown route/);
});
test('CLI refuses noninteractive config/inference and no-save mutations',async t=>{
 const c=await cli(t,false);
 await assert.rejects(()=>c.run(['import','routes.json']),/interactive/);
 c.ui.interactive=true;
 await assert.rejects(()=>c.run(['import','routes.json'],false),/no-save/);
 assert.equal(await c.run(['import','routes.json']),0);
 c.ui.interactive=false;
 await assert.rejects(()=>c.run(['run','demo','test objective']),/interactive/);
});
test('capture route decline at user CLI boundary even with real config, no network attempt',async t=>{
 const c=await cli(t);await c.run(['import','routes.json']);c.approve(false);
 assert.equal(await c.run(['run','demo','test objective']),1);
 assert.match(c.output.at(-1),/before provider requests/);
 assert.equal(c.approvals.length,2);
});
