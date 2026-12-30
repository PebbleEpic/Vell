"""Real POSIX PTY checks of the public command launcher, not mocked approval callbacks."""
import fcntl, http.server, json, os, pathlib, pty, select, signal, struct, subprocess, tempfile, termios, threading, time

ROOT=pathlib.Path(__file__).resolve().parents[1]
LAUNCH=ROOT/"launch.mjs"
class Fixture(http.server.BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def do_POST(self):
        self.server.requests.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        data=json.dumps({"choices":[{"finish_reason":"stop","message":{"content":"Unexpected fixture request"}}],"usage":{"prompt_tokens":1,"completion_tokens":1}}).encode()
        self.send_response(200);self.send_header("Content-Type","application/json");self.send_header("Content-Length",str(len(data)));self.end_headers();self.wfile.write(data)
class Terminal:
    def __init__(self,project,env,*args):
        self.master,slave=pty.openpty();fcntl.ioctl(slave,termios.TIOCSWINSZ,struct.pack("HHHH",35,110,0,0))
        self.child=subprocess.Popen(["node",str(LAUNCH),"--cwd",str(project),*args],cwd=ROOT,env=env,stdin=slave,stdout=slave,stderr=slave)
        os.close(slave);self.output=bytearray()
    def drain(self,seconds=.1):
        stop=time.monotonic()+seconds
        while time.monotonic()<stop and select.select([self.master],[],[],max(0,stop-time.monotonic()))[0]:
            try:data=os.read(self.master,65536)
            except OSError:break
            if not data:break
            self.output.extend(data)
    def wait(self,marker,seconds=8):
        end=time.monotonic()+seconds
        while marker.encode() not in self.output:
            self.drain(.15)
            if time.monotonic()>end or self.child.poll() is not None:
                self.drain(.2);assert marker.encode() in self.output,(marker,self.child.poll(),self.text[-3000:])
        self.drain(.1)
    @property
    def text(self):return self.output.decode("utf8",errors="replace")
    def answer(self,yes):self.wait("Allow once?");os.write(self.master,b"y\r" if yes else b"n\r")
    def finish(self,expected=None):
        end=time.monotonic()+12
        while self.child.poll() is None:
            self.drain(.15)
            if time.monotonic()>end:raise AssertionError("CLI did not finish: "+self.text[-3000:])
        self.drain(.3)
        if expected is not None:assert self.child.returncode==expected,(self.child.returncode,self.text[-3000:])
        return self.child.returncode,self.text
    def close(self):
        if self.child.poll() is None:self.child.kill();self.child.wait(timeout=3)
        os.close(self.master)
def main():
    server=http.server.ThreadingHTTPServer(("127.0.0.1",0),Fixture);server.requests=[]
    threading.Thread(target=server.serve_forever,daemon=True).start()
    try:
        with tempfile.TemporaryDirectory(prefix="vell-cli-approval-") as td:
            base=pathlib.Path(td);project=base/"project";project.mkdir();home=base/"home";home.mkdir()
            keep={"PATH","SYSTEMROOT","WINDIR","COMSPEC","PATHEXT","TEMP","TMP","TMPDIR","LANG","LC_ALL","NUMBER_OF_PROCESSORS"}
            env={k:v for k,v in os.environ.items() if k.upper() in keep}
            env.update(HOME=str(home),USERPROFILE=str(home),VELL_STATE_DIR=str(base/"state"),VELL_EXTERNAL_STATE_DIR=str(base/"external"),VELL_MCP_CONFIG_DIR=str(base/"mcp"),VELL_GOAL_DIR=str(base/"goals"),VELL_PROVIDER="custom",VELL_MODEL="fixture-model",VELL_BASE_URL=f"http://127.0.0.1:{server.server_port}/v1",VELL_API_KEY="cli-audit-provider-key-not-real",VELL_STREAM="0",TERM="xterm-256color",NO_COLOR="1")
            def cli(*args):
                return subprocess.run(["node",str(LAUNCH),"--cwd",str(project),*args],env=env,cwd=ROOT,text=True,capture_output=True,timeout=10)
            def git(*args):
                return subprocess.check_output(["git","-c","user.name=Audit Fixture","-c","user.email=fixture@example.com","-c","commit.gpgsign=false",*args],cwd=project,env=env,text=True,stderr=subprocess.STDOUT)
            def reviewed(args,title,yes,expected,marker):
                t=Terminal(project,env,*args)
                try:
                    t.wait(title);t.answer(yes);_,out=t.finish(expected);assert marker in out,(args,out[-3000:]);return out
                finally:t.close()
            (project/"package.json").write_text(json.dumps({"name":"approval-fixture","scripts":{"test":"node audit-check.cjs"}}))
            (project/"audit-check.cjs").write_text("require('node:fs').writeFileSync('verified.txt','observed');console.log('VERIFIED_ACTUAL_OUTPUT');")
            reviewed(["--no-save","verify","test"],"Run verification",False,2,"denied")
            assert not (project/"verified.txt").exists()
            reviewed(["verify","test"],"Run verification",True,0,"VERIFIED_ACTUAL_OUTPUT")
            assert (project/"verified.txt").read_text()=="observed"
            latest=cli("verify","latest");assert latest.returncode==0 and "Verification passed" in latest.stdout
            print("PASS real CLI verification declined and approved, actual output and saved passing evidence")
            (project/"audit-check.cjs").write_text("console.log('CANCEL_CHECK_STARTED');setTimeout(()=>require('node:fs').writeFileSync('late-effect.txt','unexpected'),10000);")
            t=Terminal(project,env,"verify","test")
            try:
                t.wait("Run verification");t.answer(True);t.wait("CANCEL_CHECK_STARTED");t.child.send_signal(signal.SIGINT)
                _,out=t.finish(1);assert "cancelled" in out,out
            finally:t.close()
            assert not (project/"late-effect.txt").exists()
            latest=cli("verify","latest");assert latest.returncode==0 and "Verification cancelled" in latest.stdout
            print("PASS real SIGINT stops verification and preserves cancelled report; no late marker")
            # Commit only files intentionally created for the disposable fixture.
            git("init","-q","-b","main");git("config","--local","user.name","Audit Fixture");git("config","--local","user.email","fixture@example.com");git("add","package.json","audit-check.cjs");git("commit","-qm","baseline")
            (project/"verified.txt").unlink()
            (project/"audit-check.cjs").write_text("console.log('New checkpoint content');\n")
            reviewed(["git","stage","audit-check.cjs"],"Stage file",False,2,"denied")
            assert not git("diff","--cached","--name-only").strip()
            reviewed(["git","stage","audit-check.cjs"],"Stage file",True,0,"Staged audit-check.cjs")
            assert git("diff","--cached","--name-only").strip()=="audit-check.cjs"
            reviewed(["git","unstage","audit-check.cjs"],"Unstage file",True,0,"Unstaged audit-check.cjs")
            assert not git("diff","--cached","--name-only").strip()
            reviewed(["git","stage","audit-check.cjs"],"Stage file",True,0,"Staged")
            reviewed(["git","commit","actual reviewed fixture commit"],"Create local commit",False,2,"denied")
            assert git("log","-1","--format=%s").strip()=="baseline"
            reviewed(["git","commit","actual reviewed fixture commit"],"Create local commit",True,0,"Created local commit")
            assert git("log","-1","--format=%s").strip()=="actual reviewed fixture commit"
            reviewed(["git","branch-create","audit-branch"],"Create local branch",True,0,"Created branch")
            reviewed(["git","branch-switch","audit-branch"],"Switch local branch",False,2,"denied")
            assert git("branch","--show-current").strip()=="main"
            reviewed(["git","branch-switch","audit-branch"],"Switch local branch",True,0,"Switched to")
            assert git("branch","--show-current").strip()=="audit-branch"
            print("PASS real CLI Git stage/unstage/commit/branch operations review boundaries and actual index/HEAD evidence")
            # Explicit review of model/network work is declined before any request.
            reviewed(["review","Audit fixture"],"Start independent read-only reviewer",False,2,"not approved")
            goal=reviewed(["goals","start","Inspect harmless fixture"],"Run persistent goal",False,1,"approval declined")
            assert "Goal created" in goal and "paused" in cli("goals","list").stdout
            reviewed(["compare","run","Inspect harmless fixture"],"Run two competing implementations",False,1,"Comparison denied")
            team={"version":1,"concurrency":1,"deadlineMs":5000,"jobs":[{"id":"read","executor":"native","provider":"custom","model":"fixture-model","role":"explorer","task":"Inspect local fixture"}]}
            (project/"team.json").write_text(json.dumps(team))
            reviewed(["teams","run","team.json"],"Run team graph",False,1,"Allow once?")
            assert len(server.requests)==0,server.requests
            print("PASS real CLI decline prevents reviewer, durable goal, isolated comparison and mixed team provider requests")
            # Even a genuine PTY must not turn --json into a hidden approval path.
            t=Terminal(project,env,"--json","chat")
            try:
                _,out=t.finish(1);assert "cannot use --json" in out,out
            finally:t.close()
            print("PASS actual PTY rejects interactive chat in JSON mode")
    finally:server.shutdown();server.server_close()
if __name__=="__main__":main()
