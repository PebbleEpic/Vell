"""Actual native conversation rendering and session switcher, local HTTP only."""
import runpy,os,pathlib,tempfile,json,http.server,threading,subprocess,re
helpers=runpy.run_path(str(pathlib.Path(__file__).with_name('vell08-ui.py')))
PTY,Fixture,ROOT=(helpers[n] for n in ('PTY','Fixture','ROOT'))
MARKDOWN="""# Design review

A **strong paragraph** with *emphasis* and `inline code`.

1. **List heading**: readable explanation.
   - Nested **bold item** with `nested code`.
   - [x] Checked task
2. Second item with [label](https://example.invalid).

> Quoted observation

```ts
const value = "an intentionally long string to verify narrow terminal wrapping without disappearing characters";
```

| Feature | Result |
| --- | --- |
| **Markdown** | *Verified* |

End of fixture."""
class Markdown(Fixture):
 def do_POST(self):
  body=json.loads(self.rfile.read(int(self.headers['Content-Length'])));self.server.requests.append(body)
  self.reply({'choices':[{'finish_reason':'stop','message':{'content':MARKDOWN}}],'usage':{'prompt_tokens':20,'completion_tokens':30}})
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Markdown);server.requests=[]
threading.Thread(target=server.serve_forever,daemon=True).start()
frames={}
try:
 with tempfile.TemporaryDirectory(prefix='vell-markdown-') as td:
  root=pathlib.Path(td);project=root/'project';project.mkdir()
  env={k:v for k,v in os.environ.items() if 'API_KEY' not in k and not k.startswith('VELL_')}
  env.update(VELL_PROVIDER='custom',VELL_MODEL='fixture-coder',VELL_BASE_URL=f'http://127.0.0.1:{server.server_port}/v1',VELL_API_KEY='fixture-only',VELL_STATE_DIR=str(root/'state'),VELL_STREAM='0',TERM='xterm-256color',COLORTERM='truecolor',VELL_MOUSE='1',VELL_UPDATE_CHECK='0')
  p=PTY(project,env,args=(),cols=110,rows=55)
  def locate(needle):
   f=root/'capture.json';f.write_text(json.dumps(p.snapshot()))
   return json.loads(subprocess.check_output(['node','v08-locate.cjs',str(f),needle],cwd=ROOT/'tests/visual-renderer',text=True))
  try:
   p.wait('Ask Vell')
   p.send(b'First design session\r','End of fixture.');p.wait('Ask Vell');p.drain(.5)
   assert b'**List heading**' not in p.b and b'**bold item**' not in p.b,'raw list emphasis leaked'
   assert any('1.' in r['text'] for r in locate('List heading'))
   assert any('•' in r['text'] for r in locate('bold item'))
   assert any('✓' in r['text'] for r in locate('Checked task'))
   frames['markdown-wide']=p.snapshot()
   p.send(b'\x13','Switch session');frames['switcher-keyboard']=p.snapshot();p.wait('First design session');p.send(b'\x1b','Ask Vell')
   p.send(b'/new\r','New conversation')
   p.send(b'Second design session\r','End of fixture.');p.wait('Ask Vell')
   button=locate('Sessions')[0];x,y=button['col']+1,button['row']+1
   p.send(f'\x1b[<0;{x};{y}M'.encode());p.send(f'\x1b[<0;{x};{y}m'.encode(),'Switch session')
   frames['switcher-mouse']=p.snapshot();p.send(b'First design session','First design session');p.send(b'\r','Ask Vell');p.wait('End of fixture.')
   assert len(server.requests)==2,'switching history replayed a request'
   p.resize(54,45);p.drain(.5);frames['markdown-narrow']=p.snapshot()
   assert any('End of fixture.' in r['text'] for r in locate('End of fixture.'))
   print('PASS real terminal: nested formatted Markdown, ordered and task markers, native session keyboard/mouse selection, no prompt replay, narrow resize')
  finally:p.close()
 (ROOT/'screenshots/chat-markdown-frames.json').write_text(json.dumps(frames))
finally:server.shutdown();server.server_close()
