"""Real Vell Linux PTY regression: common Windows terminal encodings, raw edits,
clipboard, provider discovery and unsupported effort. No native Windows claim."""
import runpy,os,pathlib,http.server,tempfile,threading,json,time
helpers=runpy.run_path(str(pathlib.Path(__file__).with_name("vell08-ui.py")))
PTY,Fixture,ROOT=(helpers[n] for n in ("PTY","Fixture","ROOT"))
server=http.server.ThreadingHTTPServer(("127.0.0.1",0),Fixture);server.requests=[]
threading.Thread(target=server.serve_forever,daemon=True).start();frames={}
try:
 with tempfile.TemporaryDirectory(prefix="vell-input-") as td:
  root=pathlib.Path(td);project=root/"project";project.mkdir();exe=root/"agy";exe.write_text("#!/bin/sh\nexit 55\n");exe.chmod(0o700)
  env={k:v for k,v in os.environ.items() if "API_KEY" not in k and not k.startswith("VELL_")}
  env.update(VELL_PROVIDER="custom",VELL_MODEL="fixture-coder",VELL_BASE_URL=f"http://127.0.0.1:{server.server_port}/v1",VELL_API_KEY="fixture-only",VELL_STATE_DIR=str(root/"state"),VELL_EXTERNAL_STATE_DIR=str(root/"external-state"),VELL_STREAM="0",TERM="xterm-256color",COLORTERM="truecolor",PATH=str(root)+os.pathsep+env["PATH"])
  p=PTY(project,env,args=("--no-save",))
  try:
   p.wait("Ask Vell")
   p.send(b"abcX");p.send(b"\x7f");p.send(b"dZ");p.send(b"\x1b[D");p.send(b"\x1b[3~");p.send(b"\r","Ask Vell")
   assert server.requests[-1]["messages"][-1]["content"]=="abcd"
   p.send(b"firstX");p.send(b"\x08");p.send(b"\x1b[H");p.send(b"A");p.send(b"\x1b[F");p.send(b"B");p.send(b"\r","Ask Vell")
   assert server.requests[-1]["messages"][-1]["content"]=="AfirstB"
   n=len(server.requests);p.send(b"\x1b[200~hello\r\nworld\x1b[201~");assert len(server.requests)==n
   frames["multiline-paste"]=p.snapshot();p.send(b"\r","Ask Vell");assert server.requests[-1]["messages"][-1]["content"]=="hello\nworld"
   p.send(b"/effort\r","Auto only");frames["effort-auto-only"]=p.snapshot()
   p.send(b"/apps\r","Connect a provider");p.send(b"antigravity","Antigravity");frames["installed-apps"]=p.snapshot();p.send(b"\r","Open installed antigravity");p.wait(str(exe));frames["antigravity-handoff"]=p.snapshot()
   p.send(b"n","Connect a provider");p.send(b"\x1b","Ask Vell")
   assert not any(x["messages"][-1].get("content","").startswith("/effort") for x in server.requests)
   print("PASS actual PTY: raw DEL/backspace/forward Delete, cursor, multiline paste, unsupported effort, Antigravity metadata and standalone path")
  finally:p.close()
  # Native OpenAI documented reasoning settings: no actual inference or HTTP.
  env.update(VELL_PROVIDER="openai",VELL_MODEL="gpt-5.2",OPENAI_API_KEY="unused-fixture-only")
  env.pop("VELL_BASE_URL");env.pop("VELL_API_KEY")
  p=PTY(project,env,args=("--no-save",))
  try:
   p.wait("Ask Vell");p.send(b"/effort\r","Reasoning effort");frames["effort-picker"]=p.snapshot()
   p.send(b"\x1b","Ask Vell");p.send(b"/effort high\r","high effort");frames["effort-high"]=p.snapshot()
   assert len(server.requests)==3
   print("PASS actual documented OpenAI effort picker and status (no API call)")
  finally:p.close()
 (ROOT/"screenshots/vell-next-input-frames.json").write_text(json.dumps(frames))
finally:server.shutdown();server.server_close()
