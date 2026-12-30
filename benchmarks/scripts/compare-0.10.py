#!/usr/bin/env python3
"""Same-host three-way headless fixture benchmark; no credentials, no live models."""
import argparse, hashlib, json, math, pathlib, platform, shutil, statistics, tempfile, threading, time
import bench

def identity(root, node):
    paths = [root/"launch.mjs", root/"package.json"]
    for part in ("dist", "engine/dist", "engine/vendor", "engine/native"):
        paths.extend(p for p in (root/part).rglob("*") if p.is_file() and not p.is_symlink())
    manifest = {str(p.relative_to(root)): bench.sha(p) for p in sorted(paths)}
    return {"version":bench.version([node,str(root/"launch.mjs"),"version"]),
            "manifest":manifest,"manifest_sha256":hashlib.sha256(json.dumps(manifest,sort_keys=True,separators=(",",":")).encode()).hexdigest()}

def main():
    p=argparse.ArgumentParser(description=__doc__)
    for field in ("baseline","vell","opencode","out"):
        p.add_argument("--"+field,type=pathlib.Path,required=True)
    p.add_argument("--trials",type=int,default=3)
    a=p.parse_args(); assert 1<=a.trials<=30
    node=shutil.which("node"); assert node
    roots={"vell09":a.baseline.resolve(),"vell10":a.vell.resolve()}; kinds=[*roots,"opencode"]
    opencode=str(a.opencode.resolve()); a.out.mkdir(parents=True,exist_ok=True)
    fixture=bench.Fixture(); base=f"http://127.0.0.1:{fixture.server_port}/v1"
    worker=threading.Thread(target=fixture.serve_forever,daemon=True);worker.start()
    results=[]
    try:
      with tempfile.TemporaryDirectory(prefix="vell-three-way-") as d:
        root=pathlib.Path(d)
        oc_version=bench.execute([opencode,"--version"],root,bench.environment(root/"version-home",base,"opencode"),15)["stdout"].strip()
        meta={"timestamp_utc":time.strftime("%Y-%m-%dT%H:%M:%SZ",time.gmtime()),"platform":platform.platform(),"node":bench.version([node,"--version"]),"node_sha256":bench.sha(node),"opencode":{"version":oc_version,"binary_sha256":bench.sha(opencode)},"artifacts":{k:identity(v,node) for k,v in roots.items()},"trials":a.trials,"method":"Same loopback deterministic fixture; no live model. Fresh isolated home per workload and trial; primed startup repeats once first. Spawn-to-exit wait4 (not process-tree memory). Rotating order; no cache flush. Native Blood search disabled."}
        (a.out/"environment.json").write_text(json.dumps(meta,indent=2)+"\n")
        for size in (16,200,2000):
          ws=root/f"repo-{size}";bench.ensure_workload(ws,size)
          for task in (("version","help","turn","list") if size==16 else ("list",)):
            for trial in range(a.trials):
              for kind in kinds[trial%3:]+kinds[:trial%3]:
                for state in (("fresh","primed") if task in ("version","help") else ("fresh",)):
                  tag="opencode" if kind=="opencode" else "vell"
                  home=root/f"{size}-{task}-{kind}-{trial}-{state}"
                  env=bench.environment(home,base,tag)
                  argv=bench.cli(roots.get(kind,roots["vell10"])/"launch.mjs",opencode,tag,task,ws,node)
                  prime=None
                  if state=="primed": prime=bench.execute(argv,ws,env,bench.TIMEOUT)
                  mark=len(fixture.records)
                  r=bench.execute(argv,ws,env,bench.TIMEOUT); http=fixture.records[mark:]
                  success=r["status"]==0 and not r["timeout"] and (prime is None or prime["status"]==0 and not prime["timeout"])
                  if task=="turn": success=success and bench.MARKER in r["stdout"] and any(x.get("intended")=="turn" for x in http)
                  if task=="list": success=success and bench.MARKER in r["stdout"] and any(x.get("listing_valid") is True for x in http)
                  if task=="version": success=success and (oc_version if kind=="opencode" else meta["artifacts"][kind]["version"]) in r["stdout"]
                  if task=="help": success=success and any(x in r["stdout"].lower() for x in ("usage","commands"))
                  results.append({"kind":kind,"task":task,"size":size,"state":state,"trial":trial,"success":success,"http":http,"prime":prime,**r})
                  print(kind,task,size,state,trial+1,r["elapsed_ms"],"OK" if success else "FAIL",flush=True)
                  (a.out/"trials.json").write_text(json.dumps(results,indent=2)+"\n")
        after={k:identity(v,node) for k,v in roots.items()}
        meta["artifacts_unchanged"]=all(after[k]==meta["artifacts"][k] for k in roots) and bench.sha(opencode)==meta["opencode"]["binary_sha256"]
        (a.out/"environment.json").write_text(json.dumps(meta,indent=2)+"\n")
    finally:
      fixture.shutdown();fixture.server_close();worker.join()
    grouped={}
    for r in results: grouped.setdefault((r["kind"],r["task"],r["size"],r["state"]),[]).append(r)
    def metric(values):
      xs=sorted(values)
      return {"median":statistics.median(xs),"min":min(xs),"max":max(xs),"p95":xs[math.ceil(len(xs)*.95)-1]} if xs else None
    summary=[]
    for key,rows in sorted(grouped.items()):
      ok=[r for r in rows if r["success"]]
      summary.append(dict(zip(("kind","task","size","state"),key),trials=len(rows),successes=len(ok),elapsed_ms=metric([r["elapsed_ms"] for r in ok]),maxrss_kib=metric([r["maxrss_kib"] for r in ok])))
    (a.out/"summary.json").write_text(json.dumps(summary,indent=2)+"\n")
    if not meta["artifacts_unchanged"] or not all(r["success"] for r in results): raise SystemExit(1)

if __name__=="__main__":main()
