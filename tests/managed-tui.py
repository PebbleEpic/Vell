"""Actual Vell managed TUI, no live Codex account or paid endpoint."""
import os,pathlib,pty,fcntl,termios,struct,subprocess,select,time,tempfile,shutil,base64,json
cli=pathlib.Path("launch.mjs").resolve()
captures={}
with tempfile.TemporaryDirectory(prefix="vell-managed-ui-") as td:
 root=pathlib.Path(td);project=root/"project";project.mkdir();exe=root/"codex-fixture.mjs";shutil.copyfile("tests/fixtures/managed-codex.mjs",exe);exe.chmod(0o700)
 env={k:v for k,v in os.environ.items() if "API_KEY" not in k and not k.startswith("VELL_")}
 env.update(VELL_EXTERNAL_STATE_DIR=str(root/"config"),VELL_STATE_DIR=str(root/"native-state"),TERM="xterm-256color",COLORTERM="truecolor")
 master,slave=pty.openpty();fcntl.ioctl(slave,termios.TIOCSWINSZ,struct.pack("HHHH",34,100,0,0))
 p=subprocess.Popen(["node",str(cli),"--cwd",str(project),"--no-save","setup"],env=env,stdin=slave,stdout=slave,stderr=slave);os.close(slave);buf=bytearray()
 def drain(seconds):
  end=time.monotonic()+seconds
  while time.monotonic()<end and select.select([master],[],[],max(0,end-time.monotonic()))[0]:
   try:data=os.read(master,65536)
   except OSError:return
   if not data:return
   buf.extend(data)
 def wait(marker,start=0):
  end=time.monotonic()+8
  while marker.encode() not in buf[start:]:
   if time.monotonic()>end:raise AssertionError("Missing "+marker+"\n"+buf[-3000:].decode(errors="replace"))
   drain(.1)
  drain(.2)
 def send(value,marker):
  start=len(buf)
  if value.endswith(b"\r") and len(value)>1:
   os.write(master,value[:-1]);drain(.2);os.write(master,b"\r")
  else:os.write(master,value)
  wait(marker,start)
 def snap(name):captures[name]=base64.b64encode(buf).decode()
 try:
  wait("Connect a provider");snap("managed-picker")
  send(b"\r","Connect installed codex");snap("managed-config")
  os.write(master,b"\x15");drain(.3) # replace optional discovered path
  send(str(exe).encode()+b"\r","Ask Vell")
  snap("managed-ready")
  send(b"Do not run this request.\r","Run installed codex")
  snap("managed-approval")
  send(b"n","denied or cancelled")
  record=root/"fixture-prompts.jsonl";assert not record.exists(),"Denied prompt launched process"
  send(b"Inspect the entrypoint.\r","Run installed codex")
  for _ in range(14):os.write(master,b"\x1b[6~");drain(.07)
  send(b"y","Ask Vell")
  assert "Inspect the entrypoint."==json.loads(record.read_text().splitlines()[0])["prompt"]
  assert b"Managed fixture result: inspected request." in buf and b"External response complete" not in buf
  snap("managed-completed")
  print("PASS no native API dependency; configured installed bridge, denied prompt does not launch, approved fixture executes actual subprocess")
 finally:
  if p.poll() is None:
   os.write(master,b"\x04")
   try:p.wait(timeout=2)
   except:p.kill();p.wait()
  os.close(master)
pathlib.Path("screenshots/managed-frames.json").write_text(json.dumps(captures))
