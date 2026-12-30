import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,writeFile,readFile,rm,rename,symlink} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {Workspace} from "../dist/tools/workspace.js";
import {preparePatch,commitPatch,PATCH_LIMITS} from "../dist/tools/patch.js";

async function project(t,content="first\nsecond\nthird\n"){
 const root=await mkdtemp(path.join(os.tmpdir(),"vell-patch-"));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const file=path.join(root,"target.txt");
 await writeFile(file,content);return {root,file,workspace:await Workspace.create(root)};
}
const input=(...hunks)=>({path:"target.txt",hunks});
test("prepare is read-only; disjoint hunks are applied together after explicit caller approval",async t=>{
 const {workspace,file}=await project(t);
 const prepared=await preparePatch(workspace,input({old:"third",new:"THIRD"},{old:"first",new:"FIRST"}));
 assert.equal(prepared.before,"first\nsecond\nthird\n");
 assert.equal(prepared.after,"FIRST\nsecond\nTHIRD\n");
 assert.equal(await readFile(file,"utf8"),prepared.before);
 assert.deepEqual(prepared.hunks.map(h=>[h.index,h.startLine,h.startColumn,h.endLine,h.endColumn]),[[2,1,1,1,6],[1,3,1,3,6]]);
 assert.equal(prepared.approval.risk,"write");
 assert.match(prepared.approval.detail,/Remove "first"\nInsert "FIRST"/);
 assert.match(prepared.approval.detail,/1:1 → 1:6/);
 assert.ok(Object.isFrozen(prepared)&&Object.isFrozen(prepared.hunks)&&Object.isFrozen(prepared.hunks[0]));
 await commitPatch(workspace,prepared);
 assert.equal(await readFile(file,"utf8"),prepared.after);
 await assert.rejects(commitPatch(workspace,prepared),/already used/);
});
test("denied approval never changes the project",async t=>{
 const {workspace,file}=await project(t);
 const p=await preparePatch(workspace,input({old:"second",new:"replacement"}));let approvals=0;
 const permit=async()=>{approvals++;return false;};
 if(await permit(p.approval))await commitPatch(workspace,p);
 assert.equal(approvals,1);
 assert.equal(await readFile(file,"utf8"),p.before);
});
test("missing, ambiguous, overlapping and chained matches fail closed",async t=>{
 const {workspace,file}=await project(t,"abcde\nabcXYZ\n");
 await assert.rejects(preparePatch(workspace,input({old:"missing",new:"x"})),/does not match/);
 await assert.rejects(preparePatch(workspace,input({old:"abc",new:"x"})),/exactly once/);
 await assert.rejects(preparePatch(workspace,input({old:"bcde",new:"x"},{old:"de\n",new:"y"})),/overlap/);
 await assert.rejects(preparePatch(workspace,input({old:"bcde",new:"new unique"},{old:"new unique",new:"y"})),/does not match/);
 await assert.rejects(preparePatch(workspace,input({old:"abcXYZ",new:"abcXYZ"})),/no change/);
 assert.equal(await readFile(file,"utf8"),"abcde\nabcXYZ\n");
});
test("adjacent hunks and empty replacement work",async t=>{
 const {workspace,file}=await project(t,"abcdef");
 const p=await preparePatch(workspace,input({old:"abc",new:""},{old:"def",new:"z"}));
 assert.equal(p.after,"z");
 await commitPatch(workspace,p);assert.equal(await readFile(file,"utf8"),"z");
});
test("CRLF, tabs, Unicode and missing terminal newline are preserved",async t=>{
 const {workspace,file}=await project(t,"🙂 abc\r\n\told ");
 const p=await preparePatch(workspace,input({old:"abc",new:"日本語"},{old:"\told ",new:"\tใหม่ "}));
 assert.equal(p.hunks[0].startColumn,3); // Unicode code points, not UTF-16 units
 assert.equal(p.hunks[0].endColumn,6);
 assert.match(p.approval.detail,/Remove "\\told "/);
 await commitPatch(workspace,p);
 assert.deepEqual(await readFile(file),Buffer.from("🙂 日本語\r\n\tใหม่ "));
});
test("cannot split CRLF or introduce BOM, controls or invalid UTF-16",async t=>{
 const {workspace,file}=await project(t,"abc\r\ndef");
 for(const [old,next,pattern] of [["\ndef","new",/splits a CRLF/],["abc","\ufefftest",/BOM/],["abc","\x1b[31m",/hidden controls/],["abc","\ud800",/hidden controls/],["abc","a\r",/hidden controls/]]){
   await assert.rejects(preparePatch(workspace,input({old,new:next})),pattern);
 }
 assert.equal(await readFile(file,"utf8"),"abc\r\ndef");
 await writeFile(file,Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),Buffer.from("abc")]));
 await assert.rejects(preparePatch(workspace,input({old:"abc",new:"def"})),/BOM files/);
 assert.deepEqual(await readFile(file),Buffer.from("\ufeffabc"));
});
test("stale original bytes after approval cannot overwrite user edits",async t=>{
 const {workspace,file}=await project(t);
 const p=await preparePatch(workspace,input({old:"first",new:"new"}));
 await writeFile(file,"user edits\n");
 await assert.rejects(commitPatch(workspace,p),/changed while waiting/);
 assert.equal(await readFile(file,"utf8"),"user edits\n");
 await assert.rejects(commitPatch(workspace,p),/already used/);
});
test("same-content file replacement still invalidates prepared patch",async t=>{
 const {workspace,file,root}=await project(t);
 const p=await preparePatch(workspace,input({old:"first",new:"new"}));
 await writeFile(path.join(root,"replaced.txt"),p.before);await rename(path.join(root,"replaced.txt"),file);
 await assert.rejects(commitPatch(workspace,p),/changed while waiting/);
 assert.equal(await readFile(file,"utf8"),p.before);
});
test("escaped preview bounds and patch schema enforce resource limits",async t=>{
 const {workspace}=await project(t,"x".repeat(8192));
 await assert.rejects(preparePatch(workspace,{...input({old:"x",new:"y"}),unexpected:true}),/path and hunks only/);
 await assert.rejects(preparePatch(workspace,input()),/1–16/);
 await assert.rejects(preparePatch(workspace,input(...Array.from({length:PATCH_LIMITS.hunks+1},()=>({old:"x",new:"y"})))),/1–16/);
 await assert.rejects(preparePatch(workspace,input({old:"x",new:"y".repeat(PATCH_LIMITS.fragmentBytes+1)})),/preview limit/);
 await assert.rejects(preparePatch(workspace,input({old:"x".repeat(8192),new:"\u00a0".repeat(4096)})),/complete approval preview limit/);
});
test("forged prepared objects, foreign workspaces, and cancellation are refused",async t=>{
 const {workspace,file,root}=await project(t);
 const p=await preparePatch(workspace,input({old:"first",new:"new"}));
 await assert.rejects(commitPatch(workspace,{...p,after:"malicious"}),/Unknown/);
 await assert.rejects(commitPatch(await Workspace.create(root),p),/foreign/);
 const aborted=new AbortController();aborted.abort();
 await assert.rejects(preparePatch(workspace,input({old:"first",new:"new"}),aborted.signal),/cancelled/);
 await assert.rejects(commitPatch(workspace,p,aborted.signal),/cancelled/);
 assert.equal(await readFile(file,"utf8"),p.before);
});
test("workspace path restrictions and symlink swaps are honored",async t=>{
 const {workspace,file,root}=await project(t);
 await assert.rejects(preparePatch(workspace,{path:"../escape",hunks:[{old:"foo",new:"bar"}]}),/Unsafe/);
 await assert.rejects(preparePatch(workspace,{path:"credentials.json",hunks:[{old:"foo",new:"bar"}]}),/Unsafe/);
 const p=await preparePatch(workspace,input({old:"first",new:"new"}));
 await rename(file,path.join(root,"original.txt"));
 await symlink(path.join(root,"original.txt"),file);
 await assert.rejects(commitPatch(workspace,p),/Symbolic/);
 assert.equal(await readFile(path.join(root,"original.txt"),"utf8"),p.before);
});
test("concurrent commits to same patch target serialize or fail safely",async t=>{
 const {workspace,file}=await project(t);
 const [a,b]=await Promise.all([preparePatch(workspace,input({old:"first",new:"A"})),preparePatch(workspace,input({old:"first",new:"B"}))]);
 const result=await Promise.allSettled([commitPatch(workspace,a),commitPatch(workspace,b)]);
 assert.equal(result.filter(r=>r.status==="fulfilled").length,1);
 assert.ok(["A\nsecond\nthird\n","B\nsecond\nthird\n"].includes(await readFile(file,"utf8")));
});
