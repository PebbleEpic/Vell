/** Shallow lexical color for already-sanitized display rows, never a parser.
 * Optional decoration only: an unknown language or large input stays literal.
 * No grammar packages, ANSI generation, HTML, or network/workspace access. */
import { fenceLanguage, type CodeRow } from "./code-layout.js";

export type SyntaxTone = "keyword" | "string" | "number" | "comment" | "function";
export type SyntaxRun = { text: string; tone?: SyntaxTone };
type Range = { start: number; end: number; tone: SyntaxTone };
type Language = "js" | "python" | "rust" | "c" | "shell" | "json";
type Row = Pick<CodeRow, "number" | "text">;

const families = new Map<string, Language>();
for (const [family, tags] of [
  ["js", "js jsx javascript mjs cjs ts tsx typescript mts cts"],
  ["python", "py python py3 python3"], ["rust", "rs rust"],
  ["c", "c h cc cpp c++ cxx hpp csharp cs c# java"],
  ["shell", "sh bash zsh ksh shell"], ["json", "json jsonl ndjson"],
] as const) for (const tag of tags.split(" ")) families.set(tag, family);

const words = (s: string) => new Set(s.split(" "));
const keywords: Record<Language, Set<string>> = {
  js: words("abstract as async await bigint boolean break case catch class const continue debugger declare default delete do else enum export extends false finally for from function get if implements import in infer instanceof interface is keyof let namespace never new null number of private protected public readonly return satisfies set static string super switch symbol this throw true try type typeof undefined unknown using var void while with yield"),
  python: words("and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield"),
  rust: words("as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while"),
  c: words("abstract alignas alignof as auto bool boolean break byte case catch char class const constexpr continue decimal default delete do double dynamic_cast else enum explicit export extends extern false final finally float for foreach friend goto if implements import instanceof int interface internal is long namespace native new noexcept null nullptr operator out override package private protected public readonly ref register reinterpret_cast return sealed short signed sizeof static static_cast string struct super switch template this throw throws true try typedef typename uint ulong union unsigned using var virtual void volatile while"),
  shell: words("if then else elif fi for while until do done case esac in function select time"),
  json: words("true false null"),
};

// These are budgets for cosmetic spans, not truncation limits. Fall back to
// uncolored code as a unit so enormous snippets don't allocate a node per token.
const MAX_CODE_UNITS = 24 * 1024; // UTF-16 units, not terminal display columns
const MAX_ROWS = 512;
const MAX_ACCENTS = 512;
const MAX_MESSAGE_FENCES = 8;
const MAX_MESSAGE_SOURCE = 48 * 1024;
const MAX_VISITED_BLOCKS = 1024;
const noHighlight: ReadonlyMap<number, readonly SyntaxRun[]> = new Map();
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const digit = (n: number) => n >= 48 && n <= 57;
const wordStart = (n: number) => n === 95 || n >= 65 && n <= 90 || n >= 97 && n <= 122 || n >= 128;
const lineEnd = (s: string, i: number) => { const end = s.indexOf("\n", i); return end < 0 ? s.length : end; };
const numberLiteral = /(?:0[xX][\da-fA-F](?:_?[\da-fA-F])*|0[bB][01](?:_?[01])*|0[oO][0-7](?:_?[0-7])*|(?:\d(?:_?\d)*(?:\.\d(?:_?\d)*)?|\.\d(?:_?\d)*)(?:[eE][+-]?\d(?:_?\d)*)?)/y;

type FenceNode = {
  type: string; lang?: string; text?: string; raw?: string;
  tokens?: FenceNode[]; items?: FenceNode[];
};
/** Reserve a fixed amount of optional decoration per message. Only block
 * containers that the renderer actually traverses can admit nested fences. */
export function selectSyntaxFences(nodes: readonly FenceNode[]) {
  const admitted = new WeakSet<FenceNode>();
  let visited = 0, count = 0, room = MAX_MESSAGE_SOURCE;
  function walk(list: readonly FenceNode[], depth: number) {
    if (depth >= 12) return;
    for (const token of list) {
      if (visited++ >= MAX_VISITED_BLOCKS || count >= MAX_MESSAGE_FENCES || room <= 0) return;
      if (token.type === "code") {
        const size = (token.text ?? token.raw ?? "").length;
        if (size && size <= MAX_CODE_UNITS && size <= room && (token.lang?.length ?? 0) <= 128 && families.has(fenceLanguage(token.lang).toLowerCase())) {
          admitted.add(token); count++; room -= size;
        }
      } else if (token.type === "list") walk(token.items ?? [], depth + 1);
      else if (token.type === "list_item" || token.type === "blockquote") walk(token.tokens ?? [], depth + 1);
    }
  }
  walk(nodes, 0);
  return admitted;
}

function quoteEnd(s: string, i: number, mark: string, multiline: boolean, escapes: boolean) {
  for (let j = i + mark.length; j < s.length;) {
    if (s.startsWith(mark, j)) return j + mark.length;
    if (!multiline && s[j] === "\n") return j;
    if (escapes && s[j] === "\\") j = Math.min(s.length, j + 2);
    else j++;
  }
  return s.length;
}

