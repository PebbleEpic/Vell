import test from "node:test";
import assert from "node:assert/strict";
import {validateToolArguments as validate} from "../dist/core/tool-validation.js";
import {LIMITS} from "../dist/core/limits.js";
import {createToolSelection} from "../dist/core/tool-selection.js";
import {schemas} from "../dist/tools/registry.js";

const open = {name: "test", description: "Test envelope", parameters: {type: "object"}};
const tool = name => {
  const found = schemas.find(s => s.name === name);
  assert.ok(found, name);
  return found;
};
const checked = (name, obj) => validate(JSON.stringify(obj), tool(name));
const error = "Invalid tool argument JSON or schema shape";
const rejects = (raw, schema = open) => assert.throws(() => validate(raw, schema), {name: "Error", message: error});
const invalid = (name, obj) => rejects(JSON.stringify(obj), tool(name));

test("accepted records are ordinary JSON objects; preserve quotes, Unicode, CRLF, tabs and source text", () => {
  const input = {path: "日本語/δ.ts", old: "{ \"quote\": [1] }\r\n", new: "  \t// 🐦 \"__proto__\"\r\n"};
  const output = checked("edit_file", input);
  assert.deepEqual(output, input);
  assert.equal(Object.getPrototypeOf(output), Object.prototype);
  assert.deepEqual(validate(' \n\r\t{ "toString" : null, "hasOwnProperty": 4 }\t', open),
    {toString: null, hasOwnProperty: 4});
});

test("fixtures exercise required and optional fields on every current canonical schema", () => {
  function fixture(node) {
    if (node.enum) return node.enum[0];
    switch (node.type) {
      case "object": return Object.fromEntries(Object.entries(node.properties ?? {}).map(([k, v]) => [k, fixture(v)]));
      case "array": return Array.from({length: Math.max(1, node.minItems ?? 0)}, () => fixture(node.items));
      case "integer": return node.minimum ?? 0;
      case "boolean": return false;
      case "string": return "fixture";
      default: assert.fail("Uncovered schema type: " + node.type);
    }
  }
  for (const definition of schemas) {
    const sample = fixture(definition.parameters);
    assert.deepEqual(validate(JSON.stringify(sample), definition), sample, definition.name);
  }
});

test("duplicate names are detected by their decoded key even in open MCP data", () => {
  for (const raw of [
    '{"a":1,"a":2}', '{"a":1,"\\u0061":1}', '{"😀":1,"\\ud83d\\ude00":2}',
    '{"a\\/b":1,"a/b":2}', '{"a\\u0022b":1,"a\\"b":2}', '{"":null,"":false}',
    '{"server":"s","tool":"t","arguments":{"records":[{"x":1,"\\u0078":2}]}}',
  ]) rejects(raw, raw.includes('"server"') ? tool("mcp_call") : open);
  assert.deepEqual(validate('{"a":{"x":1},"b":{"x":2},"1":3,"01":4}', open), {a:{x:1}, b:{x:2}, "1":3, "01":4});
});

test("prototype-sensitive keys are forbidden at every depth, including escaped names; values are unaffected", () => {
  for (const raw of ['{"__proto__":{}}', '{"deeper":[{"constr\\u0075ctor":42}]}',
    '{"outer":{"x":{"prototype":true}}}', '{"\\u005f_proto__":{"polluted":true}}']) rejects(raw);
  assert.equal(Object.hasOwn(Object.prototype, "polluted"), false);
  assert.deepEqual(validate('{"content":["__proto__","constructor","prototype"]}', open),
    {content:["__proto__", "constructor", "prototype"]});
});

test("valid flexible MCP objects retain nested JSON; explicit tool envelopes still reject unknown fields", () => {
  const input = {server:"fixture", tool:"query", arguments:{criteria:[
    {nested:{active:true, score:0.625e-3, missing:null}}, ["a", 2.5, false], {}, []
  ], "unusual-key.key": {"toString":1}}};
  assert.deepEqual(checked("mcp_call", input), input);
  invalid("mcp_call", {...input, unexpected:true});
  for (const argumentsValue of [null, 1, "json", [], false]) invalid("mcp_call", {...input, arguments:argumentsValue});
  rejects('{"server":"s","tool":"t","arguments":{"nested":[1e9999]}}', tool("mcp_call"));
});

