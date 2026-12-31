"""Real launcher theme navigation and color switching; no live model accounts."""
import http.server,json,os,pathlib,runpy,subprocess,tempfile,threading
H=runpy.run_path(str(pathlib.Path(__file__).with_name("vell08-ui.py")))
PTY,Fixture,ROOT=(H[n] for n in ("PTY","Fixture","ROOT"))
class ThemeFixture(Fixture):
 def do_POST(self):
  body=json.loads(self.rfile.read(int(self.headers["Content-Length"]))); self.server.requests.append(body)
  if body["messages"][-1]["role"]=="tool":
   self.reply({"choices":[{"finish_reason":"stop","message":{"content":"## Workspace review\n\nThe greeting helper is already separated from its caller.\n\n- **Read** the current source.\n- Keep the return value consistent across callers.\n\nHere is the relevant implementation:\n\n```ts\nexport function greet(name: string) {\n  const prefix = \"Hello\";\n  return `${prefix}, ${name}!`;\n}\n```\n\nReview complete."}}],"usage":{"prompt_tokens":824,"completion_tokens":72}})
  else:
   self.reply({"choices":[{"finish_reason":"tool_calls","message":{"content":"I’ll inspect the greeting implementation first.","tool_calls":[{"id":"theme-read","type":"function","function":{"name":"read_file","arguments":json.dumps({"path":"hello.ts"})}}]}}]})
server=http.server.ThreadingHTTPServer(("127.0.0.1",0),ThemeFixture);server.requests=[]
threading.Thread(target=server.serve_forever,daemon=True).start()
frames={}
def tint(hex_code):
 h=hex_code.removeprefix("#");return ("\x1b[48;2;"+";".join(str(int(h[i:i+2],16)) for i in (0,2,4))+"m").encode()
try:
 with tempfile.TemporaryDirectory(prefix="vell-theme-ui-") as td:
  project=pathlib.Path(td)/"atlas";project.mkdir();(project/"hello.ts").write_text('export const greet=(name: string)=>"Hello, "+name;\n')
  state=pathlib.Path(td)/"state"
  env={k:v for k,v in os.environ.items() if "API_KEY" not in k and not k.startswith("VELL_")}
  env.update(VELL_PROVIDER="custom",VELL_MODEL="fixture-coder",VELL_BASE_URL=f"http://127.0.0.1:{server.server_port}/v1",VELL_API_KEY="fixture-only",VELL_STATE_DIR=str(state),VELL_STREAM="0",TERM="xterm-256color",COLORTERM="truecolor",VELL_CONTEXT_WINDOW="16000",VELL_CONTEXT_OUTPUT_RESERVE="3000",VELL_UPDATE_CHECK="0",VELL_REDUCED_MOTION="1")
  env.pop("NO_COLOR",None)
  p=PTY(project,env,cols=132,rows=38)
  try:
   p.wait("Ask Vell");p.wait("Ember");frames["home"]=p.snapshot();assert tint("111923") in p.b
   p.send(b"Review the greeting module\r","Deny request")
   frames["approval"]=p.snapshot()
   for _ in range(4):p.send(b"\x1b[6~")
   p.send(b"y","Review complete.");p.wait("Ask Vell");p.drain(.3);frames["ember"]=p.snapshot()
   assert len(server.requests)==2
   if os.environ.get("VELL_CAPTURE_THEME"):
    capture=pathlib.Path(td)/"header-capture.json";capture.write_text(json.dumps(p.snapshot()))
    matches=json.loads(subprocess.check_output(["node","v08-locate.cjs",str(capture),"Ember"],cwd=ROOT/"tests/visual-renderer",text=True))
    hit=next(x for x in matches if "Ember" in x["text"] and "Commands" in x["text"]);x,y=hit["col"]+1,hit["row"]+1
    p.send(f"\x1b[<0;{x};{y}M".encode());p.send(f"\x1b[<0;{x};{y}m".encode(),"Appearance");p.send(b"\x1b","Ask Vell")
    assert len(server.requests)==2
   p.send(b"Unsaved draft")
   p.send(b"\x18","T theme");p.send(b"t","Appearance");frames["theme-picker"]=p.snapshot()
   p.send(b"fjord","Fjord");at=len(p.b);p.send(b"\r","Fjord");p.wait("Unsaved draft",at);frames["fjord"]=p.snapshot()
   assert tint("0C1921") in p.b[at:] and len(server.requests)==2
   p.send(b"\x18");p.send(b"t","Appearance");p.send(b"iris","Iris");at=len(p.b);p.send(b"\r","Iris");p.wait("Unsaved draft",at);frames["iris"]=p.snapshot()
   assert tint("191727") in p.b[at:] and len(server.requests)==2
   p.send(b"\x03","Ask Vell")
   p.send(b"/theme graphite\r","Graphite");frames["graphite"]=p.snapshot();assert tint("141516") in p.b
   p.send(b"/theme ember\r","Ember");frames["ember-restored"]=p.snapshot()
   p.resize(58,26);p.drain(.5);frames["narrow"]=p.snapshot()
   assert len(server.requests)==2 and (project/"hello.ts").read_text()=='export const greet=(name: string)=>"Hello, "+name;\n'
   p.send(b"/theme fjord\r");p.drain(.3)
  finally:p.close()
  # A cold start honors saved theme; NO_COLOR must keep the name readable.
  p=PTY(project,env,cols=132,rows=38)
  try:p.wait("Fjord");assert tint("0C1921") in p.b
  finally:p.close()
  ephemeral=env.copy();ephemeral.update(VELL_THEME="iris",NO_COLOR="1")
  p=PTY(project,ephemeral,args=("--no-save",),cols=132,rows=38)
  try:
   p.wait("Iris");assert not tint("191727") in p.b
   p.send(b"/theme ember\r","Ember");assert len(server.requests)==2
  finally:p.close()
  p=PTY(project,env,cols=132,rows=38)
  try:p.wait("Fjord")
  finally:p.close()
  print("PASS real PTY: theme palette, four actual color surfaces, unchanged transcript and draft, no replay, persistence, NO_COLOR and no-save")
 if os.environ.get("VELL_CAPTURE_THEME"):
  (ROOT/"screenshots").mkdir(exist_ok=True);(ROOT/"screenshots/theme-frames.json").write_text(json.dumps(frames))
finally:server.shutdown();server.server_close()
