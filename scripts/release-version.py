#!/usr/bin/env python3
"""Read-only Vell version recommendation based on meaningful code churn."""
from __future__ import annotations
import argparse
import json
import pathlib
import re
import subprocess

THRESHOLD = 2500
CODE_EXTENSIONS={".ts",".tsx",".js",".jsx",".mjs",".cjs",".rs",".blood",".py",".c",".cpp",".cc",".h",".hpp",".sh",".ps1",".cmd",".cs"}
EXCLUDED={"node_modules","dist","vendor","vendored","coverage","artifacts","screenshots","evidence","reports","reference","archive","benchmarks","docs","notices","generated","__pycache__",".git"}

def recommend(version: str, changed: int) -> dict:
    if not re.fullmatch(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)",version):
        raise ValueError("Use a stable MAJOR.MINOR.PATCH version")
    if not isinstance(changed,int) or changed < 0:
        raise ValueError("Changed lines must be a nonnegative integer")
    major,minor,patch=map(int,version.split("."))
    big=changed>=THRESHOLD
    return {"current":version,"next":f"{major}.{minor+1}.0" if big else f"{major}.{minor}.{patch+1}","changedLines":changed,"kind":"minor" if big else "patch","threshold":THRESHOLD}

def included(name: str) -> bool:
    p=pathlib.PurePosixPath(name)
    return p.suffix.lower() in CODE_EXTENSIONS and not any(x.lower() in EXCLUDED for x in p.parts) and not p.name.endswith((".min.js",".generated.ts",".generated.js"))

def committed_diff(base: str,head: str) -> int:
    def resolve(ref):
        if len(ref)>512 or "\x00" in ref:raise ValueError("Invalid Git revision")
        return subprocess.check_output(["git","rev-parse","--verify","--end-of-options",ref+"^{commit}"],text=True).strip()
    before,after=resolve(base),resolve(head)
    raw=subprocess.check_output(["git","diff","--no-renames","--ignore-all-space","--numstat","-z",before,after,"--"])
    count=0
    for row in raw.split(b"\x00"):
        if not row:continue
        add,deleted,name=row.split(b"\t",2)
        if not included(name.decode("utf-8",errors="surrogateescape")):continue
        if add==b"-" or deleted==b"-":raise ValueError("Binary file marked as code; review count manually")
        count+=int(add)+int(deleted)
    return count

if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("version")
    g=p.add_mutually_exclusive_group(required=True);g.add_argument("--lines",type=int);g.add_argument("--base")
    p.add_argument("--head",default="HEAD")
    a=p.parse_args()
    try:print(json.dumps(recommend(a.version,a.lines if a.lines is not None else committed_diff(a.base,a.head)),indent=2))
    except (ValueError,subprocess.CalledProcessError) as e:p.exit(2,str(e)+"\n")
