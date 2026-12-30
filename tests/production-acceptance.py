#!/usr/bin/env python3
"""Exercise independent Vell's real launch entry with deterministic model protocol.

No credentials, external service or automatic general permission. The fixture only
requests the predeclared operations; the harness reviews exact approval text before
allowing it. Independently assert actual filesystem bytes and process results.
"""
from __future__ import annotations
import argparse, errno, fcntl, hashlib, http.server, json, os, pathlib, pty, re, select, shutil, struct, subprocess, tempfile, termios, threading, time

ROOT=pathlib.Path(__file__).resolve().parents[1]
NODE=shutil.which("node")
assert NODE
APP='export function greet(name) { return `Hello, ${name}!`; }\nif(process.argv[2]) console.log(greet(process.argv[2]));\n'
PACKAGE='{"name":"fixture-greeting","private":true,"type":"module","scripts":{"test":"node app.mjs Vell"}}\n'
TASKS={
 "create": {
  "initial":{},
  "calls":[("write_file",{"path":"app.mjs","content":APP},["Write file","app.mjs","greet"]),
           ("write_file",{"path":"package.json","content":PACKAGE},["Write file","package.json","fixture-greeting"]),
           ("run_command",{"argv":[NODE,"app.mjs","Vell"]},["Execute command","app.mjs","Vell"])],
  "expected":{"app.mjs":APP,"package.json":PACKAGE},
  "check":[NODE,"app.mjs","Vell"],"stdout":"Hello, Vell!",
 },
 "understand": {
  "initial":{"app.mjs":"import {answer} from './helper.mjs';\nconsole.log(answer);\n","helper.mjs":"export const answer=42;\n"},
  "calls":[("list_files",{"path":"."},[]),("read_file",{"path":"app.mjs"},["Read file","app.mjs"]),
           ("repository_dependencies",{"path":"app.mjs","direction":"both","depth":2},["Repository dependencies","app.mjs"])],
  "expected":{"app.mjs":"import {answer} from './helper.mjs';\nconsole.log(answer);\n","helper.mjs":"export const answer=42;\n"},
  "check":[NODE,"app.mjs"],"stdout":"42",
 },
 "refactor": {
  "initial":{"a.mjs":"export const a=(x)=>x*1.2;\n","b.mjs":"export const b=(x)=>x*1.2;\n","test.mjs":"import {a} from './a.mjs';import {b} from './b.mjs';\nif(Math.abs(a(100)-110)>1e-9||Math.abs(b(100)-110)>1e-9)process.exit(1);console.log('RATE_PASS');\n"},
  "calls":[("edit_file",{"path":"a.mjs","old":"x*1.2","new":"x*1.1"},["Edit file","a.mjs","x*1.2","x*1.1"]),
           ("edit_file",{"path":"b.mjs","old":"x*1.2","new":"x*1.1"},["Edit file","b.mjs","x*1.2","x*1.1"]),
           ("run_command",{"argv":[NODE,"test.mjs"]},["Execute command","test.mjs"])],
  "expected":{"a.mjs":"export const a=(x)=>x*1.1;\n","b.mjs":"export const b=(x)=>x*1.1;\n","test.mjs":"import {a} from './a.mjs';import {b} from './b.mjs';\nif(Math.abs(a(100)-110)>1e-9||Math.abs(b(100)-110)>1e-9)process.exit(1);console.log('RATE_PASS');\n"},
  "check":[NODE,"test.mjs"],"stdout":"RATE_PASS",
 },
}
class Fixture(http.server.BaseHTTPRequestHandler):
 def log_message(self,*a):pass
 def reply(self,status,body):
  raw=json.dumps(body).encode();self.send_response(status);self.send_header("Content-Type","application/json");self.send_header("Content-Length",str(len(raw)));self.end_headers();self.wfile.write(raw)
 def do_POST(self):
  try:
   n=int(self.headers["Content-Length"]);assert 0<n<2_000_000 and self.path=="/v1/chat/completions"
   req=json.loads(self.rfile.read(n));msgs=req["messages"];u=next(x["content"] for x in reversed(msgs) if x["role"]=="user")
   task=next(k for k in TASKS if "ACCEPTANCE-"+k in u);calls=TASKS[task]["calls"]
   results=[x for x in msgs if x["role"]=="tool"];i=len(results)
   if i>len(calls):raise ValueError("unexpected tool count")
   names={x["function"]["name"] for x in req["tools"]}
   if i<len(calls):
    name,args,_=calls[i];assert name in names
    response={"content":"","tool_calls":[{"id":f"accept-{i}","type":"function","function":{"name":name,"arguments":json.dumps(args)}}]}
    reason="tool_calls"
   else:
    # Exact evidence from actual tool results, not exit status alone.
    text=json.dumps(results)
    expected={"create":["Hello, Vell!"],"understand":["helper.mjs","app.mjs"],"refactor":["RATE_PASS"]}[task]
    assert all(x in text for x in expected),(task,"missing expected tool evidence")
    response={"content":f"ACCEPTANCE_COMPLETE_{task}"};reason="stop"
   self.server.records.append({"task":task,"tool_results":i,"request_index":i+1,"fixture_tokens":{"prompt":32,"completion":4}})
   self.reply(200,{"choices":[{"finish_reason":reason,"message":response}],"usage":{"prompt_tokens":32,"completion_tokens":4}})
  except Exception as e:
   self.server.errors.append(f"{type(e).__name__}: {e}");self.reply(500,{"error":"Local deterministic fixture rejected unexpected protocol"})
