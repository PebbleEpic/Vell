import {fork,spawn,type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";
import {performance} from "node:perf_hooks";
import {LIMITS} from "../core/limits.js";
import {ProcessOutput,type OutputEvidence,type ProcessStream} from "./process-output.js";
import {decodeSupervisor,validateArgv,type DirectStatus} from "./process-protocol.js";
import {waitForGroupStop,type GroupObservation} from "./process-ownership.js";

type StopReason="completed"|"timeout"|"output-limit"|"cancelled"|"spawn-error"|"supervisor-error";
export type CleanupEvidence={
  strategy:"none"|"posix-owned-group"|"windows-direct-child";
  signalRequested:boolean;
  signalAccepted:boolean;
  supervisorCloseObserved:boolean;
  supervisorExitSignal:string|null;
  group?:GroupObservation;
  descendants:"not-checked"|"same-group-only"|"unconfirmed";
};
export type TerminationEvidence={
  reason:StopReason;
  durationMs:number;
  commandSpawnObserved:boolean;
  commandExitObserved:boolean;
  commandCloseObserved:boolean;
  observedStatus:DirectStatus|null;
  output:OutputEvidence;
  cleanup:CleanupEvidence;
};
export type CommandResult={
  status:number|null;
  signal:string|null;
  stdout:string;
  stderr:string;
  timedOut:boolean;
  truncated:boolean;
  cleanupUnconfirmed?:boolean;
  termination:TerminationEvidence;
};
export type ProcessOptions={timeout?:number;limit?:number;stdin?:string;signal?:AbortSignal;onOutput?:(stream:ProcessStream,text:string)=>void};
export class ProcessError extends Error {
  constructor(message:string,readonly result?:CommandResult){super(message);this.name="ProcessError";}
}
export function minimalEnvironment(source=process.env):NodeJS.ProcessEnv{
  const names=new Set(["PATH","SYSTEMROOT","WINDIR","COMSPEC","PATHEXT","TEMP","TMP","TMPDIR","LANG","LC_ALL","HOME","USERPROFILE","NUMBER_OF_PROCESSORS"]);
  return Object.fromEntries(Object.entries(source).filter(([k,v])=>names.has(k.toUpperCase())&&v!==undefined));
}
const supervisorPath=fileURLToPath(new URL("./process-supervisor.js",import.meta.url));
const CLEANUP_GRACE=2000;
const RELEASE_GRACE=1000;
function notStarted(reason:"cancelled"|"spawn-error",limit:number):CommandResult{
  const output=new ProcessOutput(limit);output.end();
  return {status:null,signal:null,stdout:"",stderr:"",timedOut:false,truncated:false,termination:{
    reason,durationMs:0,commandSpawnObserved:false,commandExitObserved:false,commandCloseObserved:false,observedStatus:null,
    output:output.evidence(),cleanup:{strategy:"none",signalRequested:false,signalAccepted:false,supervisorCloseObserved:false,supervisorExitSignal:null,descendants:"not-checked"}
  }};
}
function directAlive(child:ChildProcess):boolean{return !!child.pid&&child.exitCode===null&&child.signalCode===null;}
export function runProcess(argv:string[],cwd:string,opts:ProcessOptions={}):Promise<CommandResult>{
  if(!validateArgv(argv)||typeof cwd!=="string"||!cwd||cwd.includes("\0"))return Promise.reject(Error("Invalid argv or cwd"));
  const timeout=opts.timeout??LIMITS.commandMs,limit=opts.limit??LIMITS.toolOutputBytes;
  if(!Number.isSafeInteger(timeout)||timeout<1||timeout>3_600_000||!Number.isSafeInteger(limit)||limit<1||limit>64*1024*1024||
    (opts.stdin!==undefined&&(typeof opts.stdin!=="string"||Buffer.byteLength(opts.stdin)>64*1024*1024)))return Promise.reject(Error("Invalid process resource bounds"));
  if(opts.signal?.aborted)return Promise.reject(new ProcessError("Command cancelled before launch",notStarted("cancelled",limit)));
  const args=argv.slice(),windows=process.platform==="win32",start=performance.now();
  return new Promise((resolve,reject)=>{
    let child:ChildProcess;
    try{
      const env=minimalEnvironment();
      child=windows
        ?spawn(args[0]!,args.slice(1),{cwd,env,shell:false,windowsHide:true,detached:false,stdio:[opts.stdin===undefined?"ignore":"pipe","pipe","pipe"]})
        :fork(supervisorPath,[],{cwd,env,execArgv:[],detached:true,stdio:[opts.stdin===undefined?"ignore":"pipe","pipe","pipe","ipc"]});
    }catch{reject(new ProcessError("Cannot start command",notStarted("spawn-error",limit)));return;}

    const output=new ProcessOutput(limit,opts.onOutput);
    let reason:StopReason|undefined,settled=false,finishing=false,releaseSent=false;
    let commandSpawnObserved=false,commandExitObserved=false,commandCloseObserved=false;
    let observed:DirectStatus|null=null,wrapperClosed=false,wrapperSignal:string|null=null;
    let stdoutEnded=false,stderrEnded=false;
    let group:GroupObservation|undefined,signalRequested=false,signalAccepted=false;
    let deadlineTimer:ReturnType<typeof setTimeout>|undefined,cleanupTimer:ReturnType<typeof setTimeout>|undefined;
    let strategy:CleanupEvidence["strategy"]="none";
    const closeStreams=()=>{child.stdin?.destroy();child.stdout?.destroy();child.stderr?.destroy();};
    const detach=()=>{
      if(deadlineTimer)clearTimeout(deadlineTimer);deadlineTimer=undefined;
      if(cleanupTimer)clearTimeout(cleanupTimer);cleanupTimer=undefined;
      opts.signal?.removeEventListener("abort",cancel);
    };
    const finalResult=():CommandResult=>{
      output.end();
      const actualReason=reason==="completed"&&output.truncated?"output-limit":reason??"supervisor-error";
      const success=actualReason==="completed";
      const descendants:CleanupEvidence["descendants"]=strategy==="none"?"not-checked":
        strategy==="posix-owned-group"&&(group?.disposition==="not-present"||group?.disposition==="no-live-members-observed")?"same-group-only":"unconfirmed";
      const cleanupUnconfirmed=
        (actualReason!=="completed"&&strategy!=="none"&&descendants==="unconfirmed")||
        (actualReason==="supervisor-error"&&!wrapperClosed)||
        (actualReason!=="completed"&&strategy==="posix-owned-group"&&!wrapperClosed);
      return {
        status:success?observed?.status??null:null,
        signal:observed?.signal??null,
        stdout:output.stdout,stderr:output.stderr,timedOut:actualReason==="timeout",truncated:output.truncated,
        ...(cleanupUnconfirmed?{cleanupUnconfirmed:true}:{}),
        termination:{reason:actualReason,durationMs:Math.round(performance.now()-start),commandSpawnObserved,commandExitObserved,commandCloseObserved,
          observedStatus:observed,output:output.evidence(),cleanup:{strategy,signalRequested,signalAccepted,supervisorCloseObserved:wrapperClosed,supervisorExitSignal:wrapperSignal,...(group?{group}:{}),descendants}}
      };
    };
    const finish=()=>{
      if(settled)return;settled=true;detach();
      const result=finalResult();
      if(reason==="cancelled")reject(new ProcessError("Command cancelled; "+(result.cleanupUnconfirmed?"process-tree cleanup unconfirmed":"process cleanup attempted")+", already-completed effects are not rolled back",result));
      else if(reason==="spawn-error")reject(new ProcessError("Cannot start command",result));
      else if(reason==="supervisor-error")reject(new ProcessError("Command supervision failed; "+(result.cleanupUnconfirmed?"process-tree cleanup unconfirmed; ":"")+"inspect actual state before retrying",result));
      else resolve(result);
    };
    async function finishForced(){
      if(settled||finishing)return;finishing=true;
      if(cleanupTimer)clearTimeout(cleanupTimer);
      // Group probing is observation only. Never signal an already-reaped
      // leader's numeric PID or enumerate unrelated processes for killing.
      if(strategy==="posix-owned-group"&&child.pid){
        try{group=await waitForGroupStop(child.pid,performance.now()+500);}catch{/* evidence stays unconfirmed */}
      }
      finish();
    }
    function stop(why:Exclude<StopReason,"completed">){
      if(settled||reason)return;
      reason=why;detach();
      strategy=child.pid?(windows?"windows-direct-child":"posix-owned-group"):"none";
      if(directAlive(child)){
        signalRequested=true;
        try{
          if(windows)signalAccepted=child.kill("SIGKILL");
          else{
            // Supervisor is the still-owned group anchor; it stays alive
            // until successful release. No PID/name-based OS-wide cleanup.
            process.kill(-child.pid!,"SIGKILL");signalAccepted=true;
          }
        }catch{/* no repeated signal to a potentially stale PID */}
      }
      closeStreams();
      cleanupTimer=setTimeout(()=>{void finishForced();},CLEANUP_GRACE);
      if(wrapperClosed)void finishForced();
    }
    function cancel(){stop("cancelled");}
    function tryRelease(){
      if(windows||settled||reason||releaseSent||!commandCloseObserved)return;
      // Child's close means its inherited output pipes closed. The anchor
      // flushes its remaining forwarded data and exits on explicit release.
      releaseSent=true;
      // Keep the original deadline until wrapper close; a stuck flush is
      // still bounded. A short release timer additionally catches helper bugs.
      try{
        if(!child.connected||!child.send){stop("supervisor-error");return;}
        child.send({kind:"release"},error=>{if(error&&!settled&&!reason)stop("supervisor-error");});
        cleanupTimer=setTimeout(()=>stop("supervisor-error"),RELEASE_GRACE);
      }catch{stop("supervisor-error");}
    }
    function onData(stream:ProcessStream,data:Buffer){
      if(settled||reason)return;
      if(output.consume(stream,data))stop("output-limit");
    }
    child.stdout?.on("data",(b:Buffer)=>onData("stdout",b));
    child.stderr?.on("data",(b:Buffer)=>onData("stderr",b));
    child.stdout?.once("end",()=>{stdoutEnded=true;});
    child.stderr?.once("end",()=>{stderrEnded=true;});
    // Stream errors cannot leave an unobserved executable running indefinitely.
    child.stdout?.on("error",()=>{if(!reason)stop("supervisor-error");});
    child.stderr?.on("error",()=>{if(!reason)stop("supervisor-error");});
    child.stdin?.on("error",()=>{/* command may intentionally close stdin */});
    child.on("error",()=>{if(!reason)stop(commandSpawnObserved?"supervisor-error":"spawn-error");});
    child.once("spawn",()=>{
      if(reason)return;
      if(windows)commandSpawnObserved=true;
      else{
        try{
          if(!child.send)throw Error("No supervisor control channel");
          child.send({kind:"start",argv:args,cwd,stdin:opts.stdin!==undefined},error=>{if(error&&!settled&&!reason)stop("supervisor-error");});
        }catch{stop("supervisor-error");return;}
      }
      if(opts.stdin!==undefined)child.stdin?.end(opts.stdin);
    });
    if(!windows)child.on("message",raw=>{
      if(settled||reason)return;
      const message=decodeSupervisor(raw);
      if(!message){stop("supervisor-error");return;}
      if(message.kind==="spawn-error"){stop("spawn-error");return;}
      if(message.kind==="spawned"){
        if(commandSpawnObserved||commandExitObserved||commandCloseObserved){stop("supervisor-error");return;}
        commandSpawnObserved=true;
      }else if(message.kind==="exit"){
        if(!commandSpawnObserved||commandExitObserved||commandCloseObserved){stop("supervisor-error");return;}
        commandExitObserved=true;observed={status:message.status,signal:message.signal};
      }else{
        if(!commandSpawnObserved||!commandExitObserved||commandCloseObserved||
          observed?.status!==message.status||observed?.signal!==message.signal){stop("supervisor-error");return;}
        commandCloseObserved=true;tryRelease();
      }
    });
    child.once("exit",(status,signal)=>{
      wrapperSignal=signal;
      if(windows){commandExitObserved=true;observed={status,signal};}
    });
    child.once("close",(status,signal)=>{
      wrapperClosed=true;wrapperSignal=signal??wrapperSignal;
      if(windows&&commandSpawnObserved){commandCloseObserved=true;observed??={status,signal};}
      if(reason){void finishForced();return;}
      if(windows){
        if(!commandSpawnObserved){stop("spawn-error");return;}
        reason="completed";finish();return;
      }
      if(!releaseSent||!commandCloseObserved||status!==0||signal!==null||!stdoutEnded||!stderrEnded){stop("supervisor-error");return;}
      reason="completed";finish();
    });
    deadlineTimer=setTimeout(()=>stop("timeout"),timeout);
    opts.signal?.addEventListener("abort",cancel,{once:true});
    if(opts.signal?.aborted)cancel();
  });
}
