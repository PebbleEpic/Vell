import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,writeFile,rm,symlink,link,mkdir,rename} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {Workspace} from "../dist/tools/workspace.js";
import {readLineRange,parseRange,RANGE_LIMITS} from "../dist/tools/range-read.js";
import {Registry} from "../dist/tools/registry.js";
import {toolTarget,toolSummary} from "../dist/ui/tool-presentation.js";
async function fixture(t){const root=await mkdtemp(path.join(os.tmpdir(),"vell-range-"));t.after(()=>rm(root,{recursive:true,force:true}));return {root,workspace:await Workspace.create(root)};}
const call=(args)=>({name:"read_file",id:"range",arguments:JSON.stringify(args)});
test("one-based range preserves mixed line endings, BOM and multibyte text",async t=>{
 const {root,workspace}=await fixture(t);await writeFile(path.join(root,"source.ts"),"\ufefffirst\r\n🍊second\n\nlast");
 const r=await readLineRange(workspace,"source.ts",{startLine:1,endLine:9});
 assert.deepEqual(r.lines,[{line:1,text:"\ufefffirst",ending:"crlf"},{line:2,text:"🍊second",ending:"lf"},{line:3,text:"",ending:"lf"},{line:4,text:"last",ending:"none"}]);assert.equal(r.eof,true);assert.equal(r.nextLine,null);
});
test("large file targeted reads use bounded scan and never expose skipped lines",async t=>{
 const {root,workspace}=await fixture(t);const body=Array.from({length:100000},(_,i)=>"line "+(i+1)+" "+(i===2999?"secret-outside":"x".repeat(36))+"\n").join("");
 await writeFile(path.join(root,"large.txt"),body);await assert.rejects(workspace.read("large.txt"),/bounded/);
 const r=await readLineRange(workspace,"large.txt",{startLine:3001,endLine:3008});assert.equal(r.lines.length,8);assert.equal(r.lines[0].text.startsWith("line 3001 "),true);assert.equal(r.nextLine,3009);assert.ok(r.scannedBytes<Buffer.byteLength(body)/10);assert.doesNotMatch(JSON.stringify(r),/secret-outside/);
});
test("UTF-8 and CRLF straddle read chunk, skipped giant line is not retained",async t=>{
 const {root,workspace}=await fixture(t);await writeFile(path.join(root,"boundary.txt"),"x".repeat(RANGE_LIMITS.chunkBytes-2)+"🍊\r\nlast\r\n");
 const r=await readLineRange(workspace,"boundary.txt",{startLine:2,endLine:5});assert.deepEqual(r.lines,[{line:2,text:"last",ending:"crlf"}]);assert.equal(r.eof,true);
});
test("range pagination limits JSON bytes without losing or clipping a line",async t=>{
 const {root,workspace}=await fixture(t);const body=Array.from({length:40},(_,i)=>'"\\'.repeat(300)+i+"\n");
 await writeFile(path.join(root,"escape.txt"),body.join(""));let pos=1,all=[];
 while(pos<=40){const r=await readLineRange(workspace,"escape.txt",{startLine:pos,endLine:45});assert.ok(Buffer.byteLength(JSON.stringify(r))<=RANGE_LIMITS.wireBytes);all.push(...r.lines);if(r.nextLine===null)break;assert.ok(r.nextLine>pos);pos=r.nextLine;}
 assert.equal(all.length,40);assert.deepEqual(all.map(x=>x.text+"\n"),body);
});
test("bounds, oversized line, invalid UTF8 and binary prefix fail closed",async t=>{
 const {root,workspace}=await fixture(t);for(const a of [[0,1],[1,202],[2,1],[1,1.5],[1,undefined]])assert.throws(()=>parseRange(...a));
 await writeFile(path.join(root,"long.txt"),"x".repeat(25000));await assert.rejects(readLineRange(workspace,"long.txt",parseRange(1,1)),/line exceeds/);
 await writeFile(path.join(root,"binary.txt"),Buffer.from([0,10,120]));await assert.rejects(readLineRange(workspace,"binary.txt",parseRange(2,2)),/Binary/);
 await writeFile(path.join(root,"malformed.txt"),Buffer.from([255,10,120]));await assert.rejects(readLineRange(workspace,"malformed.txt",parseRange(2,2)));
 const c=new AbortController();c.abort();await assert.rejects(readLineRange(workspace,"long.txt",parseRange(1,1),c.signal),/cancelled/);
});
test("range read uses existing guarded paths and approval, plan mode remains valid",async t=>{
 const {root,workspace}=await fixture(t);await writeFile(path.join(root,"a.txt"),"one\ntwo\nthree\n");await writeFile(path.join(root,".env"),"key=not-shareable");
 const denied=new Registry(workspace,async()=>false,s=>s);assert.equal((await denied.invoke(call({path:"a.txt",startLine:2,endLine:2}))).status,"denied");
 let approved=0;const yes=new Registry(workspace,async r=>{approved++;assert.match(r.detail,/lines only|selected lines/i);return true},s=>s);yes.setMode("plan");
 const r=await yes.invoke(call({path:"a.txt",startLine:2,endLine:2}));assert.equal(r.status,"ok");assert.deepEqual(JSON.parse(r.content).lines,[{line:2,text:"two",ending:"lf"}]);assert.equal(approved,1);
 assert.equal((await yes.invoke(call({path:"a.txt",startLine:1}))).status,"error");assert.equal((await yes.invoke(call({path:".env",startLine:1,endLine:1}))).status,"error");assert.equal(approved,1);
 if(process.platform!=="win32"){await symlink(path.join(root,"a.txt"),path.join(root,"alias.txt"));await assert.rejects(readLineRange(workspace,"alias.txt",parseRange(1,1)));await link(path.join(root,"a.txt"),path.join(root,"hard.txt"));await assert.rejects(readLineRange(workspace,"a.txt",parseRange(1,1)));}
});
test("range read retains complete result under normal redaction and TUI shows selected line count",async t=>{
 const {root,workspace}=await fixture(t);await writeFile(path.join(root,"secret.txt"),"before\nfixture-token\nafter");
 const r=await new Registry(workspace,async()=>true,s=>s.replaceAll("fixture-token","[REDACTED]")).invoke(call({path:"secret.txt",startLine:2,endLine:2}));
 assert.equal(r.status,"ok");assert.equal(JSON.parse(r.content).lines[0].text,"[REDACTED]");assert.equal(toolTarget("read_file",call({path:"secret.txt",startLine:2,endLine:2}).arguments),"secret.txt · 2–2");assert.equal(toolSummary("read_file","done",r.content),"1 line");
});
