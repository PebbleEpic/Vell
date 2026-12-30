#!/usr/bin/env node
// Validate an extracted artifact against its internal manifest. The separately
// supplied archive SHA-256 must be authenticated to establish release identity.
import { createHash } from "node:crypto";
import { readFileSync,lstatSync,readdirSync } from "node:fs";
import {join,resolve,sep} from "node:path";
import {fileURLToPath} from "node:url";
const root=resolve(process.argv[2]??fileURLToPath(new URL("../",import.meta.url)));
const manifest=readFileSync(join(root,"SHA256SUMS.txt"),"utf8");
const expected=new Map();
for(const line of manifest.trimEnd().split("\n")){
 const m=/^([a-f0-9]{64})  (.+)$/.exec(line);
 if(!m)throw Error("Malformed manifest");
 const path=m[2],parts=path.split("/");
 if(parts.some(p=>!p||p===".."||p==="."||/[\\:\u0000]/.test(p))||path==="SHA256SUMS.txt"||expected.has(path.toLowerCase()))throw Error("Unsafe manifest entry");
 expected.set(path.toLowerCase(),{path,hash:m[1]});
}
let count=0;
function walk(dir,relative=""){
 for(const d of readdirSync(dir,{withFileTypes:true})){
  const path=relative?relative+"/"+d.name:d.name;
  const abs=join(dir,d.name),st=lstatSync(abs);
  if(st.isSymbolicLink())throw Error("Symlink found: "+path);
  if(st.isDirectory()){walk(abs,path);continue;}
  if(path==="SHA256SUMS.txt")continue;
  const e=expected.get(path.toLowerCase());
  if(!e||e.path!==path||!st.isFile()||st.size>32*1024*1024)throw Error("Unexpected package entry: "+path);
  const hash=createHash("sha256").update(readFileSync(abs)).digest("hex");
  if(e.hash!==hash)throw Error("Hash mismatch: "+path);
  expected.delete(path.toLowerCase());count++;
 }
}
walk(root);
if(expected.size)throw Error("Missing package entries: "+expected.size);
console.log("Verified "+count+" extracted files against SHA256SUMS.txt");
