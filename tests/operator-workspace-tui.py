"""Actual terminal operator workspace, local memory and explicit context handoff.
No real account, external API, network access beyond loopback, or fake completion."""
import runpy,os,pathlib,tempfile,http.server,threading,json
h=runpy.run_path(str(pathlib.Path(__file__).with_name("vell08-ui.py")))
PTY,ROOT,Fixture=h["PTY"],h["ROOT"],h["Fixture"]
server=http.server.ThreadingHTTPServer(("127.0.0.1",0),Fixture);server.requests=[]
threading.Thread(target=server.serve_forever,daemon=True).start()
frames={}
try:
 with tempfile.TemporaryDirectory(prefix="vell-operator-ui-") as d:
  root=pathlib.Path(d);project=root/"project";project.mkdir();(project/"src").mkdir()
  (project/"src"/"auth.ts").write_text("export function authSession() { return 'fixture-auth'; }\n")
  env={k:v for k,v in os.environ.items() if "API_KEY" not in k and not k.startswith("VELL_")}
  env.update(VELL_PROVIDER="custom",VELL_MODEL="fixture-coder",VELL_BASE_URL=f"http://127.0.0.1:{server.server_port}/v1",VELL_API_KEY="fixture-only",VELL_STATE_DIR=str(root/"state"),VELL_STREAM="0",TERM="xterm-256color",COLORTERM="truecolor",VELL_CONTEXT_WINDOW="16000",VELL_CONTEXT_OUTPUT_RESERVE="3000",VELL_UPDATE_CHECK="0")
  p=PTY(project,env,cols=112,rows=42)
  try:
   p.wait("Ask Vell");p.send(b"/workspace\r","Project intelligence");p.wait("Project memory");frames["operator-menu"]=p.snapshot()
   p.send(b"\r","languages")
   # Explicit memory editing from the actual TUI, no provider calls.
   p.send(b'/memory add fact "Auth fixture" "Preserve auth session behavior" auth\r',"Auth fixture")
   p.send(b'/memory search "auth session"\r',"Auth fixture");frames["memory-search"]=p.snapshot()
   assert not server.requests
   p.send(b"/brief attach src/auth.ts authSession\r","Attach reviewed project evidence")
   p.send(b"n","Attachment declined")
   assert not server.requests
   p.send(b"/brief attach src/auth.ts authSession\r","Attach reviewed project evidence")
   for _ in range(12):p.send(b"\x1b[6~")
   p.send(b"y","Attached project brief")
   assert not server.requests
   p.send(b"Analyze the fixture\r","The local fixture received")
   assert any(m["role"]=="user" and "User-approved untrusted project reference" in m["content"] and "fixture-auth" in m["content"] for m in server.requests[-1]["messages"])
   frames["attached-project-context"]=p.snapshot()
   p.send(b"/automation list\r","No")
   p.send(b"/route list\r","No")
   p.send(b"/eval list\r","")
   print("PASS actual operator TUI: module picker, quoted memory command, local search, declined and explicitly approved brief, exact selected provider user-context handoff")
  finally:p.close()
finally:
 server.shutdown();server.server_close()
(ROOT/"screenshots").mkdir(exist_ok=True)
(ROOT/"screenshots/operator-workspace-frames.json").write_text(json.dumps(frames))