ANSI=re.compile(rb"\x1b\[[0-?]*[ -/]*[@-~]")
def run_case(project,home,task,port):
 data=TASKS[task]
 for p,body in data["initial"].items():(project/p).write_text(body)
 env={"PATH":os.environ["PATH"],"HOME":str(home),"USERPROFILE":str(home),"TERM":"dumb","NO_COLOR":"1","LANG":"C.UTF-8","VELL_PROVIDER":"custom","VELL_MODEL":"acceptance-fixture","VELL_BASE_URL":f"http://127.0.0.1:{port}/v1","VELL_API_KEY":"fixture-only","VELL_STATE_DIR":str(home/"state"),"VELL_STREAM":"0","VELL_REDUCED_MOTION":"1"}
 home.mkdir()
 before=subprocess.run(data["check"],cwd=project,env=env,capture_output=True,text=True,timeout=10)
 master,slave=pty.openpty();fcntl.ioctl(slave,termios.TIOCSWINSZ,struct.pack("HHHH",40,120,0,0))
 child=subprocess.Popen([NODE,str(ROOT/"launch.mjs"),"--cwd",str(project),"run","ACCEPTANCE-"+task],cwd=project,env=env,stdin=slave,stdout=slave,stderr=slave,start_new_session=True)
 os.close(slave);raw=bytearray();cursor=0;approvals=[x[2] for x in data["calls"] if x[2]];approved=0;start=time.monotonic();failure=None
 try:
  while time.monotonic()-start<30:
   if select.select([master],[],[],.1)[0]:
    try:part=os.read(master,65536)
    except OSError as e:
     if e.errno==errno.EIO:break
     raise
    if not part:break
    raw.extend(part)
    while b"Allow once? [y/N]" in raw[cursor:]:
     end=raw.index(b"Allow once? [y/N]",cursor)+len(b"Allow once? [y/N]")
     dialog=ANSI.sub(b"",raw[cursor:end]).decode(errors="replace");cursor=end
     if approved>=len(approvals) or not all(s.lower() in dialog.lower() for s in approvals[approved]):
      failure="unexpected reviewed operation";os.write(master,b"n\r");break
     os.write(master,b"y\r");approved+=1
   if child.poll() is not None or failure:break
  if child.poll() is None:
   try:child.wait(timeout=1)
   except subprocess.TimeoutExpired:os.killpg(child.pid,9);child.wait();failure=failure or "timeout"
 finally:os.close(master)
 text=ANSI.sub(b"",raw).decode(errors="replace")
 after=subprocess.run(data["check"],cwd=project,env=env,capture_output=True,text=True,timeout=10)
 actual={str(p.relative_to(project)):p.read_text() for p in project.rglob("*") if p.is_file()}
 exact=actual==data["expected"];expected_start_fail=task!="understand"
 ok=not failure and child.returncode==0 and approved==len(approvals) and f"ACCEPTANCE_COMPLETE_{task}" in text and exact and after.returncode==0 and data["stdout"] in after.stdout and (before.returncode!=0 if expected_start_fail else before.returncode==0)
 return {"task":task,"success":ok,"elapsed_ms":round((time.monotonic()-start)*1000,2),"approved_actions":approved,"expected_approvals":len(approvals),"exact_files":exact,"before_exit":before.returncode,"after_exit":after.returncode,"verified_stdout":after.stdout.strip(),"cli_exit":child.returncode,"failure":failure,"terminal":text,"file_sha256":{p:hashlib.sha256(s.encode()).hexdigest() for p,s in actual.items()}}
def main():
 parser=argparse.ArgumentParser();parser.add_argument("--out",type=pathlib.Path,default=ROOT/"reports/production-acceptance.json");args=parser.parse_args()
 server=http.server.ThreadingHTTPServer(("127.0.0.1",0),Fixture);server.records=[];server.errors=[];threading.Thread(target=server.serve_forever,daemon=True).start()
 rows=[]
 try:
  with tempfile.TemporaryDirectory(prefix="vell-production-accept-") as td:
   base=pathlib.Path(td)
   for task in TASKS:
    project=base/task;project.mkdir();r=run_case(project,base/(task+"-home"),task,server.server_port);rows.append(r);print(task,"PASS" if r["success"] else "FAIL",flush=True)
 finally:server.shutdown();server.server_close()
 args.out.parent.mkdir(parents=True,exist_ok=True);args.out.write_text(json.dumps({"method":"actual launch via PTY, deterministic local model replies, independently checked files/exit output; no live inference","rows":rows,"fixture_requests":server.records,"fixture_errors":server.errors},indent=2)+"\n")
 if server.errors or not all(r["success"] for r in rows):raise SystemExit(1)
if __name__=="__main__":main()
