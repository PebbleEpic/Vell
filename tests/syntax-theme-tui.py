"""Check actual terminal cells from Vell's public launcher, not a screenshot mockup."""
import http.server
import json
import os
import pathlib
import runpy
import subprocess
import tempfile
import threading

helpers = runpy.run_path(str(pathlib.Path(__file__).with_name("vell08-ui.py")))
PTY, Fixture, ROOT = (helpers[k] for k in ("PTY", "Fixture", "ROOT"))
SAMPLE = '''```ts
const value = compute("fixture", 17);
return value; // note
```

```diff
-old value
+new value
```

Fixture finished.'''

class SyntaxFixture(Fixture):
    def do_POST(self):
        self.rfile.read(int(self.headers["Content-Length"]))
        self.reply({"choices":[{"finish_reason":"stop","message":{"content":SAMPLE}}]})

# Xterm's buffer API works headless for cell text and attributes.
CHECK_CELLS = """
const { Terminal } = require('./tests/visual-renderer/node_modules/@xterm/xterm');
const frame = JSON.parse(require('node:fs').readFileSync(0,'utf8'));
const term = new Terminal({ cols: frame.cols, rows: frame.rows, allowProposedApi: true, scrollback: 0 });
term.write(Buffer.from(frame.bytes,'base64'),()=>{
  const result = {};
  for(let i=0;i<term.rows;i++){
    const line=term.buffer.active.getLine(i), text=line.translateToString(true);
    for(const s of ['const value','compute(', '"fixture"', '17);', '// note','-old value','+new value']){
      const x=text.indexOf(s);
      if(x<0) continue;
      const cell=line.getCell(x);
      result[s]=cell.isFgDefault() ? null : cell.getFgColor();
    }
  }
  console.log(JSON.stringify(result)); term.dispose();
});
"""
server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), SyntaxFixture)
threading.Thread(target=server.serve_forever, daemon=True).start()
try:
    with tempfile.TemporaryDirectory(prefix="vell-syntax-") as td:
        work = pathlib.Path(td)
        for plain in (False,True):
            env = {k:v for k,v in os.environ.items() if "API_KEY" not in k and not k.startswith("VELL_") and k not in ("NO_COLOR","FORCE_COLOR","CLICOLOR","CLICOLOR_FORCE")}
            env.update(VELL_PROVIDER="custom",VELL_MODEL="fixture",VELL_API_KEY="fixture-only",
                       VELL_BASE_URL=f"http://127.0.0.1:{server.server_port}/v1",VELL_STREAM="0",VELL_UPDATE_CHECK="0",
                       VELL_STATE_DIR=str(work/"state"),TERM="xterm-256color",COLORTERM="truecolor",VELL_REDUCED_MOTION="1")
            if plain: env["NO_COLOR"]="1"
            p = PTY(work,env,args=("--no-save",),cols=92,rows=36)
            try:
                p.wait("Ask Vell"); p.send(b"Show code fixture\r","Fixture finished.")
                cells=json.loads(subprocess.check_output(["node","-e",CHECK_CELLS],cwd=ROOT,
                    input=json.dumps(p.snapshot()), text=True))
                assert len(cells)==7,cells
                if plain:
                    assert all(v is None for v in cells.values()),cells
                else:
                    assert None not in cells.values() and len(set(cells.values()))==7,cells
            finally: p.close()
    print("PASS: seven distinct rendered token/diff colors in real PTY; NO_COLOR renders all seven with terminal-default foreground")
finally: server.shutdown(); server.server_close()
