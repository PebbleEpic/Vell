import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import stringWidth from "string-width";

const bundle = await build({entryPoints:["src/vell/code-layout.ts"], bundle:true, platform:"node", format:"esm", write:false, logLevel:"silent"});
const {fenceLanguage, layoutCode} = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const textRows = result => result.rows.map(r => r.text);

test("fence title admits language tags, not paths, terminal escapes or arbitrary attributes", () => {
  for (const name of ["C++", "c#", "tsx", "objective-c", "yml"]) assert.equal(fenceLanguage(name + " filename=private"), name);
  for (const rejected of ["", "./private.ts", "{.python}", "ts\x1b[0m", "a".repeat(25)]) assert.equal(fenceLanguage(rejected), "");
});

test("ASCII layout preserves trailing spaces, blank source lines and visual continuations", () => {
  const block = layoutCode("abcdefgh\n\nAB  \n", "js", 4);
  assert.equal(block.lineCount, 4);
  assert.deepEqual(textRows(block), ["abcd", "efgh", "", "AB  ", ""]);
  assert.deepEqual(block.rows.map(r => [r.number, r.continuation]), [[1,false],[1,true],[2,false],[3,false],[4,false]]);
});

test("tab stops are computed in source columns even after a soft wrap", () => {
  assert.deepEqual(textRows(layoutCode("abcde\tz", "", 5)), ["abcde", "   z"]);
  assert.deepEqual(textRows(layoutCode("abc\tX", "", 2)), ["ab", "c ", "X"]);
  const value = "ab\t\u754c\txyz\t!";
  for (let width=2; width<=16; width++) {
    const block = layoutCode(value, "", width);
    assert.equal(textRows(block).join(""), "ab  \u754c  xyz !");
    assert.ok(block.rows.every(r => stringWidth(r.text) <= width));
  }
});

test("wrapping doesn't split combining marks, family emoji, or flag graphemes", () => {
  const parts = ["a\u0301", "中", "👨‍👩‍👧‍👦", "🇧🇷", "x"];
  const value = parts.join("");
  for (let width=2; width<=12; width++) {
    const block = layoutCode(value, "js", width);
    assert.equal(textRows(block).join(""), value);
    assert.deepEqual(block.rows.flatMap(r => Array.from(new Intl.Segmenter().segment(r.text), x => x.segment)), parts);
    assert.ok(block.rows.every(r => stringWidth(r.text) <= width));
  }
});

test("numbers don't compete with commands, diffs, single-line or narrow snippets", () => {
  const source = Array.from({length:12}, (_,i) => String(i)).join("\n");
  assert.equal(layoutCode(source, "ts", 48).digits, 2);
  assert.equal(layoutCode(source, "ts", 48).contentWidth, 44);
  for (const language of ["", "pwsh", "console", "bash", "diff", "text"]) assert.equal(layoutCode(source, language, 100).digits, 0);
  assert.equal(layoutCode(source, "ts", 47).digits, 0);
  assert.equal(layoutCode("a\nb", "ts", 80).digits, 0);
});

test("literal diff signs survive monochrome rendering and wrapped diff metadata stays distinct", () => {
  const value = "--- a/source\n+++ b/source\n@@ -1 +1 @@\n-old\n+new\n context";
  const block = layoutCode(value, "diff", 6);
  assert.deepEqual(block.rows.filter(r => !r.continuation).map(r => r.tone), ["context","context","context","removal","addition","body"]);
  assert.ok(block.rows.filter(r => r.continuation).every(r => r.tone === "context" || r.tone === "body"));
  assert.ok(layoutCode(value, "js", 20).rows.every(r => r.tone === "body"));
});
