"""Real terminal smoke: adaptive rail, local palette draft, and leader navigation.
The provider is a deterministic local HTTP fixture; never opens live accounts.
"""
import http.server,json,os,pathlib,runpy,subprocess,tempfile,threading
H=runpy.run_path(str(pathlib.Path(__file__).with_name("vell08-ui.py")))
PTY,Fixture,ROOT=(H[n] for n in ("PTY","Fixture","ROOT"))
class WorkspaceFixture(Fixture):
 def do_POST(self):
  body=json.loads(self.rfile.read(int(self.headers["Content-Length"])))
  self.server.requests.append(body)
  if body["messages"][-1]["role"]=="tool":
   self.reply({"choices":[{"finish_reason":"stop","message":{"content":"## Workspace review\n\nThe source is organized into three independent modules.\n\n- Read the current greeting.\n- No source files were modified.\n\n`greet()` currently returns the expected message.\n\n```ts\nexport function greet(name: string) {\n  return `Hello, ${name}!`;\n}\n```\n\nReview complete."}}],"usage":{"prompt_tokens":824,"completion_tokens":72}})
  else:
   self.reply({"choices":[{"finish_reason":"tool_calls","message":{"content":"I’ll inspect the greeting first.","tool_calls":[{"id":"layout-read","type":"function","function":{"name":"read_file","arguments":json.dumps({"path":"hello.txt"})}}]}}]})
server=http.server.ThreadingHTTPServer(("127.0.0.1",0),WorkspaceFixture)
server.requests=[]
threading.Thread(target=server.serve_forever,daemon=True).start()
frames={}
try:
 with tempfile.TemporaryDirectory(prefix="vell-workspace-ui-") as td:
  project=pathlib.Path(td)/"atlas";project.mkdir();(project/"hello.txt").write_text("Hello, Vell!\n")
  env={k:v for k,v in os.environ.items() if "API_KEY" not in k and not k.startswith("VELL_")}
  env.update(VELL_PROVIDER="custom",VELL_MODEL="fixture-coder",VELL_BASE_URL=f"http://127.0.0.1:{server.server_port}/v1",VELL_API_KEY="fixture-only",VELL_STATE_DIR=str(pathlib.Path(td)/"state"),VELL_STREAM="0",TERM="xterm-256color",COLORTERM="truecolor",VELL_CONTEXT_WINDOW="16000",VELL_CONTEXT_OUTPUT_RESERVE="3000",VELL_UPDATE_CHECK="0",VELL_REDUCED_MOTION="1")
  env.pop("NO_COLOR",None)
  p=PTY(project,env,cols=132,rows=38)
  try:
   p.wait("Ask Vell");p.wait("Workspace");frames["home"]=p.snapshot()
   p.send(b"Keep this draft")
   p.send(b"\x18","B sidebar");p.send(b"p","Command palette");frames["palette-all"]=p.snapshot()
   if os.environ.get("VELL_CAPTURE_WORKSPACE"):
    capture=pathlib.Path(td)/"palette-capture.json";capture.write_text(json.dumps(p.snapshot()))
    matches=json.loads(subprocess.check_output(["node","v08-locate.cjs",str(capture),"/workspace"],cwd=ROOT/"tests/visual-renderer",text=True))
    hit=next(x for x in matches if "/workspace" in x["text"]);x,y=hit["col"]+1,hit["row"]+1
    p.send(f"\x1b[<0;{x};{y}M".encode());p.send(f"\x1b[<0;{x};{y}m".encode())
    # Mouse only highlights; the next Enter inserts, not executes.
    p.send(b"\r","/workspace");assert not server.requests
    p.send(b"\x15","Keep this draft")
    p.send(b"\x18");p.send(b"p","Command palette")
   p.send(b"quit","/exit");frames["palette"]=p.snapshot()
   p.send(b"\x1b","Keep this draft");assert not server.requests
   p.send(b"\x18");p.send(b"p","Command palette");p.send(b"quit","/exit");p.send(b"\r","/exit");p.drain(.2)
   assert p.p.poll() is None and not server.requests,"palette selection executed instead of inserting"
   p.send(b"\x15","Keep this draft");p.send(b"\x03","Ask Vell")
   p.send(b"\x18");p.send(b"b");frames["hidden"]=p.snapshot()
   p.send(b"\x18");p.send(b"b","Workspace")
   p.resize(60,28);frames["narrow"]=p.snapshot()
   p.resize(132,38);frames["restored"]=p.snapshot()
   p.send(b"Review the greeting module\r","Deny request");frames["approval"]=p.snapshot()
   for _ in range(5):p.send(b"\x1b[6~")
   p.send(b"y","Review complete.");p.wait("Ask Vell");p.drain(.5);frames["review"]=p.snapshot()
   assert len(server.requests)==2
   assert server.requests[-1]["messages"][-1]["role"]=="tool"
   assert (project/"hello.txt").read_text()=="Hello, Vell!\n"
   p.send(b"\x18");p.send(b"l","Switch session");frames["sessions"]=p.snapshot()
   p.send(b"\x1b","Ask Vell")
   assert len(server.requests)==2
   print("PASS actual PTY: wide workspace, palette search and draft-only selection, original draft undo, sidebar toggle and resize, approval and native tool result, session navigation")
  finally:p.close()
 if os.environ.get("VELL_CAPTURE_WORKSPACE"):
  (ROOT/"screenshots").mkdir(exist_ok=True);(ROOT/"screenshots/workspace-ui-frames.json").write_text(json.dumps(frames))
finally:server.shutdown();server.server_close()
