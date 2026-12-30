"""Exercise Vell's real v0.8 terminal with local deterministic HTTP + Git fixtures.

No authenticated provider, payment, or external Git operations are used.
Captures are raw ANSI bytes from the actual application.
"""
import base64,fcntl,http.server,json,os,pathlib,pty,select,signal,struct,subprocess,tempfile,termios,threading,time
ROOT=pathlib.Path(__file__).resolve().parents[1]
class Fixture(http.server.BaseHTTPRequestHandler):
    protocol_version="HTTP/1.1"
    def log_message(self,*a):pass
    def reply(self,body):
        data=json.dumps(body).encode();self.send_response(200);self.send_header("Content-Type","application/json");self.send_header("Content-Length",str(len(data)));self.end_headers();self.wfile.write(data)
    def do_GET(self): self.reply({"data":[{"id":"fixture-coder","name":"Coding fixture"},{"id":"fixture-reasoning","name":"Reasoning fixture"},{"id":"fixture-fast","name":"Fast fixture"}]})
    def do_POST(self):
        body=json.loads(self.rfile.read(int(self.headers["Content-Length"])));self.server.requests.append(body)
        last=body["messages"][-1];prompt=last.get("content","")
        if last["role"]=="tool":
            text="Update verified against the tool result. The requested operation finished."
            self.reply({"choices":[{"finish_reason":"stop","message":{"content":text}}],"usage":{"prompt_tokens":380,"completion_tokens":23,"prompt_tokens_details":{"cached_tokens":128}}});return
        if "Edit greeting" in prompt:
            self.reply({"choices":[{"finish_reason":"tool_calls","message":{"content":"I’ll replace only the requested greeting fragment.","tool_calls":[{"id":"fixture-edit","type":"function","function":{"name":"edit_file","arguments":json.dumps({"path":"hello.txt","old":"world","new":"Vell"})}}]}}]});return
        if "Read greeting" in prompt:
            self.reply({"choices":[{"finish_reason":"tool_calls","message":{"content":"I’ll inspect the current greeting.","tool_calls":[{"id":"fixture-read","type":"function","function":{"name":"read_file","arguments":json.dumps({"path":"hello.txt"})}}]}}]});return
        self.reply({"choices":[{"finish_reason":"stop","message":{"content":"The local fixture received the task. No external action was taken."}}],"usage":{"prompt_tokens":100,"completion_tokens":16}})
class PTY:
    def __init__(self,root,env,args=(),cols=100,rows=34):
        self.cols,self.rows=cols,rows;self.b=bytearray();self.env=env.copy();self.env.setdefault("VELL_UPDATE_CHECK","0")
        self.m,s=pty.openpty();fcntl.ioctl(s,termios.TIOCSWINSZ,struct.pack("HHHH",rows,cols,0,0))
        self.p=subprocess.Popen(["node",str(ROOT/"launch.mjs"),"--cwd",str(root),*args],cwd=ROOT,stdin=s,stdout=s,stderr=s,env=self.env);os.close(s)
    def drain(self,duration=.15):
        end=time.monotonic()+duration
        while time.monotonic()<end and select.select([self.m],[],[],max(0,end-time.monotonic()))[0]:
            try:v=os.read(self.m,65536)
            except OSError:break
            if not v:break
            self.b.extend(v)
    def wait(self,marker,start=0):
        end=time.monotonic()+10
        while marker.encode() not in self.b[start:]:
            if time.monotonic()>end or self.p.poll() is not None:raise AssertionError("Missing "+marker+"\n"+self.b[-6000:].decode(errors="replace"))
            self.drain()
        self.drain(.25)
    def send(self,value,marker=None):
        before=len(self.b)
        if value.endswith(b"\r") and len(value)>1:
            os.write(self.m,value[:-1]);self.drain(.18);os.write(self.m,b"\r")
        else:os.write(self.m,value)
        if marker:self.wait(marker,before)
        else:self.drain(.3)
    def snapshot(self):return {"bytes":base64.b64encode(self.b).decode(),"cols":self.cols,"rows":self.rows}
    def resize(self,cols,rows):
        self.cols,self.rows=cols,rows;fcntl.ioctl(self.m,termios.TIOCSWINSZ,struct.pack("HHHH",rows,cols,0,0));os.kill(self.p.pid,signal.SIGWINCH);self.drain(.9)
    def close(self):
        if self.p.poll() is None:
            os.write(self.m,b"\x04")
            try:self.p.wait(timeout=3)
            except subprocess.TimeoutExpired:self.p.kill();self.p.wait()
        os.close(self.m)
