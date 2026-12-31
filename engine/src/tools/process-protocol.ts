export type DirectStatus={status:number|null;signal:string|null};
export type StartMessage={kind:"start";argv:string[];cwd:string;stdin:boolean};
export type ParentMessage=StartMessage|{kind:"release"};
export type SupervisorMessage=
  |{kind:"spawned";pid:number}
  |{kind:"exit";status:number|null;signal:string|null}
  |{kind:"close";status:number|null;signal:string|null}
  |{kind:"spawn-error"};

export function validateArgv(argv:unknown):argv is string[]{
  return Array.isArray(argv)&&argv.length>=1&&argv.length<=128&&
    typeof argv[0]==="string"&&!!argv[0].trim()&&
    argv.every(a=>typeof a==="string"&&!a.includes("\0")&&Buffer.byteLength(a)<=128*1024);
}
function object(x:unknown):Record<string,unknown>|null{
  return x&&typeof x==="object"&&!Array.isArray(x)?x as Record<string,unknown>:null;
}
export function decodeParent(x:unknown):ParentMessage|null{
  const o=object(x);if(!o)return null;
  if(o.kind==="release"&&Object.keys(o).length===1)return {kind:"release"};
  if(o.kind==="start"&&Object.keys(o).length===4&&validateArgv(o.argv)&&typeof o.cwd==="string"&&!!o.cwd&&!o.cwd.includes("\0")&&typeof o.stdin==="boolean")
    return {kind:"start",argv:o.argv,cwd:o.cwd,stdin:o.stdin};
  return null;
}
export function decodeSupervisor(x:unknown):SupervisorMessage|null{
  const o=object(x);if(!o)return null;
  if(o.kind==="spawn-error"&&Object.keys(o).length===1)return {kind:"spawn-error"};
  if(o.kind==="spawned"&&Object.keys(o).length===2&&typeof o.pid==="number"&&Number.isSafeInteger(o.pid)&&o.pid>0)
    return {kind:"spawned",pid:o.pid};
  if((o.kind==="exit"||o.kind==="close")&&Object.keys(o).length===3&&
    (o.status===null||typeof o.status==="number"&&Number.isSafeInteger(o.status))&&
    (o.signal===null||typeof o.signal==="string"&&/^SIG[A-Z0-9]+$/u.test(o.signal)))
    return {kind:o.kind,status:o.status,signal:o.signal};
  return null;
}
