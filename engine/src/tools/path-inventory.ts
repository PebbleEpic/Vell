import {lstat,opendir} from "node:fs/promises";
import path from "node:path";
import {Workspace,validRelative} from "./workspace.js";
import {byteLength,LIMITS} from "../core/limits.js";

export const PATH_INVENTORY_LIMITS=Object.freeze({files:5000,dirs:2000,entries:LIMITS.walkEntries,depth:16,pathBytes:2*1024*1024});
export type PathRecord={path:string;bytes:number};
export type PathInventory={files:PathRecord[];visited:number;directories:number;skipped:number;truncated:boolean};
const abort=(signal?:AbortSignal)=>{if(signal?.aborted)throw Error("File discovery cancelled");};
/** Names and stat metadata only. No contents, Git commands, project hooks,
 * or external request. All discovery respects Vell workspace path rules.
 * A selected file is rechecked before use; the list is not a sandbox/CAS. */
export async function inventoryPaths(workspace:Workspace,signal?:AbortSignal):Promise<PathInventory>{
  const queue=[{relative:".",depth:0}],files:PathRecord[]=[];
  let visited=0,directories=0,skipped=0,pathBytes=0,truncated=false;
  outer:for(let at=0;at<queue.length;at++){
    abort(signal);
    if(directories>=PATH_INVENTORY_LIMITS.dirs){truncated=true;break;}
    const {relative,depth}=queue[at]!;directories++;
    let absolute:string;
    try{absolute=(await workspace.checked(relative,"directory")).absolute;}
    catch{skipped++;continue;}
    try{
      const dir=await opendir(absolute);
      for await(const entry of dir){
        abort(signal);
        if(++visited>PATH_INVENTORY_LIMITS.entries){visited=PATH_INVENTORY_LIMITS.entries;truncated=true;break outer;}
        const p=(relative==="."?"":relative+"/")+entry.name;
        if(!validRelative(p)||/[\p{Cf}\p{Zl}\p{Zp}\ud800-\udfff]/u.test(p)||entry.isSymbolicLink()){skipped++;continue;}
        if(entry.isDirectory()){
          if(depth>=PATH_INVENTORY_LIMITS.depth||queue.length>=PATH_INVENTORY_LIMITS.dirs){truncated=true;continue;}
          queue.push({relative:p,depth:depth+1});continue;
        }
        if(!entry.isFile()){skipped++;continue;}
        try{
          // Skip hardlinks and replaced symlinks during inventory. Never open
          // file contents; a later attachment still calls Workspace.checked/read.
          const st=await lstat(path.join(absolute,entry.name));
          if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||!Number.isSafeInteger(st.size)){skipped++;continue;}
          const n=byteLength(p);
          if(files.length>=PATH_INVENTORY_LIMITS.files||pathBytes+n>PATH_INVENTORY_LIMITS.pathBytes){truncated=true;break outer;}
          files.push({path:p,bytes:st.size});pathBytes+=n;
        }catch{skipped++;}
      }
    }catch{abort(signal);skipped++;}
  }
  abort(signal);
  files.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
  return {files,visited,directories,skipped,truncated};
}
