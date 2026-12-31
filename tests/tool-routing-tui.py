"""Actual native terminal and loopback provider: focused tool scope and full fallback.
The capture shows real request metadata, never fabricated model behavior."""
import runpy,os,pathlib,tempfile,http.server,threading,json
helpers=runpy.run_path(str(pathlib.Path(__file__).with_name("vell08-ui.py")))
PTY,ROOT=(helpers[n] for n in ("PTY","ROOT"))
class Fixture(http.server.BaseHTTPRequestHandler):
 def log_message(self,*args):pass
 def do_POST(self):
  body=json.loads(self.rfile.read(int(self.headers["Content-Length"])))
  self.server.requests.append(body)
  content="Verified fixture response."
  payload=json.dumps({"choices":[{"index":0,"message":{"role":"assistant","content":content},"finish_reason":"stop"}],"usage":{"prompt_tokens":70,"completion_tokens":5}}).encode()
  self.send_response(200);self.send_header("Content-Type","application/json");self.send_header("Content-Length",str(len(payload)));self.end_headers();self.wfile.write(payload)
server=http.server.ThreadingHTTPServer(("127.0.0.1",0),Fixture);server.requests=[]
threading.Thread(target=server.serve_forever,daemon=True).start()
frames={}
try:
 with tempfile.TemporaryDirectory(prefix="vell-routing-ui-") as td:
  root=pathlib.Path(td);project=root/"repo";project.mkdir();(project/"main.ts").write_text("export const value = 1;\n")
  env={k:v for k,v in os.environ.items() if "API_KEY" not in k and not k.startswith("VELL_")}
  env.update(VELL_PROVIDER="custom",VELL_MODEL="fixture",VELL_BASE_URL=f"http://127.0.0.1:{server.server_port}/v1",VELL_API_KEY="fixture-only",VELL_STATE_DIR=str(root/"state"),VELL_STREAM="0",TERM="xterm-256color",COLORTERM="truecolor",VELL_UPDATE_CHECK="0")
  p=PTY(project,env,args=("--no-save",),cols=110,rows=43)
  try:
   p.wait("Ask Vell");p.send(b"List the files in the root directory.\r","Verified fixture response.");p.wait("Ask Vell")
   first=server.requests[-1];initial={t["function"]["name"] for t in first["tools"]}
   assert "discover_tools" in initial and "git_history" not in initial
   p.send(b"/context\r","Last run tool scope");p.wait("Focused tools");frames["focused-context"]=p.snapshot()
   p.send(b"\x1b","Ask Vell")
   p.send(b"Continue the previous task.\r","Verified fixture response.");p.wait("Ask Vell")
   second=server.requests[-1];full={t["function"]["name"] for t in second["tools"]}
   assert "git_history" in full and len(full)>len(initial)
   p.send(b"/context\r","All mode-permitted tools advertised");frames["full-context"]=p.snapshot()
   print(f"PASS actual routing TUI: {len(initial)} focused schemas, {len(full)} full fallback schemas, verified wire metadata.")
  finally:p.close()
finally:server.shutdown();server.server_close()
(ROOT/"screenshots").mkdir(exist_ok=True)
(ROOT/"screenshots/tool-routing-frames.json").write_text(json.dumps(frames))
