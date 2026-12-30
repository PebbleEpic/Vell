"""Real terminal viewport and composer checks against a loopback provider."""
import pathlib,runpy,http.server,threading,tempfile,os,json
root=pathlib.Path(__file__).resolve().parents[1]
old=runpy.run_path(str(root/"tests/vell08-ui.py"));PTY=old["PTY"];Fixture=old["Fixture"]
class LongFixture(Fixture):
 def do_POST(self):
  body=json.loads(self.rfile.read(int(self.headers["Content-Length"])))
  self.server.requests.append(body)
  self.reply({"choices":[{"finish_reason":"stop","message":{"content":"\n\n".join(f"Viewport marker {i:02d} — actual message content" for i in range(1,41))}}]})
server=http.server.ThreadingHTTPServer(("127.0.0.1",0),LongFixture);server.requests=[]
threading.Thread(target=server.serve_forever,daemon=True).start()
try:
 with tempfile.TemporaryDirectory(prefix="vell-production-scroll-") as td:
  project=pathlib.Path(td)/"project";project.mkdir()
  env={k:v for k,v in os.environ.items() if "API_KEY" not in k and not k.startswith("VELL_")}
  env.update(VELL_PROVIDER="custom",VELL_MODEL="fixture-coder",VELL_BASE_URL=f"http://127.0.0.1:{server.server_port}/v1",VELL_API_KEY="fixture-only",VELL_STATE_DIR=str(pathlib.Path(td)/"state"),VELL_STREAM="0",TERM="xterm-256color",COLORTERM="truecolor",VELL_CONTEXT_WINDOW="32000",VELL_CONTEXT_OUTPUT_RESERVE="3000")
  p=PTY(project,env,cols=80,rows=24)
  def current():
   # Public Ink emits full changed frames; replay exact raw bytes for effective screen.
   file=pathlib.Path(td)/"viewport.json";file.write_text(json.dumps(p.snapshot()))
   import subprocess
   data=json.loads(subprocess.check_output(["node",str(root/"tests/visual-renderer/v08-locate.cjs"),str(file),"Viewport marker"],cwd=root/"tests/visual-renderer",text=True))
   return [x["text"] for x in data]
  try:
   p.wait("Ask Vell");p.send(b"Long response\r","Ask Vell");p.drain(.5)
   bottom=current();assert any("marker 40" in line for line in bottom),bottom
   assert not any("marker 01" in line for line in bottom),bottom
   for _ in range(9): p.send(b"\x1b[5~")
   top=current();assert any("marker 01" in line for line in top),top
   assert not any("marker 40" in line for line in top),top
   p.send(b"\x05");assert any("marker 40" in line for line in current())
   p.resize(60,24);p.send(b"/context\r","Input composition")
   p.send(b"\x1b[6~");assert b"Compaction history" in p.b,p.b[-2000:]
   print("PASS actual clipped scrollback, PgUp top, Ctrl+E bottom, narrow context scroll")
  finally:p.close()
finally:server.shutdown();server.server_close()
