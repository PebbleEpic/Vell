import {StringDecoder} from "node:string_decoder";
import { spawn } from "node:child_process";
import path from "node:path";
import { LIMITS } from "../core/limits.js";
export type CommandResult={status:number|null;signal:string|null;stdout:string;stderr:string;timedOut:boolean;truncated:boolean;cleanupUnconfirmed?:boolean};
export function minimalEnvironment(source=process.env):NodeJS.ProcessEnv{
  const names=new Set(["PATH","SYSTEMROOT","WINDIR","COMSPEC","PATHEXT","TEMP","TMP","TMPDIR","LANG","LC_ALL","HOME","USERPROFILE","NUMBER_OF_PROCESSORS"]);
  return Object.fromEntries(Object.entries(source).filter(([k,v])=>names.has(k.toUpperCase())&&v!==undefined));
}
export function runProcess(argv:string[],cwd:string,opts:{timeout?:number;limit?:number;stdin?:string;signal?:AbortSignal;onOutput?:(stream:"stdout"|"stderr",text:string)=>void}={}):Promise<CommandResult>{
  if(!Array.isArray(argv)||!argv.length||argv.length>128||typeof argv[0]!=="string"||!argv[0].trim()||argv.some(a=>typeof a!=="string"||a.includes("\0")||Buffer.byteLength(a)>128*1024))return Promise.reject(Error("Invalid argv"));
  const timeout=opts.timeout??LIMITS.commandMs,limit=opts.limit??LIMITS.toolOutputBytes;
  if(!Number.isSafeInteger(timeout)||timeout<1||timeout>3_600_000||!Number.isSafeInteger(limit)||limit<1||limit>64*1024*1024||
     (opts.stdin!==undefined&&(typeof opts.stdin!=="string"||Buffer.byteLength(opts.stdin)>64*1024*1024)))return Promise.reject(Error("Invalid process resource bounds"));
  return new Promise((resolve,reject)=>{
    if(opts.signal?.aborted){reject(Error("Command cancelled"));return;}
    const windows=process.platform==="win32";
    const child=spawn(argv[0]!,argv.slice(1),{cwd,env:minimalEnvironment(),shell:false,windowsHide:true,detached:!windows,stdio:[opts.stdin===undefined?"ignore":"pipe","pipe","pipe"]});
    const out:Buffer[]=[],err:Buffer[]=[];let bytes=0,truncated=false,timedOut=false,cancelled=false,settled=false;
    const decoders={stdout:new StringDecoder("utf8"),stderr:new StringDecoder("utf8")};
    const publish=(stream:"stdout"|"stderr",text:string)=>{if(text)try{opts.onOutput?.(stream,text);}catch{/* display sink must not interfere with process supervision */}};
    let lastSignal:string|null=null,forced=false,cleanupTimer:ReturnType<typeof setTimeout>|undefined;
    let closeSeen=false,closeStatus:number|null=null,closeSignal:string|null=null,killPending=false,cleanupUnconfirmed=false;
    const directKill=()=>{try{if(child.exitCode===null&&child.signalCode===null)child.kill("SIGKILL");}catch{cleanupUnconfirmed=true;}};
    // Windows npm invokes a command shell and a further node process. Killing
    // only npm can leave the grandchild's cwd locked and its pending work alive.
    // Target the exact currently owned child PID, never an executable/image name.
    // Use the OS utility directly, not the project's PATH or a shell.
    const kill=()=>{
      if(!windows){try{if(child.pid)process.kill(-child.pid,"SIGKILL");else directKill();}catch{directKill();}return;}
      const pid=child.pid,root=process.env.SystemRoot??process.env.WINDIR;
      if(child.exitCode!==null||child.signalCode!==null||!pid||!Number.isSafeInteger(pid)||pid<=0||!root||!path.win32.isAbsolute(root)||!(/^[A-Za-z]:\\/u.test(root))){
        cleanupUnconfirmed=true;directKill();return;
      }
      killPending=true;
      let helper:ReturnType<typeof spawn>;
      try{helper=spawn(path.win32.join(root,"System32","taskkill.exe"),["/PID",String(pid),"/T","/F"],{shell:false,windowsHide:true,stdio:"ignore",env:minimalEnvironment()});}
      catch{killPending=false;cleanupUnconfirmed=true;directKill();return;}
      let done=false;
      const complete=(ok:boolean)=>{
        if(done)return;done=true;clearTimeout(helperTimeout);killPending=false;
        if(!ok){cleanupUnconfirmed=true;directKill();}
        maybeFinish();
      };
      const helperTimeout=setTimeout(()=>{try{helper.kill();}catch{}complete(false);},3000);
      helper.once("error",()=>complete(false));
      helper.once("close",code=>complete(code===0));
    };
    const maybeFinish=()=>{if(closeSeen&&!killPending)finish(forced?null:closeStatus,closeSignal??lastSignal??(forced?"SIGKILL":null));};
    const finish=(status:number|null,signal:string|null)=>{
      if(settled)return;settled=true;clearTimeout(timer);if(cleanupTimer)clearTimeout(cleanupTimer);opts.signal?.removeEventListener("abort",cancel);
      publish("stdout",decoders.stdout.end());publish("stderr",decoders.stderr.end());
      if(cancelled){reject(Error("Command cancelled; "+(cleanupUnconfirmed?"process-tree cleanup unconfirmed":"process cleanup attempted")+", already-completed effects are not rolled back"));return;}
      resolve({status,signal,stdout:Buffer.concat(out).toString("utf8"),stderr:Buffer.concat(err).toString("utf8"),timedOut,truncated,...(cleanupUnconfirmed?{cleanupUnconfirmed:true}:{})});
    };
    const consume=(target:Buffer[],data:Buffer,stream:"stdout"|"stderr")=>{
      if(settled||forced)return;
      const room=Math.max(0,limit-bytes);
      if(room){const chunk=data.subarray(0,room);target.push(chunk);publish(stream,decoders[stream].write(chunk));}
      bytes+=Math.min(room,data.length);
      if(data.length>room){truncated=true;terminate();}
    };
    // Wait for process close after termination so a reported result is not
    // normally returned while the direct child still runs. Add a bounded
    // cleanup fallback for platform/process-tree edge cases.
    const terminate=()=>{if(forced||settled)return;forced=true;clearTimeout(timer);kill();child.stdout?.destroy();child.stderr?.destroy();child.stdin?.destroy();cleanupTimer=setTimeout(()=>{cleanupUnconfirmed=true;directKill();finish(null,"SIGKILL");},windows?5000:2000);};
    const cancel=()=>{cancelled=true;terminate();};
    const timer=setTimeout(()=>{timedOut=true;terminate();},timeout);
    opts.signal?.addEventListener("abort",cancel,{once:true});
    child.stdout?.on("data",b=>consume(out,b,"stdout"));child.stderr?.on("data",b=>consume(err,b,"stderr"));
    child.on("error",()=>{if(!settled){if(forced){cleanupUnconfirmed=true;closeSeen=true;closeSignal="SIGKILL";maybeFinish();return;}settled=true;clearTimeout(timer);if(cleanupTimer)clearTimeout(cleanupTimer);opts.signal?.removeEventListener("abort",cancel);reject(Error("Cannot start command"));}});
    child.on("exit",(_,signal)=>{lastSignal=signal;});
    child.on("close",(status,signal)=>{closeSeen=true;closeStatus=status;closeSignal=signal;maybeFinish();});
    if(opts.stdin!==undefined){child.stdin?.on("error",()=>{});child.stdin?.end(opts.stdin);}
    if(opts.signal?.aborted)cancel();
  });
}
