import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,rm,symlink,link} from "node:fs/promises";
import os from "node:os";import path from "node:path";
import {Workspace} from "../dist/tools/workspace.js";import {inventoryPaths} from "../dist/tools/path-inventory.js";
test("metadata-only file inventory recurses safely and skips linked/hidden/protected entries",async t=>{
  const root=await mkdtemp(path.join(os.tmpdir(),"vell-inventory-"));t.after(()=>rm(root,{recursive:true,force:true}));
  for(const d of ["src","src/deep",".git","node_modules","secrets"])await mkdir(path.join(root,d),{recursive:true});
  await writeFile(path.join(root,"src/deep/IdentityCheck.ts"),"no source read");
  await writeFile(path.join(root,"src/with spaces.ts"),"content");
  await writeFile(path.join(root,".env"),"secret");await writeFile(path.join(root,"secrets/private.txt"),"secret");
  await writeFile(path.join(root,"node_modules/vendor.js"),"secret");await writeFile(path.join(root,"linked.txt"),"link");
  if(process.platform!=="win32"){await link(path.join(root,"linked.txt"),path.join(root,"src/hard.txt"));await symlink(root,path.join(root,"src/loop"));}
  const w=await Workspace.create(root);
  // The scan must never call the file content interface.
  w.read=async()=>assert.fail("inventory opened file contents");
  const r=await inventoryPaths(w);
  assert.deepEqual(r.files.map(f=>f.path),process.platform==="win32"?["linked.txt","src/deep/IdentityCheck.ts","src/with spaces.ts"]:["src/deep/IdentityCheck.ts","src/with spaces.ts"]);
  assert.equal(r.truncated,false);assert.ok(r.skipped>=3);
  const a=new AbortController();a.abort();await assert.rejects(inventoryPaths(w,a.signal),/cancelled/);
});
test("inventory has a directory depth ceiling",async t=>{
  const root=await mkdtemp(path.join(os.tmpdir(),"vell-depth-"));t.after(()=>rm(root,{recursive:true,force:true}));
  const deep=Array.from({length:20},(_,i)=>"d"+i).join(path.sep);
  await mkdir(path.join(root,deep),{recursive:true});await writeFile(path.join(root,deep,"deep.txt"),"ignored");
  await writeFile(path.join(root,"root.txt"),"yes");
  const r=await inventoryPaths(await Workspace.create(root));assert.deepEqual(r.files.map(f=>f.path),["root.txt"]);assert.equal(r.truncated,true);
});
