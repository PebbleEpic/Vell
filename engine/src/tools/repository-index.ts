/**
 * Bounded, workspace-scoped file/symbol index. Declarations are heuristic hints,
 * not AST nodes, semantic matches, or cross-file resolution. The cache stores
 * only metadata and candidate symbol names, not source contents.
 */
import { lstat, opendir } from "node:fs/promises";
import path from "node:path";
import type { BigIntStats } from "node:fs";
import { byteLength, LIMITS, safeTerminal } from "../core/limits.js";
import { Workspace, validRelative } from "./workspace.js";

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
function identity(st: BigIntStats): string {
  // Change time catches same-size edits even if modification time is restored.
  return [st.dev, st.ino, st.mode, st.nlink, st.size, st.mtimeNs, st.ctimeNs].join(":");
}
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

export class RepositoryIndex {
  private cache = new Map<string, Entry>();
  constructor(private readonly workspace: Workspace) {}

  async search(request: IndexQuery, signal?: AbortSignal): Promise<IndexResult> {
    active(signal);
    const query = request.query;
    const directory = request.directory ?? ".";
    const kind = request.kind ?? "all";
    const limit = request.limit ?? 40;
    if (typeof query !== "string" || !query.trim() || byteLength(query) > 1024 || safeTerminal(query) !== query || /[\r\n\t]/u.test(query)) throw Error("Invalid repository query");
    if (typeof directory !== "string" || !["all", "symbol", "file"].includes(kind) || !Number.isInteger(limit) || limit < 1 || limit > INDEX_LIMITS.hits) throw Error("Invalid repository query options");
    await this.workspace.checked(directory, "directory");
    const stats: IndexStats = { visited: 0, files: 0, reused: 0, read: 0, bytesRead: 0, skipped: 0, symbols: 0, truncated: false };
    const needle = query.toLowerCase();
    const next = new Map<string, Entry>();
    const queue = [directory];
    let cursor = 0;
    let readBudget = 0;
    const matches: { hit: IndexHit; score: number }[] = [];
    const add = (hit: IndexHit, value: string) => {
      const key = value.toLowerCase();
      const basename = hit.kind === "file" ? key.split("/").at(-1)! : key;
      const score = key === needle || basename === needle ? 0 : key.startsWith(needle) || basename.startsWith(needle) ? 1 : key.includes(needle) ? 2 : -1;
      if (score >= 0) matches.push({ hit, score });
    };
    while (cursor < queue.length) {
      active(signal);
      if (stats.files >= INDEX_LIMITS.files || stats.visited >= INDEX_LIMITS.entries) { stats.truncated = true; break; }
      const dir = queue[cursor++]!;
      const children: { relative: string; directory: boolean }[] = [];
      try {
        const checked = await this.workspace.checked(dir, "directory");
        for await (const child of await opendir(checked.absolute)) {
          active(signal);
          if (stats.visited >= INDEX_LIMITS.entries) { stats.truncated = true; break; }
          stats.visited++;
          const relative = dir === "." ? child.name : dir + "/" + child.name;
          if (!validRelative(relative) || child.isSymbolicLink() || !(child.isDirectory() || child.isFile())) {
            stats.skipped++;
            continue;
          }
          children.push({ relative, directory: child.isDirectory() });
        }
      } catch (error) {
        active(signal);
        if (dir === directory) throw error;
        stats.skipped++;
        stats.truncated = true;
        continue;
      }
      children.sort((a, b) => compare(a.relative, b.relative));
      for (const child of children) {
        active(signal);
        const relative = child.relative;
        if (child.directory) {
          if (relative.split("/").length < INDEX_LIMITS.depth && queue.length < INDEX_LIMITS.directories) queue.push(relative);
          else stats.truncated = true;
          continue;
        }
        if (stats.files >= INDEX_LIMITS.files) { stats.truncated = true; break; }
        try {
          const checked = await this.workspace.checked(relative, "read");
          const st = await lstat(checked.absolute, { bigint: true });
          if (!st.isFile() || st.nlink !== 1n) { stats.skipped++; continue; }
          stats.files++;
          if (kind !== "symbol") add({ kind: "file", path: relative }, relative);
          if (kind === "file") continue;
          const rules = rulesByExt.get(path.extname(relative).toLowerCase());
          if (!rules) continue;
          if (st.size > BigInt(INDEX_LIMITS.fileBytes)) { stats.skipped++; stats.truncated = true; continue; }
          const key = identity(st);
          let entry = this.cache.get(relative);
          if (entry?.identity === key) stats.reused++;
          else {
            const size = Number(st.size);
            if (readBudget + size > INDEX_LIMITS.readBytes) { stats.truncated = true; continue; }
            readBudget += size;
            const text = await this.workspace.read(relative, size);
            stats.bytesRead += byteLength(text);
            stats.read++;
            const after = await lstat(checked.absolute, { bigint: true });
            if (identity(after) !== key) { stats.truncated = true; continue; }
            const found = hints(text, rules);
            entry = { identity: key, symbols: found.symbols, symbolsTruncated: found.truncated };
          }
          if (entry.symbolsTruncated) stats.truncated = true;
          const remaining = INDEX_LIMITS.symbolsTotal - stats.symbols;
          const symbols = entry.symbols.slice(0, remaining);
          const capped = symbols.length !== entry.symbols.length;
          if (capped) stats.truncated = true;
          // Do not cache globally clipped entries: a later narrower query can
          // recover their full per-file symbol set.
          if (!capped) next.set(relative, entry);
          stats.symbols += symbols.length;
          for (const symbol of symbols) add({ kind: "symbol", path: relative, ...symbol }, symbol.name);
        } catch {
          active(signal);
          stats.skipped++;
          stats.truncated = true;
        }
      }
    }
    active(signal);
    // Only commit a completed traversal. A cancelled search leaves the prior
    // cache intact. This keeps the cache memory bounded to the current scope.
    if (kind !== "file") this.cache = next;
    matches.sort((a, b) => a.score - b.score || compare(a.hit.path, b.hit.path) ||
      compare(a.hit.kind, b.hit.kind) ||
      (a.hit.kind === "symbol" && b.hit.kind === "symbol" ? a.hit.line - b.hit.line || compare(a.hit.name, b.hit.name) : 0));
    const hits: IndexHit[] = [];
    let bytes = 0;
    for (const { hit } of matches) {
      const size = byteLength(JSON.stringify(hit)) + 1;
      if (hits.length >= limit || bytes + size > INDEX_LIMITS.outputBytes) break;
      hits.push(hit);
      bytes += size;
    }
    return { hits, stats, truncated: stats.truncated || matches.length > hits.length };
  }
}
