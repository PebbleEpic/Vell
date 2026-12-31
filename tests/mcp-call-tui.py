"""Actual native TUI /mcp call; denial and one reviewed invocation.
No provider requests, external services or third-party commands."""
import os,pathlib,tempfile,runpy,json,subprocess,shutil
helpers=runpy.run_path(str(pathlib.Path(__file__).with_name("vell08-ui.py")))
PTY,ROOT=(helpers[n] for n in ("PTY","ROOT"))
with tempfile.TemporaryDirectory(prefix="vell-mcp-tui-") as td:
 root=pathlib.Path(td);project=root/"project";project.mkdir();log=root/"wire.jsonl"
 env={k:v for k,v in os.environ.items() if "API_KEY" not in k and not k.startswith("VELL_")}
 env.update(VELL_MCP_CONFIG_DIR=str(root/"mcp"),VELL_STATE_DIR=str(root/"state"),VELL_PROVIDER="custom",VELL_MODEL="fixture",VELL_API_KEY="fixture-key",VELL_BASE_URL="http://127.0.0.1:1/v1",TERM="xterm-256color",COLORTERM="truecolor")
 cmd=["node",str(ROOT/"launch.mjs"),"--cwd",str(project),"mcp","add","fixture","--",shutil.which("node"),str(ROOT/"tests/fixtures/mcp-tui.mjs"),str(log)]
 subprocess.run(cmd,cwd=ROOT,env=env,check=True,capture_output=True)
 p=PTY(project,env,args=("--no-update-check",),cols=115,rows=44)
 try:
  p.wait("Ask Vell");cmd=b'/mcp call fixture echo {"value":42}\r'
  p.send(cmd,"MCP tool call");p.send(b"n","Action denied by user");assert not log.exists()
  p.send(cmd,"MCP tool call")
  for _ in range(12):p.send(b"\x1b[6~")
  p.send(b"y","mcp fixture result 42")
  events=[json.loads(x) for x in log.read_text().splitlines()]
  calls=[x for x in events if x.get("method")=="tools/call"]
  assert len(calls)==1 and calls[0]["params"]["arguments"]=={"value":42};assert len([x for x in events if "pid" in x])==1
  print("PASS actual native MCP TUI: denial launches nothing; reviewed JSON call executed exactly once")
 finally:p.close()
