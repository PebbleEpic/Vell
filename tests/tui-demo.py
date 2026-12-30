import os,pathlib,pty,termios,fcntl,struct,subprocess,select,time,tempfile,threading,http.server,json,base64
CLI=pathlib.Path("launch.mjs").resolve()
class Fixture(http.server.BaseHTTPRequestHandler):
    protocol_version="HTTP/1.1"
    def log_message(self,*a):pass
    def reply(self,x):
        data=json.dumps(x).encode();self.send_response(200);self.send_header("Content-Type","application/json");self.send_header("Content-Length",str(len(data)));self.end_headers();self.wfile.write(data)
    def do_GET(self):self.reply({"data":[{"id":"fixture-coder","name":"Coding fixture"},{"id":"fixture-general","name":"General fixture"},{"id":"fixture-reasoning","name":"Reasoning fixture"}]})
    def do_POST(self):
        body=json.loads(self.rfile.read(int(self.headers["Content-Length"])));self.server.requests.append(body);self.server.paths.append(self.path);last=body["messages"][-1]
        if last["role"]=="tool":
            result_text="Inspected source: "+last["content"] if "delegated read-only Vell specialist" in body["messages"][0]["content"] else "The requested tool returned a result."
            self.reply({"choices":[{"finish_reason":"stop","message":{"content":result_text}}],"usage":{"prompt_tokens":30,"completion_tokens":12}});return
        prompt=last["content"]
        if "delegated read-only Vell specialist" in body["messages"][0]["content"]:
            time.sleep(.12)
            name="read_file";args={"path":"app.ts" if "app.ts" in prompt else "hello.txt"}
            self.reply({"choices":[{"finish_reason":"tool_calls","message":{"content":"","tool_calls":[{"id":"fixture-child","type":"function","function":{"name":name,"arguments":json.dumps(args)}}]}}],"usage":{"prompt_tokens":5,"completion_tokens":2}});return
        if "Parallel inspection" in prompt:
            args={"jobs":[{"id":"explore","role":"explorer","task":"Inspect hello.txt"},{"id":"review","role":"reviewer","task":"Inspect app.ts"}],"concurrency":2}
            self.reply({"choices":[{"finish_reason":"tool_calls","message":{"content":"I'll compare findings from two independent specialists.","tool_calls":[{"id":"fixture-parallel","type":"function","function":{"name":"delegate_parallel","arguments":json.dumps(args)}}]}}]});return
        if "Inspect via specialist" in prompt:
            args={"role":"explorer","task":"Inspect the greeting"}
            self.reply({"choices":[{"finish_reason":"tool_calls","message":{"content":"I'll delegate repository inspection.","tool_calls":[{"id":"fixture-delegate","type":"function","function":{"name":"delegate","arguments":json.dumps(args)}}]}}]});return
        if "Find declaration" in prompt:
            args={"query":"launch","directory":".","kind":"symbol"}
            self.reply({"choices":[{"finish_reason":"tool_calls","message":{"content":"I'll query the incremental index.","tool_calls":[{"id":"fixture-index","type":"function","function":{"name":"search_repository","arguments":json.dumps(args)}}]}}]});return
        if "Apply structured patch" in prompt:
            args={"path":"patch.txt","hunks":[{"old":"alpha","new":"first"},{"old":"gamma","new":"last"}]}
            self.reply({"choices":[{"finish_reason":"tool_calls","message":{"content":"I'll apply two independent exact hunks.","tool_calls":[{"id":"fixture-patch","type":"function","function":{"name":"apply_patch","arguments":json.dumps(args)}}]}}]});return
        if "Large write" in prompt:
            args={"path":"new.txt","content":"".join(f"line {i}\n" for i in range(35))}
            self.reply({"choices":[{"finish_reason":"tool_calls","message":{"content":"Review the complete proposed new file.","tool_calls":[{"id":"fixture-large","type":"function","function":{"name":"write_file","arguments":json.dumps(args)}}]}}]});return
        if "Change" in prompt or "edit" in prompt:
            args={"path":"hello.txt","old":"Vell" if "again" in prompt else "world","new":"other" if "again" in prompt else "Vell"}
            self.reply({"choices":[{"finish_reason":"tool_calls","message":{"content":"I found the greeting in hello.txt. I'll replace only the matching text.","tool_calls":[{"id":"fixture-edit","type":"function","function":{"name":"edit_file","arguments":json.dumps(args)}}]}}]});return
        if "Search" in prompt:
            args={"path":".","query":"hello"}
            self.reply({"choices":[{"finish_reason":"tool_calls","message":{"content":"I'll search the local project for matching lines.","tool_calls":[{"id":"fixture-search","type":"function","function":{"name":"search_text","arguments":json.dumps(args)}}]}}]});return
        self.reply({"choices":[{"finish_reason":"stop","message":{"content":"Hello! I'm the local protocol fixture. The renderer and coding tools are real."}}],"usage":{"prompt_tokens":15,"completion_tokens":10}})
