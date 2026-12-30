#!/usr/bin/env python3
"""Package a manifest-verified Vell Runtime ZIP as a local, offline-installable npm tarball.

Never publishes, installs dependencies from the network or runs lifecycle scripts.
The input is the independently built/reviewed Runtime ZIP, not node_modules from
the developer's checkout. Reproducible archive with explicit dependency closure.
"""
from __future__ import annotations
import argparse, gzip, hashlib, io, json, os, pathlib, re, shutil, stat, subprocess, sys, tarfile, tempfile, zipfile

MAX_FILE = 32 * 1024 * 1024
MAX_TOTAL = 256 * 1024 * 1024
MAX_ENTRIES = 20_000

def sha(data): return hashlib.sha256(data).hexdigest()
def jsonbytes(value): return (json.dumps(value, indent=2, sort_keys=True)+"\n").encode()
def safe_name(name):
    p=pathlib.PurePosixPath(name)
    if (not name or name.startswith("/") or p.as_posix()!=name or
        any(x in ("",".","..") or re.search(r"[\\:\x00-\x1f\x7f]",x) for x in name.split("/"))):
        raise ValueError("Unsafe archive path")
    return name

def verified_runtime(source):
    with zipfile.ZipFile(source) as z:
        infos=z.infolist()
        if len(infos)>MAX_ENTRIES or sum(i.file_size for i in infos)>MAX_TOTAL:
            raise ValueError("Runtime archive exceeds bounds")
        files={}; seen=set()
        for entry in infos:
            name=safe_name(entry.filename)
            mode=entry.external_attr>>16
            if name.casefold() in seen or entry.is_dir() or (mode and stat.S_IFMT(mode) not in (0,stat.S_IFREG)) or entry.file_size>MAX_FILE:
                raise ValueError("Duplicate or nonregular runtime file: "+name)
            seen.add(name.casefold());files[name]=z.read(entry)
    manifest=files.pop("SHA256SUMS.txt",None)
    if not manifest: raise ValueError("Runtime manifest missing")
    expected={}
    for line in manifest.decode("utf8").splitlines():
        m=re.fullmatch(r"([0-9a-f]{64})  (.+)",line)
        if not m:raise ValueError("Invalid runtime manifest")
        name=safe_name(m[2])
        if name in expected:raise ValueError("Duplicate runtime manifest entry")
        expected[name]=m[1]
    if set(expected)!=set(files):raise ValueError("Runtime manifest coverage mismatch")
    for name,data in files.items():
        if sha(data)!=expected[name]:raise ValueError("Runtime hash mismatch: "+name)
    for name in ("launch.mjs","engine/dist/cli/main.js","engine/dist/cli/args.js","dist/vell.mjs",
                 "engine/package.json","DEPENDENCY-LOCK.json","SBOM.cdx.json","BUILD-PROVENANCE.json"):
        if name not in files:raise ValueError("Incomplete compiled runtime")
    if "package.json" in files:raise ValueError("Runtime already has a root package manifest; review packaging inputs")
    if not files["launch.mjs"].startswith(b"#!/usr/bin/env node\n"):
        raise ValueError("Executable Node launcher shebang missing")
    return files

def bundled_packages(files):
    engine=json.loads(files["engine/package.json"])
    version=engine["version"]
    if not re.fullmatch(r"\d+\.\d+\.\d+",version) or json.loads(files["BUILD-PROVENANCE.json"])["version"]!=version:
        raise ValueError("Invalid runtime version/provenance")
    records=json.loads(files["DEPENDENCY-LOCK.json"])["dependencies"]
    used={}
    for dep in records:
        if not dep.get("bundled"):continue
        loc=dep["location"]
        if (dep["lockfile"]!="package-lock.json" or dep.get("platformBound") or not loc.startswith("node_modules/") or
            loc in used or not re.fullmatch(r"sha512-[A-Za-z0-9+/]{86}==",dep.get("integrity","")) or
            not dep.get("url","").startswith("https://registry.npmjs.org/")):
            raise ValueError("Invalid bundled runtime dependency")
        manifest=json.loads(files[loc+"/package.json"])
        if (manifest.get("name"),manifest.get("version"),manifest.get("license"))!=(dep["name"],dep["version"],dep["license"]):
            raise ValueError("Bundled dependency manifest mismatch: "+loc)
        used[loc]=dep
    if not used:raise ValueError("Empty runtime dependency closure")
    # Every actual node_modules file must belong to a locked package; nested
    # installations are kept intact, not flattened to a different semver.
    for name in files:
        if name.startswith("node_modules/"):
            if not any(name.startswith(loc+"/") and not name[len(loc)+1:].startswith("node_modules/") for loc in used):
                raise ValueError("Unexpected runtime dependency file: "+name)
    top={}
    for loc,dep in used.items():
        if loc=="node_modules/"+dep["name"]:
            top[dep["name"]]=dep["version"]
    if not {"ink","react","marked","string-width"}.issubset(top):raise ValueError("Missing terminal dependency")
    # All top-level packages are exact pinned direct dependencies declared as
    # bundled. npm restores the nested closure from the archive, offline.
    return version,top,len(used)

