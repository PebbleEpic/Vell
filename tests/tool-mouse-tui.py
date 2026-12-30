"""Real Linux PTY mouse hit-testing via xterm replay and SGR events.
No Windows/vendor claims. Click is read-only; keyboard and approval safe."""
import runpy,os,pathlib,tempfile,json,http.server,threading,subprocess
helpers=runpy.run_path(str(pathlib.Path(__file__).with_name('vell08-ui.py')))
PTY,Fixture,ROOT=(helpers[n] for n in ('PTY','Fixture','ROOT'))
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Fixture);server.requests=[]
threading.Thread(target=server.serve_forever,daemon=True).start()
frames={}
try:
 with tempfile.TemporaryDirectory(prefix='vell-mouse-') as td:
  root=pathlib.Path(td);project=root/'project';project.mkdir();(project/'hello.txt').write_text('hello world\n')
  env={k:v for k,v in os.environ.items() if 'API_KEY' not in k and not k.startswith('VELL_')}
  env.update(VELL_PROVIDER='custom',VELL_MODEL='fixture-coder',VELL_BASE_URL=f'http://127.0.0.1:{server.server_port}/v1',VELL_API_KEY='fixture-only',VELL_STATE_DIR=str(root/'state'),VELL_STREAM='0',TERM='xterm-256color',COLORTERM='truecolor',VELL_MOUSE='1')
  p=PTY(project,env,args=('--no-save',),cols=110,rows=45)
  def locate(needle):
   f=root/'frame.json';f.write_text(json.dumps(p.snapshot()))
   matches=json.loads(subprocess.check_output(['node','v08-locate.cjs',str(f),needle],cwd=ROOT/'tests/visual-renderer',text=True))
   return matches
  def click(x,y,marker=None):
   p.send(f'\x1b[<0;{x+1};{y+1}M'.encode())
   p.send(f'\x1b[<0;{x+1};{y+1}m'.encode(),marker)
  try:
   p.wait('Ask Vell');assert b'\x1b[?1000h' in p.b and b'\x1b[?1006h' in p.b
   p.send(b'Read greeting\r','Review access');p.send(b'y','Update verified against the tool result');p.wait('Tool details');p.drain(.5)
   row=next(r for r in locate('hello.txt') if 'Read' in r['text'] and '✓' in r['text'])
   frames['tool-click-before']=p.snapshot()
   # A release without matching press must do nothing.
   p.send(f'\x1b[<0;{row["col"]+1};{row["row"]+1}m'.encode())
   assert 'Tool details' in ' '.join(r['text'] for r in locate('Tool details'))
   click(row['col'],row['row'],'Arguments');p.wait('Result');frames['tool-click-open']=p.snapshot()
   assert any('hello world' in r['text'] for r in locate('hello world'))
   p.send(b'\x1b','Tool activity');p.send(b'\r','Arguments');frames['tool-keyboard-open']=p.snapshot()
   p.send(b'\x1b','Tool activity');p.send(b'\x1b','Ask Vell')
   p.resize(75,30);p.drain(.6)
   row=next(r for r in locate('hello.txt') if 'Read' in r['text'] and '✓' in r['text'])
   click(row['col'],row['row'],'Arguments');frames['tool-click-resized']=p.snapshot()
   p.send(b'\x1b','Tool activity');p.send(b'\x1b','Ask Vell')
   p.send(b'Edit greeting\r','Keep unchanged');before=len(server.requests)
   click(15,10);assert (project/'hello.txt').read_text()=='hello world\n' and len(server.requests)==before
   p.send(b'n','Ask Vell');assert (project/'hello.txt').read_text()=='hello world\n'
   print('PASS actual Linux PTY SGR click -> tool inspector before/after resize, keyboard fallback, unmatched release and approval clicks ignored')
  finally:p.close()
 (ROOT/'screenshots/tool-mouse-frames.json').write_text(json.dumps(frames))
finally:server.shutdown();server.server_close()
