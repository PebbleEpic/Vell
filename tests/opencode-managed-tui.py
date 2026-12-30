"""Actual Vell -> installed ACP fixture in a Linux PTY; no account or network.
Checks explicit launch/permission approvals, model choice, session continuity,
tool updates, cancellation, and standalone authentication guidance."""
import runpy,os,pathlib,tempfile,shutil,json,time,subprocess
helpers=runpy.run_path(str(pathlib.Path(__file__).with_name("vell08-ui.py")))
PTY,ROOT=(helpers[n] for n in ("PTY","ROOT"))
frames={}
with tempfile.TemporaryDirectory(prefix="vell-acp-ui-") as td:
 root=pathlib.Path(td);project=root/"project";project.mkdir();exe=root/"opencode";shutil.copyfile(ROOT/"tests/fixtures/acp-ui-opencode.mjs",exe);exe.chmod(0o700)
 record=project/"acp-ui-events.jsonl"
 env={k:v for k,v in os.environ.items() if "API_KEY" not in k and not k.startswith("VELL_")}
 env.update(VELL_EXTERNAL_STATE_DIR=str(root/"external-state"),VELL_STATE_DIR=str(root/"state"),TERM="xterm-256color",COLORTERM="truecolor",PATH=str(root)+os.pathsep+env["PATH"])
 p=PTY(project,env,args=("--no-save","setup"),cols=110,rows=45)
 def read():return [json.loads(l) for l in record.read_text().splitlines()]
 def approve(marker):
  for _ in range(10):p.send(b"\x1b[6~")
  p.send(b"y",marker)
 try:
  p.wait("Connect a provider");p.send(b"opencode","OpenCode");frames["opencode-picker"]=p.snapshot()
  p.send(b"\r","Connect installed opencode");p.wait(str(exe));frames["opencode-prefill"]=p.snapshot()
  assert not record.exists(),"discovery launched executable"
  p.send(b"\r","Ask Vell");p.wait("managed ACP chat");assert not record.exists(),"path trust launched executable"
  p.send(b"Don't run yet\r","Run installed opencode");frames["opencode-launch"]=p.snapshot()
  p.send(b"n","denied or cancelled");assert not record.exists(),"denied launch spawned child"
  p.send(b"Inspect once\r","Run installed opencode");approve("OpenCode requests permission once");frames["opencode-permission"]=p.snapshot()
  p.send(b"n","Fixture permission rejected.");frames["opencode-denied"]=p.snapshot()
  assert [m["result"]["outcome"]["optionId"] for m in read() if m.get("id")=="permission-1" and "result" in m]==["no"]
  p.send(b"/model\r","Select a model");p.wait("Large fixture");frames["opencode-models"]=p.snapshot()
  p.send(b"Large fixture","Large fixture");p.send(b"\r","Next OpenCode request")
  p.send(b"/effort\r","Reasoning effort");p.wait("advertised ACP effort");frames["opencode-effort"]=p.snapshot();p.send(b"High","High");p.send(b"\r","Next OpenCode effort")
  p.send(b"Inspect again\r","Run installed opencode");approve("OpenCode requests permission once");approve("Fixture permission accepted.");frames["opencode-completed"]=p.snapshot()
  events=read()
  assert sum(m.get("method")=="initialize" for m in events)==1,"OpenCode was reopened"
  assert sum(m.get("method")=="session/new" for m in events)==1
  assert not any(m.get("method")=="session/load" for m in events),"live session was needlessly reloaded"
  assert any(m.get("method")=="session/set_config_option" and m["params"]["value"]=="fake/large" for m in events),"model wasn't set via ACP"
  assert any(m.get("result",{}).get("outcome",{}).get("optionId")=="yes" for m in events)
  assert any(m.get("method")=="session/set_config_option" and m["params"]["configId"]=="effort" and m["params"]["value"]=="high" for m in events),"effort was not set via ACP"
  # Locate the actual completed ACP row using xterm replay, not guessed coordinates.
  p.wait("Tool details");p.drain(.5);frame=root/"tool-frame.json";frame.write_text(json.dumps(p.snapshot()))
  matches=json.loads(subprocess.check_output(["node","v08-locate.cjs",str(frame),"README.md"],cwd=ROOT/"tests/visual-renderer",text=True))
  row=next(r for r in matches if "✓" in r["text"] and "Read" in r["text"])
  x,y=row["col"]+1,row["row"]+1
  p.send(f"\x1b[<0;{x};{y}M".encode());p.send(f"\x1b[<0;{x};{y}m".encode(),"Agent-reported metadata")
  p.wait("Location: README.md");p.wait("Raw input and output are not displayed");frames["opencode-click-details"]=p.snapshot()
  p.send(b"\x1b","Tool activity");frames["opencode-tools"]=p.snapshot();p.send(b"\x1b","Ask Vell")
  p.send(b"/keys\r","OpenCode owns credentials");p.send(b"\x1b","Ask Vell");p.send(b"/doctor\r","Ready to configure")
  p.send(b"Cancel this turn\r","Run installed opencode");approve("OpenCode requests permission once")
  p.send(b"\x03","External response stopped");p.drain(.8)
  assert any(m.get("method")=="session/cancel" for m in read()),"ACP cancellation not sent"
  print("PASS real PTY: detected trusted path, denied launch (no process), denied/accepted per-tool permission, model and effort selection, persistent session, tool activity, actual mouse-click metadata inspector, keys/doctor, cancellation")
 finally:p.close()
(ROOT/"screenshots/opencode-acp-frames.json").write_text(json.dumps(frames))
