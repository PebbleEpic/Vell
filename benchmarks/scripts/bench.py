#!/usr/bin/env python3
"""Linux baseline harness. Requires only Python 3.11+, Node >=22, optional verified OpenCode binary."""
import argparse, hashlib, http.server, json, math, os, pathlib, platform, resource, shutil, signal, statistics, subprocess, tempfile, threading, time, uuid

ROOT=pathlib.Path(__file__).resolve().parents[1]
PROMPT="VELL-BENCH-TURN: Respond with exactly BENCH_OK."
LIST_PROMPT="VELL-BENCH-LIST: List the contents of the src directory in the current project, then respond BENCH_OK."
MARKER="BENCH_OK"
FILES=[f"file_{i:03d}.txt" for i in range(16)]
TIMEOUT=35

def sha(p):
    with open(p,"rb") as f:
        return hashlib.file_digest(f,"sha256").hexdigest()

def ensure_workload(root, count):
    src=root/"src"; src.mkdir(parents=True)
    for name in FILES:
        (src/name).write_text(f"reproducible fixture: {name}\n")
    for i in range(count-len(FILES)):
        d=root/"other"/f"group_{i//50:03d}"
        d.mkdir(parents=True,exist_ok=True)
        (d/f"item_{i:04d}.ts").write_text(f"export const value{i} = {i};\n")

def config(base):
    return {"update":"disable","model":"fixture/bench-v1","providers":{"fixture":{
        "name":"Local benchmark fixture",
        "package":"@opencode/ai/providers/openai-compatible",
        "settings":{"apiKey":"fixture-only","baseURL":base},
        "models":{"bench-v1":{"name":"Fixed response bench-v1","capabilities":{"tools":True,"input":["text"],"output":["text"]},"cost":{"input":0,"output":0},"limit":{"context":100000,"output":10000}}}
    }}}

def environment(home,base,kind):
    home.mkdir(parents=True,exist_ok=True)
    for d in ["config","cache","data","state","temp"]:
        (home/d).mkdir(exist_ok=True)
    env={"PATH":os.environ.get("PATH","/usr/bin:/bin"),"HOME":str(home),"USERPROFILE":str(home),"TMPDIR":str(home/"temp"),"XDG_CONFIG_HOME":str(home/"config"),"XDG_CACHE_HOME":str(home/"cache"),"XDG_DATA_HOME":str(home/"data"),"XDG_STATE_HOME":str(home/"state"),"LANG":"C.UTF-8","TERM":"dumb","NO_COLOR":"1","CI":"1"}
    if kind=="vell":
        env.update(VELL_PROVIDER="custom",VELL_MODEL="bench-v1",VELL_BASE_URL=base,VELL_API_KEY="fixture-only",VELL_STATE_DIR=str(home/"state"/"vell"),VELL_NO_NATIVE="1",VELL_REDUCED_MOTION="1")
    else:
        env.update(OPENCODE_CONFIG_CONTENT=json.dumps(config(base)),OPENCODE_CONFIG_DIR=str(home/"config"),OPENCODE_DISABLE_AUTOUPDATE="1",OPENCODE_DISABLE_MODELS_FETCH="1",OPENCODE_DISABLE_FILEWATCHER="1",OPENCODE_DISABLE_CLAUDE_CODE="1",OPENCODE_DISABLE_FFF="1",OPENCODE_TEST_HOME=str(home))
    return env

class Fixture(http.server.ThreadingHTTPServer):
    daemon_threads=True
    def __init__(self):
        super().__init__(("127.0.0.1",0),Handler);self.records=[]; self.mu=threading.Lock()
    def record(self, rec):
        with self.mu:self.records.append(rec)