test("closed objects enforce required own keys and prevent implicit inherited properties", () => {
  invalid("get_plan", {extra:1});
  invalid("read_file", {});
  invalid("read_file", {path:null});
  invalid("read_file", {path:[], startLine:1});
  rejects('{"toString":"x"}', tool("read_file"));
  const schema = {name:"fixture", description:"", parameters:{type:"object",
    required:["toString"], properties:{toString:{type:"string"}}, additionalProperties:false}};
  rejects("{}", schema);
  assert.deepEqual(validate('{"toString":"own"}', schema), {toString:"own"});
});

test("nested first-party arrays, enum choices, required and additional fields are enforced", () => {
  const hunk = {old:"A", new:"B"};
  const file = {path:"a", hunks:[hunk]};
  assert.deepEqual(checked("apply_changes", {files:[file,{...file,path:"b"}]}).files[0], file);
  for (const files of [[file], [file, {path:"b", hunks:[]}], [file, {path:"b", hunks:[{new:"B"}]}],
    [file, {path:"b", hunks:[{...hunk, origin:"other"}]}], [file, {path:"b", hunks:[null]}],
    [file, {path:"b", hunks:Array(17).fill(hunk)}], Array(9).fill(file)]) invalid("apply_changes",{files});
  invalid("apply_patch", {path:"a",hunks:"A ⇒ B"});
  invalid("update_plan", {items:[{id:"1",title:"test",status:"DONE"}]});
  invalid("update_plan", {items:[{id:"1",status:"done"}]});
  invalid("delegate_parallel", {jobs:[]});
  const role = tool("delegate_parallel").parameters.properties.jobs.items.properties.role.enum[0];
  const job = {id:"scan",task:"inspect",role,dependsOn:["one","two","three"]};
  assert.deepEqual(checked("delegate_parallel", {jobs:[job],concurrency:3}).jobs[0], job);
  invalid("delegate_parallel", {jobs:[{...job, dependsOn:[1]}]});
  invalid("delegate_parallel", {jobs:[{...job, dependsOn:["a","b","c","d"]}]});
});

test("real virtual discovery schema enforces uniqueItems, enum and nonempty arrays", () => {
  const virtual = createToolSelection({prompt:"read README.md", mode:"code", schemas, enabled:true}).available
    .find(s => s.name === "discover_tools");
  assert.ok(virtual);
  assert.deepEqual(validate('{"groups":["all"]}', virtual), {groups:["all"]});
  for (const raw of ['{"groups":[]}', '{"groups":["git","git"]}', '{"groups":["unknown"]}',
    '{"groups":[null]}','{"groups":["git"],"extra":1}']) rejects(raw, virtual);
});

test("noncoercive boolean, finite safe integers and inclusive min/max", () => {
  invalid("git_diff", {staged:0});
  invalid("git_diff", {staged:"false"});
  const s = tool("web_search");
  for (const text of ["1", "8", "80e-1", "10e-1", "1.000", "0.100e1"]) {
    assert.equal(validate('{"query":"q","max_results":'+text+'}', s).max_results, Number(text));
  }
  for (const text of ['"1"', "null", "true", "[]", "0", "9", "1.5", "10000000000000000", "1e999",
    "1.00000000000000000001", "7.99999999999999999999"]) rejects('{"query":"q","max_results":'+text+'}', s);
  const schema = {name:"fixture",description:"",parameters:{type:"object",properties:{x:{type:"integer"}}}};
  for (const raw of ['{"x":9007199254740992}', '{"x":-9007199254740993}', '{"x":1e-99999}']) rejects(raw, schema);
  assert.equal(validate('{"x":-29e2}', schema).x, -2900);
  assert.equal(validate('{"x":0.00000e-99999}', schema).x, 0);
});

test("maxLength measures Unicode code points, rather than UTF-16 code units or bytes", () => {
  const emoji = "🐦";
  assert.equal(checked("web_search", {query:emoji.repeat(800)}).query.length, 1600);
  invalid("web_search", {query:emoji.repeat(801)});
  invalid("web_fetch", {url:"a".repeat(2049)});
  const one = {name:"s",description:"",parameters:{type:"object",properties:{x:{type:"string",minLength:1,maxLength:1}}}};
  assert.equal(validate('{"x":"\\ud83d\\udc26"}', one).x, emoji);
  rejects('{"x":""}', one);
  rejects('{"x":"a\\u0301"}', one); // one displayed grapheme, two code points
});

