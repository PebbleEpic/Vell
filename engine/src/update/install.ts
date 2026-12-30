import {spawn} from "node:child_process";
import {mkdir,mkdtemp,rm,rmdir} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname,join,resolve} from "node:path";
import {compareStableVersions,downloadRelease,isManagedInstallation,validateAsset,type ReleaseAsset} from "./client.js";
import {extractSetupZip} from "./zip.js";

function installerEnvironment():NodeJS.ProcessEnv{
  const allow=new Set(["path","systemroot","windir","localappdata","appdata","userprofile","username","home","temp","tmp","tmpdir","comspec","pathext","homedrive","homepath","lang","lc_all","term"]);
  const env:NodeJS.ProcessEnv={};
  for(const [k,v] of Object.entries(process.env))if(allow.has(k.toLowerCase())&&v!==undefined)env[k]=v;
  return env;
}
async function runSetup(root:string,signal?:AbortSignal):Promise<void>{
  signal?.throwIfAborted();
  const task=spawn(process.execPath,[join(root,"install-vell.mjs")],{cwd:root,env:installerEnvironment(),shell:false,stdio:["ignore","pipe","pipe"],windowsHide:true});
  await new Promise<void>((yes,no)=>{
    let finished=false,cancelled=false,size=0;
    const finish=(err?:Error)=>{if(finished)return;finished=true;clearTimeout(timer);signal?.removeEventListener("abort",cancel);err?no(err):yes();};
    const cancel=()=>{cancelled=true;task.kill();};
    const timer=setTimeout(cancel,120_000);timer.unref();
    signal?.addEventListener("abort",cancel,{once:true});
    if(signal?.aborted)cancel();
    const count=(data:Buffer)=>{size+=data.byteLength;if(size>256*1024)cancel();};
    task.stdout?.on("data",count);task.stderr?.on("data",count);
    task.once("error",()=>finish(Error("Could not start the verified setup process.")));
    task.once("close",code=>finish(cancelled?Error("Setup interrupted; inspect the installed launcher before retrying. No automatic retry."):code===0?undefined:Error("Verified setup failed. Existing releases were retained; use the original setup to inspect or repair.")));
  });
}
/** The caller must explicitly approve the exact release first. Download and
 * process execution are prohibited when approval is absent. */
export async function installUpdate(currentVersion:string,release:ReleaseAsset,approved:boolean,signal?:AbortSignal,onProgress?:(message:string)=>void):Promise<void>{
  if(approved!==true)throw Error("Update installation requires explicit approval.");
  validateAsset(release);
  if(compareStableVersions(release.version,currentVersion)<=0)throw Error("Updates cannot install the current or an older release.");
  if(!await isManagedInstallation(currentVersion))throw Error("This installation is not the current managed user setup. Update via its original installer or package manager.");
  // Lock in the versioned user-release parent; no stale lock is auto-removed.
  const lock=join(dirname(dirname(resolve(process.argv[1]!))),".vell-update-lock");
  try{await mkdir(lock,{mode:0o700});}catch{throw Error("Another update is in progress, or its lock remains. Inspect "+lock+" before removing it manually.");}
  let temp:string|undefined;
  try{
    signal?.throwIfAborted();onProgress?.("Downloading approved release…");
    const bytes=await downloadRelease(release,signal);
    onProgress?.("SHA256 verified · validating setup files…");
    temp=await mkdtemp(join(tmpdir(),"vell-update-"));
    await extractSetupZip(bytes,temp,release.version,signal);
    if(!await isManagedInstallation(currentVersion))throw Error("Managed launcher changed during update; restart Vell and check again.");
    onProgress?.("Installing verified release in the user directory…");
    await runSetup(temp,signal);
    onProgress?.("Update installed. Restart Vell to use "+release.version+".");
  }finally{
    try{if(temp)await rm(temp,{recursive:true,force:true});}finally{await rmdir(lock).catch(()=>{});}
  }
}
