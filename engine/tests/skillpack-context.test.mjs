import test from "node:test";
import assert from "node:assert/strict";
import { normalizeContent, PACK_LIMITS } from "../dist/skillpacks/manifest.js";
import { selectSkillpackContext, evaluatePack, searchSkillpacks } from "../dist/skillpacks/context.js";

const manifest = { schema:1,name:"analysis",version:"2.0.0",description:"Database and backend auditing",tags:["audit","sql"] };
const asPack = (main, refs = [], cases = []) => normalizeContent(manifest, [{path:"SKILL.md",content:main},...refs,...cases]);
const ref = (name, content) => ({path:"references/" + name + ".md",content});
const example = (name, query, include, exclude, budgetBytes = 4096) => ({
  path:"examples/" + name + ".json", content: JSON.stringify({name,query,include,exclude,budgetBytes}),
});
test("progressive selection ranks references and never includes fixtures or zero-score notes", () => {
  const pack = asPack("# Audit", [ref("sql-indexes","Indexes and SQL performance"),ref("layout","Typography and font sizes")],
    [example("case","sql indexes",["references/sql-indexes.md"],["references/layout.md"])]);
  const out = selectSkillpackContext(pack,"sql indexes",2048);
  assert.deepEqual(out.included, ["SKILL.md","references/sql-indexes.md"]);
  assert.deepEqual(out.excluded, ["references/layout.md"]);
  assert.equal(out.truncated,false);
  assert.equal(out.bytes,Buffer.byteLength(out.text));
  assert.equal(evaluatePack(pack)[0].pass,true);
});
test("strict budgets include framing bytes, preserve whole Unicode code points", () => {
  const pack = asPack("😀𠮷\n".repeat(2500),[ref("sql","SQL")]);
  for (const budget of [512, 1000, 2048, 4096, 8192, PACK_LIMITS.contextBytes]) {
    const out = selectSkillpackContext(pack,"sql",budget);
    assert.ok(Buffer.byteLength(out.text) <= budget);
    const parsed = JSON.parse(out.text.split("\n")[1]);
    assert.ok(parsed.files[0].content.length > 0);
    assert.equal(parsed.files[0].content.includes("\uFFFD"),false);
    assert.equal(parsed.truncated,out.truncated);
    assert.ok(pack.files[0].content.startsWith(parsed.files[0].content));
  }
  assert.throws(() => selectSkillpackContext(pack,"sql",100),/budget/);
});
test("large reference omitted with explicit truncation and unaffected other relevant references", () => {
  const pack = asPack("Small main", [ref("sql-large","sql ".repeat(1000)),ref("sql-small","sql")]);
  const out = selectSkillpackContext(pack,"sql",512);
  assert.ok(out.truncated);
  assert.ok(out.excluded.includes("references/sql-large.md"));
  assert.ok(out.included.includes("references/sql-small.md"));
});
test("fixture failure status does not imply successful model evaluation", () => {
  const p = asPack("# Skill",[ref("d","database"),ref("b","browser")],[example("failure","browser",["references/d.md"],["references/b.md"])]);
  const rows = evaluatePack(p);
  assert.equal(rows[0].pass,false);
  assert.deepEqual(rows[0].failures,["missing references/d.md","unexpected references/b.md"]);
});
test("search uses metadata only, bounded and deterministic", () => {
  const base = {digest:"0".repeat(64), origin:{kind:"directory",source:"x",importedAt:new Date().toISOString()},count:1};
  const rows = [
    {...base,manifest},
    {...base,manifest:{...manifest,name:"sql-helper",description:"SQL database migration",tags:["database"]}},
    {...base,manifest:{...manifest,name:"layout",description:"UI typography and spacing",tags:["frontend"]}},
  ];
  assert.deepEqual(searchSkillpacks(rows,"SQL database").map(x=>x.metadata.manifest.name),["sql-helper","analysis"]);
  assert.deepEqual(searchSkillpacks(rows,"unmatched"),[]);
  assert.deepEqual(searchSkillpacks(rows,"the a"),[]);
  assert.equal(searchSkillpacks(rows,"sql database",1).length,1);
  assert.throws(()=>searchSkillpacks(rows,"x",49),/limit/);
});
test("selection is deterministic, low relevance never widens context", () => {
  const refs = Array.from({length:10},(_,i)=>ref("sql-" + i,"sql database operation " + i));
  const pack = asPack("Main",refs);
  const a = selectSkillpackContext(pack,"sql",4096), b = selectSkillpackContext(pack,"sql",4096);
  assert.deepEqual(a,b);
  assert.equal(a.included.length,PACK_LIMITS.references+1);
  assert.equal(selectSkillpackContext(pack,"unrelated",4096).included.length,1);
});
test("session draft contains plan titles and bounded outcomes, no transcript/tool payloads", async () => {
  const {draftFromSession}=await import("../dist/skillpacks/draft.js");
  const session={id:"01234567-0123-0123-0123-0123456789ab",interrupted:false,
    plan:[{id:"step1",title:"Inspect project",status:"done"},{id:"step2",title:"Verify changes",status:"done"}],
    journal:[{name:"read",status:"ok",arguments:"private secret"},{name:"execute",status:"denied",result:"private data"}],
    messages:[{role:"user",content:"private transcript"}],title:"unrelated private title",model:"internal model"};
  const draft=draftFromSession(session,"repeat-review","Reusable review workflow");
  assert.equal(draft.kind,"session-draft");
  const content=draft.content.files[0].content;
  assert.match(content,/not a verified best practice/);
  assert.match(content,/Inspect project/);
  assert.match(content,/1 ok, 0 error, 1 denied/);
  assert.doesNotMatch(content,/private secret|private data|private transcript|internal model|unrelated private title/);
  assert.throws(()=>draftFromSession({...session,interrupted:true},"repeat-review","Workflow"),/non-interrupted/);
  assert.throws(()=>draftFromSession({...session,plan:[{...session.plan[0],status:"pending"}]},"repeat-review","Workflow"),/complete recorded plan/);
});
