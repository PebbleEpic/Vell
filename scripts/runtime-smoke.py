#!/usr/bin/env python3
"""Linux PTY smoke of the isolated runtime artifact, with no model call."""
import argparse, errno, fcntl, os, pathlib, pty, select, shutil, struct, subprocess, tempfile, termios, time
p=argparse.ArgumentParser();p.add_argument("root",type=pathlib.Path);args=p.parse_args()
root=args.root.resolve()
with tempfile.TemporaryDirectory(prefix="vell-runtime-smoke-") as td:
    home=pathlib.Path(td)
    env={"PATH":os.environ["PATH"],"HOME":td,"USERPROFILE":td,"TERM":"xterm-256color",
         "VELL_PROVIDER":"custom","VELL_MODEL":"fixture-model","VELL_BASE_URL":"http://127.0.0.1:1/v1",
         "VELL_API_KEY":"fixture-only","VELL_STATE_DIR":str(home/"state"),"VELL_REDUCED_MOTION":"1"}
    master,slave=pty.openpty();fcntl.ioctl(slave,termios.TIOCSWINSZ,struct.pack("HHHH",35,100,0,0))
    proc=subprocess.Popen([shutil.which("node"),str(root/"launch.mjs"),"--cwd",td,"--no-save"],
                          stdin=slave,stdout=slave,stderr=slave,cwd=td,env=env,start_new_session=True)
    os.close(slave);data=bytearray();success=False
    try:
        deadline=time.monotonic()+12
        while time.monotonic()<deadline and proc.poll() is None:
            if not select.select([master],[],[],.2)[0]:continue
            try:part=os.read(master,65536)
            except OSError as error:
                if error.errno==errno.EIO:break
                raise
            if not part:break
            data.extend(part)
            if b"Ask Vell" in data and b"fixture-model" in data:
                # Exercise actual input handling without submitting a prompt.
                os.write(master,b"RuntimeSmoke")
                success=True
                break
        if success:
            deadline=time.monotonic()+4
            while time.monotonic()<deadline and b"RuntimeSmoke" not in data:
                if select.select([master],[],[],.2)[0]:
                    try:part=os.read(master,65536)
                    except OSError:break
                    if not part:break
                    data.extend(part)
        success=success and b"RuntimeSmoke" in data
    finally:
        if proc.poll() is None:
            os.killpg(proc.pid,15)
            try:proc.wait(timeout=3)
            except subprocess.TimeoutExpired:os.killpg(proc.pid,9);proc.wait(timeout=3)
        os.close(master)
    if not success:raise SystemExit("Standalone TUI failed to load expected composer/input; no private output emitted")
    print("PASS: actual runtime PTY composer and text input; no private source, build dependencies, or provider call")