test("rejects malformed JSON and non-object roots without disclosing sensitive input", () => {
  for (const x of [undefined, 2, {}, "", "false", "null", '"txt"', "44", "[]", '{"k":undefined}',
    '{"k":NaN}', '{"k":Infinity}', '{"k":01}', '{"k":1.}', '{"k":+2}', '{"k":1e}',
    '{"k":true false}', '{"k":"secret-\\uZ123"}', '{"secret\\n\\q":true}',
    '{"k":"bad\nline"}', '{"k":[,1]}', '{"k":[1,]}', '{"k":1,}', '{"a":1}{}',
    '{"a":1} \u00a0', '\ufeff{"ok":true}', '{"k": [1}', '{"a"true}', '{"k":"unterminated\\"}']) rejects(x);
});

test("64 KiB means actual UTF-8 wire bytes: accepted exact bound and rejected one byte beyond", () => {
  const overhead = Buffer.byteLength('{"x":""}');
  const count = LIMITS.promptBytes - overhead;
  const wire = '{"x":"' + "🐦".repeat(Math.floor(count/4)) + "a".repeat(count%4) + '"}';
  assert.equal(Buffer.byteLength(wire), LIMITS.promptBytes);
  assert.equal(validate(wire,open).x.length, 2*Math.floor(count/4)+count%4);
  assert.ok((wire+" ").length < LIMITS.promptBytes);
  rejects(wire+" ");
});

test("depth and breadth are enforced on open arguments before a deep recursive walk", () => {
  const nested = levels => '{"v":'+'['.repeat(levels)+'0'+']'.repeat(levels)+'}';
  validate(nested(31), open); // root plus 31 arrays
  rejects(nested(32));
  rejects(nested(12000));
  const nodes = n => '{"rows":[' + Array(n).fill("0").join(",") + ']}';
  assert.equal(validate(nodes(8190), open).rows.length, 8190); // object + array + 8190 scalars
  rejects(nodes(8191));
  const wide = Object.fromEntries(Array.from({length: 8192}, (_,i) => [i.toString(36), 0]));
  assert.ok(Buffer.byteLength(JSON.stringify(wide)) <= LIMITS.promptBytes);
  rejects(JSON.stringify(wide));
});

test("additional-property schemas and structural uniqueItems check full values, not string concatenations", () => {
  const s = {name:"test",description:"",parameters:{type:"object",properties:{m:{type:"object",additionalProperties:{type:"boolean"}},
    a:{type:"array",uniqueItems:true}},additionalProperties:false}};
  rejects('{"m":{"a":0}}', s);
  rejects('{"a":[{"a":1,"b":2},{"b":2,"a":1}]}', s);
  const values = {m:{a:false},a:[{a:1,b:2},{a:"1",b:2}, "null", null, [1,"2"],["1",2]]};
  assert.deepEqual(validate(JSON.stringify(values),s), values);
});

test("unsupported advertised constraints fail closed; no coercion or accidental acceptance", () => {
  for (const rule of [{type:"integer",multipleOf:2}, {type:"bad-type"}, {anyOf:[{type:"string"}]}]) {
    rejects('{"x":2}', {name:"future",description:"",parameters:{type:"object",properties:{x:rule}}});
  }
});

test("deterministic round-trip corpus agrees with native JSON.parse for supported safe JSON", () => {
  let state = 0x5eeda12;
  const random = n => ((state = (Math.imul(1664525, state) + 1013904223) >>> 0) % n);
  const texts = ["", "a:b", "{hidden}", "y\u0000z", 'a"b', "foo/bar", "\\\\", "ñ", "漢字", "🐦", "\ud834", "a\nb"];
  const scalar = () => [null, !!random(2), (random(90000)-45000)/8, texts[random(texts.length)]][random(4)];
  function entry(level) {
    const kind = random(3);
    if (!level || kind === 0) return scalar();
    if (kind === 1) return Array.from({length:random(5)}, () => entry(level-1));
    return Object.fromEntries(Array.from({length:random(5)}, (_,i) => [texts[random(texts.length)]+i,entry(level-1)]));
  }
  for (let i=0; i<360; i++) {
    const raw = JSON.stringify({case:i,value:entry(4)}, null, i%3);
    assert.deepEqual(validate(raw,open), JSON.parse(raw));
  }
});