function blockEnd(s: string, i: number, nested: boolean) {
  if (!nested) { const end = s.indexOf("*/", i + 2); return end < 0 ? s.length : end + 2; }
  let level = 1;
  for (let j = i + 2; j < s.length; j++) {
    if (s.startsWith("/*", j)) { level++; j++; }
    else if (s.startsWith("*/", j)) { if (--level === 0) return j + 2; j++; }
  }
  return s.length;
}

function scan(s: string, lang: Language): Range[] | undefined {
  const ranges: Range[] = [];
  const cFamily = lang === "js" || lang === "rust" || lang === "c";
  for (let i = 0; i < s.length;) {
    const start = i, ch = s[i]!, n = s.charCodeAt(i);
    let tone: SyntaxTone | undefined;
    const shellComment = lang === "shell" && ch === "#" && (i === 0 || /[\s;|&()]/.test(s[i - 1]!));
    if (cFamily && s.startsWith("//", i) || lang === "python" && ch === "#" || shellComment) {
      i = lineEnd(s, i); tone = "comment";
    } else if (cFamily && s.startsWith("/*", i)) {
      i = blockEnd(s, i, lang === "rust"); tone = "comment";
    } else if (lang === "rust" && ch === "'" && wordStart(s.charCodeAt(i + 1)) && s[i + 2] !== "'") {
      // Common lifetimes/labels are not unterminated character strings.
      i++; while (wordStart(s.charCodeAt(i)) || digit(s.charCodeAt(i))) i++;
    } else if (ch === '"' || ch === "'" && lang !== "json" || ch === "`" && (lang === "js" || lang === "shell")) {
      const triple = lang === "python" && s.startsWith(ch.repeat(3), i);
      i = quoteEnd(s, i, triple ? ch.repeat(3) : ch, triple || ch === "`" || lang === "shell", !(lang === "shell" && ch === "'"));
      tone = "string";
    } else if (lang === "shell" && ch === "\\") {
      i = Math.min(s.length, i + 2);
    } else if (wordStart(n) || lang === "js" && ch === "$") {
      i++;
      while (wordStart(s.charCodeAt(i)) || digit(s.charCodeAt(i)) || lang === "js" && s[i] === "$") i++;
      const word = s.slice(start, i);
      if (keywords[lang].has(word)) tone = "keyword";
      else if (lang !== "json") {
        let j = i; while (s[j] === " " || s[j] === "\t") j++;
        if (s[j] === "(") tone = "function";
      }
    } else if (digit(n) || ch === "." && digit(s.charCodeAt(i + 1))) {
      numberLiteral.lastIndex = i;
      const literal = numberLiteral.exec(s);
      i = literal ? numberLiteral.lastIndex : i + 1;
      if (literal) tone = "number";
    } else i++;
    if (tone) {
      if (ranges.length >= MAX_ACCENTS) return;
      ranges.push({ start, end: i, tone });
    }
  }
  return ranges;
}

/** Each returned run list concatenates to exactly the same displayed row.
 * Layout owns tabs and wrapping; scanning reconstructed source lines preserves
 * quotes/comments over soft wraps and over actual newlines. Row indices absent
 * from the map should be drawn as ordinary code. */
export function highlightFenceRows(language: string, rows: readonly Row[]): ReadonlyMap<number, readonly SyntaxRun[]> {
  const lang = families.get(language.toLowerCase());
  if (!lang || !rows.length || rows.length > MAX_ROWS) return noHighlight;
  const chunks: string[] = [], starts: number[] = [];
  let size = 0;
  for (let i = 0; i < rows.length; i++) {
    if (i && rows[i]!.number !== rows[i - 1]!.number) { chunks.push("\n"); size++; }
    const text = rows[i]!.text;
    starts.push(size); size += text.length;
    if (size > MAX_CODE_UNITS) return noHighlight;
    chunks.push(text);
  }
  const ranges = scan(chunks.join(""), lang);
  if (!ranges?.length) return noHighlight;
  const result = new Map<number, SyntaxRun[]>();
  let r = 0, paints = 0;
  for (let i = 0; i < rows.length; i++) {
    const text = rows[i]!.text, start = starts[i]!, end = start + text.length;
    while (r < ranges.length && ranges[r]!.end <= start) r++;
    if (!text.length || r >= ranges.length || ranges[r]!.start >= end) continue;
    // ANSI style changes in the middle of a combined glyph can break how the
    // terminal draws it. Assign the entire grapheme the tone of its first unit.
    const edges = /[^\x20-\x7e]/.test(text) ? [...Array.from(graphemes.segment(text), g => g.index), text.length] : null;
    let e = 0, cursor = 0;
    const snap = (pos: number) => {
      if (!edges) return pos;
      while (edges[e]! < pos) e++;
      return edges[e]!;
    };
    const runs: SyntaxRun[] = [];
    for (let j = r; j < ranges.length && ranges[j]!.start < end; j++) {
      const token = ranges[j]!;
      const from = snap(Math.max(0, token.start - start)), to = snap(Math.min(text.length, token.end - start));
      if (to <= from) continue;
      if (++paints > MAX_ACCENTS) return noHighlight;
      if (from > cursor) runs.push({ text: text.slice(cursor, from) });
      runs.push({ text: text.slice(from, to), tone: token.tone }); cursor = to;
    }
    if (runs.length) {
      if (cursor < text.length) runs.push({ text: text.slice(cursor) });
      result.set(i, runs);
    }
  }
  return result;
}
