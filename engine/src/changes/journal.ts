/** A workspace-scoped durable audit ledger. It never contains file contents.
 * All file writes are outside the DB transaction: the journal is a record of
 * intent and observations, not a filesystem transaction.
 */
import {createHash,randomUUID} from "node:crypto";
import {lstat,realpath,mkdir,open} from "node:fs/promises";
import {lstatSync,realpathSync} from "node:fs";
import type {DatabaseSync} from "node:sqlite";
import os from "node:os";
import path from "node:path";
import type {Workspace} from "../tools/workspace.js";
import {CHANGE_LIMITS as L,changeId,encodeRecord,parseRecord,type ChangeRecord,type ChangeFile,type RecordState,type ObservedState} from "./model.js";

type Identity={dev:bigint;ino:bigint};
type Options={stateDir?:string;readOnly?:boolean};
function absent(e:unknown){return (e as NodeJS.ErrnoException).code==="ENOENT";}
function owns(s:{mode:bigint;uid:bigint}){
  return process.platform==="win32"||((s.mode&0o077n)===0n&&(typeof process.getuid!=="function"||s.uid===BigInt(process.getuid())));
}
function checkDir(p:string):Identity {
  const s=lstatSync(p,{bigint:true});
  if(!s.isDirectory()||s.isSymbolicLink()||!owns(s)||realpathSync(p)!==p)throw Error("Unsafe change-set directory");
  return {dev:s.dev,ino:s.ino};
}
function checkFile(p:string,optional=false):Identity|null {
  try{
    const s=lstatSync(p,{bigint:true});
    if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1n||!owns(s)||s.size>BigInt(L.journalBytes)||realpathSync(p)!==p)throw Error("Unsafe change-set state file");
    return {dev:s.dev,ino:s.ino};
  }catch(e){if(!optional||!absent(e))throw e;return null;}
}
const same=(a:Identity,b:Identity)=>a.dev===b.dev&&a.ino===b.ino;
async function workspaceIdentity(workspace:Workspace):Promise<string>{
  await workspace.verifyRoot();
  const s=await lstat(workspace.root,{bigint:true});
  return JSON.stringify([workspace.root,String(s.dev),String(s.ino)]);
}
const unresolved:readonly RecordState[]=["running","partial","uncertain"];
export class ChangeJournal {
  private constructor(
    private readonly db:DatabaseSync,readonly directory:string,private readonly dirId:Identity,
    private readonly fileId:Identity,private readonly workspaceIdentity:string,private readonly readOnly:boolean
  ){}
  static async open(workspace:Workspace,options:Options={}):Promise<ChangeJournal|null>{
    const ws=await workspaceIdentity(workspace),base=path.resolve(options.stateDir??process.env.VELL_STATE_DIR??path.join(os.homedir(),".vell","state"),"change-sets");
    const desired=path.join(base,createHash("sha256").update(ws).digest("hex"));
    if(options.readOnly){try{await lstat(desired);}catch(e){if(absent(e))return null;throw e;}}
    else await mkdir(desired,{recursive:true,mode:0o700});
    const named=await lstat(desired,{bigint:true});
    if(!named.isDirectory()||named.isSymbolicLink()||!owns(named))throw Error("Unsafe change-set state directory");
    const dir=await realpath(desired),dirId=checkDir(dir);
    if(!same(named,dirId))throw Error("Change-set directory changed");
    const file=path.join(dir,"journal.sqlite");
    if(!checkFile(file,true)){
      if(options.readOnly)return null;
      try{const fd=await open(file,"wx",0o600);await fd.close();}catch(e){if((e as NodeJS.ErrnoException).code!=="EEXIST")throw e;}
    }
    const fileId=checkFile(file)!;
    for(const suffix of ["-wal","-shm","-journal"])checkFile(file+suffix,true);
    const {DatabaseSync}=await import("node:sqlite");
    const db=new DatabaseSync(file,{readOnly:!!options.readOnly,enableForeignKeyConstraints:true,allowExtension:false});
    const journal=new ChangeJournal(db,dir,dirId,fileId,ws,!!options.readOnly);
    try{
      db.exec("PRAGMA busy_timeout=2500;PRAGMA trusted_schema=OFF;");
      if(options.readOnly){db.exec("PRAGMA query_only=ON;");journal.metadata();}
      else{
        db.exec("PRAGMA journal_mode=DELETE;PRAGMA synchronous=FULL;");
        const pageSize=Number(db.prepare("PRAGMA page_size").get()?.page_size);
        if(!Number.isSafeInteger(pageSize)||pageSize<512)throw Error("Invalid SQLite page size");
        db.exec("PRAGMA max_page_count="+Math.floor(L.journalBytes/pageSize));
        journal.transaction(()=>{
          const v=Number(db.prepare("PRAGMA user_version").get()?.user_version);
          if(v===0){
            if(Number(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'").get()?.n)!==0)throw Error("Unknown change-set database schema");
            db.exec("CREATE TABLE meta (singleton INTEGER PRIMARY KEY CHECK(singleton=1),workspace TEXT NOT NULL) STRICT;"+
              "CREATE TABLE records (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, status TEXT NOT NULL, body TEXT NOT NULL, fence TEXT NOT NULL) STRICT;"+
              "CREATE UNIQUE INDEX one_unresolved ON records((1)) WHERE status IN ('running','partial','uncertain');"+
              "PRAGMA user_version=1;");
            db.prepare("INSERT INTO meta VALUES(1,?)").run(ws);
          }else if(v!==1)throw Error("Unsupported change-set journal version");
          journal.metadata();
        });
      }
      return journal;
    }catch(e){db.close();throw e;}
  }
  close(){this.db.close();}
  private checkFiles(){
    if(!same(checkDir(this.directory),this.dirId))throw Error("Change-set directory identity changed");
    const p=path.join(this.directory,"journal.sqlite");
    if(!same(checkFile(p)!,this.fileId))throw Error("Change-set journal identity changed");
    for(const suffix of ["-wal","-shm","-journal"])checkFile(p+suffix,true);
  }
  private metadata(){
    this.checkFiles();
    if(Number(this.db.prepare("PRAGMA user_version").get()?.user_version)!==1||this.db.prepare("SELECT workspace FROM meta WHERE singleton=1").get()?.workspace!==this.workspaceIdentity)
      throw Error("Change-set workspace or schema mismatch");
  }
  private transaction<T>(fn:()=>T):T{
    if(this.readOnly)throw Error("Change-set journal is read-only");
    this.checkFiles();
    this.db.exec("BEGIN IMMEDIATE;");
    try{const r=fn();this.db.exec("COMMIT;");return r;}catch(e){try{this.db.exec("ROLLBACK;");}catch{}throw e;}
  }
  private decode(row:Record<string,unknown>|undefined):ChangeRecord{
    if(!row)throw Error("Change-set not found");
    const r=parseRecord(row.body);
    if(r.id!==row.id||r.revision!==row.revision||r.state!==row.status)throw Error("Inconsistent change-set journal row");
    return r;
  }
  list():ChangeRecord[]{
    this.metadata();
    const rows=this.db.prepare("SELECT * FROM records LIMIT ?").all(L.records+1);
    if(rows.length>L.records)throw Error("Change-set journal capacity exceeded");
    return rows.map(x=>this.decode(x)).sort((a,b)=>b.startedAt-a.startedAt||b.id.localeCompare(a.id));
  }
  resolve(prefix:string):string{
    if(!/^[a-f\d-]{8,36}$/u.test(prefix))throw Error("Use a full ID or at least its first eight characters");
    const found=this.list().filter(r=>r.id.startsWith(prefix));
    if(found.length!==1)throw Error(found.length?"Ambiguous change-set ID":"Change-set not found");
    return found[0]!.id;
  }
  get(id:string):ChangeRecord{
    this.metadata();
    return this.decode(this.db.prepare("SELECT * FROM records WHERE id=?").get(changeId(id)));
  }
  begin(files:ChangeFile[]):{record:ChangeRecord;fence:string}{
    return this.transaction(()=>{
      this.metadata();
      if(Number(this.db.prepare("SELECT count(*) AS n FROM records").get()?.n)>=L.records)throw Error("Change-set journal capacity reached");
      if(this.db.prepare("SELECT id FROM records WHERE status IN ('running','partial','uncertain')").get())throw Error("Resolve an earlier incomplete change-set before starting another");
      const id=randomUUID(),fence=randomUUID(),now=Date.now();
      const record:ChangeRecord={version:1,id,state:"running",revision:0,ownerPid:process.pid,startedAt:now,updatedAt:now,files:files.map(f=>({...f,state:"pending"}))};
      this.db.prepare("INSERT INTO records VALUES(?,?,?,?,?)").run(id,0,"running",encodeRecord(record),fence);
      return {record,fence};
    });
  }
  save(record:ChangeRecord,fence:string):ChangeRecord{
    return this.transaction(()=>{
      this.metadata();
      const row=this.db.prepare("SELECT * FROM records WHERE id=?").get(changeId(record.id)),prior=this.decode(row);
      if(!row||row.fence!==fence||prior.ownerPid!==process.pid||prior.revision!==record.revision||prior.state!=="running")throw Error("Change-set journal ownership changed");
      if(prior.files.length!==record.files.length||prior.files.some((p,i)=>p.path!==record.files[i]?.path||p.beforeHash!==record.files[i]?.beforeHash||p.afterHash!==record.files[i]?.afterHash))throw Error("Change-set intent changed");
      const next={...record,revision:record.revision+1,updatedAt:Math.max(Date.now(),record.updatedAt)};
      this.db.prepare("UPDATE records SET revision=?,status=?,body=? WHERE id=?").run(next.revision,next.state,encodeRecord(next),record.id);
      return next;
    });
  }
  canReconcile(record:ChangeRecord):boolean{
    if(!unresolved.includes(record.state))return false;
    if(record.state!=="running")return true;
    // Conservative: live or permission-denied PIDs cannot be reconciled.
    // PID recycling may leave a record blocked; never kill a process.
    if(record.ownerPid===process.pid)return false;
    try{process.kill(record.ownerPid,0);return false;}catch(e){return (e as NodeJS.ErrnoException).code==="ESRCH";}
  }
  reconcile(expected:ChangeRecord,observations:ObservedState[]):ChangeRecord{
    return this.transaction(()=>{
      this.metadata();
      const actual=this.decode(this.db.prepare("SELECT * FROM records WHERE id=?").get(changeId(expected.id)));
      if(encodeRecord(actual)!==encodeRecord(expected)||!this.canReconcile(actual)||observations.length!==actual.files.length)throw Error("Change-set changed or is still running");
      const next:ChangeRecord={...actual,state:"reconciled",revision:actual.revision+1,updatedAt:Math.max(Date.now(),actual.updatedAt),
        files:actual.files.map((f,i)=>{const {observedHash:oldHash,...rest}=f;return {...rest,...observations[i]!};})};
      this.db.prepare("UPDATE records SET revision=?,status=?,body=? WHERE id=?").run(next.revision,next.state,encodeRecord(next),next.id);
      return next;
    });
  }
}
