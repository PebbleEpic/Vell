import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,symlink,rm,chmod} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {discoverInstalledAgents} from "../dist/external/discovery.js";
import {loadModelCatalog} from "../dist/core/model-catalog.js";
test("metadata-only installed agent discovery rejects project-local shims, no launch",async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),"vell-discovery-"));t.after(()=>rm(root,{recursive:true,force:true}));
 const project=path.join(root,"project"),bin=path.join(root,"bin");await mkdir(project);await mkdir(bin);
 const suffix=process.platform==="win32"?".exe":"";
 for (const f of [path.join(project,"codex"+suffix),path.join(bin,"claude"+suffix),path.join(bin,"opencode"+suffix)]){
   await writeFile(f,"not an executable; discovery never runs it");await chmod(f,0o700);
 }
 if(process.platform!=="win32")await symlink(path.join(project,"codex"),path.join(bin,"codex"));
 const result=await discoverInstalledAgents(project,{PATH:[project,".",bin].join(path.delimiter)});
 assert.equal(result.some(x=>x.id==="codex"),false);
 assert.equal(result.find(x=>x.id==="claude").launchable,true);
 assert.equal(result.find(x=>x.id==="opencode").adapter,"opencode");
});
test("model catalogue cache scoped to provider, endpoint and credential, refresh and defensive copy",async()=>{
 const cfg={name:"custom",endpoint:new URL("http://127.0.0.1:1337/v1"),key:"fixture-one"};
 let calls=0;
 const p={name:"custom",endpoint:cfg.endpoint.href,model:"m",listModels:async()=>{calls++;return [{id:"m",label:"M",contextWindow:8192},{id:"m",label:"duplicate"},{id:"bad\nmodel",label:"bad"}]}};
 let first=await loadModelCatalog(cfg,p);assert.equal(first.source,"network");assert.equal(first.models.length,1);first.models[0].label="changed";
 let second=await loadModelCatalog(cfg,p);assert.equal(second.source,"cache");assert.equal(second.models[0].label,"M");assert.equal(calls,1);
 await loadModelCatalog(cfg,p,{refresh:true});assert.equal(calls,2);
 await loadModelCatalog({...cfg,key:"fixture-two"},p);assert.equal(calls,3);
 await assert.rejects(loadModelCatalog({...cfg,endpoint:new URL("http://127.0.0.1:1338/v1")},p),/scope mismatch/);
 const controller=new AbortController();controller.abort();await assert.rejects(loadModelCatalog(cfg,p,{signal:controller.signal}),/cancelled/);
});
test("project profile detects actual manifests and available verification scripts without executing or leaking URL credentials",async t=>{
 const {Workspace}=await import("../dist/tools/workspace.js"),{inspectProject}=await import("../dist/tools/project-profile.js");
 const root=await mkdtemp(path.join(os.tmpdir(),"vell-project-profile-"));t.after(()=>rm(root,{recursive:true,force:true}));
 await writeFile(path.join(root,"package.json"),JSON.stringify({scripts:{test:"node -e \"throw Error('not run')\"",build:"vite"},dependencies:{react:"^19.0.0",secret:"https://user:secret@someplace.test/pkg"}}));
 await writeFile(path.join(root,"pnpm-lock.yaml"),"");await writeFile(path.join(root,"Cargo.toml"),"");
 const profile=await inspectProject(await Workspace.create(root));assert.ok(profile.languages.includes("Rust"));
 assert.deepEqual(profile.verificationCandidates.find(c=>c.name==="build").argv,["pnpm","run","build"]);
 assert.equal(profile.verificationCandidates.every(c=>c.notExecuted),true);
 assert.ok(profile.declaredDependencies.some(d=>d.name==="react"));
 assert.doesNotMatch(JSON.stringify(profile),/user:secret/);
});