def main():
    server=http.server.ThreadingHTTPServer(("127.0.0.1",0),Fixture);server.requests=[]
    threading.Thread(target=server.serve_forever,daemon=True).start();frames={}
    try:
      with tempfile.TemporaryDirectory(prefix="vell08-ui-") as td:
        project=pathlib.Path(td)/"project";project.mkdir();(project/"hello.txt").write_text("hello world\n")
        subprocess.run(["git","init","-q","-b","main",str(project)],check=True)
        subprocess.run(["git","-C",str(project),"add","hello.txt"],check=True)
        subprocess.run(["git","-C",str(project),"-c","user.name=Vell Fixture","-c","user.email=fixture@example.invalid","commit","-qm","Initial fixture"],check=True)
        env={k:v for k,v in os.environ.items() if "API_KEY" not in k and not k.startswith("VELL_")}
        env.update(VELL_PROVIDER="custom",VELL_MODEL="fixture-coder",VELL_BASE_URL=f"http://127.0.0.1:{server.server_port}/v1",VELL_API_KEY="fixture-only",VELL_STATE_DIR=str(pathlib.Path(td)/"state"),VELL_STREAM="0",TERM="xterm-256color",COLORTERM="truecolor",VELL_MOUSE="1",VELL_CONTEXT_WINDOW="16000",VELL_CONTEXT_OUTPUT_RESERVE="3000")
        env.pop("NO_COLOR",None)
        p=PTY(project,env)
        try:
            p.wait("Ask Vell");p.drain(.9);frames["welcome"]=p.snapshot()
            assert b"Code" in p.b and b"%" in p.b
            p.send(b"/mode\r","Agent mode");frames["modes"]=p.snapshot()
            p.send(b"\x1b","Ask Vell")
            p.send(b"/mode auto\r","Enable Auto mode");frames["mode-confirm"]=p.snapshot()
            for _ in range(5):p.send(b"\x1b[6~")
            p.send(b"y","Auto mode")
            p.send(b"Read greeting\r","Ask Vell")
            assert any(m["role"]=="tool" and m["content"]=="hello world\n" for m in server.requests[-1]["messages"])
            p.send(b"/mode bypass\r","Enable Bypass mode")
            p.send(b"n","Ask Vell")
            p.send(b"Edit greeting\r","Keep unchanged");frames["approval"]=p.snapshot()
            for _ in range(3):p.send(b"\x1b[6~")
            p.send(b"y","Ask Vell")
            assert (project/"hello.txt").read_text()=="hello Vell\n"
            p.drain(.4);frames["conversation"]=p.snapshot()
            # Exercise actual keyboard opening of the same tool detail.
            p.send(b"\x0f","Tool activity")
            p.send(b"Edit");p.send(b"\r","Applied change");frames["keyboard-edit"]=p.snapshot()
            p.send(b"v","Before");frames["split-diff"]=p.snapshot()
            p.send(b"\x1b","Tool activity");p.send(b"\x1b","Ask Vell")
            p.send(b"\x0f","Tool activity");p.send(b"\r","Applied change");p.send(b"\x1b","Tool activity");p.send(b"\x1b","Ask Vell")
            p.send(b"\x0b","Context window");frames["context"]=p.snapshot()
            p.send(b"\x1b[B");p.send(b"\x1b[B");p.send(b"\x1b[B");frames["context-history"]=p.snapshot()
            p.send(b"\x1b","Ask Vell")
            p.send(b"/git status\r","main");frames["git-status"]=p.snapshot();p.send(b"\x1b","Tool activity");p.send(b"\x1b","Ask Vell")
            p.send(b"/git stage hello.txt\r","Stage file");frames["git-stage"]=p.snapshot();p.send(b"n","denied");p.send(b"\x1b","Tool activity");p.send(b"\x1b","Ask Vell");assert subprocess.check_output(["git","-C",str(project),"diff","--cached","--name-only"],text=True)==""
            p.send(b"/model\r","Select a model");p.send(b"frsn");frames["model-fuzzy"]=p.snapshot()
            p.send(b"\r","Model switched")
            p.send(b"Continue task\r","Ask Vell")
            assert server.requests[-1]["model"]=="fixture-reasoning"
            assert any(m["role"]=="user" and "Edit greeting" in m["content"] for m in server.requests[-1]["messages"])
            p.send(b"/mode plan\r","Plan mode")
            p.send(b"Plan a safe change\r","Ask Vell");assert not any(t["function"]["name"] in ["write_file","edit_file","run_command","web_search"] for t in server.requests[-1].get("tools",[]))
            # No success chatter in the native or external default conversation.
            assert b"Response complete" not in p.b
            p.resize(60,24);p.send(b"/context\r","Context window");frames["context-narrow"]=p.snapshot()
            p.send(b"\x1b","Ask Vell")
            p.resize(100,34);p.drain(.4)
            p.send(b"/undo\r","Undo file edit")
            for _ in range(5):p.send(b"\x1b[6~")
            p.send(b"y","Restored previous contents");assert (project/"hello.txt").read_text()=="hello world\n"
            p.send(b"/redo\r","Redo file edit")
            for _ in range(5):p.send(b"\x1b[6~")
            p.send(b"y","Reapplied edit");assert (project/"hello.txt").read_text()=="hello Vell\n"
            print("PASS actual Code/Auto/Plan policy, rejected Bypass, file review, keyboard inspector, split diff, context panel, fuzzy model switch with history, Git-aware status, checkpoint undo/redo, narrow layout")
        finally:
            p.close()
        env["NO_COLOR"]="1";env["VELL_MOUSE"]="0";env.pop("VELL_CONTEXT_WINDOW",None);env.pop("VELL_CONTEXT_OUTPUT_RESERVE",None)
        p=PTY(project,env,args=("--no-save",),cols=60,rows=24)
        try:
            p.wait("Ask Vell");p.send(b"Hello!\r","Ask Vell");frames["no-color"]=p.snapshot()
            assert b"\x1b[?1000h" not in p.b and b"\x1b[?1006h" not in p.b
            print("PASS monochrome fallback and explicit mouse-disabled fallback")
        finally:p.close()
      (ROOT/"screenshots/ui08-frames.json").write_text(json.dumps(frames))
    finally:server.shutdown();server.server_close()
if __name__=="__main__":main()
