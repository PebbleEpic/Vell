/** Lightweight, read-only absence probe for the ordinary native turn.
 * No remembered negative result: new, removed, or replaced policy state is
 * observed on every dispatch. The full loader handles any existing policy
 * namespace, ambiguous base, symlink, permission error or corrupt profile.
 */
import {lstat} from "node:fs/promises";
import path from "node:path";
import os from "node:os";

export function policyStateBase():string {
  return process.env.VELL_STATE_DIR??path.join(os.homedir(),".vell","state");
}
export type PolicyProbe="absent"|"inspect";
const missing=(e:unknown)=>(e as NodeJS.ErrnoException)?.code==="ENOENT";

export async function probePolicyNamespace(base=policyStateBase()):Promise<PolicyProbe>{
  // Normalizing a user-supplied "symlink/../state" lexically would select
  // a different directory from filesystem resolution. Defer all ambiguous
  // relative or non-normalized paths to the original full policy loader.
  if(!path.isAbsolute(base)||path.normalize(base)!==base||/(?:^|[\\/])\.\.?(?:[\\/]|$)/u.test(base))return "inspect";
  const directory=base;
  try{
    await lstat(path.join(directory,"project-policy-v1"));
    // Includes symlinks, non-directories and malformed namespaces: never
    // classify an existing object as absent until the full loader checks it.
    return "inspect";
  }catch(e){
    if(!missing(e))return "inspect";
  }
  // ENOENT on the namespace may be caused by a dangling base link. The full
  // loader previously rejected that case; preserve fail-closed behavior.
  try{
    const entry=await lstat(directory);
    return entry.isDirectory()&&!entry.isSymbolicLink()?"absent":"inspect";
  }catch(e){
    return missing(e)?"absent":"inspect";
  }
}
