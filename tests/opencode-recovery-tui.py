"""Actual terminal and installed ACP fixture; successful recovery, no replay,
interrupted turn blocks automatic continuation and /new resets explicitly."""
import json,os,pathlib,runpy,shutil,tempfile
helpers=runpy.run_path(str(pathlib.Path(__file__).with_name("vell08-ui.py")))
PTY,ROOT=(helpers[n] for n in ("PTY","ROOT"))
with tempfile.TemporaryDirectory(prefix="vell-recover-") as td:
 root=pathlib.Path(td);project=root/"project";project.mkdir();exe=root/"opencode"
 shutil.copyfile(ROOT/"tests/fixtures/acp-ui-opencode.mjs",exe);exe.chmod(0o700)
 frames={};record=project/"acp-ui-events.jsonl";env={k:v for k,v in os.environ.items() if "API_KEY" not in k and not k.startswith("VELL_")}
 env.update(VELL_EXTERNAL_STATE_DIR=str(root/"external-state"),VELL_STATE_DIR=str(root/"state"),TERM="xterm-256color",COLORTERM="truecolor",PATH=str(root)+os.pathsep+env["PATH"])
 def all_events():return [json.loads(l) for l in record.read_text().splitlines()]
 def prompts():return [e["params"]["prompt"][0]["text"] for e in all_events() if e.get("method")=="session/prompt"]
 def pages(p):
  for _ in range(12):p.send(b"\x1b[6~")
 p=PTY(project,env,args=("setup",),cols=110,rows=45)
 try:
  p.wait("Connect a provider");p.send(b"opencode","OpenCode");p.send(b"\r","Connect installed opencode");p.wait(str(exe));p.send(b"\r","Ask Vell")
  p.send(b"First verified turn\r","Run installed opencode");pages(p);p.send(b"3");p.send(b"\r","OpenCode requests permission once")
  p.send(b"n","Fixture permission rejected.");p.wait("Ask Vell");assert prompts()==["First verified turn"]
 finally:p.close()
 p=PTY(project,env,args=(),cols=110,rows=45)
 try:
  p.wait("OpenCode session recovered");p.wait("First verified turn");frames["recovered"]=p.snapshot();assert prompts()==["First verified turn"],"opening Vell replayed previous prompts"
  p.send(b"\x13","Managed sessions");p.wait("Restore verified OpenCode conversation");p.send(b"First verified turn","First verified turn");p.send(b"\r","Read-only local history");p.wait("Fixture permission rejected.");frames["managed-history-inspect"]=p.snapshot();assert prompts()==["First verified turn"];p.send(b"\x1b","Managed sessions");p.send(b"\x1b","Ask Vell");p.send(b"/runs\r","Saved local turns");p.send(b"/run 1\r","Fixture permission rejected.")
  p.send(b"Continue after restart\r","OpenCode requests permission once");assert prompts()==["First verified turn","Continue after restart"]
  assert any(e.get("method")=="session/load" for e in all_events()),"did not resume ACP session"
  p.send(b"n","Fixture permission rejected.");p.wait("Ask Vell")
  p.send(b"Interrupt this turn\r","OpenCode requests permission once")
  p.send(b"\x03","Previous turn not verified");p.wait("Ask Vell")
 finally:p.close()
 p=PTY(project,env,args=(),cols=110,rows=45)
 try:
  p.wait("previous turn did not complete cleanly");before=len(prompts())
  p.send(b"Do not auto resume\r","Previous OpenCode turn incomplete");assert len(prompts())==before
  p.send(b"\r");p.send(b"\r");assert len(prompts())==before
  raw=bytes(p.b);idx=raw.rfind(b"\x1b[2J\x1b[3J\x1b[H");assert raw[idx:].count(b"Previous OpenCode turn incomplete")==1,"repeated Enter duplicated recovery notices"
  frames["blocked-draft"]=p.snapshot()
  p.send(b"\x03");p.send(b"/new\r","Draft restored");assert len(prompts())==before
  p.send(b"\x03");p.send(b"Fresh turn\r","OpenCode requests permission once");assert prompts()[-1]=="Fresh turn"
  p.send(b"n","Fixture permission rejected.");p.wait("Ask Vell")
 finally:p.close()
 print("PASS real PTY: completed history restores, no prompt replay, ACP session/load after restart, run inspection, interruption blocks automatic continuation, repeated blocked Enter leaves one notice, retained draft restored without replay, explicit /new launches fresh.")

if (ROOT/"screenshots").is_dir():(ROOT/"screenshots"/"opencode-recovery-frames.json").write_text(json.dumps(frames))
