import test from "node:test";
import assert from "node:assert/strict";
import {toolLabel,toolTarget,toolSummary,elapsedLabel} from "../dist/ui/tool-presentation.js";
test("summaries expose measured counts instead of JSON or fake success",()=>{
 assert.equal(toolSummary("search_text","done",'{"hits":[{},{}],"truncated":true}'),"2 matches · limited");
 assert.equal(toolSummary("list_files","done",'{"files":["a"],"truncated":false}'),"1 entry");
 assert.equal(toolSummary("run_command","error",'{"status":1,"stdout":"failed"}'),"exit 1");
 assert.equal(toolSummary("run_command","error",'{"timedOut":true}'),"timed out");
 assert.equal(toolSummary("read_file","done","hello\nworld"),"2 displayed lines");
 assert.equal(toolSummary("delegate_parallel","done",'{"jobs":[{"status":"completed"},{"status":"failed"}]}'),"1 completed job / 2");
 assert.equal(toolLabel("read_file"),"Read");
 assert.equal(elapsedLabel(2051),"2.1s");
});
test("target is bounded, sanitized and never contains full patch contents",()=>{
 assert.equal(toolTarget("edit_file",'{"path":"src/main.ts","old":"secret","new":"hidden"}'),"src/main.ts");
 assert.match(toolTarget("run_command",'{"argv":["node","a b.js"]}'),/node "a b.js"/);
 assert.equal(toolTarget("search_text",'{"query":"abc","path":"."}'),'"abc" in .');
 assert.equal(toolSummary("run_command","done","{unparseable"),"");
 assert.doesNotMatch(toolTarget("read_file",JSON.stringify({path:"x\u001b[31m"})),/\u001b/);
});
