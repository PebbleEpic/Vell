"""Actual Vell model picker and explicit project default across process restarts."""
import pathlib,runpy,http.server,threading,tempfile,os,json,subprocess
root=pathlib.Path(__file__).resolve().parents[1]
old=runpy.run_path(str(root/"tests/vell08-ui.py"));PTY=old["PTY"];Fixture=old["Fixture"]
server=http.server.ThreadingHTTPServer(("127.0.0.1",0),Fixture);server.requests=[]
threading.Thread(target=server.serve_forever,daemon=True).start();frames={}
try:
 with tempfile.TemporaryDirectory(prefix="vell09-prefs-") as td:
  project=pathlib.Path(td)/"project";project.mkdir()
  env={k:v for k,v in os.environ.items() if "API_KEY" not in k and not k.startswith("VELL_")}
  env.update(VELL_PROVIDER="custom",VELL_MODEL="fixture-coder",VELL_BASE_URL=f"http://127.0.0.1:{server.server_port}/v1",VELL_API_KEY="fixture-secret-only",VELL_STATE_DIR=str(pathlib.Path(td)/"state"),VELL_STREAM="0",TERM="xterm-256color",COLORTERM="truecolor")
  p=PTY(project,env)
  try:
   p.wait("Ask Vell");p.send(b"/model\r","Select a model");p.send(b"frsn")
   p.send(b"\x06");p.wait("★")
   p.send(b"\x07");p.wait("Project default")
   frames["model-preferences"]=p.snapshot()
   p.send(b"\r","Model switched")
   p.send(b"Native preference fixture\r","Ask Vell")
   assert server.requests[-1]["model"]=="fixture-reasoning"
  finally:p.close()
  # No explicit model; the user-selected default is applied only to the same endpoint.
  env.pop("VELL_MODEL");p=PTY(project,env)
  try:
   p.wait("Ask Vell");assert b"fixture-reasoning" in p.b
   frames["restart-default"]=p.snapshot()
   p.send(b"/model\r","Select a model");p.wait("Project default");assert "★".encode() in p.b
   frames["restart-model-picker"]=p.snapshot()
  finally:p.close()
  # The preferences file never holds credentials or endpoint URLs.
  pref=(pathlib.Path(td)/"state"/"model-preferences.v1.json").read_text()
  assert "fixture-secret-only" not in pref and f"http://127.0.0.1:{server.server_port}/v1" not in pref
  print("PASS real model selector favorites and project default persist across restart, no key or endpoint URL saved")
 (root/"screenshots/ui09-preferences-frames.json").write_text(json.dumps(frames))
finally:server.shutdown();server.server_close()
