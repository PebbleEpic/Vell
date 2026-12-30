import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, mkdir, rm, rename, symlink, link, utimes, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Workspace } from "../dist/tools/workspace.js";
import { RepositoryIndex, INDEX_LIMITS } from "../dist/tools/repository-index.js";

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "vell-index-"));
  t.after(() => rm(root, {recursive:true, force:true}));
  const workspace = await Workspace.create(root);
  const index = new RepositoryIndex(workspace);
  const put = async (p, text) => {
    await mkdir(path.dirname(path.join(root,p)), {recursive:true});
    await writeFile(path.join(root,p), text);
  };
  return {root, workspace, index, put};
}
test("repository index returns candidate declarations and ranks exact files first", async t => {
  const { index, put } = await fixture(t);
  await put("src/main.ts", "// no match\nexport async function launch(): Promise<void> {}\nexport class Launcher {}\nconst launchFast = (x) => x;");
  await put("src/config.rs", "pub(crate) async fn launch() {}\npub struct LaunchConfig {}");
  await put("src/load.py", "class LaunchConfig:\n    async def launch(self):\n        pass");
  await put("docs/main.ts.backup", "function launch() {}");
  await put("src/main.test.ts", "const main = (x) => x;");
  const result = await index.search({query:"launch", kind:"symbol"});
  assert.deepEqual(result.hits.filter(h=>h.name==="launch").map(h=>[h.path,h.line]), [
    ["src/config.rs",1],["src/load.py",2],["src/main.ts",2],
  ]);
  assert.ok(result.hits.some(h=>h.name==="launchFast"&&h.symbolKind==="function"));
  assert.ok(!result.hits.some(h=>h.path.startsWith("docs/")));
  assert.equal(result.stats.files,5);
  assert.equal(result.stats.read,4);
  assert.equal(result.truncated,false);
  const files=await index.search({query:"main.ts",kind:"file"});
  assert.equal(files.hits[0].path,"src/main.ts");
  assert.equal(files.stats.read,0);
  assert.equal(files.stats.bytesRead,0);
  assert.deepEqual(files.hits.map(h=>h.path),["src/main.ts","docs/main.ts.backup"]);
});
test("incremental refresh reuses unchanged entries and invalidates edits/deletes/renames", async t => {
  const { root, index, put } = await fixture(t);
  await put("a.ts","function alpha() {}");
  await put("b.ts","function alpha() {}");
  let r=await index.search({query:"alpha",kind:"symbol"});
  assert.equal(r.stats.read,2);
  const initialBytes=r.stats.bytesRead;
  r=await index.search({query:"alpha",kind:"symbol"});
  assert.equal(r.stats.reused,2);
  assert.equal(r.stats.read,0);
  assert.equal(r.stats.bytesRead,0);
  assert.equal(r.hits.length,2);
  let original=await stat(path.join(root,"a.ts"));
  // Same-size rewrite, restored mtime. ctime still changes.
  await new Promise(resolve=>setTimeout(resolve,10));
  await put("a.ts","function bravo() {}");
  await utimes(path.join(root,"a.ts"),original.atime,original.mtime);
  await rename(path.join(root,"b.ts"),path.join(root,"renamed.ts"));
  r=await index.search({query:"alpha",kind:"symbol"});
  assert.deepEqual(r.hits.map(h=>h.path),["renamed.ts"]);
  assert.equal(r.stats.read,2);
  assert.equal(r.stats.bytesRead,initialBytes);
  await rm(path.join(root,"renamed.ts"));
  r=await index.search({query:"bravo",kind:"symbol"});
  assert.deepEqual(r.hits.map(h=>h.path),["a.ts"]);
  assert.equal(r.stats.reused,1);
  r=await index.search({query:"alpha",kind:"symbol"});
  assert.deepEqual(r.hits,[]);
});
test("index adheres to workspace path policy, regular file guards and scope", async t => {
  const {root,index,put}=await fixture(t);
  await put("src/allowed.ts","function target() {}");
  await put(".env","function target() {}");
  await put("secrets/config.ts","function target() {}");
  await put("src/credentials.json","function target() {}");
  await put("src/token.key","function target() {}");
  await put("src/abc\u202edef.ts","function target() {}");
  await put("src/binary.ts",Buffer.from([0xff,0]));
  await put("src/oversize.ts","a".repeat(INDEX_LIMITS.fileBytes+1));
  await put("private.ts","function target() {}");
  if (process.platform !== "win32") {
    await link(path.join(root,"private.ts"),path.join(root,"src","alias.ts"));
    await symlink(path.join(root,"src","allowed.ts"),path.join(root,"src","link.ts"));
    await symlink(root,path.join(root,"src","escape"));
  }
  const r=await index.search({query:"target",kind:"symbol",directory:"src"});
  assert.deepEqual(r.hits.map(h=>h.path),["src/allowed.ts"]);
  assert.equal(r.truncated,true);
  const files=await index.search({query:"src",kind:"file"});
  assert.ok(!files.hits.some(h=>/(alias|link|escape|token|credentials|abc)/u.test(h.path)));
  assert.equal(files.stats.read,0);
  await assert.rejects(index.search({query:"target",directory:"../outside"}),/Unsafe project-relative path/);
  await assert.rejects(index.search({query:"target",directory:".git"}),/Unsafe project-relative path/);
});
test("candidate names and output are capped; unsupported files are filename-only", async t=>{
  const {index,put}=await fixture(t);
  await put("huge.ts",Array.from({length:INDEX_LIMITS.symbolsPerFile+5},(_,i)=>"function common"+i+"() {}").join("\n"));
  await put("common.md","function commonFake() {}");
  const result=await index.search({query:"common",kind:"all",limit:5});
  assert.equal(result.hits.length,5);
  assert.ok(result.hits.some(h=>h.kind==="file"&&h.path==="common.md"));
  assert.equal(result.stats.symbols,INDEX_LIMITS.symbolsPerFile);
  assert.equal(result.truncated,true);
  assert.ok(!result.hits.some(h=>h.name==="commonFake"));
  for (const query of ["","   ","\u001b[31m","a\nb","x".repeat(1025)]) await assert.rejects(index.search({query}),/Invalid repository query/);
  for (const limit of [0,INDEX_LIMITS.hits+1,1.5]) await assert.rejects(index.search({query:"common",limit}),/Invalid repository query options/);
  await assert.rejects(index.search({query:"common",kind:"regex"}),/Invalid repository query options/);
});
test("cancellation discards unfinished refresh and retains existing cache", async t=>{
  const {workspace,index,put}=await fixture(t);
  await put("a.ts","function item() {}");
  await index.search({query:"item",kind:"symbol"});
  const before=new AbortController();
  before.abort();
  await assert.rejects(index.search({query:"item"},before.signal),/cancelled/);
  await put("b.ts","function item() {}");
  const during=new AbortController();
  const original=workspace.read.bind(workspace);
  workspace.read=async (...args)=>{
    const text=await original(...args);
    if(args[0]==="b.ts") during.abort();
    return text;
  };
  await assert.rejects(index.search({query:"item",kind:"symbol"},during.signal),/cancelled/);
  workspace.read=original;
  const after=await index.search({query:"item",kind:"symbol"});
  assert.equal(after.stats.reused,1);
  assert.equal(after.stats.read,1);
  assert.equal(after.hits.length,2);
});
test("sample declarations across supported languages are lexical hints, not parsing",async t=>{
  const {index,put}=await fixture(t);
  for(const [p,source] of Object.entries({
    "a.go":"func (x *Counter) target() {}\nfunc targetTwo() {}",
    "b.cpp":"/*\nint targetIgnored() {}\n*/\nint target() { return 0; }",
    "c.java":"public class TargetClass {}",
    "d.swift":"public func target() {}",
    "e.kt":"suspend fun target() {}",
    "f.ps1":"function target-shell {}",
    "g.sql":"CREATE PROCEDURE target()",
    "h.lua":"local function target()",
    "i.sh":"target() { true; }",
  })) await put(p,source);
  const result=await index.search({query:"target",kind:"symbol"});
  assert.equal(result.hits.length,10);
  assert.ok(!result.hits.some(h=>h.name==="targetIgnored"));
});
test("content budget limits cold symbol reads without preventing a warm refresh", async t=>{
  const {index,put}=await fixture(t);
  const source="function budgetTarget() {}\n"+" ".repeat(120*1024);
  const count=Math.ceil(INDEX_LIMITS.readBytes/Buffer.byteLength(source))+2;
  for(let i=0;i<count;i++) await put("src/f"+String(i).padStart(3,"0")+".ts",source);
  const cold=await index.search({query:"budgetTarget",kind:"symbol",limit:INDEX_LIMITS.hits});
  assert.equal(cold.stats.files,count);
  assert.ok(cold.stats.bytesRead<=INDEX_LIMITS.readBytes);
  assert.ok(cold.stats.read<count);
  assert.equal(cold.truncated,true);
  const warm=await index.search({query:"budgetTarget",kind:"symbol",limit:INDEX_LIMITS.hits});
  assert.equal(warm.stats.reused,cold.stats.read);
  assert.equal(warm.stats.read,count-cold.stats.read);
  assert.equal(warm.hits.length,count);
  assert.ok(warm.stats.bytesRead<INDEX_LIMITS.readBytes);
  assert.equal(warm.truncated,false);
});
