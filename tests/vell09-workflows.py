"""Actual terminal tests for local dependency inspection, verification and durable goal execution."""
import pathlib,runpy,http.server,threading,tempfile,os,json,subprocess
root=pathlib.Path(__file__).resolve().parents[1]
old=runpy.run_path(str(root/"tests/vell08-ui.py"));PTY=old["PTY"];Fixture=old["Fixture"]
server=http.server.ThreadingHTTPServer(("127.0.0.1",0),Fixture);server.requests=[]
threading.Thread(target=server.serve_forever,daemon=True).start();frames={}
try:
 with tempfile.TemporaryDirectory(prefix="vell09-workflow-") as td:
  project=pathlib.Path(td)/"project";project.mkdir();(project/"src").mkdir()
  (project/"src"/"main.ts").write_text('import {value} from "./helper";\nexport const answer=value;\n')
  (project/"src"/"helper.ts").write_text("export const value=42;\n")
  (project/"package.json").write_text(json.dumps({"name":"fixture","scripts":{"test":"node -e \"console.log('ACTUAL_TEST_PASS')\""}}))
  workflow={"version":1,"title":"Fixture verification goal","objective":"Validate the existing source with a real check.","acceptance":["The local check exits zero."],"stages":[{"id":"inspect","title":"Inspect existing source","task":"Inspect and report on source.","mode":"read-only"},{"id":"verify","title":"Verify expected source","task":"Report the required check without making unnecessary changes.","mode":"code","dependsOn":["inspect"],"verify":[["node","-e","const fs=require('fs'); if(!fs.readFileSync('src/helper.ts','utf8').includes('42')) process.exit(1); console.log('GOAL_CHECK_PASS')"]]}]}
  (project/"workflow.json").write_text(json.dumps(workflow))
  env={k:v for k,v in os.environ.items() if "API_KEY" not in k and not k.startswith("VELL_")}
  env.update(VELL_PROVIDER="custom",VELL_MODEL="fixture-coder",VELL_BASE_URL=f"http://127.0.0.1:{server.server_port}/v1",VELL_API_KEY="fixture-only",VELL_STATE_DIR=str(pathlib.Path(td)/"state"),VELL_STREAM="0",TERM="xterm-256color",COLORTERM="truecolor")
  p=PTY(project,env)
  def allow(marker=None):
   for _ in range(12):p.send(b"\x1b[6~")
   p.send(b"y",marker)
  try:
   p.wait("Ask Vell");p.send(b"/dependencies src/main.ts\r","Dependencies");p.drain(.5);frames["dependencies"]=p.snapshot()
   assert b"src/helper.ts" in p.b and len(server.requests)==0
   p.send(b"\x1b","Tool activity");p.send(b"\x1b","Ask Vell")
   p.send(b"/verify test\r","Run verification");frames["verify-approval"]=p.snapshot()
   allow("Verification passed");p.wait("Ask Vell");frames["verify-result"]=p.snapshot()
   assert len(server.requests)==0
   p.send(b"/review inspect verification\r","Start independent read-only reviewer")
   allow("Independent reviewer");p.wait("Ask Vell");frames["review-result"]=p.snapshot()
   assert len(server.requests)>0
   p.send(b"/goals import workflow.json\r","Save imported workflow");allow("Workflow saved")
   listed=subprocess.check_output(["node",str(root/"launch.mjs"),"--cwd",str(project),"goals","list"],cwd=root,env=env,text=True)
   gid=listed.strip().split(" · ")[0];assert len(gid)==8,listed
   p.send(("/goals run "+gid+"\r").encode(),"Run persistent goal");frames["goal-approval"]=p.snapshot()
   allow("Run stage: Inspect")
   allow("Run stage: Verify")
   allow("Execute declared verification")
   allow("Goal");p.wait("Ask Vell");frames["goal-completed"]=p.snapshot()
   listed=subprocess.check_output(["node",str(root/"launch.mjs"),"--cwd",str(project),"goals","list"],cwd=root,env=env,text=True)
   assert "completed" in listed,listed
   assert (project/"src"/"helper.ts").read_text()=="export const value=42;\n"
   print("PASS actual terminal local dependency inspector, verified npm test, approved independent reviewer, imported durable DAG, actual approved independent check and persisted completed goal")
  finally:p.close()
 (root/"screenshots/ui09-workflow-frames.json").write_text(json.dumps(frames))
finally:server.shutdown();server.server_close()
