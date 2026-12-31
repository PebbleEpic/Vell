/** Decode stored termination evidence instead of trusting a historical object.
 * No process operations or environment reads occur on this path.
 */
import type {TerminationEvidence,CleanupEvidence} from "./process.js";
import type {OutputEvidence,StreamCounts} from "./process-output.js";
import type {DirectStatus} from "./process-protocol.js";
import type {GroupObservation} from "./process-ownership.js";

function object(x:unknown,keys:readonly string[],optional:readonly string[]=[]):Record<string,unknown>{
  if(!x||typeof x!=="object"||Array.isArray(x))throw Error("Invalid termination evidence");
  const o=x as Record<string,unknown>;
  if(keys.some(k=>!Object.hasOwn(o,k))||Object.keys(o).some(k=>!keys.includes(k)&&!optional.includes(k)))throw Error("Unexpected termination evidence fields");
  return o;
}
function integer(x:unknown,max=Number.MAX_SAFE_INTEGER,min=0):number{
  if(typeof x!=="number"||!Number.isSafeInteger(x)||x<min||x>max)throw Error("Invalid termination evidence count");
  return x;
}
function bool(x:unknown):boolean{if(typeof x!=="boolean")throw Error("Invalid termination evidence flag");return x;}
function choose<T extends string>(x:unknown,values:readonly T[]):T{
  const found=values.find(v=>v===x);if(!found)throw Error("Invalid termination evidence value");return found;
}
function signal(x:unknown):string|null{
  if(x===null||typeof x==="string"&&/^SIG[A-Z0-9]{1,24}$/u.test(x))return x;
  throw Error("Invalid termination evidence signal");
}
function status(x:unknown):DirectStatus|null{
  if(x===null)return null;
  const o=object(x,["status","signal"]);
  if(o.status!==null&&(typeof o.status!=="number"||!Number.isSafeInteger(o.status)))throw Error("Invalid termination evidence exit status");
  return {status:o.status as number|null,signal:signal(o.signal)};
}
function stream(x:unknown,max:number):StreamCounts{
  const o=object(x,["observedBytes","acceptedBytes","retainedUtf8Bytes"]);
  const observedBytes=integer(o.observedBytes),acceptedBytes=integer(o.acceptedBytes,max),retainedUtf8Bytes=integer(o.retainedUtf8Bytes,max);
  if(acceptedBytes>observedBytes)throw Error("Invalid accepted output count");
  return {observedBytes,acceptedBytes,retainedUtf8Bytes};
}
function output(x:unknown):OutputEvidence{
  const o=object(x,["limitBytes","stdout","stderr","rawLimitReached","decodedLimitReached","encoding"]);
  const limitBytes=integer(o.limitBytes,64*1024*1024,1),stdout=stream(o.stdout,limitBytes),stderr=stream(o.stderr,limitBytes);
  if(stdout.acceptedBytes+stderr.acceptedBytes>limitBytes||stdout.retainedUtf8Bytes+stderr.retainedUtf8Bytes>limitBytes||o.encoding!=="utf8-with-replacement")throw Error("Invalid combined output evidence");
  return {limitBytes,stdout,stderr,rawLimitReached:bool(o.rawLimitReached),decodedLimitReached:bool(o.decodedLimitReached),encoding:o.encoding};
}
function group(x:unknown):GroupObservation{
  const o=object(x,["disposition","scanned","live","zombies"]);
  const disposition=choose(o.disposition,["not-present","no-live-members-observed","live-members-observed","unconfirmed"] as const);
  const scanned=integer(o.scanned,4096),live=integer(o.live,scanned),zombies=integer(o.zombies,scanned);
  if(live+zombies>scanned||((disposition==="not-present"||disposition==="no-live-members-observed")&&live!==0)||
    disposition==="live-members-observed"&&live===0)throw Error("Invalid group observation counts");
  return {disposition,scanned,live,zombies};
}
function cleanup(x:unknown):CleanupEvidence{
  const o=object(x,["strategy","signalRequested","signalAccepted","supervisorCloseObserved","supervisorExitSignal","descendants"],["group"]);
  const strategy=choose(o.strategy,["none","posix-owned-group","windows-direct-child"] as const);
  const descendants=choose(o.descendants,["not-checked","same-group-only","unconfirmed"] as const);
  const signalRequested=bool(o.signalRequested),signalAccepted=bool(o.signalAccepted),supervisorCloseObserved=bool(o.supervisorCloseObserved),supervisorExitSignal=signal(o.supervisorExitSignal);
  const observedGroup=o.group===undefined?undefined:group(o.group);
  if(signalAccepted&&!signalRequested||observedGroup&&strategy!=="posix-owned-group"||
    strategy==="none"&&(descendants!=="not-checked"||signalRequested)||
    strategy==="windows-direct-child"&&descendants!=="unconfirmed"||
    strategy==="posix-owned-group"&&(descendants==="not-checked"||descendants==="same-group-only"&&(!observedGroup||!["not-present","no-live-members-observed"].includes(observedGroup.disposition))))
    throw Error("Inconsistent cleanup evidence");
  return {strategy,signalRequested,signalAccepted,supervisorCloseObserved,supervisorExitSignal,descendants,...(observedGroup?{group:observedGroup}:{})};
}
export function decodeTerminationEvidence(x:unknown):TerminationEvidence{
  const o=object(x,["reason","durationMs","commandSpawnObserved","commandExitObserved","commandCloseObserved","observedStatus","output","cleanup"]);
  const reason=choose(o.reason,["completed","timeout","output-limit","cancelled","spawn-error","supervisor-error"] as const);
  const commandSpawnObserved=bool(o.commandSpawnObserved),commandExitObserved=bool(o.commandExitObserved),commandCloseObserved=bool(o.commandCloseObserved),observedStatus=status(o.observedStatus);
  if((commandExitObserved||commandCloseObserved)&&(!commandSpawnObserved||observedStatus===null)||
    !commandExitObserved&&!commandCloseObserved&&observedStatus!==null||
    reason==="completed"&&(!commandCloseObserved||!commandExitObserved))throw Error("Inconsistent command lifecycle evidence");
  return {reason,durationMs:integer(o.durationMs),commandSpawnObserved,commandExitObserved,commandCloseObserved,observedStatus,output:output(o.output),cleanup:cleanup(o.cleanup)};
}
export function terminationUnconfirmed(t:TerminationEvidence):boolean{
  const c=t.cleanup;
  return c.strategy!=="none"&&(c.descendants==="unconfirmed"||!c.supervisorCloseObserved)||
    t.reason==="supervisor-error"&&!c.supervisorCloseObserved;
}
