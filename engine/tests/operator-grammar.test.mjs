import test from "node:test";
import assert from "node:assert/strict";
import {parseOperatorArguments,validateOperatorArguments,OPERATOR_NAMES,OPERATOR_USAGE,OPERATOR_MENU} from "../dist/cli/operator-grammar.js";
import {parseArgs,commandHelp} from "../dist/cli/args.js";
test("operator menu covers all user-facing modules with explicit no-execution commands",()=>{
 assert.deepEqual(new Set(OPERATOR_MENU.map(x=>x.id)),new Set(OPERATOR_NAMES));
 for(const n of OPERATOR_NAMES){assert.match(commandHelp(n),new RegExp("vell "+n));assert.ok(OPERATOR_USAGE[n].detail);}
 for(const row of OPERATOR_MENU)assert.match(row.command,/^\/[a-z]+ (?:list|inventory|status)$/u);
});
test("quoted slash arguments remain literal, preserve Windows paths and reject controls",()=>{
 assert.deepEqual(parseOperatorArguments('add fact "My topic" "Use C:\\Users\\me\\repo" tag'),["add","fact","My topic","Use C:\\Users\\me\\repo","tag"]);
 assert.deepEqual(parseOperatorArguments("search 'literal $(never-execute)'"),["search","literal $(never-execute)"]);
 assert.deepEqual(parseOperatorArguments('title "mixed \\"quotes\\""'),["title",'mixed "quotes"']);
 assert.throws(()=>parseOperatorArguments('add "unterminated'));
 assert.throws(()=>parseOperatorArguments("add\x1b[0m"));
});
test("for each command invalid verb and malformed arguments fail before config/storage",()=>{
 for(const n of OPERATOR_NAMES){assert.throws(()=>parseArgs([n,"unknown"]));assert.throws(()=>parseArgs([n,"help","extra"]));assert.equal(parseArgs([n,"help"]).command,"help");}
 assert.throws(()=>parseArgs(["route","run","profile"]));
 assert.throws(()=>parseArgs(["automation","add","name","every:1m","shell","echo"]));
 assert.throws(()=>parseArgs(["worktree","promote"]));
 assert.throws(()=>parseArgs(["eval","compare","one.json"]));
 assert.throws(()=>parseArgs(["memory","add","fact","title"]));
 assert.throws(()=>parseArgs(["skillpack","import","a","b"]));
 assert.throws(()=>parseArgs(["brief","search"]));
});
test("explicit command syntax is preserved as argv with no implicit provider selection",()=>{
 assert.deepEqual(parseArgs(["--no-save","--json","brief","search","authentication"]).values,["search","authentication"]);
 assert.deepEqual(parseArgs(["memory","add","fact","title","text with spaces","tag"]).values,["add","fact","title","text with spaces","tag"]);
 assert.doesNotThrow(()=>validateOperatorArguments("route",["run","planner","inspect repo"]));
 assert.doesNotThrow(()=>validateOperatorArguments("eval",["run","builtin","3"]));
 assert.doesNotThrow(()=>validateOperatorArguments("skillpack",["capture","name","description","uuid"]));
});
