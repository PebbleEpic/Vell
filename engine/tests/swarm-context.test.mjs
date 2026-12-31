import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,writeFile,rm} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {Workspace} from "../dist/tools/workspace.js";
import {prepareSwarmEvidence} from "../dist/external/swarm-context.js";
async function fixture(t){const root=await mkdtemp(path.join(os.tmpdir(),"vell-swarm-evidence-"));t.after(()=>rm(root,{recursive:true,force:true}));return {root,workspace:await Workspace.create(root)};}
test("explicit repo objective creates verified bounded local evidence; unrelated task does not scan",async t=>{
 const {root,workspace}=await fixture(t);
 await writeFile(path.join(root,"auth.ts"),'export function signin() { return "verified"; }\n');
 await writeFile(path.join(root,".env"),"private token fixture");assert.equal(await prepareSwarmEvidence(workspace,"Brainstorm a new product name"),undefined);
 const evidence=await prepareSwarmEvidence(workspace,"Inspect auth.ts signin function in the codebase");
 assert.match(evidence.text,/signin\(\)/);assert.doesNotMatch(evidence.text,/private token fixture/);assert.ok(Buffer.byteLength(evidence.text)<=4096);await evidence.verify();
 await writeFile(path.join(root,"auth.ts"),"export const signin=false;\n");await assert.rejects(evidence.verify(),/changed|match/);
});
test("aborted and non-project requests do not construct an attachment",async t=>{
 const {workspace}=await fixture(t);assert.equal(await prepareSwarmEvidence(workspace,"Review project",AbortSignal.abort()),undefined);
});
