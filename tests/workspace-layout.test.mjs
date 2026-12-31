import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
async function moduleOf(entry){const r=await build({entryPoints:[entry],bundle:true,platform:"node",format:"esm",write:false,logLevel:"silent"});return await import("data:text/javascript;base64,"+Buffer.from(r.outputFiles[0].contents).toString("base64"));}
const {chatLayout,leaderAction}=await moduleOf("src/vell/workspace-layout.ts");
const {fuzzyRank}=await moduleOf("src/vell/ui-model.ts");
test("layout accounts for each cell and protects compact or approval screens",()=>{
 for(let w=40;w<241;w++)for(let h=20;h<61;h++)for(const on of [false,true])for(const approval of [false,true]){
  const l=chatLayout(w,h,on,approval);
  assert.equal(l.outer+l.main+l.sidebar+l.gap,w);
  assert.ok(l.main>=40);
  if(approval||!on||h<27||w<116)assert.equal(l.sidebar,0);
  else assert.ok(l.sidebar>=30&&l.sidebar<=36);
 }
});
test("leader maps only explicit single letters, never pasted commands",()=>{
 assert.equal(leaderAction("b"),"toggle-sidebar"); assert.equal(leaderAction("P"),"commands");assert.equal(leaderAction("l"),"sessions");
 assert.equal(leaderAction("n"),"new-draft");assert.equal(leaderAction("p\r"),undefined);assert.equal(leaderAction("/exit"),undefined);assert.equal(leaderAction("y"),undefined);
});
test("palette can search help descriptions while exact command matches win",()=>{
 const items=[{id:"/files",label:"/files",description:"Find project files"},{id:"/project",label:"/project",description:"Inspect project settings"},{id:"/exit",label:"/exit",description:"Quit Vell"}];
 assert.equal(fuzzyRank(items,"project",undefined,true)[0].id,"/project");
 assert.equal(fuzzyRank(items,"quit",undefined,true)[0].id,"/exit");
 assert.equal(fuzzyRank(items,"quit").length,0);
});
