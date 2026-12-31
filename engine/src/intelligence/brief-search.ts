import path from "node:path";
import {byteLength} from "../core/limits.js";
import type {PathRecord} from "../tools/path-inventory.js";
import type {BriefFile} from "./brief-types.js";
import {BRIEF_LIMITS} from "./brief-types.js";
const STOP=new Set(["the","a","an","of","to","and","or","in","on","for","with","as","at","by","be","it","is","are","was","were","that","this","from","make","build","fix","improve","find","look","search","please","want","need","would","could","should","project","repo","code","file","files","src","app","lib","engine","inspect","function","change","changes","where","how","what","why","about","something","create","add","update","check","test","tests","run","working","work","using","used","use"]);
const sourceTypes:Record<string,string>={
 ".ts":"TypeScript",".tsx":"TypeScript",".js":"JavaScript",".jsx":"JavaScript",".mjs":"JavaScript",".cjs":"JavaScript",
 ".rs":"Rust",".py":"Python",".pyi":"Python",".go":"Go",".java":"Java",".kt":"Kotlin",".kts":"Kotlin",
 ".cpp":"C++",".cc":"C++",".cxx":"C++",".hpp":"C++",".hh":"C++",".c":"C",".h":"C/C++ header",
 ".cs":"C#",".swift":"Swift",".rb":"Ruby",".php":"PHP",".lua":"Lua",".luau":"Luau",".gd":"GDScript",
 ".html":"HTML",".css":"CSS",".scss":"CSS",".sass":"CSS",".vue":"Vue",".svelte":"Svelte",".astro":"Astro",
 ".sql":"SQL",".sh":"Shell",".ps1":"PowerShell",".cmd":"Batch",".toml":"TOML",".json":"JSON",
 ".yaml":"YAML",".yml":"YAML",".md":"Markdown",".mdx":"Markdown",".txt":"Text",".xml":"XML",
 ".zig":"Zig",".nim":"Nim",".gleam":"Gleam",".ex":"Elixir",".exs":"Elixir",".hs":"Haskell",
 ".ml":"OCaml",".mli":"OCaml",".scala":"Scala",".dart":"Dart",".r":"R",".jl":"Julia",
 ".glsl":"GLSL",".vert":"GLSL",".frag":"GLSL",".wgsl":"WGSL",".hlsl":"HLSL",".blood":"Blood",
 ".verse":"Verse",".proto":"Protocol Buffers",".graphql":"GraphQL",".gql":"GraphQL",
 ".op":"OP",".veyra":"Veyra",
};
const metadataNames=new Set(["makefile","dockerfile","cmakelists.txt","pkgbuild","gemfile","rakefile","go.mod","go.sum","cargo.toml","cargo.lock","package.json","package-lock.json","pnpm-lock.yaml","yarn.lock","bun.lock","pyproject.toml","requirements.txt","readme.md","agents.md","claude.md","license","notice"]);
const lockNames=new Set(["package-lock.json","pnpm-lock.yaml","yarn.lock","bun.lock","cargo.lock","go.sum"]);
export function nameLanguage(file:string):string|undefined{
 const name=path.posix.basename(file).toLowerCase();
 if(metadataNames.has(name)&&!sourceTypes[path.posix.extname(name)])return "Project metadata";
 return sourceTypes[path.posix.extname(name)];
}
export function isManifest(file:string):boolean{return metadataNames.has(path.posix.basename(file).toLowerCase())&&!file.includes("/");}
/** Deliberately stricter than workspace path access. Exclude likely private
 * auth, credential and generated artifacts from automatic candidate reads. */
export function eligibleBriefFile(file:PathRecord):boolean{
 if(!Number.isSafeInteger(file.bytes)||file.bytes<1||file.bytes>BRIEF_LIMITS.maxFileBytes)return false;
 const parts=file.path.toLowerCase().split("/");
 const name=parts.at(-1)!;
 if(parts.some(p=>/^(?:secrets?|credentials?|private[-_]keys?|auth[-_]tokens?|tokens[-_]private|certs?|certificates?|keyrings?|passwords?|backups?|logs?|coverage|artifacts|fixtures[-_]private)$/u.test(p)))return false;
 if(/(?:^|[._-])(?:secret|credential|password|private[-_]?key|api[-_]?key|access[-_]?token|auth[-_]?token)(?:[._-]|$)/u.test(name))return false;
 if(lockNames.has(name)||/\.min\.(?:js|css)$/u.test(name)||/\.map$/u.test(name)||/\.(?:generated|gen)\.[a-z0-9]+$/u.test(name))return false;
 return !!nameLanguage(file.path);
}
/** Conservative content guard. This is not a comprehensive secret scanner.
 * Drop the whole excerpt file when known credential forms are observed. */
