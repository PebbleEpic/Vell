import {opendir,readFile} from "node:fs/promises";
import {performance} from "node:perf_hooks";

export type GroupDisposition="not-present"|"no-live-members-observed"|"live-members-observed"|"unconfirmed";
export type GroupObservation={disposition:GroupDisposition;scanned:number;live:number;zombies:number};
function absent(e:unknown){return (e as NodeJS.ErrnoException).code==="ESRCH";}
function groupExists(group:number):boolean|null{
  try{process.kill(-group,0);return true;}catch(e){return absent(e)?false:null;}
}
export function parseProcStat(text:string):{pid:number;group:number;session:number;state:string}|null{
  const close=text.lastIndexOf(")"),open=text.indexOf("(");
  if(open<1||close<open)return null;
  const pid=Number(text.slice(0,open).trim()),fields=text.slice(close+1).trim().split(/\s+/u);
  const state=fields[0],group=Number(fields[2]),session=Number(fields[3]);
  if(!Number.isSafeInteger(pid)||pid<=0||!Number.isSafeInteger(group)||group<0||
    !Number.isSafeInteger(session)||session<0||typeof state!=="string"||state.length!==1)return null;
  return {pid,group,session,state};
}
/** Observational only; never signals a PID discovered from procfs. */
export async function observeGroup(group:number):Promise<GroupObservation>{
  if(!Number.isSafeInteger(group)||group<=0)return {disposition:"unconfirmed",scanned:0,live:0,zombies:0};
  const exists=groupExists(group);
  if(exists===false)return {disposition:"not-present",scanned:0,live:0,zombies:0};
  if(exists===null||process.platform!=="linux")return {disposition:"unconfirmed",scanned:0,live:0,zombies:0};
  let scanned=0,live=0,zombies=0,complete=true;
  const deadline=performance.now()+125;
  try{
    const dir=await opendir("/proc");
    for await(const e of dir){
      if(!/^[1-9]\d*$/u.test(e.name))continue;
      if(scanned>=4096||performance.now()>deadline){complete=false;break;}
      scanned++;
      let stat;
      try{stat=parseProcStat(await readFile("/proc/"+e.name+"/stat","utf8"));}
      catch(err){
        if(["ENOENT","ESRCH"].includes((err as NodeJS.ErrnoException).code??""))continue;
        complete=false;continue;
      }
      if(!stat||stat.pid!==Number(e.name)){complete=false;continue;}
      if(stat.group!==group||stat.session!==group)continue;
      if(stat.state==="Z"||stat.state==="X")zombies++;else live++;
    }
  }catch{complete=false;}
  if(groupExists(group)===false)return {disposition:"not-present",scanned,live:0,zombies:0};
  return {disposition:live?"live-members-observed":complete?"no-live-members-observed":"unconfirmed",scanned,live,zombies};
}
export async function waitForGroupStop(group:number,deadline:number):Promise<GroupObservation>{
  let result=await observeGroup(group);
  while(result.disposition==="live-members-observed"&&performance.now()<deadline){
    await new Promise<void>(resolve=>setTimeout(resolve,20));
    result=await observeGroup(group);
  }
  return result;
}