def main():
 server=http.server.ThreadingHTTPServer(("127.0.0.1",0),Fixture);server.requests=[];server.paths=[]
 threading.Thread(target=server.serve_forever,daemon=True).start()
 frames={}
 with tempfile.TemporaryDirectory(prefix="Vell-project-") as td:
    root=pathlib.Path(td);(root/"hello.txt").write_text("hello world\n")
    env={k:v for k,v in os.environ.items() if "API_KEY" not in k and "VELL_" not in k and "CLAUDE_CODE_" not in k}
    env.update({"VELL_PROVIDER":"custom","VELL_BASE_URL":f"http://127.0.0.1:{server.server_port}/v1","VELL_API_KEY":"fixture-key","VELL_STATE_DIR":str(root/".state"),"VELL_STREAM":"0","VELL_SEARCH_ENGINE":"blood","TERM":"xterm-256color","COLORTERM":"truecolor"})
    env.pop("NO_COLOR",None)
    def launch(model=None,args=()):
        e=env.copy()
        if model:e["VELL_MODEL"]=model
        m,s=pty.openpty();fcntl.ioctl(s,termios.TIOCSWINSZ,struct.pack("HHHH",34,100,0,0))
        p=subprocess.Popen(["node",str(CLI),"--cwd",str(root),*args],stdin=s,stdout=s,stderr=s,env=e);os.close(s)
        return p,m,bytearray()
    def drain(m,b,duration=.15):
        end=time.monotonic()+duration
        while time.monotonic()<end and select.select([m],[],[],max(0,end-time.monotonic()))[0]:
            try:v=os.read(m,65536)
            except OSError:break
            if not v:break
            b.extend(v)
    def wait(m,b,marker,start=0):
        end=time.monotonic()+8
        while marker.encode() not in b[start:]:
            if time.monotonic()>end:raise AssertionError("Missing "+marker+"\n"+b[-8000:].decode(errors="replace"))
            drain(m,b,.15)
        drain(m,b,.2)
    def send(m,b,value,marker):
        start=len(b)
        if value.endswith(b"\r") and len(value)>1:
            os.write(m,value[:-1]);drain(m,b,.25);os.write(m,b"\r")
        else:os.write(m,value)
        wait(m,b,marker,start)
    def snap(name,b):frames[name]=base64.b64encode(bytes(b)).decode()
    def close(p,m):
        if p.poll() is None:
            os.write(m,b"\x04")
            try:p.wait(timeout=2)
            except:p.kill();p.wait()
        os.close(m)
    p,m,b=launch("fixture-coder")
    try:
        wait(m,b,"Ask Vell");snap("welcome",b)
        send(m,b,b"Change the greeting in hello.txt from world to Vell.\r","unchanged")
        snap("approval",b)
        send(m,b,b"y","Ask Vell")
        assert (root/"hello.txt").read_text()=="hello Vell\n"
        snap("edited",b)
        send(m,b,b"/model\r","Select")
        snap("model-picker",b)
    finally:close(p,m)
    p,m,b=launch("fixture-coder")
    try:
        wait(m,b,"Ask Vell");send(m,b,b"Search this project for hello.\r","Deny")
        send(m,b,b"y","Ask Vell")
        assert any('"engine":"blood"' in m.get("content","") for q in server.requests for m in q["messages"] if m["role"]=="tool")
        snap("blood-search",b)
    finally:close(p,m)
    p,m,b=launch(args=("setup",))
    try:
        wait(m,b,"Connect a provider");snap("providers",b)
    finally:close(p,m)
    p,m,b=launch("fixture-coder")
    try:
        wait(m,b,"Ask Vell")
        send(m,b,b"Large write a new text file.\r","unchanged")
        os.write(m,b"y");drain(m,b,.4)
        assert not (root/"new.txt").exists(),"Allowed before complete review"
        for _ in range(12):
            os.write(m,b"\x1b[6~");drain(m,b,.18)
        send(m,b,b"y","Ask Vell")
        assert (root/"new.txt").read_text()=="".join(f"line {i}\n" for i in range(35))
        print("PASS paginated approval blocked early y, then wrote 35 reviewed lines")
    finally:close(p,m)
    p,m,b=launch("fixture-coder")
    try:
        wait(m,b,"Ask Vell")
        send(m,b,b"Change the greeting again.\r","unchanged")
        send(m,b,b"\r","Ask Vell")
        assert (root/"hello.txt").read_text()=="hello Vell\n"
        print("PASS default-deny approval preserved file")
    finally:close(p,m)
    p,m,b=launch("fixture-coder")
    try:
        wait(m,b,"Ask Vell")
        send(m,b,b"/provider\r","Connect a provider")
        os.write(m,b"\x1b[B");drain(m,b,.2)
        send(m,b,b"\r","Select a model")
        os.write(m,b"\x1b");drain(m,b,.4)
        send(m,b,b"Verify cancelled provider.\r","Ask Vell")
        assert server.paths[-1]=="/v1/chat/completions",server.paths[-1]
        print("PASS cancelled provider selection did not change active endpoint protocol")
    finally:close(p,m)
    p,m,b=launch(args=("setup",))
    try:
        wait(m,b,"Connect a provider")
        os.write(m,b"openai");drain(m,b,.2);send(m,b,b"\r","API key")
        os.write(m,b"fixture-private-key");drain(m,b,.3)
        assert b"fixture-private-key" not in b,"Secret echoed in TUI"
        snap("masked-key",b)
        print("PASS masked input; no API call made for unsubmitted key")
        os.write(m,b"\x1b");drain(m,b,.25)
    finally:close(p,m)
    (root/"app.ts").write_text("export function launch() {}\n")
    p,m,b=launch("fixture-coder")
    try:
        wait(m,b,"Ask Vell")
        send(m,b,b"Find declaration launch.\r","Repository index")
        snap("index-approval",b)
        send(m,b,b"y","Ask Vell")
        assert any('"name":"launch"' in m.get("content","") for q in server.requests for m in q["messages"] if m["role"]=="tool")
        snap("repository-index",b)
        send(m,b,b"Inspect via specialist.\r","Delegate explorer")
        snap("delegate-approval",b)
        send(m,b,b"y","Read file")
        snap("delegate-read",b)
        send(m,b,b"y","Ask Vell")
        assert any('delegated read-only Vell specialist' in q["messages"][0]["content"] for q in server.requests)
        assert any('"role":"explorer"' in m.get("content","") and 'hello Vell' in m.get("content","") for q in server.requests for m in q["messages"] if m["role"]=="tool"),"Missing child result"
        snap("delegate-completed",b)
        print("PASS index and independent specialist requests with actual file read")
        send(m,b,b"/model\r","Select a model")
        send(m,b,b"\t","Manual model identifier")
        send(m,b,b"manual-fixture\r","Ask Vell")
        send(m,b,b"Verify manual model.\r","Ask Vell")
        assert server.requests[-1]["model"]=="manual-fixture"
        print("PASS manual model ID fallback")
        send(m,b,b"Parallel inspection.\r","Delegate parallel batch")
        snap("parallel-approval",b)
        for _ in range(10):os.write(m,b"\x1b[6~");drain(m,b,.08)
        send(m,b,b"y","Read file")
        snap("parallel-read",b)
        send(m,b,b"y","Read file")
        send(m,b,b"y","Ask Vell")
        assert any('"id":"explore"' in m.get("content","") and '"id":"review"' in m.get("content","") for q in server.requests for m in q["messages"] if m["role"]=="tool")
        snap("parallel-completed",b)
        print("PASS parallel specialist tool graph with serial actual read approvals")
        (root/"pathcomplete.ts").write_text("export const pathComplete = 1;\n")
        os.write(m,b"Explain @pathco");drain(m,b,.25);os.write(m,b"\t");drain(m,b,.4);send(m,b,b"\r","Ask Vell")
        assert server.requests[-1]["messages"][-1]["content"]=="Explain @pathcomplete.ts"
        os.write(m,b"alpha");drain(m,b,.2);os.write(m,b"beta");drain(m,b,.2);os.write(m,b"\x15");drain(m,b,.2);os.write(m,b"\x19");drain(m,b,.2);send(m,b,b"\r","Ask Vell")
        assert server.requests[-1]["messages"][-1]["content"]=="alphabeta"
        print("PASS composer path completion and undo/redo")
        (root/"patch.txt").write_text("alpha beta gamma")
        send(m,b,b"Apply structured patch.\r","Apply structured patch")
        snap("structured-patch",b)
        for _ in range(10):os.write(m,b"\x1b[6~");drain(m,b,.08)
        send(m,b,b"y","Ask Vell")
        assert (root/"patch.txt").read_text()=="first beta last"
        print("PASS structured patch effects after actual approval")
        send(m,b,b"/session-name UI review\r","UI review")
        send(m,b,b"/branch Review branch\r","no files restored")
        snap("session-branch",b)
        print("PASS session rename and branch in actual terminal")
    finally:close(p,m)
 server.shutdown();server.server_close()
 pathlib.Path("screenshots/frames.json").write_text(json.dumps(frames));print("Verified actual TUI snapshots:",list(frames))
if __name__=="__main__": main()
