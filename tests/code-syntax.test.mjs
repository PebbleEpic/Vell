import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const bundle = await build({
  stdin: { contents: 'export * from "./src/vell/code-syntax.ts";export * from "./src/vell/code-layout.ts";', resolveDir: process.cwd() },
  bundle: true, platform: "node", format: "esm", write: false, logLevel: "silent",
});
const { highlightFenceRows, layoutCode, selectSyntaxFences } = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const seg = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const symbols = (s) => Array.from(seg.segment(s), x => x.segment);

function inspect(source, lang, width = 90) {
  const { rows } = layoutCode(source, lang, width);
  const marked = highlightFenceRows(lang, rows);
  const runs = rows.map(({text}, i) => {
    const runs = marked.get(i) ?? [{text}];
    assert.equal(runs.map(r => r.text).join(""), text);
    assert.deepEqual(runs.flatMap(r => symbols(r.text)), symbols(text), "a color change fell inside a grapheme");
    return runs;
  });
  return { marked, runs, rows };
}
const markedRuns = (src, lang) => inspect(src, lang).runs.flat().filter(r => r.tone).map(r => [r.text, r.tone]);

test("TS, JS, C, Rust, Python, shell and JSON select only registered lexical families", () => {
  for (const tag of ["TS", "typescript", "tsx", "js", "mjs"])
    assert.deepEqual(markedRuns('const sum = add(12, "x"); // end', tag),
      [["const","keyword"],["add","function"],["12","number"],['"x"',"string"],["// end","comment"]]);
  assert.deepEqual(markedRuns("fn next(v: i16) { 0xA2 }", "Rust"), [["fn","keyword"],["next","function"],["0xA2","number"]]);
  assert.deepEqual(markedRuns("int main() { return 0; }", "c++"), [["int","keyword"],["main","function"],["return","keyword"],["0","number"]]);
  assert.deepEqual(markedRuns("def f(): return True # done", "py"), [["def","keyword"],["f","function"],["return","keyword"],["True","keyword"],["# done","comment"]]);
  assert.deepEqual(markedRuns('if ok; then echo "$PATH"; fi # done', "bash"), [["if","keyword"],["then","keyword"],['"$PATH"',"string"],["fi","keyword"],["# done","comment"]]);
  assert.deepEqual(markedRuns('{"ok":true,"v":1.5e-2,"a":null}', "json"), [['"ok"',"string"],["true","keyword"],['"v"',"string"],["1.5e-2","number"],['"a"',"string"],["null","keyword"]]);
  for (const tag of ["", "ini", "plaintext", "diff", "constructor", "__proto__", "js;evil"])
    assert.equal(inspect('const f = sum(12, "x"); // end', tag).marked.size, 0);
});

test("comment and string delimiters inside another token do not leak color into following code", () => {
  assert.deepEqual(markedRuns('const s = "a\\"//b"; // "done"', "js"),
    [["const","keyword"],['"a\\"//b"',"string"],['// "done"',"comment"]]);
  assert.deepEqual(markedRuns("/* first /* second */ end */ let v = 9", "rs"),
    [["/* first /* second */ end */","comment"],["let","keyword"],["9","number"]]);
  assert.deepEqual(markedRuns("fn f<'a>(v: &'a str) { let c = 'x'; }", "rust"),
    [["fn","keyword"],["let","keyword"],["'x'","string"]]); // generic call not asserted as a function
  // Shell '#' inside an argument/special parameter is not a comment.
  assert.deepEqual(markedRuns('echo a#b $# \\# "#not comment"; # yes', "sh"),
    [['"#not comment"',"string"],["# yes","comment"]]);
  assert.deepEqual(markedRuns('x = """one\ntwo"""\nreturn 3', "python"),
    [['"""one',"string"],['two"""',"string"],["return","keyword"],["3","number"]]);
});

