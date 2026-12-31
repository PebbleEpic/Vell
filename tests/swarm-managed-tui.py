"""Actual five-worker swarm launched while Codex stays the active provider.
All agents are deterministic local subprocess protocol fixtures, never paid models."""
import os,pathlib,tempfile,shutil,runpy,json,subprocess
helper=runpy.run_path(str(pathlib.Path(__file__).with_name("vell08-ui.py")))
PTY,ROOT=(helper[n] for n in ("PTY","ROOT"))
with tempfile.TemporaryDirectory(prefix="vell-swarm-ui-") as td:
 root=pathlib.Path(td);project=root/"project";project.mkdir()
 (project/"fixture-mode.json").write_text('{"count":5,"hang":false}')
 (project/"workers.ndjson").write_text("")
 (project/"app.ts").write_text("export const swarmEvidence = 42;\n")
 env={k:v for k,v in os.environ.items() if "API_KEY" not in k and not k.startswith("VELL_")}
 env.update(VELL_EXTERNAL_STATE_DIR=str(root/"config"),VELL_STATE_DIR=str(root/"state"),TERM="xterm-256color",COLORTERM="truecolor",PATH=str(root)+os.pathsep+env["PATH"])
 for provider in ("codex","claude","opencode"):
  exe=root/provider
  source=ROOT/("tests/fixtures/managed-codex.mjs" if provider=="codex" else "engine/tests/fixtures/team-worker.cjs")
  shutil.copyfile(source,exe);exe.chmod(0o700)
  r=subprocess.run(["node",str(ROOT/"launch.mjs"),"--cwd",str(project),"external","add",provider,str(exe)],env=env,capture_output=True,text=True)
  assert r.returncode==0,r.stderr
 def workers():return [json.loads(line) for line in (project/"workers.ndjson").read_text().splitlines()]
 def parent():return [json.loads(line) for line in (root/"fixture-prompts.jsonl").read_text().splitlines()] if (root/"fixture-prompts.jsonl").exists() else []
 def page(p,n=45):
  for _ in range(n):
   os.write(p.m,b"\x1b[6~");p.drain(.035)
 p=PTY(project,env,args=("--no-update-check","setup"),cols=120,rows=48)
 try:
  p.wait("Connect a provider");p.send(b"codex","Codex");p.send(b"\r","Ask Vell")
  p.send(b"parent-only-sentinel\r","Run installed codex");page(p,20);p.send(b"3");p.send(b"\r","Managed fixture result")
  assert len(parent())==1
  p.send(b"hey laucnh 3 claude sensions and 2 opencode sensions\r","Swarm prepared")
  assert workers()==[] and len(parent())==1
  p.send(b"/swarm cancel\r","Swarm draft discarded")
  p.send(b"launch 3 Claude sessions and 2 OpenCode sessions\r","Swarm prepared")
  p.send(b"review app.ts project architecture\r","Run team graph");p.send(b"n","Swarm was not launched");assert workers()==[] and len(parent())==1
  p.send(b"launch 3 Claude sessions and 2 OpenCode sessions to review app.ts project architecture\r","Run team graph")
  page(p,65);p.send(b"y","requests permission once")
  for _ in range(2):
   p.drain(.25);page(p,12)
   if _==0:p.send(b"n","requests permission once")
   else:p.send(b"n","Swarm finished")
  rows=workers();starts=[r for r in rows if r["ev"]=="start"]
  assert len(starts)==5 and len({r["pid"] for r in starts})==5 and len({r["id"] for r in starts})==5
  assert [r["provider"] for r in starts].count("claude")==3 and [r["provider"] for r in starts].count("opencode")==2
  assert len([r for r in rows[:next(i for i,x in enumerate(rows) if x["ev"]=="end")] if r["ev"]=="start"])==5
  assert all("swarmEvidence" in r["prompt"] and "parent-only-sentinel" not in r["prompt"] for r in starts)
  assert len(parent())==1
  p.send(b"/swarm share\r","Report draft inserted");assert len(parent())==1
  p.send(b"\x03");p.send(b"Still active Codex\r","Managed fixture result");assert len(parent())==2 and parent()[-1]["prompt"]=="Still active Codex"
  print("PASS actual managed Codex TUI: natural intent routed locally, count-only draft, batch denial, five concurrent fresh worker processes, reviewed shared evidence, two serialized ACP permissions, report draft not sent, parent remains active")
 finally:p.close()
