"""Real delayed native SSE and ACP terminal streams. Files/events gate final
completion until the screen has shown the partial public reply."""
import runpy,os,pathlib,tempfile,http.server,threading,json,shutil
helpers=runpy.run_path(str(pathlib.Path(__file__).with_name("vell08-ui.py")))
PTY,ROOT=(helpers[n] for n in ("PTY","ROOT"))
class Delayed(http.server.BaseHTTPRequestHandler):
 protocol_version="HTTP/1.1"
 def log_message(self,*a):pass
 def do_POST(self):
  body=json.loads(self.rfile.read(int(self.headers["Content-Length"])))
  assert body["stream"] is True
  self.send_response(200);self.send_header("Content-Type","text/event-stream");self.send_header("Connection","close");self.end_headers()
  def emit(delta,finish=None):
   self.wfile.write(("data: "+json.dumps({"choices":[{"index":0,"delta":delta,"finish_reason":finish}]})+"\n\n").encode());self.wfile.flush()
  emit({"reasoning_content":"PRIVATE_NATIVE_SENTINEL_NOT_FOR_DISPLAY"})
  if not self.server.public.wait(10):return
  emit({"content":"Partial native reply: **visible** before completion."})
  if not self.server.finish.wait(10):return
  emit({"content":"\n\nFinal native reply."});emit({},"stop");self.wfile.write(b"data: [DONE]\n\n");self.wfile.flush();self.server.finished.set();self.close_connection=True
frames={}
server=http.server.ThreadingHTTPServer(("127.0.0.1",0),Delayed);server.public=threading.Event();server.finish=threading.Event();server.finished=threading.Event()
threading.Thread(target=server.serve_forever,daemon=True).start()
try:
 with tempfile.TemporaryDirectory(prefix="vell-live-ui-") as td:
  root=pathlib.Path(td);project=root/"native";project.mkdir()
  env={k:v for k,v in os.environ.items() if "API_KEY" not in k and not k.startswith("VELL_")}
  env.update(VELL_PROVIDER="custom",VELL_MODEL="fixture",VELL_BASE_URL=f"http://127.0.0.1:{server.server_port}/v1",VELL_API_KEY="fixture-only",VELL_STATE_DIR=str(root/"state"),VELL_STREAM="1",TERM="xterm-256color",COLORTERM="truecolor",VELL_UPDATE_CHECK="0",VELL_MOUSE="1")
  p=PTY(project,env,args=("--no-save",),cols=100,rows=36)
  try:
   p.wait("Ask Vell");p.send(b"Native delayed fixture\r","No public reply text yet");p.wait("Provider reported reasoning activity");frames["native-waiting"]=p.snapshot()
   assert b"PRIVATE_NATIVE_SENTINEL_NOT_FOR_DISPLAY" not in p.b
   server.public.set();p.wait("Partial native reply");p.wait("1 public text chunk received");assert not server.finished.is_set();frames["native-partial"]=p.snapshot()
   p.send(b"\x1b[<64;12;10M","Scrollback paused");p.send(b"\x05")
   p.resize(54,24);p.wait("Partial native reply");frames["native-narrow"]=p.snapshot()
   server.finish.set();p.wait("Final native reply");p.wait("Ask Vell");frames["native-complete"]=p.snapshot()
  finally:p.close()
  project=root/"managed";project.mkdir();exe=root/"opencode";shutil.copyfile(ROOT/"tests/fixtures/acp-live-reply.mjs",exe);exe.chmod(0o700)
  env={k:v for k,v in os.environ.items() if "API_KEY" not in k and not k.startswith("VELL_")}
  env.update(VELL_EXTERNAL_STATE_DIR=str(root/"external"),VELL_STATE_DIR=str(root/"managed-state"),TERM="xterm-256color",COLORTERM="truecolor",PATH=str(root)+os.pathsep+env["PATH"],VELL_UPDATE_CHECK="0")
  p=PTY(project,env,args=("--no-save","setup"),cols=100,rows=38)
  try:
   p.wait("Connect a provider");p.send(b"opencode","OpenCode");p.send(b"\r","Connect installed opencode");p.wait(str(exe));p.send(b"\r","Ask Vell")
   p.send(b"Managed delayed fixture\r","Run installed opencode")
   for _ in range(10):p.send(b"\x1b[6~")
   p.send(b"y","No public reply text yet");p.wait("Starting opencode");frames["managed-waiting"]=p.snapshot()
   assert b"PRIVATE_ACP_SENTINEL_NOT_FOR_DISPLAY" not in p.b
   (project/"public-gate").touch();p.wait("Partial ACP reply");p.wait("1 public text chunk received");assert not (project/"sent-finish").exists();frames["managed-partial"]=p.snapshot()
   (project/"finish-gate").touch();p.wait("Final ACP reply after the tool.");p.wait("Ask Vell");frames["managed-complete"]=p.snapshot()
   # Final visible frame must preserve text/tool/text chronological order.
   raw=bytes(p.b);last=raw.rfind(b"\x1b[2J\x1b[3J\x1b[H");latest=raw[last:] if last>=0 else raw
   assert latest.find(b"Partial ACP reply")<latest.find(b"README.md")<latest.find(b"Final ACP reply after the tool.")
   assert b"PRIVATE_ACP_SENTINEL_NOT_FOR_DISPLAY" not in p.b
  finally:p.close()
 (ROOT/"screenshots/live-stream-frames.json").write_text(json.dumps(frames))
 print("PASS real gated native SSE + ACP PTY: no fake text, partial public reply displayed before completion, private reasoning withheld, scrollback/resize, chronological tool separation")
finally:server.public.set();server.finish.set();server.shutdown();server.server_close()
