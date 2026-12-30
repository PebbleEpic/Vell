"""Capture real narrow/wide terminal frames with a deterministic configured provider."""
import os,pathlib,pty,fcntl,termios,struct,subprocess,select,time,tempfile,json,base64
cli=pathlib.Path("launch.mjs").resolve()
captures={}
with tempfile.TemporaryDirectory(prefix="vell-layout-") as td:
 root=pathlib.Path(td)
 env={k:v for k,v in os.environ.items() if not k.startswith("VELL_") and "API_KEY" not in k}
 env.update(VELL_MODEL="fixture-model",VELL_PROVIDER="custom",VELL_BASE_URL="http://127.0.0.1:1/v1",VELL_REDUCED_MOTION="1",VELL_STATE_DIR=str(root/".state"),TERM="xterm-256color",COLORTERM="truecolor")
 for columns in [60,80,100,120,160]:
  master,slave=pty.openpty();fcntl.ioctl(slave,termios.TIOCSWINSZ,struct.pack("HHHH",34,columns,0,0))
  process=subprocess.Popen(["node",str(cli),"--cwd",str(root),"--no-save"],stdin=slave,stdout=slave,stderr=slave,env=env);os.close(slave)
  data=bytearray()
  def drain(seconds):
   deadline=time.monotonic()+seconds
   while time.monotonic()<deadline and select.select([master],[],[],max(0,deadline-time.monotonic()))[0]:
    try: chunk=os.read(master,65536)
    except OSError:return
    if not chunk:return
    data.extend(chunk)
  try:
   for _ in range(30):
    drain(.1)
    if b"Ask Vell" in data:break
   assert ("▀".encode() in data or "▄".encode() in data) and b"Ask Vell" in data and b"fixture-model" in data,(columns,bytes(data[-500:]))
   text="Inspect src/auth/session.ts — Unicode: café 🚀 東京 and a long path ending in validate-token.ts"
   os.write(master,text.encode());drain(.3)
   assert b"validate-token.ts" in data or b"validate-" in data,(columns,bytes(data[-500:]))
   captures[str(columns)]={"cols":columns,"rows":34,"bytes":base64.b64encode(data).decode()}
   print("PASS",columns,"columns, real editor input, no provider request")
  finally:
   process.terminate();process.wait(timeout=3);os.close(master)
pathlib.Path("screenshots/layout-frames.json").write_text(json.dumps(captures))