class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def response(self,status,obj):
        data=json.dumps(obj).encode();self.send_response(status);self.send_header("Content-Type","application/json");self.send_header("Content-Length",str(len(data)));self.end_headers();self.wfile.write(data)
    def do_GET(self):
        if self.path=="/v1/models":
            self.response(200,{"object":"list","data":[{"id":"bench-v1","object":"model","owned_by":"fixture"}]})
        else:self.response(404,{"error":"fixture only"})
    def do_POST(self):
        t=time.perf_counter(); n=int(self.headers.get("Content-Length","0"))
        if self.path!="/v1/chat/completions" or n>2_000_000:
            self.response(404,{"error":"fixture only"});return
        try:
            body=json.loads(self.rfile.read(n));msgs=body["messages"]
            names=[x.get("function",{}).get("name","") for x in body.get("tools",[])]
            # Only last user request and its actual tool output drive fixture responses.
            # Auxiliary requests (titles, etc) receive benign text, not tool calls.
            user=next((m for m in reversed(msgs) if m.get("role")=="user"),{})
            usertext=json.dumps(user.get("content",""),ensure_ascii=False)
            tools=[m for m in msgs if m.get("role")=="tool"];tooltext=json.dumps(tools,ensure_ascii=False)
            intended=("list" if LIST_PROMPT in usertext else "turn" if PROMPT in usertext else "auxiliary") if names or tools else "auxiliary"
            args=None;name=None;valid=None;text="Benchmark fixture"
            if intended=="turn":text=MARKER
            if intended=="list":
                if tools:
                    valid=all(f in tooltext for f in FILES)
                    text=MARKER if valid else "BENCH_TOOL_INCOMPLETE"
                elif "list_files" in names:
                    name,args="list_files",{"path":"src"}
                elif "read" in names:
                    name,args="read",{"path":"src"}
                elif "glob" in names:
                    name,args="glob",{"pattern":"*.txt","path":"src","hidden":False,"limit":30}
                else:text="BENCH_TOOL_UNAVAILABLE"
            calls=[{"id":"bench-list-call","type":"function","function":{"name":name,"arguments":json.dumps(args)}}] if name else []
            usage={"prompt_tokens":10,"completion_tokens":2,"total_tokens":12} # fixed protocol data; NOT measured model tokens
            common={"id":"bench-v1-response","object":"chat.completion.chunk","created":1,"model":"bench-v1"}
            reason="tool_calls" if calls else "stop"
            if body.get("stream"):
                delta={"role":"assistant"}
                if calls:delta["tool_calls"]=[{"index":0,**calls[0]}]
                else:delta["content"]=text
                events=[{**common,"choices":[{"index":0,"delta":delta,"finish_reason":None}]},
                        {**common,"choices":[{"index":0,"delta":{},"finish_reason":reason}]},
                        {**common,"choices":[],"usage":usage}]
                data=("".join("data: "+json.dumps(e)+"\n\n" for e in events)+"data: [DONE]\n\n").encode()
                self.send_response(200);self.send_header("Content-Type","text/event-stream");self.send_header("Content-Length",str(len(data)));self.end_headers();self.wfile.write(data)
            else:self.response(200,{**common,"object":"chat.completion","choices":[{"index":0,"message":{"role":"assistant","content":None if calls else text,**({"tool_calls":calls} if calls else {})},"finish_reason":reason}],"usage":usage})
            self.server.record({"intended":intended,"stream":bool(body.get("stream")),"model":body.get("model"),"tool":name,"listing_valid":valid,"tool_count":len(names),"request_bytes":n,"response_time_ms":round((time.perf_counter()-t)*1000,3)})
        except Exception as e:
            self.server.record({"fixture_error":type(e).__name__+": "+str(e)})
            try:self.response(500,{"error":"fixture failure"})
            except OSError:pass

def execute(argv,cwd,env,timeout):
    start=time.perf_counter()
    with tempfile.TemporaryFile() as stdout,tempfile.TemporaryFile() as stderr:
        child=subprocess.Popen(argv,cwd=cwd,env=env,stdin=subprocess.DEVNULL,stdout=stdout,stderr=stderr,start_new_session=True)
        expired=False
        while True:
            pid,status,ru=os.wait4(child.pid,os.WNOHANG)
            if pid:break
            if time.perf_counter()-start>timeout:
                expired=True
                try:os.killpg(child.pid,signal.SIGKILL)
                except ProcessLookupError:pass
                _,status,ru=os.wait4(child.pid,0);break
            time.sleep(.002)
        elapsed=(time.perf_counter()-start)*1000
        child.returncode=os.waitstatus_to_exitcode(status)
        # Avoid leaving any child of the isolated trial alive (including private server).
        try:os.killpg(child.pid,signal.SIGTERM)
        except ProcessLookupError:pass
        stdout.seek(0);stderr.seek(0)
        out=stdout.read(1_000_000).decode(errors="replace");err=stderr.read(100_000).decode(errors="replace")
    return {"elapsed_ms":round(elapsed,3),"status":child.returncode,"timeout":expired,"maxrss_kib":ru.ru_maxrss,"user_ms":round(ru.ru_utime*1000,3),"system_ms":round(ru.ru_stime*1000,3),"stdout":out,"stderr":err}

