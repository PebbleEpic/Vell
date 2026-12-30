#!/usr/bin/env python3
"""Build platform installers from an exact, separately authenticated Runtime ZIP.

No network, executable dependency hooks, or installation is performed by this
builder. Optional native package tools are used only on the supported host.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parent.parent
MAX_FILE = 32*1024*1024
MAX_TOTAL = 512*1024*1024
MAX_FILES = 20000
EPOCH = (2020, 1, 1, 0, 0, 0)

def digest(data):
    return hashlib.sha256(data).hexdigest()

def safe_name(name):
    p=PurePosixPath(name)
    if not name or str(p)!=name or p.is_absolute() or any(
        x in ("",".","..") or re.search(r'[\\:<>"|?*\x00-\x1f]',x) or x.endswith(("."," ")) or
        re.fullmatch(r'(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?',x,re.I)
        for x in p.parts
    ): raise ValueError("Unsafe archive path")
    return p

def read_runtime(archive, expected):
    if not re.fullmatch(r"[a-fA-F0-9]{64}",expected): raise ValueError("Expected SHA256 is required")
    if archive.stat().st_size>MAX_TOTAL: raise ValueError("Archive too large")
    if digest(archive.read_bytes())!=expected.lower(): raise ValueError("Runtime archive digest mismatch")
    files={}; seen=set(); total=0
    with zipfile.ZipFile(archive) as source:
        if len(source.infolist())>MAX_FILES: raise ValueError("Too many runtime entries")
        for info in source.infolist():
            name=str(safe_name(info.filename))
            mode=info.external_attr>>16
            if info.is_dir() or stat.S_IFMT(mode) not in (0,stat.S_IFREG) or info.file_size>MAX_FILE or name.casefold() in seen:
                raise ValueError("Non-regular, duplicate or oversized runtime entry")
            total+=info.file_size
            if total>MAX_TOTAL: raise ValueError("Runtime exceeds unpacked size limit")
            seen.add(name.casefold())
            files[name]=source.read(info)
    declared={}
    for line in files["SHA256SUMS.txt"].decode("utf-8").splitlines():
        m=re.fullmatch(r"([a-f0-9]{64})  (.+)",line)
        if not m: raise ValueError("Malformed runtime manifest")
        key=str(safe_name(m[2]))
        if key in declared or key=="SHA256SUMS.txt": raise ValueError("Duplicate manifest entry")
        declared[key]=m[1]
    if set(declared)!=set(files)-{"SHA256SUMS.txt"} or any(digest(files[k])!=v for k,v in declared.items()):
        raise ValueError("Runtime contents differ from its manifest")
    version=json.loads(files["engine/package.json"])["version"]
    if not re.fullmatch(r'\d+\.\d+\.\d+',version): raise ValueError("Invalid runtime version")
    for name in ("launch.mjs","dist/vell.mjs","engine/dist/cli/args.js","scripts/install.mjs"):
        if name not in files: raise ValueError("Incomplete runtime")
    return files,version

def write_tree(root, files):
    for name,data in files.items():
        p=root/safe_name(name)
        p.parent.mkdir(parents=True,exist_ok=True)
        p.write_bytes(data)
        p.chmod(0o755 if name=="vell" else 0o644)

def zip_setup(output,files):
    setup={
        "install-vell.mjs":(ROOT/"scripts/platform-install.mjs").read_bytes(),
        "Install-Vell.cmd":b'@echo off\r\nsetlocal DisableDelayedExpansion\r\nwhere.exe node.exe >nul 2>nul || (\r\n  echo Install Node.js 22.18 or newer first.\r\n  exit /b 1\r\n)\r\nnode.exe "%~dp0install-vell.mjs" %*\r\nexit /b %errorlevel%\r\n',
        "install-vell.sh":b'#!/bin/sh\nset -eu\nexec node "$(dirname "$0")/install-vell.mjs" "$@"\n',
        "INSTALL.txt":b'VELL USER SETUP\n\nInstall Node.js 22.18+ from nodejs.org. Verify the outer archive SHA256 against the trusted publisher digest before extracting.\nWindows: run Install-Vell.cmd (or node install-vell.mjs).\nLinux/macOS: run sh install-vell.sh.\nThe installer checks every runtime file and copies to your user-owned releases directory.\nNo downloads, administrator permission, startup service or execution policy changes.\nRestart the terminal; run vell doctor and vell setup.\nIf ~/.local/bin is not in PATH, use the printed full command path.\nRemove command: node install-vell.mjs --uninstall. Installed releases and history are preserved.\n',
    }
    setup.update({"runtime/"+name:data for name,data in files.items()})
    with zipfile.ZipFile(output,"x",compression=zipfile.ZIP_DEFLATED,compresslevel=6) as target:
        for name,data in sorted(setup.items()):
            i=zipfile.ZipInfo(name,EPOCH)
            i.create_system=3
            i.external_attr=(stat.S_IFREG|(0o755 if name in ("install-vell.sh","runtime/vell") else 0o644))<<16
            i.compress_type=zipfile.ZIP_DEFLATED
            target.writestr(i,data)

def native_tree(root,files,lib_dir,bin_dir):
    lib=root/lib_dir;lib.mkdir(parents=True)
    write_tree(lib,files)
    bindir=root/bin_dir;bindir.mkdir(parents=True)
    shim=bindir/"vell"
    shim.write_text('#!/bin/sh\nexec node "/'+lib_dir+'/launch.mjs" "$@"\n')
    shim.chmod(0o755)

def build_deb(output,files,version,stage):
    tool=shutil.which("dpkg-deb")
    if not tool: raise ValueError("dpkg-deb unavailable")
    root=stage/"deb";root.mkdir()
    native_tree(root,files,"usr/lib/vell","usr/bin")
    control=root/"DEBIAN";control.mkdir()
    (control/"control").write_text(
        f"Package: vell\nVersion: {version}\nArchitecture: all\nSection: devel\nPriority: optional\n"
        "Maintainer: Vell Project\nDepends: nodejs (>= 22.18.0)\n"
        "Description: Local-first terminal coding agent\n"
        " Vell requires a separately installed Node.js runtime.\n")
    subprocess.run([tool,"--root-owner-group","-Zxz","--build",str(root),str(output)],
                   check=True,env={**os.environ,"SOURCE_DATE_EPOCH":"1577836800"})

def build_pkg(output,files,version,stage):
    if os.uname().sysname!="Darwin": raise ValueError("Native .pkg building requires a macOS host")
    tool=shutil.which("pkgbuild")
    if not tool: raise ValueError("pkgbuild unavailable")
    root=stage/"pkg";root.mkdir()
    native_tree(root,files,"usr/local/lib/vell","usr/local/bin")
    # This is a system package. The macOS Installer UI authorizes installing
    # these files; no scripts run, no Node download, no PATH modifications.
    subprocess.run([tool,"--root",str(root),"--install-location","/",
                    "--identifier","io.vell.cli","--version",version,
                    "--ownership","recommended",str(output)],check=True)

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runtime",type=Path,required=True)
    parser.add_argument("--sha256",required=True)
    parser.add_argument("--output",type=Path,required=True)
    parser.add_argument("--format",choices=("setup","deb","pkg"),action="append",required=True)
    args=parser.parse_args()
    files,version=read_runtime(args.runtime,args.sha256)
    args.output.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="vell-platform-") as directory:
        stage=Path(directory)
        for kind in dict.fromkeys(args.format):
            name={"setup":f"Vell-{version}-User-Setup.zip","deb":f"vell_{version}_all.deb","pkg":f"Vell-{version}-macOS.pkg"}[kind]
            path=args.output/name
            if path.exists(): raise ValueError("Refusing to replace existing artifact: "+name)
            # Build into a private temporary path, then publish only success.
            intermediate=stage/name
            if kind=="setup":zip_setup(intermediate,files)
            elif kind=="deb":build_deb(intermediate,files,version,stage)
            else:build_pkg(intermediate,files,version,stage)
            with path.open("xb") as stream:
                with intermediate.open("rb") as src:shutil.copyfileobj(src,stream)
            print(digest(path.read_bytes())+"  "+name)

if __name__=="__main__":main()
