"""Record actual PTY render frames from the compiled CLI. No mock UI."""
import os,pathlib,pty,termios,fcntl,struct,subprocess,select,time,tempfile,threading,http.server,json,base64,runpy
Fixture=runpy.run_path("tests/tui-demo.py")["Fixture"]
class DelayedFixture(Fixture):
    def do_POST(self):
        time.sleep(.75)
        super().do_POST()
server=http.server.ThreadingHTTPServer(("127.0.0.1",0),DelayedFixture);server.requests=[];server.paths=[]
threading.Thread(target=server.serve_forever,daemon=True).start()
frames=[]
with tempfile.TemporaryDirectory(prefix="Vell-motion-") as td:
 root=pathlib.Path(td);(root/"hello.txt").write_text("hello world\n")
 env={k:v for k,v in os.environ.items() if "API_KEY" not in k and "VELL_" not in k and "CLAUDE_CODE_" not in k}
 env.update({"VELL_PROVIDER":"custom","VELL_MODEL":"fixture-coder","VELL_BASE_URL":f"http://127.0.0.1:{server.server_port}/v1","VELL_API_KEY":"fixture-key","VELL_STATE_DIR":str(root/".state"),"VELL_STREAM":"0","TERM":"xterm-256color","COLORTERM":"truecolor"})
 env.pop("NO_COLOR",None)
 def run(reduced=False):
  e=env.copy()
  if reduced:e["VELL_REDUCED_MOTION"]="1"
  master,slave=pty.openpty();fcntl.ioctl(slave,termios.TIOCSWINSZ,struct.pack("HHHH",34,100,0,0))
  p=subprocess.Popen(["node",str(pathlib.Path("launch.mjs").resolve()),"--cwd",str(root),"--no-save","chat"],stdin=slave,stdout=slave,stderr=slave,env=e);os.close(slave)
  buf=bytearray()
  def drain(seconds):
   end=time.monotonic()+seconds
   while time.monotonic()<end and select.select([master],[],[],max(0,end-time.monotonic()))[0]:
    try:d=os.read(master,65536)
    except OSError:return
    if not d:return
    buf.extend(d)
  def wait(marker):
   end=time.monotonic()+5
   while marker.encode() not in buf:
    if time.monotonic()>end:raise RuntimeError("Missing "+marker)
    drain(.03)
  def capture(stage,duration=120):
   frames.append({"stage":stage,"ms":duration,"bytes":base64.b64encode(bytes(buf)).decode()})
  try:
   wait("Ask Vell")
   assert "▀".encode() in buf or "▄".encode() in buf,"Restored V mark missing"
   if reduced:
    drain(.5);before=len(buf);drain(.8);after=len(buf)
    assert after==before,("Reduced motion still writes frames",before,after)
    print("Reduced-motion idle: no terminal writes over 800ms")
    return
   for i in range(9):
    drain(.105);capture("brand entrance")
   assert len({f["bytes"] for f in frames[:9]})>=3,"Startup produced fewer than three distinct terminal states"
   before=len(buf);drain(.5);after=len(buf);assert after==before,("Idle still animates",before,after)
   capture("idle",400)
   os.write(master,b"Change the greeting in hello.txt from world to Vell.");drain(.2)
   os.write(master,b"\r")
   for i in range(17):
    drain(.105);capture("request / approval entrance")
   assert b"unchanged" in buf,"Approval did not arrive"
   os.write(master,b"2")
   for i in range(3):
    drain(.105);capture("selection motion")
   assert (root/"hello.txt").read_text()=="hello world\n"
   completion_start=len(buf);os.write(master,b"\r")
   for i in range(12):
    drain(.105);capture("approved tool result")
   assert (root/"hello.txt").read_text()=="hello Vell\n"
   assert b"Ask Vell" in buf[completion_start:] and b"Response complete" not in buf
   capture("completed",900)
  finally:
   if p.poll() is None:
    os.write(master,b"\x04")
    try:p.wait(timeout=3)
    except:p.kill();p.wait()
   os.close(master)
 run()
 run(reduced=True)
server.shutdown();server.server_close()
out=pathlib.Path("screenshots/motion-frames.json");out.write_text(json.dumps(frames))
print("Captured",len(frames),"real timed terminal frames; verified edit and no idle redraw")
