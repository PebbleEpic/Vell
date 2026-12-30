"""Verify automatic saved-context recovery through the actual terminal entry point."""
import base64, fcntl, http.server, json, os, pathlib, pty, select, struct, subprocess, tempfile, termios, threading, time
ROOT=pathlib.Path(__file__).resolve().parents[1]
class Fixture(http.server.BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def do_POST(self):
        body=json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.requests.append(body)
        data=json.dumps({"choices":[{"finish_reason":"stop","message":{"content":"Local fixture: the current request and recent context arrived correctly."}}],"usage":{"prompt_tokens":12,"completion_tokens":9}}).encode()
        self.send_response(200);self.send_header("Content-Type","application/json");self.send_header("Content-Length",str(len(data)));self.end_headers();self.wfile.write(data)
def main():
    server=http.server.ThreadingHTTPServer(("127.0.0.1",0),Fixture);server.requests=[]
    threading.Thread(target=server.serve_forever,daemon=True).start()
    frames={}
    try:
        with tempfile.TemporaryDirectory(prefix="vell-context-tui-") as td:
            root=pathlib.Path(td);project=root/"project";project.mkdir()
            endpoint=f"http://127.0.0.1:{server.server_port}/v1"
            env={k:v for k,v in os.environ.items() if "API_KEY" not in k and "VELL_" not in k}
            env.update(VELL_PROVIDER="custom",VELL_MODEL="fixture-coder",VELL_BASE_URL=endpoint,VELL_API_KEY="fixture-only",VELL_STATE_DIR=str(root/"state"),VELL_STREAM="0",VELL_CONTEXT_WINDOW="600000",VELL_CONTEXT_OUTPUT_RESERVE="4096",TERM="xterm-256color",COLORTERM="truecolor")
            # The same real session storage format as a user-generated conversation.
            js=r"""import {Sessions,freshSession} from './engine/dist/core/session.js';
const [project,endpoint]=process.argv.slice(1);const store=await Sessions.open(project);
const s=freshSession(project,'custom','fixture-coder','agent',endpoint);s.title='Long repository review';
for(let i=0;i<9;i++)s.messages.push({role:'user',content:'Historic request '+i},{role:'assistant',content:('Historic result '+i+'\n'+Array.from({length:900},(_,j)=>'Fixture src/module_'+i+'/file_'+String(j).padStart(3,'0')+'.ts: synthetic review entry; no external actions.').join('\n')).slice(0,50000)});
s.messages.push({role:'user',content:'Approved reference: keep this latest context'});
await store.save(s);console.log(s.id);"""
            sid=subprocess.check_output(["node","--input-type=module","-e",js,str(project),endpoint],cwd=ROOT,env=env,text=True).strip()
            m,s=pty.openpty();fcntl.ioctl(s,termios.TIOCSWINSZ,struct.pack("HHHH",34,100,0,0))
            p=subprocess.Popen(["node",str(ROOT/"launch.mjs"),"--cwd",str(project),"resume",sid],stdin=s,stdout=s,stderr=s,cwd=ROOT,env=env);os.close(s)
            b=bytearray()
            def drain(seconds=.15):
                end=time.monotonic()+seconds
                while time.monotonic()<end and select.select([m],[],[],max(0,end-time.monotonic()))[0]:
                    try:part=os.read(m,65536)
                    except OSError:break
                    if not part:break
                    b.extend(part)
            def wait(marker,start=0):
                end=time.monotonic()+20
                while marker.encode() not in b[start:]:
                    if time.monotonic()>end:raise AssertionError("Missing "+marker+"\n"+b[-2500:].decode(errors="replace"))
                    drain()
                drain(.35)
            def send(value,marker):
                start=len(b);os.write(m,value.encode());drain(.2);os.write(m,b"\r");wait(marker,start)
            def snap(name):frames[name]={"bytes":base64.b64encode(b).decode(),"cols":100,"rows":34}
            try:
                wait("Ask Vell");snap("context-before")
                send("Continue reviewing the current project.","Ask Vell")
                request=server.requests[-1]["messages"]
                assert "older conversation messages were intentionally omitted" in request[0]["content"]
                assert any(x["content"]=="Approved reference: keep this latest context" for x in request)
                assert not any(x["content"]=="Historic request 0" for x in request)
                assert request[-1]["content"]=="Continue reviewing the current project."
                records=[json.loads(f.read_text()) for f in (root/"state").rglob("*.json")]
                active=next(x for x in records if x.get("id")==sid)
                archive=next(x for x in records if x.get("id")==active["contextArchiveId"])
                assert len(archive["messages"])==20 and archive["messages"][1]["content"]=="Historic request 0"
                assert active["omittedMessages"]>0 and active["interrupted"] is False
                assert len(server.requests)==1
                snap("context-complete")
                assert active["contextArchiveId"].encode() not in b,"Archive ID exposed in default conversation"
                assert b"Response complete" not in b
                send("/context","Input composition");snap("context-status")
                os.write(m,b"\x1b[6~");drain(.35);snap("context-history")
                os.write(m,b"\x1b");drain(.2)
                send("/sessions","Resume a session");snap("context-sessions")
                print("PASS real TUI resume, exact preserved attachment, compacted provider request, durable full archive, status and session picker")
                print("Before:",len(json.dumps(archive["messages"],ensure_ascii=False,separators=(",",":")).encode()),"bytes; actual provider messages:",len(json.dumps(request,ensure_ascii=False,separators=(",",":")).encode()),"bytes")
            finally:
                if p.poll() is None:
                    os.write(m,b"\x03");drain(.2);os.write(m,b"\x04")
                    try:p.wait(timeout=3)
                    except subprocess.TimeoutExpired:p.kill();p.wait()
                os.close(m)
        (ROOT/"screenshots/context-frames.json").write_text(json.dumps(frames))
    finally:server.shutdown();server.server_close()
if __name__=="__main__":main()
