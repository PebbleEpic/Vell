"""Actual PTY interaction: opt-in, stable native thread, reset, fail-closed.
No live identity, inference or billing claims; fixture records exact child argv."""
import os,pathlib,tempfile,shutil,runpy,json
helpers=runpy.run_path(str(pathlib.Path(__file__).with_name("vell08-ui.py")))
PTY,ROOT=(helpers[n] for n in ("PTY","ROOT"))
with tempfile.TemporaryDirectory(prefix="vell-codex-continuity-") as td:
 root=pathlib.Path(td);project=root/"project";project.mkdir();exe=root/"codex"
 shutil.copyfile(ROOT/"tests/fixtures/codex-continuity.mjs",exe);exe.chmod(0o700)
 env={k:v for k,v in os.environ.items() if "API_KEY" not in k and not k.startswith("VELL_")}
 env.update(VELL_EXTERNAL_STATE_DIR=str(root/"external"),VELL_STATE_DIR=str(root/"state"),TERM="xterm-256color",COLORTERM="truecolor",PATH=str(root)+os.pathsep+env["PATH"])
 record=root/"continuity.jsonl"
 def rows():return [json.loads(x) for x in record.read_text().splitlines()] if record.exists() else []
 def allow(p,remember=False,marker=None):
  for _ in range(15):p.send(b"\x1b[6~")
  if remember:p.send(b"3");p.send(b"\r",marker)
  else:p.send(b"y",marker)
 p=PTY(project,env,args=("--no-update-check","setup"),cols=110,rows=45)
 try:
  p.wait("Connect a provider");p.send(b"codex","Codex");p.send(b"\r","Connect installed codex");p.wait(str(exe))
  p.send(b"\r","Ask Vell")
  p.send(b"/codex-session on\r","Enable native Codex conversation");p.send(b"n","Codex remains ephemeral");assert not rows()
  p.send(b"/codex-session on\r","Enable native Codex conversation");allow(p,marker="Codex continuation enabled")
  assert not rows()
  p.send(b"First reviewed native prompt\r","Run installed codex");allow(p,remember=True,marker="Started new Codex fixture thread")
  p.send(b"Second reviewed native prompt\r","Continued exact Codex fixture thread")
  assert len(rows())==2 and not rows()[0]["resume"] and rows()[1]["resume"]
  assert rows()[0]["thread"]==rows()[1]["thread"] and "--ephemeral" not in rows()[0]["args"]
  p.send(b"Trigger fixture failure\r","turn not verified; /new starts fresh")
  assert len(rows())==3
  p.send(b"Do not replay\r","Previous Codex turn incomplete");assert len(rows())==3
  p.send(b"\x03");p.send(b"/new\r","New managed conversation")
  p.send(b"\x03");p.send(b"/codex-session off\r","Codex continuation disabled")
  p.send(b"Fresh ephemeral prompt\r","Started new Codex fixture thread")
  assert len(rows())==4 and "--ephemeral" in rows()[-1]["args"] and not rows()[-1]["resume"]
  assert all("read-only" in x["args"] and "--last" not in x["args"] for x in rows())
  print("PASS actual Codex TUI: explicit opt-in and denial, exact UUID resume, no uncertain replay, reset and ephemeral fallback")
 finally:p.close()
