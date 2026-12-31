/**
 * Bounded, workspace-scoped file/symbol index. Declarations are heuristic hints,
 * not AST nodes, semantic matches, or cross-file resolution. The cache stores
 * only metadata and candidate symbol names, not source contents.
 */
import path from "node:path";
import { byteLength, LIMITS, safeTerminal } from "../core/limits.js";
import { Workspace } from "./workspace.js";
import { scanIndexDirectory, candidateCurrent, DirectoryScanError, type IndexCandidate } from "./index-scan.js";
import { orderedBatch } from "./index-batch.js";
import { containsIndexSecret, sensitiveIndexPath } from "./index-privacy.js";

export const INDEX_LIMITS = Object.freeze({
  files: 2_000,
  directories: 2_000,
  depth: 16,
  entries: LIMITS.walkEntries,
  readBytes: LIMITS.searchBytes,
  fileBytes: LIMITS.fileBytes,
  symbolsPerFile: 128,
  symbolsTotal: 10_000,
  hits: LIMITS.maxMatches,
  outputBytes: 24 * 1024,
});

export type SymbolKind = "function" | "class" | "type" | "variable" | "module";
export type SymbolHint = Readonly<{ name: string; symbolKind: SymbolKind; line: number }>;
export type IndexHit =
  | Readonly<{ kind: "file"; path: string }>
  | Readonly<{ kind: "symbol"; path: string } & SymbolHint>;
export type IndexQuery = { query: string; directory?: string; kind?: "symbol" | "file" | "all"; limit?: number };
export type IndexStats = {
  visited: number;
  files: number;
  reused: number;
  read: number;
  bytesRead: number;
  skipped: number;
  symbols: number;
  truncated: boolean;
};
export type IndexResult = { hits: IndexHit[]; stats: IndexStats; truncated: boolean };
type Entry = Readonly<{ identity: string; symbols: readonly SymbolHint[]; symbolsTruncated: boolean }>;
type Rule = Readonly<{ kind: SymbolKind; pattern: RegExp }>;

const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
function active(signal?: AbortSignal): void { if (signal?.aborted) throw Error("Repository index cancelled"); }
function rule(kind: SymbolKind, pattern: RegExp): Rule { return { kind, pattern }; }

