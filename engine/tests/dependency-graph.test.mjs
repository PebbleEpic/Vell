import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,rm,symlink,link,utimes,stat,rename} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {Workspace} from "../dist/tools/workspace.js";
import {DependencyGraph,invokeDependencies,dependencySchemas,DEPENDENCY_LIMITS} from "../dist/tools/dependency-graph.js";
async function fixture(t,files={}){
  const root=await mkdtemp(path.join(os.tmpdir(),"vell-deps-"));t.after(()=>rm(root,{recursive:true,force:true}));
  const put=async(p,text)=>{const absolute=path.join(root,p);await mkdir(path.dirname(absolute),{recursive:true});await writeFile(absolute,text);};
  for(const [p,text] of Object.entries(files))await put(p,text);
  const workspace=await Workspace.create(root);return {root,workspace,graph:new DependencyGraph(workspace),put};
}
const direct=(graph,p,extra={})=>graph.query({path:p,direction:"dependencies",...extra});
const invoke=(w,args,approve=async()=>true,signal)=>invokeDependencies(w,{id:"deps",name:"repository_dependencies",arguments:JSON.stringify(args)},approve,s=>s,signal);

test("static TS import, re-export, side effects, index target and actual one-based line evidence",async t=>{
  const {graph}=await fixture(t,{
    "src/main.ts":"import type {T} from './types.js';\nimport './setup';\nexport {x} from './lib/index.ts';\nexport * from './lib';\nimport data from '../data.json';\n",
    "src/types.ts":"export type T=string;","src/setup.ts":"export {};","src/lib/index.ts":"export const x=1;","data.json":"{}"
  });
  const r=await direct(graph,"src/main.ts");assert.equal(r.truncated,false);
  assert.deepEqual(r.dependencies.map(e=>[e.kind,e.line,e.to]),[
    ["import",1,"src/types.ts"],["import",2,"src/setup.ts"],["re-export",3,"src/lib/index.ts"],["re-export",4,"src/lib/index.ts"],["import",5,"data.json"]
  ]);
  assert.match(r.dependencies[0].method,/TypeScript/);
  assert.equal(r.stats.resolved,5);
});
test("comments, strings, template interpolation text, regex and JSX do not produce fake dependency edges",async t=>{
  const {graph}=await fixture(t,{
    "app.tsx": [
      "// import './fake0';",
      "/* multi\n export * from './fake1'; */",
      'const s = "import(\\\"./fake2\\\")";',
      "const t = `require('./fake3') ${`nested import('./fake4')`}`;",
      "const rx = /require\\(['\"]fake5['\"]\\)/;",
      "if (true) /import\\(['\"]fake6['\"]\\)/.test('');",
      "const jsx = <div>import('./fake7')<span>require('./fake8')</span>{`import('./fake9')`}</div>;",
      "const Fragment=()=> <><div>import('./fake10')</div></>;",
      "import './actual';",
      "const lazy = import('./actual');",
    ].join("\n"),
    "actual.ts":"export {};",
  });
  const r=await direct(graph,"app.tsx");
  assert.deepEqual(r.dependencies.map(e=>[e.kind,e.specifier,e.to]),[["import","./actual","actual.ts"],["dynamic-import","./actual","actual.ts"]]);
  assert.equal(r.dependencies.some(e=>JSON.stringify(e).includes("fake")),false);
});
test("dynamic literal imports/require resolve; computed arguments do not fake resolved edges",async t=>{
  const {graph}=await fixture(t,{
    "main.js":"const one=require('./module');\nconst two=import('./module.js');\nconst three=import(`./module.js`);\nconst four=require('./'+name);\nconst five=import(`./${name}.js`);\nobj.require('./bad');\nimport.meta.url;\nimport pkg from 'pkg';",
    "module.js":"exports.x=1;"
  });
  const r=await direct(graph,"main.js");assert.deepEqual(r.dependencies.map(e=>e.resolution),["resolved","resolved","resolved","dynamic","dynamic","external"]);
  assert.equal(r.dependencies[3].specifier,null);assert.equal(r.dependencies[4].to,undefined);
});
test("multiple viable target candidates are ambiguous, unresolved is explicit, unsafe escapes are not traversed",async t=>{
  const {graph}=await fixture(t,{
    "src/main.ts":"import './same';\nimport './missing';\nimport '../../../outside';\nimport '/etc/passwd';\nimport 'https://user:password@host.invalid/hidden';\nimport './encoded\\u002ejs';",
    "src/same.ts":"", "src/same.js":""
  });
  const r=await direct(graph,"src/main.ts");
  assert.deepEqual(r.dependencies.map(e=>e.resolution),["ambiguous","unresolved","unsafe","unsafe","external","unsupported"]);
  assert.deepEqual(r.dependencies[0].candidates,["src/same.ts","src/same.js"]);
  assert.equal(r.dependencies[0].to,undefined);assert.doesNotMatch(JSON.stringify(r),/user:password|\/etc\/passwd|outside/);
});
test("reverse dependency and transitive change impact retain shortest depth and source evidence, handle cycles",async t=>{
  const {graph}=await fixture(t,{
    "a.ts":"import './b';","b.ts":"import './c';\nimport './a';","c.ts":"export const val=1;","d.ts":"import './a';","other.ts":"import './missing';"
  });
  const reverse=await graph.query({path:"c.ts",direction:"dependents"});
  assert.deepEqual(reverse.dependents.map(e=>[e.from,e.line]),[["b.ts",1]]);
  const impact=await graph.query({path:"c.ts",direction:"impact",depth:4});
  assert.deepEqual(impact.impact.map(e=>[e.path,e.depth,e.via.to]),[["b.ts",1,"c.ts"],["a.ts",2,"b.ts"],["d.ts",3,"a.ts"]]);
  assert.deepEqual((await graph.query({path:"c.ts",direction:"impact",depth:1})).impact.map(e=>e.path),["b.ts"]);
});
test("incremental cache reuses unchanged sources; re-resolves added/removed destination without source reread",async t=>{
  const {graph,put,root}=await fixture(t,{"a.ts":"import './b';","c.ts":"import './a';"});
  const first=await direct(graph,"a.ts");assert.equal(first.stats.read,2);assert.equal(first.dependencies[0].resolution,"unresolved");
  await put("b.ts","export const b=1;");
  const second=await direct(graph,"a.ts");assert.equal(second.stats.read,1);assert.equal(second.stats.reused,2);assert.equal(second.dependencies[0].to,"b.ts");
  await rename(path.join(root,"b.ts"),path.join(root,"renamed.ts"));
  const third=await direct(graph,"a.ts");assert.equal(third.stats.reused,2);assert.equal(third.dependencies[0].resolution,"unresolved");
  const cached=await direct(graph,"a.ts");assert.equal(cached.stats.read,0);assert.equal(cached.stats.reused,3);
});
test("same-size source modification even with restored mtime invalidates cached lexical edges",async t=>{
  const {graph,put,root}=await fixture(t,{"a.js":"import './b';","b.js":"","c.js":""});
  const first=await direct(graph,"a.js");assert.equal(first.dependencies[0].to,"b.js");
  const before=await stat(path.join(root,"a.js"));
  await new Promise(r=>setTimeout(r,15));
  await put("a.js","import './c';");await utimes(path.join(root,"a.js"),before.atime,before.mtime);
  const second=await direct(graph,"a.js");assert.equal(second.dependencies[0].to,"c.js");assert.equal(second.stats.read,1);assert.equal(second.stats.reused,2);
});
test("workspace scopes, hardlinks/symlinks and traversal are rejected; no outside content leaks",async t=>{
  const {graph,put,root}=await fixture(t,{"src/main.js":"import './symlink';\nimport './hard';\nimport '../other';","other.js":"export {};","src/real.js":"export {};"});
  if(process.platform!=="win32"){
    await symlink(path.join(root,"other.js"),path.join(root,"src/symlink.js"));
    await link(path.join(root,"src/real.js"),path.join(root,"src/hard.js"));
    await assert.rejects(direct(graph,"src/hard.js"));
    await assert.rejects(direct(graph,"src/symlink.js"));
  }
  const r=await direct(graph,"src/main.js",{directory:"src"});
  assert.equal(r.dependencies.every(e=>e.resolution==="unresolved"),true);
  await assert.rejects(direct(graph,"../outside.js"));
  await assert.rejects(direct(graph,"other.js",{directory:"src"}));
});
test("Python relative module declarations with multiline import, absolute imports left unresolved as external",async t=>{
  const {graph}=await fixture(t,{
    "pkg/main.py":"# from .fake import x\n'''\nfrom .fake2 import y\n'''\nfrom .util import thing\nfrom . import (\n  sibling,\n  nested as alias,\n)\nfrom ..outside import z\nimport json, os.path as p\n",
    "pkg/util.py":"thing=1","pkg/sibling.py":"","pkg/nested/__init__.py":"","outside.py":""
  });
  const r=await direct(graph,"pkg/main.py");
  assert.deepEqual(r.dependencies.map(e=>[e.specifier,e.to??null,e.resolution]),[
    [".util","pkg/util.py","resolved"],[".sibling","pkg/sibling.py","resolved"],[".nested","pkg/nested/__init__.py","resolved"],["..outside","outside.py","resolved"],["json",null,"external"],["os.path",null,"external"]
  ]);
});
test("Rust top-level out-of-line mod candidates, comments and raw literals opaque, path attribute unsupported",async t=>{
  const {graph}=await fixture(t,{
    "src/lib.rs":"// mod fake;\n/* nested /* mod fake2; */ mod fake3; */\nconst S:&str=r#\"mod fake4;\"#;\npub mod a;\nmod b;\n#[path=\"alt.rs\"] mod c;\nmod inline { mod inner; }\n",
    "src/a.rs":"mod nested;","src/a/nested.rs":"","src/b/mod.rs":"","src/alt.rs":"","src/c.rs":""
  });
  const r=await direct(graph,"src/lib.rs");assert.deepEqual(r.dependencies.map(e=>[e.specifier,e.to??null,e.resolution]),[["a","src/a.rs","resolved"],["b","src/b/mod.rs","resolved"],["c",null,"unsupported"]]);
  const nested=await direct(graph,"src/a.rs");assert.equal(nested.dependencies[0].to,"src/a/nested.rs");
});
test("read, per-file and result caps are honest; large source is skipped without parsing",async t=>{
  const {graph}=await fixture(t,{
    "a.js":Array.from({length:DEPENDENCY_LIMITS.refsPerFile+10},(_,i)=>"import './m"+i+"';").join("\n"),
    "huge.js":"x".repeat(DEPENDENCY_LIMITS.fileBytes+1)
  });
  const r=await direct(graph,"a.js",{limit:3});assert.equal(r.dependencies.length,3);assert.equal(r.truncated,true);assert.equal(r.stats.truncated,true);
  assert.equal(r.stats.references,DEPENDENCY_LIMITS.refsPerFile);assert.equal(r.stats.read,1);
});
test("tool schema, approval, cancellation and malformed options fail closed",async t=>{
  const {workspace}=await fixture(t,{"a.ts":"import './b';","b.ts":""});
  assert.equal(dependencySchemas[0].name,"repository_dependencies");
  let approvals=0;
  const denied=await invoke(workspace,{path:"a.ts"},async()=>{approvals++;return false;});assert.equal(denied.status,"denied");assert.equal(approvals,1);
  assert.equal((await invoke(workspace,{path:"a.ts",direction:"bad"})).status,"error");
  const r=await invoke(workspace,{path:"a.ts"},async()=>{approvals++;return true;});assert.equal(r.status,"ok",r.content);assert.equal(JSON.parse(r.content).dependencies[0].to,"b.ts");assert.equal(approvals,2);
  const controller=new AbortController();
  assert.equal((await invoke(workspace,{path:"a.ts"},async()=>{controller.abort();return true;},controller.signal)).status,"cancelled");
});
test("root directory index, trailing slash and Unicode identifiers are handled without fake imports",async t=>{
  const {graph}=await fixture(t,{
    "src/main.tsx":"import '../';\nimport './lib/';\nconst différrequire=()=>0;\ndifférrequire('./fake');\nconst objet={require(value){return value}};\nconst value=2 / /import\\(['\"]fake['\"]\\)/.test('');\nconst legit=require('./lib/');",
    "index.ts":"","src/lib/index.ts":""
  });
  const r=await direct(graph,"src/main.tsx");
  assert.deepEqual(r.dependencies.map(e=>[e.kind,e.to]),[["import","index.ts"],["import","src/lib/index.ts"],["require","src/lib/index.ts"]]);
});
