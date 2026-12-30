"""Actual local TUI credential edit, catalogue check, and same-process switching."""
import runpy, pathlib, tempfile, http.server, threading, os, json
h=runpy.run_path(str(pathlib.Path(__file__).with_name("vell08-ui.py")))
PTY,Fixture,ROOT=(h[x] for x in ("PTY","Fixture","ROOT"))
class Recording(Fixture):
    def do_GET(self):
        self.server.auth.append(("GET",self.headers.get("Authorization")));super().do_GET()
    def do_POST(self):
        self.server.auth.append(("POST",self.headers.get("Authorization")));super().do_POST()
server=http.server.ThreadingHTTPServer(("127.0.0.1",0),Recording);server.auth=[];server.requests=[]
threading.Thread(target=server.serve_forever,daemon=True).start()
with tempfile.TemporaryDirectory() as d:
    root=pathlib.Path(d);project=root/"project";project.mkdir()
    env={k:v for k,v in os.environ.items() if "API_KEY" not in k and not k.startswith("VELL_")}
    env.update(VELL_PROVIDER="custom",VELL_MODEL="fixture-coder",VELL_BASE_URL=f"http://127.0.0.1:{server.server_port}/v1",VELL_API_KEY="fixture-original-key",VELL_STATE_DIR=str(root/"state"),VELL_STREAM="0",TERM="xterm-256color",COLORTERM="truecolor")
    p=PTY(project,env,cols=112,rows=42)
    try:
        p.wait("Ask Vell")
        p.send(b"/connections custom\r","Set or replace API key")
        p.wait("Environment key");assert not server.auth
        p.send(b"\x1b[B");p.send(b"\r","API key")
        p.send(b"fixture-replacement-key");p.send(b"\r","Key set")
        assert b"fixture-replacement-key" not in p.b
        p.send(b"\r","Select a model")
        p.send(b"fixture-coder");p.send(b"\r","Ask Vell")
        p.send(b"Check local transport\r","The local fixture received")
        assert ("POST","Bearer fixture-replacement-key") in server.auth
        p.send(b"/connections custom\r","Forget key for this run")
        p.send(b"\x1b[B");p.send(b"\x1b[B");p.send(b"\r","Key forgotten")
        n=len(server.auth)
        p.send(b"\x1b[B");p.send(b"\r","Environment credential restored")
        assert len(server.auth)==n
        p.send(b"\x1b[B");p.send(b"\r","Catalogue reachable")
        assert server.auth[-1]==("GET","Bearer fixture-original-key")
        assert b"fixture-original-key" not in p.b
        (ROOT/"screenshots").mkdir(exist_ok=True)
        (ROOT/"screenshots/connections-frames.json").write_text(json.dumps({"connections":p.snapshot()}))
        print("PASS real PTY: masked replacement, actual changed HTTP authorization, forget/restore, GET-only test")
    finally:p.close()
server.shutdown()