// Deliberately anchored, bounded and linear-ish patterns. No dynamic user regex.
const js = [
  rule("function", /^\s*(?:(?:export|default|declare|async)\s+)*function\s+\*?\s*([A-Za-z_$][\w$]*)\s*[<(]/u),
  rule("class", /^\s*(?:(?:export|default|declare|abstract)\s+)*class\s+([A-Za-z_$][\w$]*)/u),
  rule("type", /^\s*(?:(?:export|declare)\s+)*(?:type|interface|enum)\s+([A-Za-z_$][\w$]*)/u),
  rule("function", /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:\([^()]{0,180}\)|[\w$]+)\s*=>/u),
  rule("variable", /^\s*(?:(?:export|declare)\s+)*(?:const|let|var)\s+([A-Za-z_$][\w$]*)/u),
];
const rust = [
  rule("function", /^\s*(?:pub(?:\([^()]{0,120}\))?\s+)?(?:(?:async|const|unsafe|extern(?:\s+"[^"]{0,32}")?)\s+)*fn\s+([A-Za-z_]\w*)/u),
  rule("type", /^\s*(?:pub(?:\([^()]{0,120}\))?\s+)?(?:struct|enum|trait|type|union)\s+([A-Za-z_]\w*)/u),
  rule("module", /^\s*(?:pub(?:\([^()]{0,120}\))?\s+)?mod\s+([A-Za-z_]\w*)/u),
  rule("variable", /^\s*(?:pub(?:\([^()]{0,120}\))?\s+)?(?:const|static)(?:\s+mut)?\s+([A-Za-z_]\w*)/u),
];
const py = [
  rule("function", /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/u),
  rule("class", /^\s*class\s+([A-Za-z_]\w*)\s*[:(]/u),
];
const go = [
  rule("function", /^\s*func\s+(?:\([^()]{0,180}\)\s+)?([A-Za-z_]\w*)\s*[<(\[]/u),
  rule("type", /^\s*type\s+([A-Za-z_]\w*)\s+/u),
  rule("module", /^\s*package\s+([A-Za-z_]\w*)/u),
];
const cFamily = [
  rule("class", /^\s*(?:(?:public|private|protected|internal|static|abstract|partial|sealed|final|export)\s+)*(?:class|struct|record|interface)\s+([A-Za-z_]\w*)/u),
  rule("type", /^\s*(?:(?:public|private|protected|internal)\s+)*(?:enum|union)\s+([A-Za-z_]\w*)/u),
  rule("module", /^\s*namespace\s+([A-Za-z_]\w*)/u),
  // Restrict guesses to simple function definition/declaration lines with a
  // return type and closing delimiter, excluding common control-flow statements.
  rule("function", /^\s*(?!(?:if|for|while|switch|catch|return|new|throw)\b)(?:(?:public|private|protected|internal|static|inline|virtual|async|constexpr|final|extern|override)\s+)*(?:[A-Za-z_]\w*(?:::[A-Za-z_]\w*)*(?:<[^<>]{0,120}>)?)[\s*&]+([A-Za-z_]\w*)\s*\([^()]{0,300}\)\s*(?:(?:const|override|noexcept)\s*)*[;{]/u),
];
const swift = [
  rule("function", /^\s*(?:(?:public|private|fileprivate|internal|static|class|mutating|nonmutating|override|final)\s+)*func\s+([A-Za-z_]\w*)/u),
  rule("type", /^\s*(?:(?:public|private|fileprivate|internal|final)\s+)*(?:class|struct|enum|protocol|typealias|actor)\s+([A-Za-z_]\w*)/u),
];
const kotlin = [
  rule("function", /^\s*(?:(?:public|private|protected|internal|suspend|inline|override|open|final|operator)\s+)*fun\s+([A-Za-z_]\w*)/u),
  rule("type", /^\s*(?:(?:public|private|protected|internal|data|sealed|enum|annotation|open|abstract)\s+)*(?:class|interface|object|typealias)\s+([A-Za-z_]\w*)/u),
];
const shell = [rule("function", /^\s*(?:function\s+)?([A-Za-z_][\w-]*)\s*\(\s*\)\s*\{/u)];
const sql = [
  rule("function", /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\s+([A-Za-z_]\w*)/iu),
  rule("type", /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:TABLE|VIEW|TYPE)\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z_]\w*)/iu),
];
const lua = [
  rule("function", /^\s*(?:local\s+)?function\s+([A-Za-z_]\w*)/u),
];
const powershell = [rule("function", /^\s*(?:function|filter)\s+([A-Za-z_][\w-]*)/iu)];
const rulesByExt = new Map<string, readonly Rule[]>([
  ...[".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts"].map(ext => [ext, js] as const),
  [".rs", rust], [".py", py], [".go", go],
  ...[".c", ".h", ".cc", ".hh", ".cpp", ".hpp", ".cxx", ".hxx", ".cs", ".java"].map(ext => [ext, cFamily] as const),
  [".swift", swift], [".kt", kotlin], [".kts", kotlin],
  [".sh", shell], [".bash", shell], [".sql", sql], [".lua", lua], [".luau", lua], [".ps1", powershell], [".psm1", powershell],
]);

function hints(text: string, rules: readonly Rule[]): { symbols: SymbolHint[]; truncated: boolean } {
  const symbols: SymbolHint[] = [];
  let inBlock = false;
  let line = 0;
  for (const raw of text.split(/\r?\n/u)) {
    line++;
    let code = raw.trimStart();
    if (inBlock) {
      const end = code.indexOf("*/");
      if (end < 0) continue;
      code = code.slice(end + 2).trimStart();
      inBlock = false;
    }
    // Skip leading block comments without interpreting arbitrary embedded source.
    if (code.startsWith("/*")) {
      const end = code.indexOf("*/", 2);
      if (end < 0) { inBlock = true; continue; }
      code = code.slice(end + 2).trimStart();
    }
    if (!code || code.startsWith("//") || code.startsWith("#") || code.startsWith("--") || code.length > 4096) continue;
    for (const r of rules) {
      const match = r.pattern.exec(code);
      const name = match?.[1];
      if (!name || name.length > 128) continue;
      if (symbols.length >= INDEX_LIMITS.symbolsPerFile) return { symbols, truncated: true };
      symbols.push({ name, symbolKind: r.kind, line });
      break;
    }
  }
  return { symbols, truncated: false };
}

/** Score literal exact/prefix/substring before split identifier matches. */
function pieces(text:string):Set<string>{
 const folded=text.normalize("NFKC").replace(/([\p{Ll}\p{N}])([\p{Lu}])/gu,"$1 $2")
   .replace(/([\p{Lu}])([\p{Lu}][\p{Ll}])/gu,"$1 $2").toLowerCase();
 return new Set(folded.match(/[\p{L}\p{N}]+/gu)??[]);
}
type Ranked={hit:IndexHit;score:number;candidate:IndexCandidate};
function matchScore(needle:string,queryPieces:ReadonlySet<string>,value:string,basename:string):number{
 const key=value.normalize("NFKC").toLowerCase(),base=basename.normalize("NFKC").toLowerCase();
 if(key===needle||base===needle)return 0;
 if(key.startsWith(needle)||base.startsWith(needle))return 1;
 if(key.includes(needle))return 2;
 if(queryPieces.size<2||/[./\\]/u.test(needle))return -1;
 const valuePieces=pieces(value);
 return [...queryPieces].every(token=>valuePieces.has(token))?3:-1;
}
export class RepositoryIndex {
 private cache=new Map<string,Entry>();
 constructor(private readonly workspace:Workspace) {}

 /** Cache entries hold names and identity, not raw file content. Cross-scope
  * reuse is bounded by file/symbol count. */
 private updateCache(next:Map<string,Entry>,seen:Set<string>,directory:string,truncated:boolean){
  const merged=new Map(this.cache);
  const within=(p:string)=>directory==="."||p.startsWith(directory+"/");
  for(const key of merged.keys()){
   if(next.has(key)||seen.has(key)||(!truncated&&within(key)))merged.delete(key);
  }
  for(const [key,entry] of next)merged.set(key,entry);
  let symbols=0;for(const entry of merged.values())symbols+=entry.symbols.length;
  while(merged.size>INDEX_LIMITS.files||symbols>INDEX_LIMITS.symbolsTotal){
   const first=merged.keys().next().value;if(first===undefined)break;
   symbols-=merged.get(first)!.symbols.length;merged.delete(first);
  }
  this.cache=merged;
 }

 async search(request:IndexQuery,signal?:AbortSignal):Promise<IndexResult>{
  active(signal);
  const query=request.query,directory=request.directory??".",kind=request.kind??"all",limit=request.limit??40;
  if(typeof query!=="string"||!query.trim()||byteLength(query)>1024||safeTerminal(query)!==query||
     /[\r\n\t\p{Cf}\p{Zl}\p{Zp}\ud800-\udfff]/u.test(query))throw Error("Invalid repository query");
  if(typeof directory!=="string"||!["all","symbol","file"].includes(kind)||!Number.isInteger(limit)||
     limit<1||limit>INDEX_LIMITS.hits)throw Error("Invalid repository query options");
  await this.workspace.checked(directory,"directory");
  if(sensitiveIndexPath(directory))throw Error("Unsafe project-relative path");
  const stats:IndexStats={visited:0,files:0,reused:0,read:0,bytesRead:0,skipped:0,symbols:0,truncated:false};
  const needle=query.normalize("NFKC").toLowerCase(),queryPieces=pieces(query),prior=this.cache;
  const next=new Map<string,Entry>(),seen=new Set<string>(),queue=[directory],matches:Ranked[]=[];
  let readBudget=0;
  const add=(hit:IndexHit,value:string,candidate:IndexCandidate)=>{
   const basename=hit.kind==="file"?path.posix.basename(value):value;
   const score=matchScore(needle,queryPieces,value,basename);
   if(score>=0)matches.push({hit,score,candidate});
  };
  for(let cursor=0;cursor<queue.length;cursor++){
   active(signal);
   if(stats.files>=INDEX_LIMITS.files||stats.visited>=INDEX_LIMITS.entries){stats.truncated=true;break;}
   const dir=queue[cursor]!;
   let listing;
   try{listing=await scanIndexDirectory(this.workspace,dir,INDEX_LIMITS.entries-stats.visited,signal);}
   catch(error){active(signal);if(dir===directory)throw error;
    if(error instanceof DirectoryScanError)stats.visited+=error.visited;stats.skipped++;stats.truncated=true;continue;}
   stats.visited+=listing.visited;stats.skipped+=listing.skipped;stats.truncated||=listing.truncated;
   const reads:{candidate:IndexCandidate;rules:readonly Rule[]}[]=[];
   // Reserve the read budget in deterministic path order before dispatch.
   const rows:{candidate:IndexCandidate;entry?:Entry;readAt?:number}[]=[];
   for(const candidate of listing.children){
    active(signal);
    const relative=candidate.path;
    if(candidate.directory){
     if(relative.split("/").length<INDEX_LIMITS.depth&&queue.length<INDEX_LIMITS.directories)queue.push(relative);
     else stats.truncated=true;
     continue;
    }
    if(stats.files>=INDEX_LIMITS.files){stats.truncated=true;break;}
    stats.files++;seen.add(relative);
    if(kind!=="symbol")add({kind:"file",path:relative},relative,candidate);
    if(kind==="file")continue;
    const rules=rulesByExt.get(path.extname(relative).toLowerCase());
    if(!rules)continue;
    if(candidate.size>INDEX_LIMITS.fileBytes){stats.skipped++;stats.truncated=true;continue;}
    const cached=prior.get(relative);
    if(cached?.identity===candidate.identity){stats.reused++;rows.push({candidate,entry:cached});continue;}
    if(readBudget+candidate.size>INDEX_LIMITS.readBytes){stats.truncated=true;continue;}
    readBudget+=candidate.size;rows.push({candidate,readAt:reads.length});reads.push({candidate,rules});
   }
   const loaded=await orderedBatch(reads,async({candidate,rules})=>{
    try{
     const text=await this.workspace.read(candidate.path,candidate.size,signal),bytes=byteLength(text);
     if(!await candidateCurrent(this.workspace,candidate,signal))return {entry:null,bytes,read:true};
     // Derive identifiers only after checking the source's identity and a
     // conservative credential-pattern filter. No raw source is cached.
     if(containsIndexSecret(text))return {entry:null,bytes,read:true};
     const found=hints(text,rules);
     const entry:Entry={identity:candidate.identity,symbols:found.symbols,symbolsTruncated:found.truncated};
     return {entry,bytes,read:true};
    }catch{active(signal);return {entry:null,bytes:0,read:false};}
   },signal);
   for(const row of rows){
    active(signal);
    let entry=row.entry;
    if(row.readAt!==undefined){
     const read=loaded[row.readAt]!;
     stats.bytesRead+=read.bytes;if(read.read)stats.read++;
     if(read.entry===null){stats.skipped++;stats.truncated=true;continue;}
     entry=read.entry;
    }
    if(!entry)continue;
    if(entry.symbolsTruncated)stats.truncated=true;
    const remaining=INDEX_LIMITS.symbolsTotal-stats.symbols,symbols=entry.symbols.slice(0,remaining);
    const capped=symbols.length!==entry.symbols.length;
    if(capped)stats.truncated=true;else next.set(row.candidate.path,entry);
    stats.symbols+=symbols.length;
    for(const symbol of symbols)add({kind:"symbol",path:row.candidate.path,...symbol},symbol.name,row.candidate);
   }
  }
  active(signal);
  matches.sort((a,b)=>a.score-b.score||compare(a.hit.path,b.hit.path)||compare(a.hit.kind,b.hit.kind)||
    (a.hit.kind==="symbol"&&b.hit.kind==="symbol"?a.hit.line-b.hit.line||compare(a.hit.name,b.hit.name):0));
  // Recheck only potential returned files against the selected workspace
  // before publishing a response. Changed identities are never returned.
  const hits:IndexHit[]=[];const verified=new Map<string,boolean>();let bytes=0,examined=0;
  for(let i=0;i<matches.length&&hits.length<limit;){
   const batch=matches.slice(i,i+limit);i+=batch.length;
   const unique=[...new Map(batch.map(m=>[m.candidate.path,m.candidate])).values()].filter(c=>!verified.has(c.path));
   for(const [candidate,ok] of await orderedBatch(unique,async c=>[c,await candidateCurrent(this.workspace,c,signal)] as const,signal))
     verified.set(candidate.path,ok);
   for(const {hit,candidate} of batch){
    examined++;
    if(!verified.get(candidate.path)){stats.truncated=true;next.delete(candidate.path);continue;}
    const size=byteLength(JSON.stringify(hit))+1;
    if(hits.length>=limit||bytes+size>INDEX_LIMITS.outputBytes){i=matches.length;break;}
    hits.push(hit);bytes+=size;
   }
  }
  active(signal);await this.workspace.verifyRoot();active(signal);
  if(kind!=="file")this.updateCache(next,seen,directory,stats.truncated);
  return {hits,stats,truncated:stats.truncated||matches.length>hits.length||examined>hits.length};
 }
}
