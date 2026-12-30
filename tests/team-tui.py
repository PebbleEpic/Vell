"""Actual CLI hybrid team: isolated Codex subprocess fixture + local HTTP native provider.
No live model or subscription. The transfer denial and approval are actual terminal input.
"""
import os,pathlib,pty,fcntl,termios,struct,subprocess,select,time,tempfile,shutil,base64,json,threading,http.server
cli=pathlib.Path("launch.mjs").resolve()
class Fixture(http.server.BaseHTTPRequestHandler):
 def log_message(self,*a):pass
 def do_POST(self):
  data=json.loads(self.rfile.read(int(self.headers["Content-Length"])));self.server.requests.append(data)
  response=json.dumps({"choices":[{"finish_reason":"stop","message":{"content":"Native fixture received the approved evidence."}}],"usage":{"prompt_tokens":4,"completion_tokens":3}}).encode()
  self.send_response(200);self.send_header("Content-Type","application/json");self.send_header("Content-Length",str(len(response)));self.end_headers();self.wfile.write(response)
server=http.server.ThreadingHTTPServer(("127.0.0.1",0),Fixture);server.requests=[]
threading.Thread(target=server.serve_forever,daemon=True).start()
with tempfile.TemporaryDirectory(prefix="vell-team-cli-") as td:
 root=pathlib.Path(td);project=root/"project";project.mkdir();exe=root/"codex-fixture.mjs";shutil.copyfile("tests/fixtures/managed-codex.mjs",exe);exe.chmod(0o700)
 env={k:v for k,v in os.environ.items() if "API_KEY" not in k and not k.startswith("VELL_")}
 env.update(VELL_EXTERNAL_STATE_DIR=str(root/"config"),VELL_STATE_DIR=str(root/"native-state"),TERM="xterm-256color",VELL_BASE_URL=f"http://127.0.0.1:{server.server_port}/v1",VELL_API_KEY="fixture-not-real")
 setup=subprocess.run(["node",str(cli),"--cwd",str(project),"external","add","codex",str(exe)],env=env,capture_output=True,text=True);assert setup.returncode==0,setup.stderr
 graph={"version":1,"concurrency":2,"deadlineMs":30000,"jobs":[{"id":"external","executor":"codex","provider":"codex","role":"explorer","task":"Inspect entrypoint."},{"id":"native","executor":"native","provider":"custom","model":"fixture","role":"reviewer","task":"Review the evidence.","dependsOn":["external"]}]}
 (project/"team.json").write_text(json.dumps(graph))
 def run(allow):
  master,slave=pty.openpty();fcntl.ioctl(slave,termios.TIOCSWINSZ,struct.pack("HHHH",40,100,0,0))
  p=subprocess.Popen(["node",str(cli),"--no-save","--cwd",str(project),"teams","run","team.json"],env=env,stdin=slave,stdout=slave,stderr=slave);os.close(slave);buf=bytearray()
  def drain(seconds):
   end=time.monotonic()+seconds
   while time.monotonic()<end and select.select([master],[],[],max(0,end-time.monotonic()))[0]:
    try:d=os.read(master,65536)
    except OSError:return
    if not d:return
    buf.extend(d)
  def wait(marker,start=0):
   end=time.monotonic()+10
   while marker.encode() not in buf[start:]:
    if time.monotonic()>end:raise AssertionError("Missing "+marker+"\n"+buf[-4000:].decode(errors="replace"))
    drain(.1)
  try:
   wait("Allow once?");start=len(buf);os.write(master,b"y\r");wait("Transfer bounded prerequisite evidence",start);wait("Allow once?",start);os.write(master,b"y\r" if allow else b"n\r")
   end=time.monotonic()+10
   while p.poll() is None and time.monotonic()<end:drain(.1)
   drain(.1);assert p.poll() is not None,"Team failed to exit"
   return p.returncode,bytes(buf)
  finally:
   if p.poll() is None:p.kill();p.wait()
   os.close(master)
 denied,db=run(False);assert denied!=0 and not server.requests,db.decode(errors="replace")
 approved,ab=run(True);assert approved==0 and len(server.requests)==1,ab.decode(errors="replace")
 request=server.requests[0];content=" ".join(str(m["content"]) for m in request["messages"])
 assert "Managed fixture result" in content and "Review the evidence." in content
 print("PASS actual mixed-provider CLI: denied handoff blocks native HTTP; approved handoff sends exact bounded evidence to native fixture")
 pathlib.Path("screenshots/team-cli-frames.json").write_text(json.dumps({"team-approved":{"cols":100,"rows":40,"bytes":base64.b64encode(ab).decode()}}))
server.shutdown();server.server_close()
