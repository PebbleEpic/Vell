"""Actual terminal test of the Vell filename index and search integration."""
import pathlib,runpy,http.server,threading,tempfile,os,json
root=pathlib.Path(__file__).resolve().parents[1]
old=runpy.run_path(str(root/"tests/vell08-ui.py"));PTY=old["PTY"];Fixture=old["Fixture"]
server=http.server.ThreadingHTTPServer(("127.0.0.1",0),Fixture);server.requests=[]
threading.Thread(target=server.serve_forever,daemon=True).start();frames={}
try:
 with tempfile.TemporaryDirectory(prefix="vell09-files-") as td:
  project=pathlib.Path(td)/"project";project.mkdir()
  (project/"src"/"deep").mkdir(parents=True);(project/"docs").mkdir()
  (project/"src"/"deep"/"IdentityCheck.ts").write_text("export const audited = 'ATTACHMENT_SENTINEL_42';\n")
  (project/"src"/"ImageCache.ts").write_text("export const other = true;\n")
  (project/"docs"/"release notes.md").write_text("RELEASE_NOTE_FIXTURE\n")
  (project/".env").write_text("SECRET_MUST_NEVER_APPEAR\n")
  (project/"secrets").mkdir();(project/"secrets"/"hidden.txt").write_text("hidden")
  (project/"node_modules").mkdir();(project/"node_modules"/"private.js").write_text("hidden")
  env={k:v for k,v in os.environ.items() if "API_KEY" not in k and not k.startswith("VELL_")}
  env.update(VELL_PROVIDER="custom",VELL_MODEL="fixture-coder",VELL_BASE_URL=f"http://127.0.0.1:{server.server_port}/v1",VELL_API_KEY="fixture-only",VELL_STATE_DIR=str(pathlib.Path(td)/"state"),VELL_STREAM="0",TERM="xterm-256color",COLORTERM="truecolor",VELL_CONTEXT_WINDOW="32000",VELL_CONTEXT_OUTPUT_RESERVE="3000")
  env.pop("NO_COLOR",None)
  p=PTY(project,env)
  try:
   p.wait("Ask Vell");frames["welcome"]=p.snapshot()
   # Fuzzy matching in a nested directory even though the typed query is not a path prefix.
   p.send(b"Explain @IdCh");p.send(b"\t","Find a file");p.wait("IdentityCheck.ts")
   frames["search-nested"]=p.snapshot();assert len(server.requests)==0 and b".env" not in p.b
   p.send(b"\r");p.send(b"\r","Ask Vell")
   assert server.requests[-1]["messages"][-1]["content"]=="Explain @src/deep/IdentityCheck.ts"
   assert not any("ATTACHMENT_SENTINEL" in str(m["content"]) for m in server.requests[-1]["messages"])
   # Local primary mention never reads/sends the selected file; actual context is opt-in.
   count=len(server.requests)
   p.send(b"\x10","Find a file");p.send(b"IdCh");p.send(b"\t","Attach project context");frames["attach-approval"]=p.snapshot()
   p.send(b"n","Context attachment denied");assert len(server.requests)==count
   p.send(b"\x10","Find a file");p.send(b"IdCh");p.send(b"\t","Attach project context")
   for _ in range(5):p.send(b"\x1b[6~")
   p.send(b"y","Attached src/deep/IdentityCheck.ts");assert len(server.requests)==count
   p.send(b" Review the approved file.\r","Ask Vell")
   body=server.requests[-1]["messages"]
   assert any(m["role"]=="user" and "User-approved untrusted project reference src/deep/IdentityCheck.ts" in m["content"] and "ATTACHMENT_SENTINEL_42" in m["content"] for m in body)
   assert not any("SECRET_MUST_NEVER_APPEAR" in str(m["content"]) for m in body)
   frames["attachment-complete"]=p.snapshot()
   # Ctrl+R selects previous submitted user prompts, not the actual attached file text.
   count=len(server.requests)
   p.send(b"\x12","Recall a prompt");p.send(b"Explain")
   frames["prompt-history"]=p.snapshot()
   p.send(b"\r");assert len(server.requests)==count
   p.send(b"\r","Ask Vell");assert server.requests[-1]["messages"][-1]["content"]=="Explain @src/deep/IdentityCheck.ts"
   # Spaces stay quoted; picker cancel preserves a draft.
   p.send(b"Review");p.send(b"\x10","Find a file");p.send(b"release notes");frames["file-spaces"]=p.snapshot()
   p.send(b"\r");p.send(b"\r","Ask Vell")
   assert server.requests[-1]["messages"][-1]["content"]=='Review @"docs/release notes.md"'
   p.send(b"Keep my draft");p.send(b"\x10","Find a file");p.send(b"\x1b");p.send(b"\r","Ask Vell")
   assert server.requests[-1]["messages"][-1]["content"]=="Keep my draft"
   p.resize(60,24);p.send(b"\x10","Find a file");p.send(b"IdCh");frames["files-narrow"]=p.snapshot()
   print("PASS actual Vell fuzzy nested search, no implicit file read or network, reviewed attachment denial/approval, exact provider context, history draft recall, spaced path quoting, cancellation, narrow terminal")
  finally:p.close()
 (root/"screenshots/ui09-frames.json").write_text(json.dumps(frames))
finally:server.shutdown();server.server_close()