def license_id(files):
    # Only claim MIT if this runtime contains the actual reviewed first-party
    # MIT license distributed with this release's source. Preserve all original
    # third-party notices regardless of first-party licensing.
    if "LICENSE" not in files:return "UNLICENSED"
    own=pathlib.Path(__file__).resolve().parents[1]/"LICENSE"
    if not own.is_file() or own.read_bytes()!=files["LICENSE"] or not files["LICENSE"].startswith(b"MIT License\n"):
        raise ValueError("Unrecognized first-party LICENSE; review npm metadata")
    return "MIT"

def make_archive(source,output):
    files=verified_runtime(source)
    version,top,closure_count=bundled_packages(files)
    package={"name":"@vell/cli","version":version,"private":True,
             "description":"Vell local-first terminal coding agent",
             "license":license_id(files),"type":"module","engines":{"node":">=22.18.0"},
             "bin":{"vell":"launch.mjs"},"dependencies":top,"bundleDependencies":sorted(top)}
    files["package.json"]=jsonbytes(package)
    files["SHA256SUMS.txt"]="".join(f"{sha(data)}  {name}\n" for name,data in sorted(files.items())).encode()
    destination=output/f"vell-cli-{version}.tgz"
    if destination.exists():raise ValueError("Refusing to replace existing tarball")
    output.mkdir(parents=True,exist_ok=True)
    fd,tmp=tempfile.mkstemp(prefix=".vell-npm-",suffix=".tmp",dir=output)
    try:
        with os.fdopen(fd,"wb") as raw, gzip.GzipFile(fileobj=raw,mode="wb",filename="",mtime=0,compresslevel=6) as gz,tarfile.open(fileobj=gz,mode="w|",format=tarfile.PAX_FORMAT) as tar:
            for name,data in sorted(files.items()):
                info=tarfile.TarInfo("package/"+name);info.size=len(data);info.mtime=0;info.uid=0;info.gid=0
                info.mode=0o755 if name in ("launch.mjs","vell") else 0o644
                tar.addfile(info,io.BytesIO(data))
        os.replace(tmp,destination)
    finally:
        if os.path.exists(tmp):os.unlink(tmp)
    return destination,version,closure_count,sha(destination.read_bytes())

def run(args,env,cwd,timeout=90):
    r=subprocess.run(args,cwd=cwd,env=env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,timeout=timeout)
    if r.returncode:raise RuntimeError("Isolated npm smoke failed: "+str(args[0])+"\n"+r.stdout[-4000:])
    return r.stdout

def pty_smoke(command,env,cwd):
    if not sys.platform.startswith("linux"):return "not run: Linux PTY fixture only"
    import errno,fcntl,pty,select,struct,termios,time
    fixture={**env,"TERM":"xterm-256color","VELL_PROVIDER":"custom","VELL_MODEL":"fixture-model",
             "VELL_BASE_URL":"http://127.0.0.1:1/v1","VELL_API_KEY":"fixture-only","VELL_REDUCED_MOTION":"1",
             "VELL_STATE_DIR":str(cwd/"state")}
    master,slave=pty.openpty();fcntl.ioctl(slave,termios.TIOCSWINSZ,struct.pack("HHHH",35,100,0,0))
    proc=subprocess.Popen([str(command),"--cwd",str(cwd),"--no-save"],stdin=slave,stdout=slave,stderr=slave,cwd=cwd,env=fixture,start_new_session=True)
    os.close(slave);data=bytearray();sent=False;ok=False
    try:
        deadline=time.monotonic()+15
        while time.monotonic()<deadline and proc.poll() is None:
            if not select.select([master],[],[],.2)[0]:continue
            try:part=os.read(master,65536)
            except OSError as e:
                if e.errno==errno.EIO:break
                raise
            if not part:break
            data.extend(part)
            if len(data)>2*1024*1024:break
            if not sent and b"Ask Vell" in data and b"fixture-model" in data:
                os.write(master,b"NpmGlobalSmoke");sent=True
            if sent and b"NpmGlobalSmoke" in data:ok=True;break
    finally:
        if proc.poll() is None:
            os.killpg(proc.pid,15)
            try:proc.wait(timeout=3)
            except subprocess.TimeoutExpired:os.killpg(proc.pid,9);proc.wait(timeout=3)
        os.close(master)
    if not ok:raise RuntimeError("Installed global vell TUI composer/input unavailable")
    return "PASS: global vell command renders real TUI and accepts input without model call"

