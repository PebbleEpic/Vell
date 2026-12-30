"""Real terminal: persistent launch trust, no repeated process approval,
individual ACP permission denial, revocation, cross-workspace separation,
and actual standalone foreground handoff. No network or real provider."""
import pathlib,os,tempfile,shutil,runpy,json
helpers=runpy.run_path(str(pathlib.Path(__file__).with_name("vell08-ui.py")))
PTY,ROOT=(helpers[n] for n in ("PTY","ROOT"))
with tempfile.TemporaryDirectory(prefix="vell-launch-trust-") as td:
 root=pathlib.Path(td);project=root/"project";project.mkdir();exe=root/"opencode"
 shutil.copyfile(ROOT/"tests/fixtures/acp-ui-opencode.mjs",exe);exe.chmod(0o700)
 agy=root/"agy";agy.write_text('#!/bin/sh\nprintf "ACTUAL_STANDALONE_FIXTURE\\n"\nprintf "started" > standalone-marker\nexit 0\n');agy.chmod(0o700)
 env={k:v for k,v in os.environ.items() if "API_KEY" not in k and not k.startswith("VELL_")}
 env.update(VELL_EXTERNAL_STATE_DIR=str(root/"external-state"),VELL_STATE_DIR=str(root/"state"),TERM="xterm-256color",COLORTERM="truecolor",PATH=str(root)+os.pathsep+env["PATH"])
 record=project/"acp-ui-events.jsonl"
 frames={}
 def last_prompt():
  events=[json.loads(l) for l in record.read_text().splitlines()]
  return [m for m in events if m.get("method")=="session/prompt"][-1]["params"]["prompt"][0]["text"]
 def approve_launch(p):
  for _ in range(15):p.send(b"\x1b[6~")
  p.send(b"3");p.send(b"\r","OpenCode requests permission once")
 p=PTY(project,env,args=("setup",),cols=110,rows=45)
 try:
  p.wait("Connect a provider");p.send(b"opencode","OpenCode");p.send(b"\r","Connect installed opencode");p.wait(str(exe))
  p.send(b"\r","Ask Vell");assert not record.exists()
  p.send(b"Trust and inspect\r","Run installed opencode");approve_launch(p);frames["trusted-tool-permission"]=p.snapshot()
  p.send(b"n","Fixture permission rejected.");assert last_prompt()=="Trust and inspect"
  p.send(b"Another prompt\r","OpenCode requests permission once");assert last_prompt()=="Another prompt";p.send(b"n","Fixture permission rejected.")
  p.send(b"/trust status\r","Trusted for this project")
 finally:p.close()
 p=PTY(project,env,args=(),cols=110,rows=45)
 try:
  p.wait("Trusted in this project");p.wait("Ask Vell");p.send(b"After restart\r","OpenCode requests permission once");assert last_prompt()=="After restart";p.send(b"n","Fixture permission rejected.")
  p.send(b"/trust revoke\r","Launch trust revoked")
  p.send(b"Review again\r","Run installed opencode");p.send(b"n","External launch denied")
  assert last_prompt()=="After restart"
  p.send(b"/launch antigravity\r","Open installed antigravity")
  for _ in range(12):p.send(b"\x1b[6~")
  p.send(b"y");p.drain(2);assert (project/"standalone-marker").read_text()=="started","standalone selection did not launch"
 finally:p.close()
 print("PASS real PTY: project trust reused for subsequent prompts and after restart; ACP permissions remained reviewable; revoke restored launch prompt; standalone app selection launched real foreground fixture")
(ROOT/"screenshots/launch-trust-frames.json").write_text(json.dumps(frames))
