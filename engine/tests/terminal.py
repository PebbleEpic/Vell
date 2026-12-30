"""Linux PTY end-to-end tests of the actual compiled Vell CLI against a local fixture."""
import http.server, json, os, pathlib, pty, select, subprocess, tempfile, threading, time, unittest
CLI=pathlib.Path(__file__).resolve().parents[1]/"dist/cli/main.js"
class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version="HTTP/1.1"
    def log_message(self,*a): pass
    def reply(self,payload):
        b=json.dumps(payload).encode();self.send_response(200);self.send_header("Content-Type","application/json");self.send_header("Content-Length",str(len(b)));self.end_headers();self.wfile.write(b)
    def do_GET(self): self.reply({"data":[{"id":"vell-fixture","name":"Local fixture"}]})
    def do_POST(self):
        body=json.loads(self.rfile.read(int(self.headers["Content-Length"])));self.server.requests.append(body);last=body["messages"][-1]
        if last["role"]=="tool":
            self.reply({"choices":[{"finish_reason":"stop","message":{"content":"Fixture received: "+last["content"]}}],"usage":{"prompt_tokens":10,"completion_tokens":5}});return
        prompt=last["content"]
        if prompt.startswith("tool "):
            name=prompt.split()[1]
            args={"edit_file":{"path":"hello.txt","old":"world","new":"Vell"},
                  "write_file":{"path":"new.txt","content":"new file\n"},
                  "search_text":{"path":".","query":"world"},
                  "run_command":{"argv":["/bin/echo","actual-command"]},
                  "read_file":{"path":"hello.txt"}}[name]
            self.reply({"choices":[{"finish_reason":"tool_calls","message":{"content":"I'll inspect that.","tool_calls":[{"id":"call_"+name,"type":"function","function":{"name":name,"arguments":json.dumps(args)}}]}}]});return
        self.reply({"choices":[{"finish_reason":"stop","message":{"content":"Fixture echo: "+prompt}}],"usage":{"prompt_tokens":7,"completion_tokens":3}})
class TerminalTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server=http.server.ThreadingHTTPServer(("127.0.0.1",0),Handler);cls.server.requests=[]
        threading.Thread(target=cls.server.serve_forever,daemon=True).start()
    @classmethod
    def tearDownClass(cls):cls.server.shutdown();cls.server.server_close()
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.root=pathlib.Path(self.tmp.name);(self.root/"hello.txt").write_text("hello world\n",encoding="utf8")
        self.env={**os.environ,"VELL_PROVIDER":"custom","VELL_BASE_URL":f"http://127.0.0.1:{self.server.server_port}/v1","VELL_MODEL":"vell-fixture","VELL_API_KEY":"fixture-key","VELL_STATE_DIR":str(self.root/".state"),"VELL_STREAM":"0","VELL_SEARCH_ENGINE":"blood","NO_COLOR":"1","TERM":"xterm-256color"}
    def tearDown(self):self.tmp.cleanup()
    def session(self,steps,*,initial="agent ›",args=("chat",),capture=False):
        master,slave=pty.openpty();p=subprocess.Popen(["node",CLI,"--cwd",self.root,*args],stdin=slave,stdout=slave,stderr=slave,env=self.env);os.close(slave);buf=bytearray()
        def wait(marker,start=0):
            end=time.monotonic()+8
            while marker.encode() not in buf[start:]:
                if time.monotonic()>end:raise AssertionError(f"Timeout for {marker!r}: {buf!r}")
                if select.select([master],[],[],.1)[0]:
                    try: b=os.read(master,65536)
                    except OSError:break
                    if not b:break
                    buf.extend(b)
            self.assertIn(marker.encode(),buf[start:])
        try:
            wait(initial)
            for line,marker in steps:
                start=len(buf);os.write(master,(line+"\n").encode());wait(marker,start)
            os.write(master,b"/exit\n");p.wait(timeout=5);self.assertEqual(p.returncode,0)
            if capture:return bytes(buf)
        finally:
            if p.poll() is None:p.kill();p.wait()
            os.close(master)
    def test_first_run_model_picker(self):
        self.env.pop("VELL_MODEL")
        self.session([("vell","Select model"),("1","agent ›"),("first run","agent ›")],initial="Filter models")
    def test_approve_edit_and_deny_write(self):
        self.session([("tool edit_file","Allow once?"),("y","agent ›"),("tool write_file","Allow once?"),("n","agent ›")])
        self.assertEqual((self.root/"hello.txt").read_text(),"hello Vell\n");self.assertFalse((self.root/"new.txt").exists())
    def test_native_search_and_command(self):
        self.session([("tool search_text","Allow once?"),("y","agent ›"),("tool run_command","Allow once?"),("y","agent ›")])
        tool_messages=[x["messages"][-1]["content"] for x in self.server.requests if x["messages"][-1]["role"]=="tool"]
        self.assertTrue(any('"engine":"blood"' in x and '"text":"hello world"' in x for x in tool_messages))
        self.assertTrue(any("actual-command" in x for x in tool_messages))
    def test_context_plan_and_recovery(self):
        self.session([("/context hello.txt","Allow once?"),("y","agent ›"),("/mode plan","plan ›"),("remember context","plan ›")])
        files=list((self.root/".state").rglob("*.json"));self.assertEqual(len(files),1)
        record=json.loads(files[0].read_text());self.assertEqual(record["mode"],"plan");self.assertFalse(record["interrupted"])
        self.session([("resumed context","plan ›")],initial="plan ›",args=("resume",record["id"]))
        latest=self.server.requests[-1];self.assertTrue(any("hello world" in str(m.get("content")) for m in latest["messages"]));self.assertNotIn("tools",latest)
    def test_local_skill_load(self):
        folder=self.root/"skills"/"sample";folder.mkdir(parents=True);(folder/"SKILL.md").write_text("Sample user guidance")
        self.session([("/skills","agent ›"),("/skill sample","Allow once?"),("y","agent ›"),("use selected skill","agent ›")])
        self.assertTrue(any("Sample user guidance" in m.get("content","") for q in self.server.requests for m in q["messages"]))
    def test_paste_and_compaction(self):
        self.session([("/paste","│"),("line one","│"),("line two","│"),(".end","agent ›"),("/compact 1","agent ›")])
        self.assertTrue(any(m.get("content")=="line one\nline two" for q in self.server.requests for m in q["messages"]))
if __name__=="__main__":unittest.main(verbosity=2)
