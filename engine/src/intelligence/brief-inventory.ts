import {byteLength,LIMITS} from "../core/limits.js";
import type {Workspace} from "../tools/workspace.js";
import {scanIndexDirectory,DirectoryScanError,type IndexCandidate} from "../tools/index-scan.js";
import {checkIndexSignal} from "../tools/index-batch.js";
import {PATH_INVENTORY_LIMITS,type PathInventory,type PathRecord} from "../tools/path-inventory.js";
type EvidencePath=PathRecord&{candidate:IndexCandidate};
export type BriefPathInventory=Omit<PathInventory,"files">&{files:EvidencePath[]};
/** Process-local descriptor-scoped inventory; only stat metadata and safe
 * names. No persistent cache and no file contents. */
export async function briefInventory(workspace:Workspace,signal?:AbortSignal):Promise<BriefPathInventory>{
 await workspace.verifyRoot();checkIndexSignal(signal);
 const queue=[{relative:".",depth:0}],files:EvidencePath[]=[];
 let visited=0,directories=0,skipped=0,pathBytes=0,truncated=false;
 outer:for(let at=0;at<queue.length;at++){
  checkIndexSignal(signal);
  if(directories>=PATH_INVENTORY_LIMITS.dirs||visited>=LIMITS.walkEntries){truncated=true;break;}
  const {relative,depth}=queue[at]!;directories++;
  let listing;
  try{listing=await scanIndexDirectory(workspace,relative,PATH_INVENTORY_LIMITS.entries-visited,signal);}
  catch(error){checkIndexSignal(signal);if(relative===".")throw error;if(error instanceof DirectoryScanError)visited+=error.visited;skipped++;truncated=true;continue;}
  visited+=listing.visited;skipped+=listing.skipped;truncated||=listing.truncated;
  for(const candidate of listing.children){
   checkIndexSignal(signal);
   if(candidate.directory){
    if(depth>=PATH_INVENTORY_LIMITS.depth||queue.length>=PATH_INVENTORY_LIMITS.dirs){truncated=true;continue;}
    queue.push({relative:candidate.path,depth:depth+1});continue;
   }
   const bytes=byteLength(candidate.path);
   if(files.length>=PATH_INVENTORY_LIMITS.files||pathBytes+bytes>PATH_INVENTORY_LIMITS.pathBytes){truncated=true;break outer;}
   files.push({path:candidate.path,bytes:candidate.size,candidate});pathBytes+=bytes;
  }
 }
 checkIndexSignal(signal);await workspace.verifyRoot();
 files.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
 return {files,visited,directories,skipped,truncated};
}