def cli(vell_entry, opencode, kind, task, workspace, node):
    if kind=="vell":
        head=[node,str(vell_entry)]
        if task in ["help","version"]:return head+["--help" if task=="help" else "version"]
        return head+["run","--cwd",str(workspace),"--json",LIST_PROMPT if task=="list" else PROMPT]
    head=[opencode]
    if task in ["help","version"]:return head+["--help" if task=="help" else "--version"]
    return head+["--standalone","run","--format","json","-m","fixture/bench-v1","--archived",LIST_PROMPT if task=="list" else PROMPT]

def version(argv):
    return subprocess.check_output(argv,text=True,timeout=10).strip()

def main():
    p=argparse.ArgumentParser();p.add_argument("--vell",required=True,type=pathlib.Path);p.add_argument("--vell-entrypoint",default="dist/vell.mjs");p.add_argument("--opencode",type=pathlib.Path);p.add_argument("--trials",type=int,default=7);p.add_argument("--out",type=pathlib.Path,required=True);p.add_argument("--tasks",default="version,help,turn,list");p.add_argument("--sizes",default="16,200,2000");p.add_argument("--timeout",type=int,default=TIMEOUT)
    a=p.parse_args(); assert 1<=a.trials<=100
    vell=a.vell.resolve(); vell_entry=(vell/a.vell_entrypoint).resolve(); assert vell_entry.is_relative_to(vell) and vell_entry.is_file(); opencode=str(a.opencode.resolve()) if a.opencode else None
    a.out.mkdir(parents=True,exist_ok=True)
    tasks=a.tasks.split(",");assert all(t in ["version","help","turn","list"] for t in tasks)
    sizes=[int(x) for x in a.sizes.split(",")];assert sizes and all(16<=s<=20000 for s in sizes)
    node=shutil.which("node");assert node
    kinds=["vell"]+(["opencode"] if opencode else [])
    fixture=Fixture();base=f"http://127.0.0.1:{fixture.server_port}/v1"
    th=threading.Thread(target=fixture.serve_forever,daemon=True);th.start()
    rec=[]
    cpumodel=next((l.split(":",1)[1].strip() for l in open("/proc/cpuinfo") if l.startswith("model name")),"unknown")
    metadata={"date_utc":time.strftime("%Y-%m-%dT%H:%M:%SZ",time.gmtime()),"platform":platform.platform(),"cpu_model":cpumodel,"logical_cpus":os.cpu_count(),"affinity_cpus":len(os.sched_getaffinity(0)),"memory_total_kib":int(open("/proc/meminfo").readline().split()[1]),"node":version([node,"--version"]),"node_binary_bytes":os.path.getsize(node),"node_binary_sha256":sha(node),"python":platform.python_version(),"vell":{"version":version([node,str(vell_entry),"version"]),"entrypoint":a.vell_entrypoint,"entrypoint_bytes":vell_entry.stat().st_size,"entrypoint_sha256":sha(vell_entry),"bundle_sha256":sha(vell/"dist/vell.mjs"),"bundle_bytes":(vell/"dist/vell.mjs").stat().st_size,"core_js_bytes":sum(x.stat().st_size for x in (vell/"engine/dist").rglob("*.js")),"blood_binary_bytes":(vell/"engine/native/bin/vell-core-linux-x64").stat().st_size if (vell/"engine/native/bin/vell-core-linux-x64").exists() else None},"opencode":{"binary_sha256":sha(opencode),"binary_bytes":os.path.getsize(opencode)} if opencode else None,"model":"A deterministic fixed-response local HTTP fixture, not a real model; synthetic usage numbers are excluded.","trials":a.trials,"tasks":tasks,"sizes":sizes,"timing":"monotonic spawn-to-exit, wait4 maxrss highest process not summed tree; 2ms polling; fresh home vs primed home, no page-cache flush."}
    files={str(f.relative_to(vell)):sha(f) for f in sorted((vell/"engine/dist").rglob("*.js"))}
    metadata["vell"]["core_js_sha256_manifest"]=files
    metadata["vell"]["core_js_manifest_sha256"]=hashlib.sha256(json.dumps(files,sort_keys=True,separators=(",",":")).encode()).hexdigest()
    if opencode:
        with tempfile.TemporaryDirectory(prefix="bench-version-") as d:
            home=pathlib.Path(d)/"home"
            metadata["opencode"]["version"]=execute([opencode,"--version"],pathlib.Path(d),environment(home,base,"opencode"),a.timeout)["stdout"].strip()
    (a.out/"environment.json").write_text(json.dumps(metadata,indent=2)+"\n")
    try:
      with tempfile.TemporaryDirectory(prefix="vell-bench-") as d:
        root=pathlib.Path(d)
        for size in sizes:
            workspace=root/f"repo-{size}";ensure_workload(workspace,size)
            for task in tasks:
                if size!=sizes[0] and task in ["version","help","turn"]:continue
                for trial in range(a.trials):
                    # alternate order to reduce systematic load/cache bias
                    order=kinds if trial%2==0 else kinds[::-1]
                    for kind in order:
                        for state in ["fresh","primed"] if task in ["version","help"] else ["fresh"]:
                            home=root/f"{size}-{task}-{kind}-{trial}-{state}"
                            env=environment(home,base,kind);argv=cli(vell_entry,opencode,kind,task,workspace,node)
                            if state=="primed":
                                prime=execute(argv,workspace,env,a.timeout)
                                if prime["status"]!=0:
                                    rec.append({"kind":kind,"task":task,"size":size,"state":"prime_failure","trial":trial,**prime})
                            mark=len(fixture.records)
                            r=execute(argv,workspace,env,a.timeout);http=fixture.records[mark:]
                            success=r["status"]==0 and not r["timeout"]
                            if task=="turn":success=success and MARKER in r["stdout"] and any(x.get("intended")=="turn" for x in http)
                            elif task=="list":success=success and MARKER in r["stdout"] and any(x.get("listing_valid") is True for x in http)
                            elif task=="version":success=success and (metadata["vell"]["version"] in r["stdout"] if kind=="vell" else metadata["opencode"]["version"] in r["stdout"])
                            elif task=="help":success=success and ("usage" in r["stdout"].lower() or "commands" in r["stdout"].lower())
                            row={"kind":kind,"task":task,"size":size,"state":state,"trial":trial,"success":success,"http":http,**r}
                            rec.append(row)
                            print(f"{kind:8} {task:7} {size:4} {state:6} {trial+1}: {r['elapsed_ms']:8.1f}ms {'OK' if success else 'FAIL'}",flush=True)
                            # Save after every trial, including failure; truncate raw logs only to stated limits.
                            (a.out/"trials.json").write_text(json.dumps(rec,indent=2)+"\n")
    finally:
        fixture.shutdown();fixture.server_close();th.join()
    groups={}
    for r in rec:
        key=(r["kind"],r["task"],r["size"],r["state"]);groups.setdefault(key,[]).append(r)
    aggregates=[]
    for key,rows in sorted(groups.items()):
        ok=[r for r in rows if r.get("success")]
        latency=sorted(r["elapsed_ms"] for r in ok)
        def metric(xs):
            return {"median":statistics.median(xs),"p95":sorted(xs)[math.ceil(len(xs)*.95)-1],"min":min(xs),"max":max(xs)} if xs else None
        aggregates.append(dict(zip(("kind","task","size","state"),key),trials=len(rows),successes=len(ok),elapsed_ms=metric(latency),maxrss_kib=metric([r["maxrss_kib"] for r in ok])))
    (a.out/"summary.json").write_text(json.dumps(aggregates,indent=2)+"\n")
if __name__=="__main__":main()
