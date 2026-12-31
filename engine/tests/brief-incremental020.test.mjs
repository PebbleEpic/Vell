import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdtemp,mkdir,writeFile,rm,readdir} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {Workspace} from "../dist/tools/workspace.js";
import {buildProjectBrief,verifyProjectBrief,formatProjectBrief} from "../dist/intelligence/project-brief.js";
import {selectExcerpts,queryTokens} from "../dist/intelligence/brief-search.js";
import {BriefLexicalCache,LexiconBuilder,lexicalHash,queryHashes,mayMatchLine,matchingHints,BRIEF_CACHE_LIMITS} from "../dist/intelligence/brief-lexicon.js";
const hash=s=>createHash("sha256").update(s).digest("hex");
async function fixture(t){
 const root=await mkdtemp(path.join(os.tmpdir(),"vell-brief020-"));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=await Workspace.create(root);
 const put=async(p,text)=>{const full=path.join(root,p);await mkdir(path.dirname(full),{recursive:true});await writeFile(full,text);return full;};
 return {root,workspace,put};
}
test("cached line hash hints select exactly the same excerpts and scores as uncached analysis",()=>{
 const source=Array.from({length:100},(_,i)=>i%5===0?"export function verifyCheckoutToken"+i+"(){return true;}":i===22?"const x = 1;":"// irrelevant line "+i).join("\r\n");
 const builder=new LexiconBuilder();
 const original=selectExcerpts(source,queryTokens("verify CheckoutToken"),10,undefined,builder);
 const lex=builder.build();assert.ok(lex);
 assert.deepEqual(selectExcerpts(source,queryTokens("verify CheckoutToken"),10,lex),original);
 for(const query of ["token","return","x","irrelevant","nonexistent"]){
  assert.deepEqual(selectExcerpts(source,queryTokens(query),10,lex),selectExcerpts(source,queryTokens(query),10));
 }
});
test("hash collisions cannot manufacture content matches and line range boundaries are respected",()=>{
 const source="alpha\nbeta",builder=new LexiconBuilder();builder.add(["alpha"]);builder.add(["beta"]);
 const lex=builder.build();
 assert.equal(mayMatchLine(lex,0,queryHashes(["beta"])),false);
 assert.equal(mayMatchLine(lex,1,queryHashes(["beta"])),true);
 assert.equal(matchingHints(lex,queryHashes(["alpha","none"])),1);
 // Deliberately forged hint contains the queried hash even though the actual
 // current source line doesn't. Exact content tokenization still rejects it.
 const fake={offsets:new Uint32Array([0,1,2]),hashes:new Uint32Array([lexicalHash("needle"),lexicalHash("needle")]),all:new Uint32Array([lexicalHash("needle")])};
 const result=selectExcerpts(source,["needle"],4,fake);
 assert.deepEqual(result.matches,[]);
 assert.equal(result.score,0);
});
test("lexical cache is identity/digest-bound, scope-local and bounded",async t=>{
 const {workspace,root}=await fixture(t),builder=new LexiconBuilder();builder.add(["hello"]);
 const lex=builder.build(),initial=new BriefLexicalCache(workspace);
 initial.accept("src/a.ts","id1","digest1",lex);initial.commit();
 assert.equal(new BriefLexicalCache(workspace).lookup("src/a.ts","id2"),undefined);
 assert.equal(new BriefLexicalCache(workspace).lookup("src/a.ts","id1","digest2"),undefined);
 assert.ok(new BriefLexicalCache(workspace).lookup("src/a.ts","id1","digest1"));
 const other=await Workspace.create(root);
 assert.equal(new BriefLexicalCache(other).lookup("src/a.ts","id1"),undefined);
 const next=new BriefLexicalCache(workspace);
 for(let n=0;n<BRIEF_CACHE_LIMITS.files+10;n++)next.accept("src/b"+n+".ts","id","digest",lex);
 next.commit();
 assert.equal(new BriefLexicalCache(workspace).lookup("src/a.ts","id1"),undefined);
 const giant=new LexiconBuilder();
 giant.add(Array.from({length:BRIEF_CACHE_LIMITS.fileHashes+1},(_,i)=>"token-"+i));
 assert.equal(giant.build(),undefined);
});
test("repeated brief uses exact current evidence rather than a cached prior source",async t=>{
 const {workspace,put,root}=await fixture(t);
 await put("src/auth.ts","export function gateRequest(){return true;}\n");
 const first=await buildProjectBrief(workspace,"src/auth.ts gateRequest");
 const second=await buildProjectBrief(workspace,"src/auth.ts gateRequest");
 assert.equal(first.digest,second.digest);
 await put("src/auth.ts","export function gateRequest(){return false;}\n");
 const third=await buildProjectBrief(workspace,"src/auth.ts gateRequest");
 assert.notEqual(third.digest,second.digest);
 assert.match(formatProjectBrief(third).text,/return false/);
 assert.doesNotMatch(formatProjectBrief(third).text,/return true/);
 await assert.rejects(verifyProjectBrief(workspace,second),/changed/);
 assert.deepEqual(await readdir(root),["src"]);
});
test("a recomputed outer digest cannot make fabricated excerpt text pass source verification",async t=>{
 const {workspace,put}=await fixture(t);
 await put("src/a.ts","export function actual() {return 9;}\r\n// verified comment\r\n");
 const brief=await buildProjectBrief(workspace,"src/a.ts actual");
 await verifyProjectBrief(workspace,brief);
 const forged=structuredClone(brief);forged.evidence[0].excerpts[0].text="export function fake() {}";
 const {digest:old,...data}=forged;forged.digest=hash(JSON.stringify(data));
 await assert.rejects(verifyProjectBrief(workspace,forged),/does not match/);
 const outOfRange=structuredClone(brief);outOfRange.evidence[0].excerpts[0].lastLine=99999;
 const {digest:ignored,...corrupt}=outOfRange;outOfRange.digest=hash(JSON.stringify(corrupt));
 await assert.rejects(verifyProjectBrief(workspace,outOfRange),/range/);
});
test("brief reads only bounded candidate budget; stale source changed during read omitted",async t=>{
 const {workspace,put}=await fixture(t);
 const changed=await put("src/target.ts","export function target(){return 1;}\n");
 for(let i=0;i<32;i++)await put("src/target"+i+".ts",("export function target"+i+"(){return "+i+";}\n")+" ".repeat(180));
 const read=workspace.read.bind(workspace);let once=false,active=0,maximum=0;
 workspace.read=async(...args)=>{
  active++;maximum=Math.max(active,maximum);
  try{
   const source=await read(...args);
   if(!once&&args[0]==="src/target.ts"){once=true;await writeFile(changed,"export function target(){return 2;}\n");}
   return source;
  }finally{active--;}
 };
 const result=await buildProjectBrief(workspace,"src/target.ts target",{maxCandidates:20,maxBytes:1024,maxFiles:6});
 assert.ok(maximum<=12);assert.ok(maximum>1);
 assert.ok(result.bytesRead<=1024);assert.ok(result.candidatesExamined<=20);
 assert.ok(!result.evidence.some(e=>e.path==="src/target.ts"));
 assert.equal(result.incomplete,true);
});
test("incremental lexical hints find previously inspected content in an opaque path, without stale evidence",async t=>{
 const {workspace,root,put}=await fixture(t);
 for(let i=0;i<20;i++)await put("src/a"+String(i).padStart(2,"0")+".ts","export function unrelated"+i+"() {}\n");
 await put("src/zzz.ts","export function hiddenNeedle() { return 1; }\n");
 const cold=await buildProjectBrief(await Workspace.create(root),"hiddenNeedle",{maxCandidates:5,maxFiles:5});
 assert.ok(!cold.evidence.some(e=>e.path==="src/zzz.ts"));
 await buildProjectBrief(workspace,"src/zzz.ts",{maxCandidates:5,maxFiles:5});
 const warm=await buildProjectBrief(workspace,"hiddenNeedle",{maxCandidates:5,maxFiles:5});
 assert.equal(warm.evidence[0].path,"src/zzz.ts");
 assert.match(formatProjectBrief(warm).text,/hiddenNeedle/);
 await put("src/zzz.ts","export function replacedName() { return 2; }\n");
 const edited=await buildProjectBrief(workspace,"hiddenNeedle",{maxCandidates:5,maxFiles:5});
 assert.ok(!edited.evidence.some(e=>e.path==="src/zzz.ts"));
});
