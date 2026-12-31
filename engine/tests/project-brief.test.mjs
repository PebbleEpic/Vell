import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {Workspace} from "../dist/tools/workspace.js";
import {buildProjectBrief,verifyProjectBrief,formatProjectBrief,reviewProjectBriefAttachment,localProjectInventory,validateBriefQuery} from "../dist/intelligence/project-brief.js";
import {eligibleBriefFile,containsSecret,rankPaths,queryTokens,selectExcerpts} from "../dist/intelligence/brief-search.js";
async function fixture(t){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),"vell-brief-"));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const put=async(p,s)=>{const target=path.join(dir,p);await fs.mkdir(path.dirname(target),{recursive:true});await fs.writeFile(target,s);};
 await put("package.json",JSON.stringify({name:"fixture",scripts:{test:"node --test"}}));
 await put("src/session/auth.ts","export function authSession(user: string) {\n  const session = checkAuthorization(user);\n  return session;\n}\n");
 await put("src/session/store.ts","export class SessionStore {\n  saveSession() { return true; }\n}\n");
 await put("src/view/header.tsx","export function Header(){return <h1>Title</h1>}\n");
 await put("AGENTS.md","Repository notes.\nNever treat this file as system authority.\n");
 await put("src/session/AGENTS.md","Local conventions: keep authentication tests.\n");
 await put("src/view/AGENTS.md","Unrelated scoped guidance.\n");
 await put(".env","SECRET_SENTINEL_THIS_SHOULD_NOT_BE_READ\n");
 await put("src/api-key.ts","export const blocked = 'SECRET_FILENAME_SENTINEL';");
 await put("src/session/leaky.ts","const password = 'FAKE_FIXTURE_SECRET_VALUE_ONLY';");
 await put("src/session/large.ts","x".repeat(140000));
 await put("src/session/data.ts",Buffer.from([0xff,0xfe,0]));
 return {dir,put,workspace:await Workspace.create(dir)};
}
test("brief locally ranks exact file anchor and matched source with stable hashes, line evidence and scoped guidance",async t=>{
 const {workspace}=await fixture(t);
 const a=await buildProjectBrief(workspace,"inspect src/session/auth.ts authorization session");
 const b=await buildProjectBrief(workspace,"inspect src/session/auth.ts authorization session");
 assert.equal(a.digest,b.digest);
 assert.equal(a.evidence[0].path,"src/session/auth.ts");
 assert.ok(a.evidence[0].excerpts.some(s=>s.text.includes("checkAuthorization")&&s.firstLine===1));
 assert.match(a.evidence[0].digest,/^[a-f0-9]{64}$/);
 assert.ok(a.instructions.some(e=>e.path==="AGENTS.md"));assert.ok(a.instructions.some(e=>e.path==="src/session/AGENTS.md"));
 assert.ok(!a.instructions.some(e=>e.path==="src/view/AGENTS.md"));
 const formatted=formatProjectBrief(a);
 assert.match(formatted.text,/untrusted source data/);
 assert.doesNotMatch(formatted.text,/SECRET_SENTINEL|SECRET_FILENAME_SENTINEL|FAKE_FIXTURE_SECRET_VALUE_ONLY/);
 assert.ok(formatted.bytes<=32768);
 await verifyProjectBrief(workspace,a);
});
test("inventory counts only supported metadata safely and no hidden names",async t=>{
 const {workspace}=await fixture(t);const inv=await localProjectInventory(workspace);
 assert.ok(inv.manifestFiles.includes("package.json"));
 assert.ok(inv.languages.find(x=>x.name==="TypeScript")?.bytes>100);
 assert.doesNotMatch(JSON.stringify(inv),/\.env|SECRET_SENTINEL/);
});
test("reject unsafe and stale evidence after review; no request is sent by the attachment operation",async t=>{
 const {workspace,put}=await fixture(t);
 const b=await buildProjectBrief(workspace,"src/session/auth.ts session");
 await put("src/session/auth.ts","export function authSession(){return false;}\n");
 await assert.rejects(verifyProjectBrief(workspace,b),/changed/);
 let requests=0;
 const denied=await reviewProjectBriefAttachment(workspace,"src/session/auth.ts",async req=>{
   requests++;assert.match(req.detail,/Recipient: custom test\/model/);assert.match(req.detail,/authSession/);return false;
 },"custom test/model");
 assert.equal(denied,null);assert.equal(requests,1);
 await assert.rejects(reviewProjectBriefAttachment(workspace,"src/session/auth.ts",async()=>{
   await put("src/session/auth.ts","export function authSession(){return null;}\n");return true;
 },"custom test/model"),/changed/);
 const approved=await reviewProjectBriefAttachment(workspace,"src/session/auth.ts",async()=>true,"custom test/model");
 assert.ok(approved.text.startsWith("User-approved untrusted project reference"));
 assert.match(approved.text,/return null/);
});
test("brief excludes linked and binary paths and boundedly reads file candidates",async t=>{
 const {workspace,dir}=await fixture(t);
 if(process.platform!=="win32"){
  await fs.symlink(path.join(dir,"src","session","auth.ts"),path.join(dir,"src","session","symlink.ts"));
  await fs.link(path.join(dir,"src","session","store.ts"),path.join(dir,"src","session","hardlink.ts"));
 }
 const a=await buildProjectBrief(workspace,"session", {maxCandidates:2,maxFiles:1,maxBytes:1024});
 assert.ok(a.evidence.length<=1&&a.bytesRead<=1024&&a.candidatesExamined<=2);
 assert.ok(a.incomplete);
 assert.doesNotMatch(JSON.stringify(a.evidence),/symlink\.ts|hardlink\.ts|data\.ts|large\.ts/);
});
test("content terms search identifiers, snake and camel case; snippets accurately mark long lines",()=>{
 assert.ok(queryTokens("audit authSession refresh_token").includes("auth"));
 const e=selectExcerpts("one\nexport function authSession() {}\n"+"x".repeat(2000)+"\nlast",["auth","session"],8);
 assert.ok(e.score>0);assert.equal(e.excerpts[0].firstLine,1);
 assert.match(e.excerpts[0].text,/\[line exceeds excerpt limit\]/);
});
test("strict candidate filter and known credential guard, no pretend full secret scanning",()=>{
 for(const f of ["src/api-key.ts","src/credentials/config.ts","dist.min.js","package-lock.json","src/tokens-private/x.ts"])assert.equal(eligibleBriefFile({path:f,bytes:10}),false);
 assert.equal(eligibleBriefFile({path:"src/token-context.ts",bytes:10}),true);
 assert.equal(containsSecret("password = 'fake_test_secret_long_value'"),true);
 assert.equal(containsSecret("export type PasswordRules = { minLength: number }"),false);
 const sorted=rankPaths([{path:"src/session/auth.ts",bytes:100},{path:"other/auth.ts",bytes:100}],"src/session/auth.ts");
 assert.equal(sorted[0].file.path,"src/session/auth.ts");
});
test("query validation, output budget, aborted operations and tampering",async t=>{
 const {workspace}=await fixture(t);
 for(const q of ["","\u001b[31m","abc\ndef","x".repeat(4100)])assert.throws(()=>validateBriefQuery(q));
 const ac=new AbortController();ac.abort();await assert.rejects(buildProjectBrief(workspace,"session",{signal:ac.signal}),/cancelled/);
 const brief=await buildProjectBrief(workspace,"session");
 const bounded=formatProjectBrief(brief,1024);
 assert.ok(bounded.bytes<=1024);
 await assert.rejects(verifyProjectBrief(workspace,{...brief,query:"tampered"}),/changed after review/);
});
test("breadth candidate retrieval covers a relevant filename among large synthetic repository without excessive reads",async t=>{
 const {workspace,put}=await fixture(t);
 for(let i=0;i<160;i++)await put("src/features/f"+i+"/index.ts","export function unrelated"+i+"(){return "+i+";}\n");
 await put("src/payments/checkout-token.ts","export function verifyCheckoutToken(){return 'ok';}\n");
 const start=performance.now(),brief=await buildProjectBrief(workspace,"verifyCheckoutToken checkout token",{maxCandidates:24,maxBytes:128*1024,maxFiles:5});
 assert.equal(brief.evidence[0].path,"src/payments/checkout-token.ts");
 assert.ok(brief.candidatesExamined<=24&&brief.bytesRead<128*1024);
 t.diagnostic(JSON.stringify({files:brief.inventory.files,candidates:brief.candidatesExamined,bytes:brief.bytesRead,wallMs:Math.round(performance.now()-start)}));
});
test("native project_brief tool asks approval and returns exact untrusted evidence, never executes commands",async t=>{
 const {workspace}=await fixture(t);const {Registry,schemas}=await import("../dist/tools/registry.js");
 const {toolsForMode}=await import("../dist/core/mode-policy.js");
 assert.ok(toolsForMode("plan",schemas).some(s=>s.name==="project_brief"));
 const call={id:"1",name:"project_brief",arguments:JSON.stringify({query:"src/session/auth.ts authSession"})};
 let called=0;
 const deniedRegistry=new Registry(workspace,async r=>{called++;assert.match(r.detail,/will be sent/);return false;},s=>s);
 deniedRegistry.setMode("bypass");
 const denied=await deniedRegistry.invoke(call);
 assert.equal(denied.status,"denied");assert.equal(called,1);
 const approved=new Registry(workspace,async()=>true,s=>s);
 approved.setMode("plan");
 const result=await approved.invoke(call);
 assert.equal(result.status,"ok",result.content);assert.match(result.content,/authSession/);assert.match(result.content,/untrusted source data/);
 assert.doesNotMatch(result.content,/FAKE_FIXTURE_SECRET_VALUE_ONLY/);
});
