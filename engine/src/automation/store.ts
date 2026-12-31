/**
 * Durable at-most-once claim ledger. SQLite serializes writers across processes.
 * Every claim advances the cursor and creates a unique occurrence before work.
 * No automatic retries, even after a crash: uncertain outcomes stay uncertain.
 */
import {createHash,randomUUID} from "node:crypto";
import {mkdir,lstat,realpath,open} from "node:fs/promises";
import {lstatSync,realpathSync} from "node:fs";
import os from "node:os";
import path from "node:path";
import type {DatabaseSync} from "node:sqlite";
import {decodeSchedule,firstAt,occurrence,timestamp,type Schedule} from "./schedule.js";
import {
  AUTOMATION_LIMITS as L,decodeAction,decodeJob,decodeRun,id,name,validateEvidence,
  type Action,type Claim,type Due,type Evidence,type Job,type JobState,type Run,type RunStatus
} from "./types.js";

type DirIdentity={dev:bigint;ino:bigint};
type OpenOptions={stateDir?:string;readOnly?:boolean};
type FinishedStatus=Exclude<RunStatus,"running">;
function absent(e:unknown){return (e as NodeJS.ErrnoException).code==="ENOENT";}
function privateOwned(s:{mode:bigint;uid:bigint}):boolean {
  return process.platform==="win32"||((s.mode&0o077n)===0n&&(typeof process.getuid!=="function"||s.uid===BigInt(process.getuid())));
}
function verifyDir(p:string):DirIdentity {
  const s=lstatSync(p,{bigint:true});
  if(!s.isDirectory()||s.isSymbolicLink()||!privateOwned(s)||realpathSync(p)!==p)throw Error("Unsafe automation state directory");
  return {dev:s.dev,ino:s.ino};
}
function verifyFile(p:string,allowAbsent=false):DirIdentity|null {
  try {
    const s=lstatSync(p,{bigint:true});
    if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1n||!privateOwned(s)||s.size>BigInt(L.databaseBytes))
      throw Error("Unsafe or oversized automation state file");
    if(realpathSync(p)!==p)throw Error("Unexpected automation state file target");
    return {dev:s.dev,ino:s.ino};
  }catch(e){if(!allowAbsent||!absent(e))throw e;return null;}
}
const schema=`
CREATE TABLE IF NOT EXISTS metadata (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  workspace TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  schedule TEXT NOT NULL,
  action TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('active','paused','cancelled','completed')),
  next_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0)
) STRICT;
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  at INTEGER NOT NULL,
  missed INTEGER NOT NULL CHECK(missed>=0),
  status TEXT NOT NULL CHECK(status IN ('running','passed','failed','incomplete','cancelled','interrupted')),
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  expires_at INTEGER NOT NULL,
  fence TEXT NOT NULL,
  evidence TEXT,
  UNIQUE(job_id,at)
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS single_active_per_job ON runs(job_id) WHERE status='running';
CREATE INDEX IF NOT EXISTS jobs_due_idx ON jobs(state,next_at);
CREATE INDEX IF NOT EXISTS runs_job_history ON runs(job_id,at DESC);
`;
export class AutomationStore {
  private constructor(
    private readonly db:DatabaseSync,readonly workspace:string,
    readonly directory:string,private readonly directoryIdentity:DirIdentity,
    private readonly fileIdentity:DirIdentity,private readonly readOnly:boolean
  ){}
  static async open(workspace:string, options:OpenOptions={}):Promise<AutomationStore|null>{
    const canonical=await realpath(workspace),ws=await lstat(canonical);
    if(canonical!==workspace||!ws.isDirectory())throw Error("Select a canonical workspace");
    // Bind to root identity too: replacing a workspace directory at the same
    // path must not silently inherit an old action, especially a verify action.
    const root=await lstat(canonical,{bigint:true});
    const identity=JSON.stringify([canonical,String(root.dev),String(root.ino)]);
    const base=path.resolve(options.stateDir??process.env.VELL_STATE_DIR??path.join(os.homedir(),".vell","state"),"automation");
    const directory=path.join(base,createHash("sha256").update(identity).digest("hex"));
    if(options.readOnly){
      try{await lstat(directory);}catch(e){if(absent(e))return null;throw e;}
    }else await mkdir(directory,{recursive:true,mode:0o700});
    // Reject a symlink at the final directory. Ancestor configuration is an
    // explicit user trust choice, and canonicalize it so checks use one path.
    const before=await lstat(directory,{bigint:true});
    if(!before.isDirectory()||before.isSymbolicLink()||!privateOwned(before))throw Error("Unsafe automation directory");
    const canonicalDir=await realpath(directory),dirId=verifyDir(canonicalDir);
    if(before.dev!==dirId.dev||before.ino!==dirId.ino)throw Error("Automation directory replaced");
    const file=path.join(canonicalDir,"ledger.sqlite");
    if(options.readOnly){
      try{verifyFile(file);}catch(e){if(absent(e))return null;throw e;}
    }else{
      // SQLite's default creation permissions depend on umask; precreate
      // securely rather than ever exposing a new database to other users.
      try{verifyFile(file);}catch(e){
        if(!absent(e))throw e;
        try{const f=await open(file,"wx",0o600);await f.close();}catch(e2){if((e2 as NodeJS.ErrnoException).code!=="EEXIST")throw e2;}
        verifyFile(file);
      }
    }
    for(const suffix of ["-journal","-wal","-shm"])verifyFile(file+suffix,true);
    // Lazy import: no SQLite module loaded (or experimental warning emitted)
    // on ordinary Vell startup. Node22 may emit the warning to stderr.
    const fileIdentity=verifyFile(file)!;
    const {DatabaseSync}=await import("node:sqlite");
    const db=new DatabaseSync(file,{readOnly:!!options.readOnly,enableForeignKeyConstraints:true,allowExtension:false});
    const store=new AutomationStore(db,identity,canonicalDir,dirId,fileIdentity,!!options.readOnly);
    try {
      store.checkFiles();
      db.exec("PRAGMA busy_timeout=2500; PRAGMA trusted_schema=OFF;");
      if(options.readOnly){
        db.exec("PRAGMA query_only=ON;");
        store.checkMetadata();
      }else{
        // Rollback journals are atomically recovered by SQLite if a process
        // dies mid-transaction. No user-supplied SQL or extension is loaded.
        db.exec("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;");
        const pageSize=Number(db.prepare("PRAGMA page_size").get()?.page_size);
        if(!Number.isInteger(pageSize)||pageSize<512)throw Error("Invalid SQLite page size");
        db.exec("PRAGMA max_page_count="+Math.floor(L.databaseBytes/pageSize));
        store.write(()=>{
          const version=Number(db.prepare("PRAGMA user_version").get()?.user_version);
          if(version===0){
            // Refuse arbitrary pre-existing databases, rather than migrating
            // them into Vell metadata or interpreting unrelated tables.
            if(Number(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'").get()?.n)!==0)
              throw Error("Unknown automation database schema");
            db.exec(schema);
            db.prepare("INSERT INTO metadata(singleton,workspace) VALUES(1,?)").run(identity);
            db.exec("PRAGMA user_version=1;");
          }else if(version!==1)throw Error("Unsupported automation schema version");
          store.checkMetadata();
        });
      }
      return store;
    }catch(e){db.close();throw e;}
  }
  close(){this.db.close();}
  async assertWorkspace(rootPath:string):Promise<void>{
    const canonical=await realpath(rootPath),root=await lstat(canonical,{bigint:true});
    const identity=JSON.stringify([canonical,String(root.dev),String(root.ino)]);
    if(rootPath!==canonical||!root.isDirectory()||identity!==this.workspace)throw Error("Automation workspace identity changed");
  }
  running():Run[]{
    this.checkFiles();
    return this.db.prepare("SELECT * FROM runs WHERE status='running' ORDER BY started_at LIMIT ?").all(L.jobs).map(decodeRun);
  }
  private checkFiles(){
    const actual=verifyDir(this.directory);
    if(actual.dev!==this.directoryIdentity.dev||actual.ino!==this.directoryIdentity.ino)throw Error("Automation state directory replaced");
    const p=path.join(this.directory,"ledger.sqlite"),file=verifyFile(p)!;
    if(file.dev!==this.fileIdentity.dev||file.ino!==this.fileIdentity.ino)throw Error("Automation ledger replaced");
    for(const suffix of ["-journal","-wal","-shm"])verifyFile(p+suffix,true);
  }
  private checkMetadata(){
    if(Number(this.db.prepare("PRAGMA user_version").get()?.user_version)!==1||
      this.db.prepare("SELECT workspace FROM metadata WHERE singleton=1").get()?.workspace!==this.workspace)
      throw Error("Automation database workspace or schema mismatch");
  }
  private write<T>(fn:()=>T):T {
    if(this.readOnly)throw Error("Automation store is read-only");
    this.checkFiles();
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const result=fn();
      this.db.exec("COMMIT;");
      return result;
    }catch(e){
      try{this.db.exec("ROLLBACK;");}catch{/* Preserve error if SQLite already rolled back. */}
      throw e;
    }
  }
  private get(idValue:string):Job {
    const row=this.db.prepare("SELECT * FROM jobs WHERE id=?").get(id(idValue));
    if(!row)throw Error("Automation job not found");
    return decodeJob(row);
  }
  private active(jobId:string):boolean {
    return !!this.db.prepare("SELECT id FROM runs WHERE job_id=? AND status='running'").get(jobId);
  }
  list():Job[]{
    this.checkFiles();
    const rows=this.db.prepare("SELECT * FROM jobs ORDER BY created_at,id LIMIT ?").all(L.jobs+1);
    if(rows.length>L.jobs)throw Error("Automation job capacity exceeded");
    return rows.map(decodeJob);
  }
  resolve(prefix:string):string{
    if(!/^[0-9a-f-]{8,36}$/u.test(prefix))throw Error("Use a full ID or at least 8 lowercase hexadecimal ID characters");
    const matches=this.list().filter(job=>job.id.startsWith(prefix));
    if(matches.length!==1)throw Error(matches.length?"Ambiguous automation ID":"Automation job not found");
    return matches[0]!.id;
  }
  show(jobId:string):{job:Job;runs:Run[]}{
    this.checkFiles();
    return {job:this.get(jobId),runs:this.db.prepare("SELECT * FROM runs WHERE job_id=? ORDER BY at DESC LIMIT 100").all(jobId).map(decodeRun)};
  }
  add(jobName:string,schedule:Schedule,action:Action,now=Date.now()):Job{
    timestamp(now);const validName=name(jobName),validAction=decodeAction(action),validatedSchedule=decodeSchedule(schedule),next=firstAt(validatedSchedule,now);
    return this.write(()=>{
      this.checkMetadata();
      if(Number(this.db.prepare("SELECT count(*) AS n FROM jobs").get()?.n)>=L.jobs)throw Error("Automation job capacity reached");
      const jobId=randomUUID();
      this.db.prepare("INSERT INTO jobs(id,name,schedule,action,state,next_at,created_at,updated_at,revision) VALUES(?,?,?,?,'active',?,?,?,0)")
        .run(jobId,validName,JSON.stringify(validatedSchedule),JSON.stringify(validAction),next,now,now);
      return this.get(jobId);
    });
  }
  transition(jobId:string,nextState:Exclude<JobState,"completed">,now=Date.now()):Job{
    timestamp(now);
    return this.write(()=>{
      this.checkMetadata();const j=this.get(jobId);
      if(j.state==="cancelled"||j.state==="completed")throw Error("Terminal job state cannot be changed");
      if(this.active(jobId))throw Error("A run is active; stop that invocation or recover it after expiration before changing the job");
      if(nextState==="active"&&j.state!=="paused")throw Error("Only paused jobs can resume");
      if(nextState==="active"&&j.nextAt===null)throw Error("No remaining occurrence; cancelled or interrupted one-shot runs must be recreated");
      if(nextState==="paused"&&j.state!=="active")throw Error("Only active jobs can pause");
      this.db.prepare("UPDATE jobs SET state=?,updated_at=?,revision=revision+1 WHERE id=?")
        .run(nextState,Math.max(now,j.updatedAt),jobId);
      return this.get(jobId);
    });
  }
  due(now=Date.now()):Due[]{
    timestamp(now);this.checkFiles();
    const rows=this.db.prepare("SELECT jobs.* FROM jobs WHERE state='active' AND next_at<=? AND NOT EXISTS (SELECT 1 FROM runs WHERE runs.job_id=jobs.id AND status='running') ORDER BY next_at,id LIMIT ?").all(now,L.jobs);
    return rows.map(decodeJob).map(job=>{
      const selected=occurrence(job.schedule,job.nextAt!,now);
      if(!selected)throw Error("Inconsistent due job");
      return {job,...selected};
    });
  }
  /** Claim only the exact occurrence and job revision reviewed by the user. */
  claim(reviewed:Due,now=Date.now()):Claim|null{
    timestamp(now);
    return this.write(()=>{
      this.checkMetadata();const j=this.get(reviewed.job.id);
      if(j.state!=="active"||j.revision!==reviewed.job.revision||j.nextAt===null||this.active(j.id))return null;
      const selected=occurrence(j.schedule,j.nextAt,now);
      // Time can pass during review. Never implicitly approve a different
      // occurrence (or a changed job) when that happens.
      if(!selected||selected.at!==reviewed.at||selected.missed!==reviewed.missed||selected.next!==reviewed.next)return null;
      if(JSON.stringify(j)!==JSON.stringify(reviewed.job))return null;
      if(Number(this.db.prepare("SELECT count(*) AS n FROM runs").get()?.n)>=L.runs)throw Error("Run ledger capacity reached; no execution started");
      const runId=randomUUID(),fence=randomUUID(),expires=timestamp(now+L.leaseMs);
      this.db.prepare("INSERT INTO runs(id,job_id,at,missed,status,started_at,expires_at,fence) VALUES(?,?,?,?,'running',?,?,?)")
        .run(runId,j.id,selected.at,selected.missed,now,expires,fence);
      // Claim and cursor advancement belong to the same transaction. A crash
      // after COMMIT cannot cause that occurrence to be dispatched again.
      // A one-shot remains active with a null cursor only while running; use
      // paused as an explicit consumed-but-unfinished state instead.
      this.db.prepare("UPDATE jobs SET next_at=?,state=?,revision=revision+1,updated_at=? WHERE id=?")
        .run(selected.next,selected.next===null?"paused":"active",Math.max(now,j.updatedAt),j.id);
      return {job:j,run:decodeRun(this.db.prepare("SELECT * FROM runs WHERE id=?").get(runId)),fence};
    });
  }
  leaseCurrent(claim:Claim,now=Date.now()):boolean{
    timestamp(now);this.checkFiles();
    const row=this.db.prepare("SELECT fence,status,job_id,expires_at FROM runs WHERE id=?").get(id(claim.run.id));
    return !!row&&row.fence===claim.fence&&row.job_id===claim.job.id&&row.status==="running"&&typeof row.expires_at==="number"&&row.expires_at>now;
  }
  finish(claim:Claim,status:FinishedStatus,evidence:Evidence,now=Date.now()):Run{
    const checked=validateEvidence(evidence);timestamp(now);
    if(!["passed","failed","incomplete","cancelled","interrupted"].includes(status))throw Error("Invalid completion state");
    return this.write(()=>{
      this.checkMetadata();
      const row=this.db.prepare("SELECT * FROM runs WHERE id=?").get(id(claim.run.id));
      if(!row||row.fence!==claim.fence||row.job_id!==claim.job.id||row.status!=="running")throw Error("Automation lease no longer owned; outcome not recorded");
      const run=decodeRun(row),job=this.get(run.jobId),finishedAt=Math.max(now,run.startedAt);
      // An interrupted/uncertain run freezes all future occurrences until
      // an operator explicitly recovers and resumes.
      const jobState:JobState=status==="interrupted"?"paused":job.nextAt===null?"completed":job.state;
      this.db.prepare("UPDATE runs SET status=?,finished_at=?,evidence=? WHERE id=?").run(status,finishedAt,JSON.stringify(checked),run.id);
      this.db.prepare("UPDATE jobs SET state=?,updated_at=?,revision=revision+1 WHERE id=?")
        .run(jobState,Math.max(now,job.updatedAt),job.id);
      return decodeRun(this.db.prepare("SELECT * FROM runs WHERE id=?").get(run.id));
    });
  }
  expired(now=Date.now()):Run[]{
    timestamp(now);this.checkFiles();
    return this.db.prepare("SELECT * FROM runs WHERE status='running' AND expires_at<=? ORDER BY started_at LIMIT ?").all(now,L.jobs).map(decodeRun);
  }
  recover(reviewedRunIds:string[],now=Date.now()):Run[]{
    timestamp(now);
    if(reviewedRunIds.length>L.jobs||new Set(reviewedRunIds).size!==reviewedRunIds.length)throw Error("Invalid recovery selection");
    reviewedRunIds.forEach(id);
    return this.write(()=>{
      this.checkMetadata();
      const recovered:Run[]=[];
      for(const runId of reviewedRunIds){
        const row=this.db.prepare("SELECT * FROM runs WHERE id=? AND status='running' AND expires_at<=?").get(runId,now);
        if(!row)continue;
        const r=decodeRun(row),j=this.get(r.jobId);
        const evidence:Evidence={kind:"system",summary:"Lease expired; outcome unknown. No retry was performed.",facts:{requiresManualInspection:true}};
        this.db.prepare("UPDATE runs SET status='interrupted',finished_at=?,evidence=? WHERE id=?").run(Math.max(now,r.startedAt),JSON.stringify(evidence),runId);
        this.db.prepare("UPDATE jobs SET state='paused',revision=revision+1,updated_at=? WHERE id=?").run(Math.max(now,j.updatedAt),j.id);
        recovered.push(decodeRun(this.db.prepare("SELECT * FROM runs WHERE id=?").get(runId)));
      }
      return recovered;
    });
  }
}
