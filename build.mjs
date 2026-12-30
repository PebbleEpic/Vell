import {build} from "esbuild";
import fs from "node:fs";
import path from "node:path";
const root=process.cwd(),src=path.join(root,"src"),owned=path.join(src,"vell");
const boundary={name:"first-party-ui-only",setup(b){
 b.onResolve({filter:/^@vell\/engine\//},a=>({path:"../engine/dist/"+a.path.slice("@vell/engine/".length)+".js",external:true}));
 b.onResolve({filter:/^(\.|src\/)/},a=>{
  if(a.kind==="entry-point")return;
  const target=a.path.startsWith("src/")?path.resolve(root,a.path):path.resolve(path.dirname(a.importer),a.path);
  if(target.startsWith(src+path.sep)&&!target.startsWith(owned+path.sep))
   return {errors:[{text:"First-party UI boundary violation: "+path.relative(root,target)}]};
 });
}};
const entry=process.argv.includes("--smoke")?"smoke":"main";
const result=await build({entryPoints:[path.join(owned,entry+".tsx")],outfile:path.join(root,"dist",entry==="smoke"?"smoke.mjs":"vell.mjs"),bundle:true,packages:"external",platform:"node",format:"esm",target:"node22",jsx:"automatic",define:{"process.env.NODE_ENV":"\"production\""},plugins:[boundary],metafile:true,sourcemap:false,logLevel:"info"});
for(const input of Object.keys(result.metafile.inputs))if(!path.resolve(root,input).startsWith(owned+path.sep))throw Error("Unexpected UI build input: "+input);
fs.writeFileSync(path.join(root,"dist",entry+"-build.json"),JSON.stringify(result.metafile,null,2));
console.log("Bundled",Object.keys(result.metafile.inputs).length,"first-party modules; public dependencies external");
