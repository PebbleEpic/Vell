import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
const result=await build({entryPoints:["src/vell/theme.ts"],bundle:true,platform:"node",format:"esm",write:false,logLevel:"silent"});
const {T,activateTheme,initialTheme,validTheme,themes,themeList}=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
function luminance(hex){const values=hex.slice(1).match(/../g).map(s=>parseInt(s,16)/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4);return values[0]*.2126+values[1]*.7152+values[2]*.0722;}
function contrast(a,b){let l=luminance(a),r=luminance(b);return (Math.max(l,r)+.05)/(Math.min(l,r)+.05);}
test("theme registry uses fixed valid colors and only recognized themes",()=>{
 assert.deepEqual(themeList.map(t=>t.id),["ember","fjord","iris","graphite"]);
 for(const id of ["__proto__","constructor","Ember","",null,"\x1b[31m"])assert.equal(validTheme(id),false);
 for(const {colors} of Object.values(themes))for(const c of Object.values(colors))assert.match(c,/^#[a-f0-9]{6}$/i);
});
test("selected appearance overrides default and env overrides saved",()=>{
 assert.equal(initialTheme(undefined,undefined),"ember");assert.equal(initialTheme("bad","iris"),"iris");
 assert.equal(initialTheme("fjord","iris"),"fjord");assert.equal(initialTheme("__proto__","bad"),"ember");
 activateTheme("fjord");assert.equal(T.canvas,themes.fjord.colors.canvas);assert.equal(T.accent,themes.fjord.colors.accent);
 assert.throws(()=>activateTheme("__proto__"));assert.deepEqual(T,themes.fjord.colors);activateTheme("ember");
});
test("foreground, status, code, and accent stay readable against their backgrounds",()=>{
 for(const [id,{colors:c}] of Object.entries(themes)){
  for(const surface of ["canvas","rail","panel","codeBg"]){
   for(const role of ["fg","strong","sub","dim","accent","link","good","warn","bad"]){
    assert.ok(contrast(c[role],c[surface])>=4.5,`${id} ${role}/${surface}: ${contrast(c[role],c[surface]).toFixed(2)}`);
   }
  }
  for(const role of ["code","keyword","string","number","comment","function"])assert.ok(contrast(c[role],c.codeBg)>=4.5,id+" "+role);
 }
});
