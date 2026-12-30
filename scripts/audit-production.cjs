#!/usr/bin/env node
"use strict";
/*
 * Metadata-only production source inventory. Does not execute scanned modules.
 * Run after build: node scripts/audit-production.cjs --archive-inventory PATH
 * Archive import inventory is optional and never copied verbatim.
 */
const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto"),moduleApi=require("node:module");
const root=path.resolve(__dirname,"..");
const ts=require(path.join(root,"engine/node_modules/typescript"));
const argv=process.argv.slice(2),arg=(k)=>{const i=argv.indexOf(k);return i>=0?argv[i+1]:undefined};
const out=path.resolve(arg("--out")||path.join(root,"reports"));
const packageListArg=arg("--package-list");
const privateOut=arg("--private-out")?path.resolve(arg("--private-out")):null;
if(privateOut&&(privateOut===root||privateOut.startsWith(root+path.sep)))throw Error("--private-out must be outside public candidate root");
const norm=s=>s.replace(/\\/g,"/");
const rel=s=>norm(path.relative(root,s));
const digest=b=>crypto.createHash("sha256").update(b).digest("hex");
const json=p=>JSON.parse(fs.readFileSync(p,"utf8"));
const maybeJSON=p=>{try{return json(p)}catch{return null}};
const archive=arg("--archive-inventory")?json(path.resolve(arg("--archive-inventory"))):privateOut?maybeJSON(path.join(privateOut,"archive-file-inventory.json")):null;
const prior=arg("--archive-graph")?json(path.resolve(arg("--archive-graph"))):privateOut?maybeJSON(path.join(privateOut,"archive-dependency-metadata.json")):null;
const packageListRaw=packageListArg?json(path.resolve(packageListArg)):null;
const packageList=packageListRaw?new Set(Array.isArray(packageListRaw)?packageListRaw:Array.isArray(packageListRaw.files)?packageListRaw.files:Object.keys(packageListRaw.files||{})):null;
if(packageList&&[...packageList].some(p=>typeof p!=="string"||!p||path.isAbsolute(p)||p.split("/").includes("..")||p.includes("\\")))throw Error("Invalid package candidate path");
const oldFiles=new Map((archive?.files||[]).map(x=>[x.path,x]));
const oldPathSet=new Set(oldFiles.keys());
const oldHashes=new Set([...oldFiles.values()].map(x=>x.sha256));
const excludedDirectories=new Set(["node_modules",".git","__pycache__",".npm-audit-cache"]);
const excludedRoots=["evidence","screenshots","benchmarks/raw-results","reports"];
const excluded=[], symlinks=[], files=[];
function countExcluded(d){let regularFiles=0,bytes=0,links=0,unreadable=0;const stack=[d];while(stack.length){const dir=stack.pop();try{for(const e of fs.readdirSync(dir,{withFileTypes:true})){const f=path.join(dir,e.name);if(e.isSymbolicLink())links++;else if(e.isDirectory())stack.push(f);else if(e.isFile()){regularFiles++;try{bytes+=fs.statSync(f).size}catch{unreadable++}}}}catch{unreadable++}}return {regularFiles,bytes,links,unreadable}};
const extensionRE=/\.(?:[cm]?[jt]s|[jt]sx)$/i;
function walk(d){
 for(const entry of fs.readdirSync(d,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name,"en"))){
 const f=path.join(d,entry.name),r=rel(f);
 if(entry.isSymbolicLink()){symlinks.push({path:r,classification:"excluded-symlink",action:"do not materialize or follow"});continue}
 if(entry.isDirectory()&&(excludedDirectories.has(entry.name)||excludedRoots.includes(r))){excluded.push({path:r,reason:entry.name==="node_modules"?"installed packages; lockfile inventory separate":r==="reports"?"generated audit reports, excluded to avoid self-hash recursion":"designated evidence/output or cache",...countExcluded(f)});continue}
 if(entry.isDirectory()){walk(f);continue}
 if(!entry.isFile()){excluded.push({path:r,reason:"non-regular object; packaging must refuse"});continue}
 const b=fs.readFileSync(f);files.push({path:r,bytes:b.length,sha256:digest(b),lines:extensionRE.test(r)||/\.(py|sh|ps1|cmd|blood|md|json|toml|svg|txt)$/i.test(r)?b.toString("utf8").split(/\r\n|\n|\r/).length-Number(b.length===0||/[\r\n]$/.test(b.toString("utf8"))):null});
 }
}
walk(root);
const all=new Map(files.map(f=>[f.path,f]));
const metaFiles=files.filter(x=>/^dist\/[^/]*build\.json$/.test(x.path));
const bundleInputs=new Set(),metaExternal=[],archiveMetaInputs=new Set();
for(const f of metaFiles){const m=maybeJSON(path.join(root,f.path));for(const k of Object.keys(m?.inputs||{})){const n=norm(k);const rp=n.startsWith(root+"/")?rel(n):n;if(oldPathSet.has(rp))archiveMetaInputs.add(rp);if(all.has(rp))bundleInputs.add(rp);}
 for(const [k,v] of Object.entries(m?.outputs||{}))for(const i of v.imports||[])if(i.external)metaExternal.push({output:norm(k),specifier:safeSpecifier(i.path),kind:i.kind});
}
const builtins=new Set(moduleApi.builtinModules.flatMap(x=>[x,x.replace(/^node:/,"")]));
const manifests=files.filter(f=>/(?:^|\/)package\.json$/.test(f.path)&&!oldPathSet.has(f.path)).map(f=>maybeJSON(path.join(root,f.path))).filter(Boolean);
const locks=files.filter(f=>/(?:^|\/)package-lock\.json$/.test(f.path)&&!oldPathSet.has(f.path)).map(f=>maybeJSON(path.join(root,f.path))).filter(Boolean);
const dependencies=new Map();
for(const m of manifests)for(const field of ["dependencies","devDependencies","optionalDependencies","peerDependencies"])for(const [name,range] of Object.entries(m[field]||{})){if(!dependencies.has(name))dependencies.set(name,{ranges:[],lockVersions:[]});dependencies.get(name).ranges.push(String(range));}
for(const l of locks)for(const [k,v] of Object.entries(l.packages||{})){if(!k)continue;const name=k.split("node_modules/").at(-1);if(!name)continue;if(!dependencies.has(name))dependencies.set(name,{ranges:[],lockVersions:[]});let d=dependencies.get(name);if(v.version&&!d.lockVersions.includes(v.version))d.lockVersions.push(v.version);}
function lockInventory(lockFile){
 const lock=maybeJSON(path.join(root,lockFile)),pkgs=lock?.packages||{},top=pkgs[""]||{};
 function resolveLock(from,name){
  let base=from;
  while(true){const candidate=(base?base+"/":"")+"node_modules/"+name;if(Object.hasOwn(pkgs,candidate))return candidate;
   if(!base)break;const marker=base.lastIndexOf("/node_modules/");base=marker>=0?base.slice(0,marker):"";
  }
  return null;
 }
 function closureFor(roots){
  const seen=new Set(),todo=[],missing=[],edges=[];
  function edge(from,name,kind,optional){const target=resolveLock(from,name);if(target){edges.push({from,name,kind,optional,to:target});todo.push(target)}else missing.push({from,name,kind,optional});}
  for(const [name,kind,optional] of roots)edge("",name,kind,optional);
  while(todo.length){
   const p=todo.pop();if(seen.has(p))continue;seen.add(p);const v=pkgs[p]||{};
   for(const name of Object.keys(v.dependencies||{}))if(!Object.hasOwn(v.optionalDependencies||{},name))edge(p,name,"dependency",false);
   for(const name of Object.keys(v.optionalDependencies||{}))edge(p,name,"optionalDependency",true);
   for(const name of Object.keys(v.peerDependencies||{}))edge(p,name,"peerDependency",!!v.peerDependenciesMeta?.[name]?.optional);
  }
  return {packages:[...seen].sort(),edges,missing};
 }
 const roots=Object.keys(top.dependencies||{}).filter(k=>!Object.hasOwn(top.optionalDependencies||{},k)).map(k=>[k,"dependency",false]);
 roots.push(...Object.keys(top.optionalDependencies||{}).map(k=>[k,"optionalDependency",true]));
 return {lockFile,recordCount:Object.keys(pkgs).filter(Boolean).length,records:Object.entries(pkgs).filter(([p])=>p).map(([p,v])=>({path:p,version:v.version||null,license:v.license||null,integrity:v.integrity||null,dev:!!v.dev,optional:!!v.optional,os:v.os||null,cpu:v.cpu||null})),runtimeDependencyClosure:closureFor(roots),inkDependencyClosure:top.dependencies?.ink?closureFor([["ink","dependency",false]]):null};
}
const lockInventoryRecords=files.filter(f=>/(?:^|\/)package-lock\.json$/.test(f.path)&&!oldPathSet.has(f.path)).map(f=>lockInventory(f.path));
function safeSpecifier(s){if(typeof s!=="string")return "[dynamic]";
 // Only conventional package/local path characters are published. Nothing
 // that looks like a URL, credential or arbitrary private literal is emitted.
 return s.length<=240&&/^[A-Za-z0-9@._/:-]+$/.test(s)&&!/(?:https?:|file:|\b(?:token|secret|password|api[-_]?key)=)/i.test(s)?s:"[redacted-specifier]";
}
function candidates(p){const out=[p];if(/\.[cm]?js$/.test(p)){const base=p.replace(/\.[cm]?js$/,"");out.push(base+".ts",base+".tsx",base+".mts",base+".cts",base+".jsx")}if(!path.extname(p))out.push(...[".ts",".tsx",".mts",".cts",".js",".mjs",".cjs",".jsx",".json"].map(e=>p+e),...[".ts",".tsx",".js",".mjs",".cjs",".json"].map(e=>p+"/index"+e));return [...new Set(out)]}
function resolve(from,spec){
 if(spec===null)return {type:"computed",target:null};
 const safe=safeSpecifier(spec);
 if(builtins.has(spec.replace(/^node:/,""))||spec.startsWith("node:"))return {type:"builtin",target:safe};
 let p=null;
 if(spec.startsWith("."))p=norm(path.posix.normalize(path.posix.join(path.posix.dirname(from),spec)));
 else if(spec.startsWith("src/"))p=spec;
 else if(spec.startsWith("@vell-engine/"))p="engine/dist/"+spec.slice("@vell-engine/".length)+".js";
 else if(spec.startsWith("@vell/engine/"))p="engine/dist/"+spec.slice("@vell/engine/".length)+".js";
 if(p!==null){
  const nodeModules=p.match(/(?:^|\/)node_modules\/(@[^/]+\/[^/]+|[^/]+)/);if(nodeModules&&dependencies.has(nodeModules[1]))return {type:"external-lock-or-manifest",target:nodeModules[1],specifier:"[local installed package path]"};
  const found=candidates(p).find(x=>all.has(x));
  if(found)return {type:"local",target:found};
  return {type:"unresolved-local",target:safeSpecifier(p),specifier:safe};
 }
 if(/^(?:[a-zA-Z0-9._-]+|@[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+)(?:\/[^:]*)?$/.test(spec)){
  const name=spec.startsWith("@")?spec.split("/").slice(0,2).join("/"):spec.split("/")[0];
  return {type:dependencies.has(name)?"external-lock-or-manifest":"undeclared-external",target:safeSpecifier(name),specifier:safe};
 }
 return {type:"unresolved-special",target:safe};
}
function testFile(r){return /^(?:tests|engine\/tests)\//.test(r)||/\.test\.[^.]+$/.test(r)}
function generated(r){return /^(?:dist|engine\/dist)\//.test(r)||r==="SHA256SUMS.txt"||r==="engine/native/bin/SHA256"}
const graph=[],parseDiagnostics=[];
function collect(file){
 const r=file.path,body=fs.readFileSync(path.join(root,r),"utf8");
 const sf=ts.createSourceFile(r,body,ts.ScriptTarget.Latest,true,r.endsWith(".tsx")?ts.ScriptKind.TSX:r.endsWith(".jsx")?ts.ScriptKind.JSX:undefined);
 for(const d of sf.parseDiagnostics||[]){const line=sf.getLineAndCharacterOfPosition(d.start||0).line+1;parseDiagnostics.push({file:r,line,code:d.code});}
 const edges=[];
 function add(n,s,kind,typeOnly=false){const value=s&&ts.isStringLiteralLike(s)?s.text:null;const line=sf.getLineAndCharacterOfPosition(n.getStart(sf)).line+1;edges.push({kind,typeOnly,line,...resolve(r,value)});}
 function visit(n){
  if(ts.isImportDeclaration(n)&&n.moduleSpecifier){const c=n.importClause, bindings=c?.namedBindings;const allNamedTypes=!!c&&!c.name&&bindings&&ts.isNamedImports(bindings)&&bindings.elements.length>0&&bindings.elements.every(e=>e.isTypeOnly);add(n,n.moduleSpecifier,"import",!!c?.isTypeOnly||!!allNamedTypes);}
  else if(ts.isExportDeclaration(n)&&n.moduleSpecifier){const c=n.exportClause;const allNamedTypes=c&&ts.isNamedExports(c)&&c.elements.length>0&&c.elements.every(e=>e.isTypeOnly);add(n,n.moduleSpecifier,"re-export",!!n.isTypeOnly||!!allNamedTypes);}
  else if(ts.isImportEqualsDeclaration(n)&&ts.isExternalModuleReference(n.moduleReference))add(n,n.moduleReference.expression,"import-equals",!!n.isTypeOnly);
  else if(ts.isImportTypeNode(n)&&ts.isLiteralTypeNode(n.argument))add(n,n.argument.literal,"import-type",true);
  else if(ts.isCallExpression(n)){
   if(n.expression.kind===ts.SyntaxKind.ImportKeyword)add(n,n.arguments[0],"dynamic-import");
   else if(ts.isIdentifier(n.expression)&&n.expression.text==="require")add(n,n.arguments[0],"require");
  }
  ts.forEachChild(n,visit);
 }
 visit(sf);graph.push({file:r,edges,parseErrorCount:(sf.parseDiagnostics||[]).length});
}
for(const f of files)if(extensionRE.test(f.path)&&!generated(f.path)&&!oldPathSet.has(f.path))collect(f);
const graphMap=new Map(graph.map(x=>[x.file,x]));
const codeRoots=new Set([...bundleInputs,...["launch.mjs","build.mjs","src/vell/main.tsx","engine/src/cli/main.ts","engine/src/cli/config-command.ts","vell","vell.cmd","install.cmd","scripts/install.mjs"].filter(x=>all.has(x))]);
for(const r of graphMap.keys())if(/^engine\/src\/cli\/main\.[jt]s$/.test(r))codeRoots.add(r);
const generatedMappings={};for(const f of files)if(/^engine\/dist\/.+\.js$/.test(f.path)){const q=f.path.replace("engine/dist/","engine/src/").replace(/\.js$/,".ts");if(all.has(q))generatedMappings[f.path]=q;}
function closure(roots){let seen=new Set(),work=[...roots];while(work.length){const p=work.pop();if(seen.has(p))continue;seen.add(p);if(generatedMappings[p])work.push(generatedMappings[p]);for(const e of graphMap.get(p)?.edges||[])if(e.type==="local"&&!e.typeOnly&&!seen.has(e.target))work.push(e.target);}
 return seen;
}
const runtimeClosure=closure(codeRoots),testClosure=closure([...all.keys()].filter(testFile));
const byTest=new Map();for(const t of graphMap.keys())if(testFile(t))for(const q of closure([t])){if(q===t)continue;const refs=byTest.get(q)||[];if(refs.length<100)refs.push(t);byTest.set(q,refs)}
// Tarjan SCC; graph contains only literal resolved local runtime imports.
function scc(nodes){const by=new Map(nodes.map(n=>[n.file,n])),index=new Map(),low=new Map(),stack=[],on=new Set(),results=[];let seq=0;
 function visit(v){index.set(v,seq);low.set(v,seq++);stack.push(v);on.add(v);
  for(const e of by.get(v)?.edges||[]){const w=e.target;if(e.type!=="local"||e.typeOnly||!by.has(w))continue;if(!index.has(w)){visit(w);low.set(v,Math.min(low.get(v),low.get(w)))}else if(on.has(w))low.set(v,Math.min(low.get(v),index.get(w)))}
  if(low.get(v)===index.get(v)){let comp=[],w;do{w=stack.pop();on.delete(w);comp.push(w)}while(w!==v);if(comp.length>1||(by.get(v)?.edges||[]).some(e=>e.type==="local"&&!e.typeOnly&&e.target===v))results.push(comp.sort())}
 }
 for(const v of by.keys())if(!index.has(v))visit(v);return results.sort((a,b)=>b.length-a.length||a[0].localeCompare(b[0]));
}
const t3Files=new Set(["engine/src/external/t3-interop.ts"]);
const classify=f=>{
 const r=f.path;
 if(oldPathSet.has(r)||oldHashes.has(f.sha256))return ["archived-unverified-source-present","private supplied archive path, rights unverified","remove from public distribution"];
 if(generated(r))return ["generated-output","derived build/checksum; input provenance determines eligibility","rebuild clean and verify artifact"];
 if(/^engine\/vendor\//.test(r))return ["third-party-vendored","tiktoken/base64-js pinned vendor or accompanying license/data","retain verified license and integrity"];
 if(/^engine\/native\/bin\//.test(r))return ["generated-native-artifact","compiled Blood program with third-party runtime components","verify exact hash, rebuild provenance, platform scope"];
 if(/^notices\/|^engine\/notices\//.test(r))return ["third-party-notice","license/notice records","retain relevant obligations"];
 if(testFile(r))return ["test-or-fixture","project tests/fixtures; static inspection not execution","retain applicable tests; review fixture provenance"];
 if(/^benchmarks\//.test(r))return ["benchmark-or-methodology","project measurement tooling/historical report","keep if relevant; remove private evidence"];
 if(/^docs\/|\.md$/i.test(r))return ["documentation","project documentation; quote/citation provenance reviewed separately","retain/revise stale claims"];
 if(/(?:^|\/)package(?:-lock)?\.json$|(?:^|\/)tsconfig\.json$/.test(r))return ["manifest-or-lock","dependency/build configuration","verify dependencies, no execution of scripts by audit"];
 if(/^assets\//.test(r))return ["project-asset","Vell project asset; separate authorship/rights review","retain if rights documented"];
 if(/^examples\//.test(r))return ["example-data","project examples, not runtime modules","retain after content review"];
 if(/^engine\/native\//.test(r))return ["optional-native-source","project Blood source / optional helper build","retain if compiler pin and notice chain verified"];
 if(r===".gitignore")return ["repo-configuration","project Git ignore rules","retain; exclude generated outputs and local secrets"];
 if(r==="LICENSE")return ["project-license-notice","first-party license selection separate from third-party terms","retain and review owner authorization"];
 if(/^\.github\/workflows\//.test(r))return ["ci-configuration","project CI workflow","review pinned versions, permissions and CI execution evidence"];
 if(r==="src/vell/smoke.tsx")return ["build-smoke-entry","explicit optional smoke bundler entry","retain and run smoke build/terminal test"];
 if(/^release\/windows\//.test(r))return ["build-or-launch-tooling","native Windows launcher and installer","review and verify Windows CI"];
 if(/^scripts\//.test(r)||/^engine\/scripts\//.test(r)||/^(build\.|launch\.|vell(?:\.|$))/.test(r))return ["build-or-launch-tooling","project packaging, install and launch tooling","retain and review scripts/platform execution"];
 if(extensionRE.test(r)){
  const p=t3Files.has(r)?"project module with potential T3 adaptation; file-level provenance review": "project-created or independently replaced module (not archive-path match; authorship not proven solely by scan)";
  if(runtimeClosure.has(r))return ["runtime-reachable-source",p,"retain, verify targeted tests and runtime smoke"];
  if(testClosure.has(r))return ["test-reachable-source",p,"retain if tests meaningful"];
  if(graph.some(n=>n.edges.some(e=>e.type==="local"&&e.target===r&&e.typeOnly)))return ["type-only-source-contract",p,"retain for compiler type-checking; not emitted as runtime code"];
  return ["unproven-reachability-source",p,"investigate dynamic roots/optional loading; do not delete based solely on static graph"];
 }
 return ["other-reviewed-needed","regular file classified but no specialized parser","inspect role and redistribution rights"];
};
const packageGraph=graph.filter(n=>!oldPathSet.has(n.file));
for(const f of files){const [classification,provenance,action]=classify(f);Object.assign(f,{classification,provenance,action,packagingCandidate:packageList?packageList.has(f.path):null,activeBundleInput:bundleInputs.has(f.path),literalRuntimeReachable:runtimeClosure.has(f.path),testImporters:byTest.get(f.path)||[],parseCoverage:graphMap.has(f.path)?"typescript-ast":generated(f.path)?"generated-not-reparsed":oldPathSet.has(f.path)?"archived-metadata-only":"not-js-ts"});}
const packageCoverage=packageList?{candidatePaths:packageList.size,classifiedCandidatePaths:[...packageList].filter(p=>all.has(p)).length,derivedReportCandidatePaths:[...packageList].filter(p=>!all.has(p)&&p.startsWith("reports/")).length,unclassifiedCandidatePaths:[...packageList].filter(p=>!all.has(p)&&!p.startsWith("reports/")),nonCandidateScannedPaths:files.filter(f=>!packageList.has(f.path)).length}:null;
const classCounts={};for(const f of files)classCounts[f.classification]=(classCounts[f.classification]||0)+1;
const presentArchived=files.filter(x=>oldPathSet.has(x.path)||oldHashes.has(x.sha256)).map(x=>({path:x.path,knownPath:oldPathSet.has(x.path),identical:oldHashes.has(x.sha256)}));
const archivedFiles=(archive?.files||[]).map(x=>({path:x.path,bytes:x.bytes,sha256:x.sha256,lines:x.lines,classification:"private-unverified-original",distributionStatus:all.has(x.path)?"present-blocker":"absent",historicalActive:!!x.historicalActive||!!x.activeOriginal||["active-original","active-original-bundled"].includes(x.status),provenance:"user asserted ownership, independently unverified; no root license supplied",action:"exclude raw source; metadata only"}));
const archiveMeta={schema:1,sourceArchiveSha256:archive?.archive_sha256||archive?.sourceArchiveSha256||null,count:archivedFiles.length,files:archivedFiles};
const archiveGraphNodes=(prior?.modules||prior?.nodes||[]).map(m=>({file:m.path||m.file,edges:(m.edges||[]).map(e=>{
 const t=e.target,kind=e.type;if(kind==="internal"||kind==="local")return {type:"local",target:oldPathSet.has(t)?t:"[unresolved]",kind:e.kind,typeOnly:!!e.typeOnly,line:e.line};
 return {type:kind||"unknown",target:typeof t==="string"?"[withheld external/unresolved metadata]":null,kind:e.kind,typeOnly:!!e.typeOnly,line:e.line};
 })}));
const missing=graph.flatMap(n=>n.edges.filter(e=>e.type==="unresolved-local"||e.type==="undeclared-external"||e.type==="unresolved-special").map(e=>({file:n.file,...e})));
const dynamic=graph.flatMap(n=>n.edges.filter(e=>e.type==="computed").map(e=>({file:n.file,...e})));
const inventory={schema:1,generatedAt:new Date().toISOString(),coverage:{regularFiles:files.length,classifiedFiles:files.length,classCounts,packaging:packageCoverage,excludedDirectories:excluded,symlinks,archivedOriginals:archive?archivedFiles.length:null,archiveReferenceAvailable:!!archive,presentArchivedCount:archive?presentArchived.length:null,archiveBuildInputCount:archive?archiveMetaInputs.size:null,metadataOnlyExcludedRoots:excludedRoots},files,lockfiles:lockInventoryRecords,dependencyPackages:[...dependencies].sort(([a],[b])=>a.localeCompare(b)).map(([name,v])=>({name,...v})),limitations:["No scanned modules executed. File classification is scope/action evidence, not proof of ownership, license clearance, test coverage or malware absence.","Generated evidence/report roots excluded to avoid recursive hashing; package allowlist must separately audit them.","Runtime reachability uses actual bundle inputs, local literal imports and corresponding generated compiler output/source paths; dynamically computed loading, plugins, subprocess, optional platforms and custom aliases are not exhaustively determined."]};
const dep={schema:1,parser:"TypeScript "+ts.version,coverage:{parsedSourceFiles:graph.length,originalArchiveMetadataNodes:archiveGraphNodes.length,parseDiagnostics},roots:[...codeRoots].sort(),runtimeReachable:[...runtimeClosure].sort(),metaExternal,generatedMappings,lockfiles:lockInventoryRecords.map(x=>({lockFile:x.lockFile,recordCount:x.recordCount,runtimeDependencyClosure:x.runtimeDependencyClosure,inkDependencyClosure:x.inkDependencyClosure})),cycles:scc(packageGraph),missing,dynamic,nodes:packageGraph,limitations:["Literal static import/re-export/require and import-type edges; no source text exported. Computed dynamic imports are unresolved by definition. Type-only imports excluded from runtime SCC.","Generated output not reparsed; existing one-to-one engine/dist .js to engine/src .ts mappings are disclosed as inferred compiler correspondences, not AST import edges. Actual bundle metadata provides bundle inputs. Python, shell, PowerShell, Blood and JSON have role classifications but not TypeScript AST edges.","External manifest/lock resolution establishes package declaration, not installed export compatibility. Runtime verification and package security checks are separate.","File paths only; unusual specifier values redacted."]};
fs.mkdirSync(out,{recursive:true});
const write=(name,obj)=>fs.writeFileSync(path.join(out,name),JSON.stringify(obj,null,2)+"\n");
if((presentArchived.length||archiveMetaInputs.size)&&!privateOut)throw Error("Private archived source still present; specify separate --private-out and remove from public candidate");
if(privateOut){fs.mkdirSync(privateOut,{recursive:true});const privateWrite=(name,obj)=>fs.writeFileSync(path.join(privateOut,name),JSON.stringify(obj,null,2)+"\n");if(archivedFiles.length)privateWrite("archive-file-inventory.json",archiveMeta);if(archiveGraphNodes.length)privateWrite("archive-dependency-metadata.json",{schema:1,sourceArchiveSha256:archiveMeta.sourceArchiveSha256,nodes:archiveGraphNodes,cycles:scc(archiveGraphNodes),note:"Metadata-only original AST edges; nonlocal target values withheld. No original source text included."});if(presentArchived.length||archiveMetaInputs.size){privateWrite("candidate-file-inventory.json",inventory);privateWrite("candidate-dependency-graph.json",dep);}}
if(presentArchived.length===0&&archiveMetaInputs.size===0){
 write("file-inventory.json",inventory);write("dependency-graph.json",dep);
 const md=(name,lines)=>{const f=path.join(out,name);let existing=fs.existsSync(f)?fs.readFileSync(f,"utf8").split("\n<!-- AUDIT-SNAPSHOT-BEGIN -->")[0].trimEnd():"";fs.writeFileSync(f,(existing?existing+"\n\n":"")+"<!-- AUDIT-SNAPSHOT-BEGIN -->\n"+lines.join("\n")+"\n<!-- AUDIT-SNAPSHOT-END -->\n");};
 const runtime=files.filter(f=>f.classification==="runtime-reachable-source"),pure=files.filter(f=>f.classification==="type-only-source-contract"),unproven=files.filter(f=>f.classification==="unproven-reachability-source"||f.classification==="other-reviewed-needed");
 const withTests=runtime.filter(f=>f.testImporters.length).length;
 md("integration-status.md",[
  "## Measured static snapshot", "",
  "Project package: `"+(maybeJSON(path.join(root,"package.json"))?.name||"unknown")+"`, version `"+(maybeJSON(path.join(root,"package.json"))?.version||"unknown")+"`. Parser: TypeScript "+ts.version+".",
  "", "| Evidence | Count |","|---|---:|",
  "| Regular files classified | "+files.length+" / "+files.length+" |",
  "| TypeScript/JavaScript AST source files | "+graph.length+" |",
  "| AST syntax diagnostics | "+parseDiagnostics.length+" |",
  "| Unresolved/undeclared literal import candidates | "+missing.length+" |",
  "| Computed require/import sites | "+dynamic.length+" |",
  "| Literal runtime import SCC cycles | "+dep.cycles.length+" |",
  "| Actual local UI bundle input files (build metadata) | "+bundleInputs.size+" |",
  "| Runtime-reachable source files | "+runtime.length+" |",
  "| Runtime source with candidate literal test path | "+withTests+" / "+runtime.length+" |",
  "| Type-only contracts | "+pure.length+" |",
  "| Unproven/other-role review queue | "+unproven.length+" |",
  "| Known archived-original full-file/path matches | "+(archive?String(presentArchived.length)+" / "+archivedFiles.length:"not compared")+" |",
  "| Archived-original inputs named by build metadata | "+(archive?archiveMetaInputs.size:"not compared")+" |",
  "",
  ...(packageCoverage?[
   "Source-package allowlist snapshot: **"+packageCoverage.classifiedCandidatePaths+" classified regular files + "+packageCoverage.derivedReportCandidatePaths+" derived audit/report paths = "+packageCoverage.candidatePaths+" candidate paths**; "+packageCoverage.unclassifiedCandidatePaths.length+" unclassified candidate paths. "+packageCoverage.nonCandidateScannedPaths+" other working-tree regular files are classified but not selected. Review/package hashes are generated separately after these reports; report paths are explicitly excluded from self-hashing.",""
  ]:["Package allowlist not supplied for this run; this is a working-source inventory, not a package completeness claim.",""]),
  "| Lockfile | Package records | Required missing runtime declaration edges |","|---|---:|---:|",
  ...lockInventoryRecords.map(x=>"| `"+x.lockFile+"` | "+x.recordCount+" | "+x.runtimeDependencyClosure.missing.filter(e=>!e.optional).length+" |"),
  "","The lock declaration closure includes optional/platform definitions and is not an installed module execution trace. Candidate test links are structural evidence; actual integration, PTY, build and platform verification remain separate. Excluded directories are counted in `file-inventory.json`, including evidence/report/cache files observed before report regeneration."
 ]);
 md("unused-code.md",[
  "## Measured reachability review","",
  "Unproven/other-role review queue: **"+unproven.length+" files**. No automatic removal recommendation.",
  ...unproven.map(f=>"- `"+f.path+"` — "+f.classification+"; "+f.action),
  "", "Type-only contracts (not runtime dead code):", ...pure.map(f=>"- `"+f.path+"`"),"",
  "Explicit smoke/build entries remain available even when absent from normal runtime imports:",
  ...files.filter(f=>f.classification==="build-smoke-entry").map(f=>"- `"+f.path+"`"),"",
  "Computed dependency call sites ("+dynamic.length+"):",
  ...dynamic.map(e=>"- `"+e.file+":"+e.line+"` — "+e.kind),
  "", "Local/undeclared import review queue ("+missing.length+"):",
  ...missing.map(e=>"- `"+e.file+":"+e.line+"` — "+e.type+"; "+(e.target??"redacted")),
  "", "Runtime SCC count: "+dep.cycles.length+". Type-only and dynamically computed edges are excluded. A missing candidate literal test link is not equivalent to uncovered code because the terminal and command entrypoints are also exercised by executable/PTY tests.",
  "", "Runtime source with no literal test path detected:",
  ...runtime.filter(f=>!f.testImporters.length).map(f=>"- `"+f.path+"`")
 ]);
}
console.log(JSON.stringify({files:files.length,classCounts,archive:archive?archivedFiles.length:null,archivePresent:archive?presentArchived.length:null,archiveMetafileInputs:archive?archiveMetaInputs.size:null,parsed:graph.length,parseDiagnostics:parseDiagnostics.length,missing:missing.length,dynamic:dynamic.length,cycles:dep.cycles.length,bundled:bundleInputs.size,excluded:excluded.length,packageCoverage},null,2));
if(process.argv.includes("--require-clean")&&(presentArchived.length||archiveMetaInputs.size||parseDiagnostics.length||symlinks.length||missing.length||(packageCoverage?.unclassifiedCandidatePaths?.length||0)))process.exitCode=1;
if(process.argv.includes("--require-archive-reference")&&!archive)process.exitCode=1;