export function containsSecret(text:string):boolean{
 return /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/u.test(text)||
 /\b(?:gh[pousr]_[A-Za-z0-9]{25,}|github_pat_[A-Za-z0-9_]{30,}|sk-(?:proj-|live-|ant-)?[A-Za-z0-9_-]{24,}|AKIA[A-Z0-9]{16}|xox[baprs]-[A-Za-z0-9-]{20,})\b/u.test(text)||
 /\b(?:api[_-]?key|access[_-]?token|secret[_-]?key|password)\s*[:=]\s*["'][^"'\r\n]{14,}["']/iu.test(text)||
 /\bBearer\s+[A-Za-z0-9._-]{30,}\b/iu.test(text);
}
/** Split snake case, camel case, file paths and identifier boundaries. */
export function terms(text:string,max:number=BRIEF_LIMITS.queryTerms):string[]{
 const normalized=text.normalize("NFKC").replace(/([a-z0-9])([A-Z])/g,"$1 $2").toLowerCase();
 const words:string[]=[];const seen=new Set<string>();
 for(const hit of normalized.matchAll(/[\p{L}\p{N}][\p{L}\p{N}]+/gu)){
   const w=hit[0];if(w.length>80||STOP.has(w)||seen.has(w))continue;
   seen.add(w);words.push(w);
   if(words.length>=max)break;
 }
 return words;
}
export function queryTokens(text:string):string[]{
 // Include literal file/path anchors in addition to split terms.
 const split=terms(text);
 if(split.length)return split;
 // A short symbol such as x can be meaningful only when explicitly supplied.
 return [...new Set(text.toLowerCase().match(/[a-z0-9]+/g)??[])].filter(x=>x.length>1).slice(0,8);
}
const overlap=(words:readonly string[],tokens:Set<string>)=>words.filter(t=>tokens.has(t));
export type Candidate={file:PathRecord;score:number;reason:string[]};
export function rankPaths(files:readonly PathRecord[],query:string):Candidate[]{
 const words=queryTokens(query),needle=query.toLowerCase().trim();
 const explicit=needle.match(/(?:[\p{L}\p{N}_-]+\/)*[\p{L}\p{N}_-]+\.[a-z0-9]{1,10}/gu)??[];
 const candidates:Candidate[]=[];
 for(const file of files){
   if(!eligibleBriefFile(file))continue;
   const lower=file.path.toLowerCase(),basename=path.posix.basename(lower);
   const pathWords=new Set(terms(lower,256));
   const matched=overlap(words,pathWords);
   let score=matched.length*12;
   const reasons=matched.length?["path terms: "+matched.join(", ")]:[];
   for(const anchor of explicit){
     if(lower===anchor||lower.endsWith("/"+anchor)){score+=100;reasons.push("explicit file anchor");}
     else if(basename===anchor){score+=70;reasons.push("explicit basename");}
   }
   if(needle&&lower===needle){score+=200;reasons.push("exact path");}
   if(words.length&&words.every(w=>pathWords.has(w))){score+=18;}
   // Deterministic small structural prior; never claimed as relevance on its own.
   if(/(?:^|\/)(?:src|app|lib|core|engine|server|client|components)\//u.test(lower))score+=4;
   if(/(?:^|\/)(?:tests?|spec)\//u.test(lower)||/\.(?:test|spec)\./u.test(lower))score+=2;
   if(isManifest(lower))score+=1;
   if(file.bytes>96*1024)score-=3;
   candidates.push({file,score,reason:reasons});
 }
 return candidates.sort((a,b)=>b.score-a.score||a.file.path.localeCompare(b.file.path,"en"));
}
/** Code excerpts are selected by lexical query terms with stable file/line
 * evidence. Content matches carry more weight than filename priors. */
export function selectExcerpts(text:string,words:readonly string[],maxLines:number):{score:number;matches:string[];excerpts:BriefFile["excerpts"]}{
 const lines=text.split(/\r?\n/u),hits:{index:number;score:number;matches:string[]}[]=[];
 const found=new Set<string>();
 for(let index=0;index<lines.length;index++){
   const line=lines[index]!;
   if(byteLength(line)>BRIEF_LIMITS.maxLineBytes*8)continue;
   const lineTerms=new Set(terms(line,200));
   const matches=overlap(words,lineTerms);
   if(!matches.length)continue;
   for(const match of matches)found.add(match);
   let score=matches.length*8;
   if(/\b(?:function|class|def|fn|struct|interface|type|export|async|test|describe)\b/u.test(line))score+=5;
   if(/\b(?:error|throw|assert|fail|exception|return)\b/u.test(line))score+=2;
   hits.push({index,score,matches});
 }
 hits.sort((a,b)=>b.score-a.score||a.index-b.index);
 const spans:{first:number;last:number}[]=[];
 for(const hit of hits){
   if(spans.length>=BRIEF_LIMITS.snippetsPerFile)break;
   if(spans.some(s=>hit.index>=s.first-2&&hit.index<=s.last+2))continue;
   const first=Math.max(0,hit.index-Math.floor(maxLines/3)),last=Math.min(lines.length-1,first+maxLines-1);
   spans.push({first,last});
 }
 // For explicitly matched paths with no content token, show a short prefix.
 if(!spans.length&&lines.length)spans.push({first:0,last:Math.min(lines.length-1,maxLines-1)});
 const excerpts=spans.sort((a,b)=>a.first-b.first).map(s=>{
  const chunks:string[]=[];
  for(let i=s.first;i<=s.last;i++){
    const line=lines[i]!;
    chunks.push(byteLength(line)<=BRIEF_LIMITS.maxLineBytes?line:"[line exceeds excerpt limit]");
  }
  return {firstLine:s.first+1,lastLine:s.last+1,text:chunks.join("\n")};
 });
 const score=found.size*10+(hits[0]?.score??0)+Math.min(hits.length,8);
 return {score,matches:[...found].sort(),excerpts};
}
