import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
async function moduleOf(entry){const r=await build({entryPoints:[entry],bundle:true,platform:"node",format:"esm",write:false,logLevel:"silent"});return await import("data:text/javascript;base64,"+Buffer.from(r.outputFiles[0].contents).toString("base64"));}
const {compactNumber,gauge,fuzzyRank,mouseEnabled,safeNotice,transportActivityLabel}=await moduleOf("src/vell/ui-model.ts");
const {changeView,sidePairs}=await moduleOf("src/vell/change-view.ts");
test("context gauge never invents utilization for unknown windows",()=>{
 assert.deepEqual(gauge(null),{bar:"",label:"unknown",warning:false});
 assert.equal(gauge(NaN).label,"unknown");assert.equal(gauge(.24).label,"24%");
 assert.equal(gauge(.24).bar,"▰▰▱▱▱");assert.equal(gauge(.84).warning,false);assert.equal(gauge(.85).warning,true);
 assert.equal(gauge(0).bar,"▱▱▱▱▱");assert.equal(compactNumber(18400),"18.4k");
});
test("fuzzy model search is stable, subsequence-capable and favors exact identifiers",()=>{
 const items=[{id:"fixture-coder",label:"Coding"},{id:"fixture-reasoning",label:"Reasoning"},{id:"fixture-fast",label:"Fast"}];
 assert.equal(fuzzyRank(items,"frsn")[0].id,"fixture-reasoning");
 assert.deepEqual(fuzzyRank(items,"fixture reason").map(x=>x.id),["fixture-reasoning"]);
 assert.deepEqual(fuzzyRank(items,"unmatched"),[]);assert.equal(fuzzyRank(items,"",x=>x.id==="fixture-fast"?100:0)[0].id,"fixture-fast");
});
test("SGR mouse reporting is limited to interactive terminals and can be disabled",()=>{
 assert.equal(mouseEnabled({TERM:"xterm-256color",VELL_MOUSE:"1"},true,true),true);
 assert.equal(mouseEnabled({TERM:"xterm-256color"},true,true),true);
 assert.equal(mouseEnabled({TERM:"xterm-256color",VELL_MOUSE:"0"},true,true),false);
 assert.equal(mouseEnabled({TERM:"dumb",VELL_MOUSE:"1"},true,true),false);
 assert.equal(mouseEnabled({TERM:"xterm",VELL_MOUSE:"1"},false,true),false);
});
test("routine notices omit raw UUIDs, nonidentifier text untouched",()=>{
 assert.equal(safeNotice("saved 07ba9c74-0306-4d8d-87a8-bc08408a180b"),"saved [saved session]");
 assert.equal(safeNotice("Report archived"),"Report archived");
});
test("actual reviewed diff excludes unchanged lines from additions/removals",()=>{
 const result=changeView({kind:"replace",path:"x",before:"alpha\nold\nsame\n",after:"alpha\nnew\nsame\n"});
 assert.equal(result.exact,true);assert.equal(result.additions,1);assert.equal(result.removals,1);
 assert.deepEqual(result.lines.map(r=>r.kind),["same","remove","add","same"]);
 const pairs=sidePairs(result.lines);assert.equal(pairs.length,3);assert.equal(pairs[1].left.text,"old⏎");assert.equal(pairs[1].right.text,"new⏎");
});
test("diff counts CRLF/LF edits, empty creation and deleted final newline accurately",()=>{
 let v=changeView({kind:"replace",path:"x",before:"a\r\n",after:"a\n"});assert.equal(v.additions,1);assert.equal(v.removals,1);
 v=changeView({kind:"create",path:"x",before:null,after:"a\nb\n"});assert.equal(v.additions,2);assert.equal(v.removals,0);
 v=changeView({kind:"replace",path:"x",before:"a\n",after:"a"});assert.equal(v.additions,1);assert.equal(v.removals,1);
});
test("large changed regions are explicitly non-minimal and preserve every line",()=>{
 const a=Array.from({length:501},(_,i)=>"old"+i).join("\n"),b=Array.from({length:501},(_,i)=>"new"+i).join("\n");
 const result=changeView({kind:"replace",path:"x",before:a,after:b});
 assert.equal(result.exact,false);assert.equal(result.lines.length,1002);
});

test("transport labels distinguish real catalogue retry, credit failure and generation activity",()=>{
 assert.match(transportActivityLabel({phase:"retry_wait",method:"GET",attempt:1,elapsedMs:12,delayMs:120}),/Catalogue retry scheduled.*120ms/);
 assert.equal(transportActivityLabel({phase:"headers",method:"POST",attempt:1,elapsedMs:12,status:402}),"Billing or credits required");
 assert.equal(transportActivityLabel({phase:"headers",method:"POST",attempt:1,elapsedMs:12,status:429}),"Rate limit or quota reached");
 assert.equal(transportActivityLabel({phase:"attempt",method:"POST",attempt:1,elapsedMs:0}),"Connecting to provider");
});
