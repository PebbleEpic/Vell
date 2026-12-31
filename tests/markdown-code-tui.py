"""Exercise native Vell chat through the public launcher, using only a loopback fixture."""
import http.server
import json
import os
import pathlib
import re
import runpy
import subprocess
import tempfile
import threading

helpers = runpy.run_path(str(pathlib.Path(__file__).with_name("vell08-ui.py")))
PTY, Fixture, ROOT = (helpers[k] for k in ("PTY", "Fixture", "ROOT"))
sample = """# Render review

```ts
const title = "Cell width";
const city = "東京";
export { title, city };
```

```diff
@@ example @@
-before
+after
```

<https://site.invalid/path#access_token=fragment-sentinel> · www.example.com/?token=query-sentinel · [Account](https://name:password-sentinel@site.invalid)

[https://name:label-sentinel@site.invalid](https://example.invalid/safe)

End of render fixture."""

class Markdown(Fixture):
    def do_POST(self):
        self.rfile.read(int(self.headers["Content-Length"]))
        self.reply({"choices":[{"finish_reason":"stop","message":{"content":sample}}]})

server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Markdown)
threading.Thread(target=server.serve_forever, daemon=True).start()
try:
    with tempfile.TemporaryDirectory(prefix="vell-code-style-") as td:
        work = pathlib.Path(td)
        env = {k:v for k,v in os.environ.items() if "API_KEY" not in k and not k.startswith("VELL_")}
        env.update(VELL_PROVIDER="custom", VELL_MODEL="fixture", VELL_BASE_URL=f"http://127.0.0.1:{server.server_port}/v1",
                   VELL_API_KEY="fixture-only", VELL_STATE_DIR=str(work/"state"), VELL_STREAM="0",
                   TERM="xterm-256color", COLORTERM="truecolor", VELL_UPDATE_CHECK="0")
        p = PTY(work, env, args=("--no-save",), cols=98, rows=46)
        def screen():
            capture = work/"terminal.json"
            capture.write_text(json.dumps(p.snapshot()))
            rows = json.loads(subprocess.check_output(["node","v08-locate.cjs",str(capture),""],cwd=ROOT/"tests/visual-renderer",text=True))
            return "\n".join(r["text"] for r in rows)
        try:
            p.wait("Ask Vell")
            p.send(b"Show the render fixture\r","End of render fixture.")
            wide = screen()
            assert re.search(r"ts · code[^\n]*3 lines",wide), wide
            for number, line in enumerate(["const title","const city","export {"], 1):
                assert re.search(rf"{number}  {re.escape(line)}",wide), wide
            assert all(x in wide for x in ["東京","@@ example @@","-before","+after","Account"]), wide
            assert wide.count("[link hidden]") == 3, wide
            for secret in ("fragment-sentinel","query-sentinel","password-sentinel","label-sentinel"):
                assert secret not in wide and secret.encode() not in p.b
            p.resize(45,46)
            narrow = screen()
            assert "const title" in narrow and "東京" in narrow and "+after" in narrow, narrow
            assert not re.search(r"1  const title",narrow), narrow
            print("PASS: real launcher, numbered source, CJK width, literal diff, suppressed link credentials, narrow resize")
        finally:
            p.close()
finally:
    server.shutdown()
    server.server_close()
