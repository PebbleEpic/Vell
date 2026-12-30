#!/usr/bin/env python3
"""Objective coding-tool regression with a deterministic protocol fixture.
This does not measure LLM capability. Timing is not a comparable speed score.
"""
import argparse, errno, fcntl, http.server, json, os, pathlib, pty, select, shutil, signal, struct, subprocess, tempfile, termios, threading, time
from bench import Fixture, Handler, environment, execute

TASKS={
 "bugfix":{
  "prompt":"Fix the off-by-one bug in calc.py's inc function. Ensure inc(2) is 3.",
  "files":{"calc.py":"def inc(x):\n    return x + 2\n"},
  "edits":[("calc.py","return x + 2","return x + 1")],
  "test":"from calc import inc; assert [inc(i) for i in [-3, 0, 2, 100]] == [-2, 1, 3, 101]"
 },
 "multi_file":{
  "prompt":"Make finance.calculate and app.total apply the 10% rate instead of 20% everywhere.",
  "files":{"finance.py":"def calculate(x):\n    return x * 1.2\n","app.py":"def total(x):\n    return x * 1.2\n"},
  "edits":[("finance.py","return x * 1.2","return x * 1.1"),("app.py","return x * 1.2","return x * 1.1")],
  "test":"from finance import calculate; from app import total; assert all(abs(f(100)-110)<1e-10 for f in (calculate,total)); assert all(f(0)==0 for f in (calculate,total))"
 },
}

class CodingHandler(Handler):
    def do_POST(self):
        n=int(self.headers.get("Content-Length","0"))
        if self.path!="/v1/chat/completions" or n>2_000_000:
            self.response(404,{"error":"fixture only"});return
        try:
            body=json.loads(self.rfile.read(n));msgs=body["messages"]
            names=[x.get("function",{}).get("name","") for x in body.get("tools",[])]
            user=next((m for m in reversed(msgs) if m.get("role")=="user"),{})
            usertext=json.dumps(user.get("content",""))
            tool_results=[m for m in msgs if m.get("role")=="tool"]
            kind=next((k for k in TASKS if "VELL-CODE-"+k in usertext),None)
            calls=[];text="Local regression fixture"
            if kind and names:
                edits=TASKS[kind]["edits"];i=len(tool_results)
                if i<len(edits):
                    path,old,new=edits[i]
                    if "edit_file" in names:name,args="edit_file",{"path":path,"old":old,"new":new}
                    elif "edit" in names:name,args="edit",{"path":path,"oldString":old,"newString":new}
                    else:raise RuntimeError("No known exact editing tool")
                    calls=[{"id":f"edit-{i}","type":"function","function":{"name":name,"arguments":json.dumps(args)}}]
                else:text="BENCH_CODE_DONE"
            reason="tool_calls" if calls else "stop";usage={"prompt_tokens":10,"completion_tokens":2,"total_tokens":12}
            common={"id":"fixed-coding-response","object":"chat.completion.chunk","created":1,"model":"bench-v1"}
            if body.get("stream"):
                delta={"role":"assistant"}
                if calls:delta["tool_calls"]=[{"index":0,**calls[0]}]
                else:delta["content"]=text
                events=[{**common,"choices":[{"index":0,"delta":delta,"finish_reason":None}]},{**common,"choices":[{"index":0,"delta":{},"finish_reason":reason}]},{**common,"choices":[],"usage":usage}]
                data=("".join("data: "+json.dumps(e)+"\n\n" for e in events)+"data: [DONE]\n\n").encode()
                self.send_response(200);self.send_header("Content-Type","text/event-stream");self.send_header("Content-Length",str(len(data)));self.end_headers();self.wfile.write(data)
            else:self.response(200,{**common,"object":"chat.completion","choices":[{"index":0,"message":{"role":"assistant","content":None if calls else text,**({"tool_calls":calls} if calls else {})},"finish_reason":reason}],"usage":usage})
            self.server.record({"kind":kind if names else "auxiliary","calls":calls,"tool_result_count":len(tool_results)})
        except Exception as e:
            self.server.record({"error":str(e)});self.response(500,{"error":"fixture failure"})

