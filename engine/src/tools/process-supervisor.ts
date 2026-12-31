/**
 * Internal POSIX process-group anchor, not an end-user CLI.
 * The parent forks this module in a new session and private IPC channel.
 * The supervisor itself remains alive even when the requested command exits,
 * until its output is drained and Vell acknowledges release. Descendants
 * retaining inherited stdio therefore cannot trick the parent into signaling
 * a potentially reused, already-reaped command PID.
 */
import {spawn,type ChildProcess} from "node:child_process";
import {decodeParent,type SupervisorMessage} from "./process-protocol.js";

let started=false,finished=false,released=false;
let child:ChildProcess|undefined;
const active=()=>!released;
function killOwnedGroup(){
  // Invoked only from the still-living process-group/session anchor. The
  // parent is not in this group because fork uses detached:true on POSIX.
  if(active()){
    try{process.kill(-process.pid,"SIGKILL");}catch{process.exitCode=1;}
  }
}
function send(message:SupervisorMessage){
  if(!process.connected||!process.send){killOwnedGroup();return;}
  try{process.send(message,undefined,{},(error:Error|null)=>{if(error)killOwnedGroup();});}catch{killOwnedGroup();}
}
function finish(){
  if(finished)return;finished=true;
  process.stdin.unpipe();process.stdin.pause();
  // Close the forwarded pipes; their writes are flushed by Writable.end.
  // Keep IPC alive until the parent has actually consumed both streams.
  process.stdout.end();process.stderr.end();
}
if(process.platform==="win32"||!process.send||!process.connected){
  process.exitCode=1;
}else{
  process.stdin.pause();
  process.stdout.on("error",killOwnedGroup);
  process.stderr.on("error",killOwnedGroup);
  process.on("disconnect",()=>{if(!released)killOwnedGroup();});
  process.on("message",raw=>{
    const msg=decodeParent(raw);
    if(!msg){killOwnedGroup();return;}
    if(msg.kind==="release"){
      if(!finished||released){killOwnedGroup();return;}
      released=true;
      process.stdin.destroy();
      process.disconnect?.();
      return;
    }
    if(started){killOwnedGroup();return;}started=true;
    try{
      // No IPC descriptor reaches the user command. No shell, no new
      // process group, no inherited provider credentials or Node options.
      child=spawn(msg.argv[0]!,msg.argv.slice(1),{
        cwd:msg.cwd,env:process.env,shell:false,windowsHide:true,detached:false,
        stdio:[msg.stdin?"pipe":"ignore","pipe","pipe"]
      });
      child.once("spawn",()=>{if(child?.pid)send({kind:"spawned",pid:child.pid});});
      child.once("error",()=>{send({kind:"spawn-error"});finish();});
      child.once("exit",(status,signal)=>send({kind:"exit",status,signal}));
      child.once("close",(status,signal)=>{if(!finished)send({kind:"close",status,signal});finish();});
      child.stdout?.pipe(process.stdout,{end:false});child.stderr?.pipe(process.stderr,{end:false});
      if(msg.stdin&&child.stdin){
        child.stdin.on("error",()=>{/* broken pipe from an exiting command */});
        process.stdin.on("error",()=>{child?.stdin?.destroy();});
        process.stdin.pipe(child.stdin);
      }
    }catch{send({kind:"spawn-error"});finish();}
  });
}