def smoke(archive,version):
    with tempfile.TemporaryDirectory(prefix="vell-npm-install-") as temp:
        root=pathlib.Path(temp);home=root/"home";home.mkdir();prefix=root/"prefix";cache=root/"empty-cache";workspace=root/"workspace";workspace.mkdir()
        user=root/"empty-user-npmrc";user.write_text("");globalrc=root/"empty-global-npmrc";globalrc.write_text("")
        npm=shutil.which("npm")
        if not npm:raise RuntimeError("npm required")
        env={"PATH":os.environ["PATH"],"HOME":str(home),"USERPROFILE":str(home),
             "npm_config_userconfig":str(user),"npm_config_globalconfig":str(globalrc),"npm_config_cache":str(cache),
             "npm_config_registry":"http://127.0.0.1:1/","npm_config_offline":"true","npm_config_ignore_scripts":"true",
             "npm_config_audit":"false","npm_config_fund":"false","npm_config_update_notifier":"false"}
        if os.name=="nt":
            for key in ("SYSTEMROOT","WINDIR","COMSPEC","PATHEXT","TEMP","TMP"):
                if key in os.environ:env[key]=os.environ[key]
        flags=["--global","--prefix",str(prefix),"--offline","--ignore-scripts","--no-audit","--no-fund"]
        run([npm,"install",*flags,str(archive.resolve())],env,workspace)
        command=prefix/("vell.cmd" if os.name=="nt" else "bin/vell")
        installed=prefix/("node_modules/@vell/cli" if os.name=="nt" else "lib/node_modules/@vell/cli")
        if not command.exists() or not installed.is_dir():raise RuntimeError("npm did not produce global command or package")
        # npm may add its own links/shims. Every delivered artifact and locked
        # runtime file must nevertheless remain byte-identical in the installed
        # package, not silently re-resolved to another dependency version.
        installed_manifest=(installed/"SHA256SUMS.txt").read_text()
        with tarfile.open(archive,"r:gz") as tar:
            manifest=tar.extractfile("package/SHA256SUMS.txt").read().decode()
        if installed_manifest!=manifest:raise RuntimeError("Installed package manifest changed")
        checked=0
        for line in manifest.splitlines():
            digest,name=line.split("  ",1)
            target=installed/safe_name(name)
            if not target.is_file() or sha(target.read_bytes())!=digest:raise RuntimeError("Installed file changed: "+name)
            checked+=1
        for args,expect in [(["--version"],"vell "+version),(["help","external"],"vell external"),(["--json","version"],version),(["doctor"],"Vell")]:
            out=run([str(command),*args],env,workspace)
            if expect.lower() not in out.lower():raise RuntimeError("Unexpected installed command result: "+str(args))
        terminal=pty_smoke(command,env,workspace)
        sentinel=home/"saved-user-state";sentinel.write_text("keep")
        run([npm,"uninstall",*flags,"@vell/cli"],env,workspace)
        if command.exists() or installed.exists() or sentinel.read_text()!="keep":raise RuntimeError("npm uninstall failed to preserve user state or remove installed launcher")
        return f"PASS: empty-cache offline npm global install; {checked} byte-identical runtime files; real version/help/JSON/doctor; "+terminal+"; global uninstall preserved user state"

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("runtime_zip",type=pathlib.Path)
    parser.add_argument("--output",required=True,type=pathlib.Path)
    args=parser.parse_args()
    destination,version,count,digest=make_archive(args.runtime_zip,args.output)
    try:
        evidence=smoke(destination,version)
    except BaseException:
        destination.unlink(missing_ok=True)
        raise
    print(f"{digest}  {destination.name}\nBundled {count} locked runtime packages; no registry publication.\n{evidence}")
if __name__=="__main__":main()