def vell_run(vell_entry,workspace,env,prompt,edits):
    # The headless run supports approvals only through a real terminal. The harness
    # grants each approval only for the exact expected synthetic diff.
    master,slave=pty.openpty()
    fcntl.ioctl(slave,termios.TIOCSWINSZ,struct.pack("HHHH",40,120,0,0))
    argv=[shutil.which("node"),str(vell_entry),"run","--cwd",str(workspace),prompt]
    start=time.monotonic()
    child=subprocess.Popen(argv,cwd=workspace,env=env,stdin=slave,stdout=slave,stderr=slave,start_new_session=True)
    os.close(slave);raw=b""; approved=0; cursor=0; error=None
    try:
        while time.monotonic()-start<35:
            if select.select([master],[],[],.05)[0]:
                try:data=os.read(master,65536)
                except OSError as e:
                    if e.errno==errno.EIO:break
                    raise
                if not data:break
                raw+=data
                while b"Allow once? [y/N]" in raw[cursor:]:
                    end=raw.index(b"Allow once? [y/N]",cursor)+len(b"Allow once? [y/N]")
                    dialog=raw[cursor:end].decode(errors="replace")
                    cursor=end
                    if approved>=len(edits) or not all(x in dialog for x in ("Edit file",*edits[approved])):
                        error="Unexpected approval prompt; denied"; os.write(master,b"n\r");break
                    os.write(master,b"y\r");approved+=1
                if error:break
            if child.poll() is not None:break
        if child.poll() is None:
            try:child.wait(timeout=1)
            except subprocess.TimeoutExpired:
                os.killpg(child.pid,signal.SIGKILL);child.wait();error=error or "timeout"
    finally:os.close(master)
    return {"status":child.returncode,"stdout":raw.decode(errors="replace"),"stderr":"","elapsed_ms":round((time.monotonic()-start)*1000,3),"approved":approved,"harness_error":error}

def main():
    p=argparse.ArgumentParser();p.add_argument("--vell",type=pathlib.Path,required=True);p.add_argument("--vell-entrypoint",default="dist/vell.mjs");p.add_argument("--opencode",type=pathlib.Path,required=True);p.add_argument("--out",type=pathlib.Path,required=True);a=p.parse_args()
    vell=a.vell.resolve();vell_entry=(vell/a.vell_entrypoint).resolve(); assert vell_entry.is_relative_to(vell) and vell_entry.is_file();opencode=a.opencode.resolve();a.out.mkdir(parents=True,exist_ok=True)
    s=Fixture();s.RequestHandlerClass=CodingHandler
    thread=threading.Thread(target=s.serve_forever,daemon=True);thread.start()
    base=f"http://127.0.0.1:{s.server_port}/v1";results=[]
    try:
      with tempfile.TemporaryDirectory(prefix="vell-coding-") as tmp:
        root=pathlib.Path(tmp)
        for task,t in TASKS.items():
            for kind in ("vell","opencode"):
                workspace=root/(task+"-"+kind);workspace.mkdir()
                for file,body in t["files"].items():(workspace/file).write_text(body)
                env=environment(root/(task+"-"+kind+"-home"),base,kind);prompt=f"VELL-CODE-{task}: {t['prompt']}"
                before=subprocess.run([shutil.which("python3"),"-B","-c",t["test"]],capture_output=True,text=True,cwd=workspace,env=env,timeout=10)
                mark=len(s.records)
                if kind=="vell":r=vell_run(vell_entry,workspace,env,prompt,t["edits"])
                else:r=execute([str(opencode),"--standalone","run","--format","json","-m","fixture/bench-v1","--archived","--auto",prompt],workspace,env,35)
                http=s.records[mark:]
                after=subprocess.run([shutil.which("python3"),"-B","-c",t["test"]],capture_output=True,text=True,cwd=workspace,env=env,timeout=10)
                expected=t["files"].copy()
                for file,old,new in t["edits"]:expected[file]=expected[file].replace(old,new)
                matched=all((workspace/file).read_text()==body for file,body in expected.items())
                unexpected=sorted(str(x.relative_to(workspace)) for x in workspace.rglob("*") if x.is_file() and str(x.relative_to(workspace)) not in expected)
                ok=before.returncode!=0 and after.returncode==0 and matched and not unexpected and r["status"]==0 and not r.get("harness_error") and "BENCH_CODE_DONE" in r["stdout"]
                row={"task":task,"kind":kind,"success":ok,"initial_test_status":before.returncode,"final_test_status":after.returncode,"expected_bytes_match":matched,"unexpected_files":unexpected,"http":http,**r}
                results.append(row);print(task,kind,"PASS" if ok else "FAIL",flush=True)
                (a.out/"coding-regressions.json").write_text(json.dumps(results,indent=2)+"\n")
    finally:s.shutdown();s.server_close();thread.join()
    if not all(r["success"] for r in results):raise SystemExit(1)
if __name__=="__main__":main()