test("soft-wraps preserve multiline comment, literal values, blank rows, and tab stops", () => {
  const wide = inspect("/*START\ninside comment until stop*/\n\t\n\tconst v = \"ab\t終\";\n", "ts", 5);
  assert.ok(wide.rows.some(r => r.continuation));
  const tones = wide.runs.map(r => r.flatMap(s => Array(s.text.length).fill(s.tone ?? null)));
  for (let i = 0; i < wide.rows.length; i++) {
    if (wide.rows[i].number <= 2) assert.ok(tones[i].every(t => t === "comment"));
    if (wide.rows[i].number === 3) assert.ok(tones[i].every(t => t === null));
  }
  assert.deepEqual(wide.runs.flat().filter(r => r.tone === "keyword").map(r => r.text).join(""), "const");
  assert.equal(wide.rows.filter(r => r.number === 4).map(r=>r.text).join(""), '    const v = "ab   終";');
  const templates = inspect("const s = `a\n// not a comment\nend`\nreturn false", "js", 5);
  for (let i = 0; i < templates.rows.length; i++) {
    if (templates.rows[i].number === 2) assert.ok(templates.runs[i].every(r => r.tone === "string"));
  }
});

test("graphemes stay intact at color boundaries, not just at display row boundaries", () => {
  const examples = [
    'const sample = "a"\u0301;', 'return 1\ufe0f\u20e3;', "return(0)\u0301",
    'let e\u0301 = "👨‍👩‍👧‍👦🇧🇷\t東京"; // 🦊', "consté defनमस्ते = 7",
    'const v = 2\u0301\u0308; return add(3)', "fn 🇧🇷() { true }",
  ];
  for (const source of examples) for (const w of [2,3,4,5,10,18,80]) inspect(source, "ts", w);
});

test("per-fence source, display rows and painted fragments are bounded without truncating literal code", () => {
  for (const [input, width] of [
    ["const " + "z".repeat(25000), 256], [Array.from({length: 513},() => "let n").join("\n"), 80],
    ["1;".repeat(513), 80], ['"x"\n'.repeat(510) + '"a long string spanning six rows at this width"', 4],
  ]) {
    const result = inspect(input,"ts",width);
    assert.equal(result.marked.size, 0);
    assert.equal(result.rows.map(r=>r.text).join(""),input.replaceAll("\n",""));
  }
  const sample = inspect("1;".repeat(256), "ts", 80);
  assert.ok([...sample.marked.values()].flat().length <= 512);
});

test("partially streamed syntax remains lossless and settles to the same complete colors", () => {
  const src = 'const n = call("東京✨", 2.7e+4); /*note*/';
  for (let i = 1; i <= src.length; i++) {
    // Individual network deltas need not end at a tokenizer boundary.
    for (const width of [7,60]) inspect(src.slice(0,i), "js",width);
  }
  assert.deepEqual(markedRuns(src,"js").at(-1), ["/*note*/","comment"]);
});

test("many collocated fences share one source/quantity budget without consuming it on unsupported tags", () => {
  const mk=(lang="js",n=10)=>({ type:"code",lang,text:"x".repeat(n) });
  const item=mk("py"), quoted=mk("c++"), unknown=mk("patch"), huge=mk("js",32*1024), tiny=Array.from({length:20},()=>mk("ts"));
  const allowed=selectSyntaxFences([
    unknown,huge,{type:"list",items:[{type:"list_item",tokens:[item]}]},
    {type:"blockquote",tokens:[quoted]},...tiny,
  ]);
  assert.ok(allowed.has(item)&&allowed.has(quoted)&&!allowed.has(unknown)&&!allowed.has(huge));
  assert.equal(tiny.filter(t=>allowed.has(t)).length,6);
  const a=mk("js",24000),b=mk("js",24000),c=mk("js",2000),d=mk("js",10);
  const constrained=selectSyntaxFences([a,b,c,d]);
  assert.ok(constrained.has(a)&&constrained.has(b)&&!constrained.has(c)&&constrained.has(d));
});
