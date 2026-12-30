"""Real POSIX PTY test: approved terminal handoff launches fixture with zero argv.
Run after engine build. No real account, network, installed agent or user state.
"""
import os, pathlib, tempfile, subprocess, sys, pty, select, time
ROOT=pathlib.Path(__file__).resolve().parents[1]
ENTRY=ROOT/"engine/dist/cli/main.js"
def audit(app,command):
 with tempfile.TemporaryDirectory(prefix="vell-standalone-audit-") as folder:
    root=pathlib.Path(folder); project=root/"project"; home=root/"home"; binary=home/".local/bin"/command; marker=root/"fixture-ran"
    project.mkdir(); binary.parent.mkdir(parents=True)
    binary.write_text("#!"+sys.executable+"\nimport os,sys,pathlib\n"
        +"assert len(sys.argv)==1\nassert 'OPENAI_API_KEY' not in os.environ\nassert 'VELL_API_KEY' not in os.environ\n"
        +"assert os.getcwd()=="+repr(str(project))+"\npathlib.Path("+repr(str(marker))+").write_text('approved')\nprint('STANDALONE_FIXTURE_READY',flush=True)\n")
    binary.chmod(0o700)
    env={**os.environ,"PATH":str(binary.parent)+os.pathsep+os.environ["PATH"],"HOME":str(home),"OPENAI_API_KEY":"test-fake-secret","VELL_API_KEY":"test-fake-secret","NO_COLOR":"1"}
    argv=["node",str(ENTRY),"--cwd",str(project),"external","open",app,str(binary)]
    noninteractive=subprocess.run(argv,env=env,capture_output=True,text=True,timeout=15)
    assert noninteractive.returncode!=0 and not marker.exists(),noninteractive
    jsonmode=subprocess.run(argv+["--json"],env=env,capture_output=True,text=True,timeout=15)
    assert jsonmode.returncode!=0 and not marker.exists(),jsonmode
    def run(choice):
        master,slave=pty.openpty(); proc=subprocess.Popen(argv,env=env,stdin=slave,stdout=slave,stderr=slave,close_fds=True);os.close(slave)
        out=b""; sent=False; timeout=time.monotonic()+15
        try:
            while time.monotonic()<timeout:
                if select.select([master],[],[],.1)[0]:
                    try:data=os.read(master,65536)
                    except OSError:break
                    if not data:break
                    out+=data
                if not sent and b"Allow once?" in out:
                    os.write(master,choice.encode()+b"\n");sent=True
                if proc.poll() is not None:break
            code=proc.wait(timeout=2)
            assert sent,out
            return code,out
        finally:
            if proc.poll() is None:proc.kill();proc.wait()
            os.close(master)
    code,out=run("n")
    assert code!=0 and not marker.exists(),out
    code,out=run("y")
    assert code==0 and marker.read_text()=="approved",out
    assert b"STANDALONE_FIXTURE_READY" in out and b"test-fake-secret" not in out,out
    print("PASS "+app+": headless/JSON refusal, interactive denial, approved no-argv standalone spawn, workspace and credential isolation")

for app,command in [("antigravity","agy"),("cursor","cursor-agent"),("aider","aider"),("amp","amp"),("qwen","qwen"),("kiro","kiro-cli")]:
 audit(app,command)
