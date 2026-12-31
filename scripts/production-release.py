#!/usr/bin/env python3
"""Fail-closed release builder. Never reads or ships the private reference archive."""
from __future__ import annotations
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
MAX_FILE = 32 * 1024 * 1024
REVIEW = "release-review.json"
REPLAY_FILES={"tests/visual-renderer/package.json","tests/visual-renderer/package-lock.json","tests/visual-renderer/v08-locate.cjs","tests/visual-renderer/terminal.html"}
PERMITTED = {
    "README.md", "LICENSE", "NOTICE", ".gitignore", "package.json", "package-lock.json", "build.mjs",
    "build.sh", "build.ps1", "launch.mjs", "vell", "vell.cmd", "install.cmd", "scripts/install.mjs",
    "engine/package.json", "engine/package-lock.json", "engine/tsconfig.json",
    "reports/platform-compatibility.md", "reports/production-readiness.md",
    "docs/installation.md", "docs/production-release.md", "docs/updater.md", "release/v0.0.7-notes.md", "release/v0.0.8-notes.md", "release/v0.0.9-notes.md","release/v0.1.0-notes.md",
    "reports/source-provenance.md", "reports/integration-status.md", "reports/unused-code.md",
    "reports/file-inventory.json", "reports/dependency-graph.json", "reports/tool-coverage.json",
    "benchmarks/scripts/major-0.1.py", "benchmarks/scripts/major-0.2.py", "benchmarks/scripts/test_major_02.py", "benchmarks/scripts/context-cost-0.2.mjs","benchmarks/context-cost-0.2.0.json","benchmarks/process-supervision-0.2.0.json","benchmarks/index-regression.mjs","benchmarks/index-regression-results.json", "benchmarks/scripts/bench.py", "benchmarks/scripts/compare-0.10.py", "benchmarks/scripts/coding_fixture.py", "reports/command-status.md",
    "reports/tool-status.md", "reports/agent-status.md", "reports/provider-status.md",
    "reports/benchmark-status.md", "reports/ui-status.md",
    "notices/public/yoga-layout-3.2.1-LICENSE.txt",
    "engine/native/build.sh", "engine/notices/LICENSE", "engine/notices/T3CODE-LICENSE.txt",
    "engine/notices/UNICODE-LICENSE.txt", "engine/notices/THIRD-PARTY-NOTICES.md",
}
PERMITTED.update(REPLAY_FILES)
PERMITTED.update({"release/v0.2.4-notes.md","benchmarks/scripts/context-message-meter.mjs","benchmarks/context-message-meter-0.2.5.json"})
PERMITTED.update({"benchmarks/lsp-framing.json","benchmarks/lsp-navigation-smoke.json","benchmarks/scripts/lsp-framing.mjs","benchmarks/scripts/lsp-real-smoke.mjs","benchmarks/range-read-0.2.1.json","release/v0.2.0-notes.md","release/v0.2.1-notes.md","release/v0.2.2-notes.md","release/v0.2.3-notes.md"})
PREFIXES = ("src/vell/", "engine/src/", "engine/tests/", "engine/scripts/", "engine/vendor/tokenizer/",
            "tests/", "scripts/", ".github/workflows/", "examples/", "assets/", "engine/native/search/", "release/windows/")
ALLOWED_EXT = {".ts", ".tsx", ".js", ".mjs", ".cjs", ".json", ".md", ".py", ".sh", ".ps1",
               ".cmd", ".yml", ".yaml", ".txt", ".svg", ".png", ".ico", ".html", ".blood", ".cs", ".manifest"}
NO_SUFFIX = {"LICENSE", "LICENSE-base64-js", "LICENSE-tiktoken"}
BLOCKED_PARTS = {"node_modules", "__pycache__", "screenshots", "evidence", "reference",
                 "dist", ".git", ".env", ".aws", ".ssh", ".codex", "motion-output",
                 "visual-renderer", "archive", "credentials.json"}
LOCKS = ("package-lock.json", "engine/package-lock.json", "tests/visual-renderer/package-lock.json")
ORIGINS = {"vell-independent", "verified-public-dependency", "project-documentation",
           "verified-project-test", "reviewed-generated-asset"}
SECRETS = {
    "private-key": rb"-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----",
    "github-token": rb"(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{50,})",
    "openai-token": rb"sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{28,}",
    "anthropic-token": rb"sk-ant-[A-Za-z0-9_-]{30,}",
    "aws-access-key": rb"(?:AKIA|ASIA)[A-Z0-9]{16}",
    "google-api-key": rb"AIza[A-Za-z0-9_-]{35}",
    "groq-token": rb"gsk_[A-Za-z0-9]{40,}",
    "bearer-token": rb"(?i)bearer\s+[A-Za-z0-9_.-]{40,}",
    "embedded-url-credential": rb"https?://[^\s:/@\x22\x27]+:[^\s/@\x22\x27]{8,}@",
}
LICENSES = {"MIT", "ISC", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "0BSD", "BlueOak-1.0.0",
            "Python-2.0", "CC0-1.0", "Unlicense", "CC-BY-4.0", "Unicode-3.0", "MIT OR CC0-1.0", "(MIT OR CC0-1.0)"}

def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()

def dump(data: object) -> bytes:
    return (json.dumps(data, sort_keys=True, indent=2, ensure_ascii=True) + "\n").encode()

def reject(message: str):
    raise ValueError(message)

def clean_path(rel: str):
    p = PurePosixPath(rel)
    if not rel or p.is_absolute() or str(p) != rel or "\\" in rel or ":" in rel or any(t in ("..", ".") for t in p.parts):
        reject("Unsafe path in release inventory")
    if rel not in REPLAY_FILES and any(part in BLOCKED_PARTS or part.startswith(".env") for part in p.parts):
        reject("Forbidden release path: " + rel)
    return p

def permitted(rel: str) -> bool:
    p = clean_path(rel)
    return rel in PERMITTED or (
        len(p.parts)==2 and p.parts[0] in {"docs","reports"} and p.suffix==".md" and not p.name.startswith(("RELEASE-","research-","private-"))
    ) or (
        rel.startswith(PREFIXES) and (p.suffix in ALLOWED_EXT or p.name in NO_SUFFIX)
    )

def read_safe(root: Path, rel: str) -> bytes:
    p = root
    for part in clean_path(rel).parts:
        p = p / part
        if p.is_symlink():
            reject("Symlink in release source: " + rel)
    st = p.stat()
    if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or st.st_size > MAX_FILE:
        reject("Not a bounded single-link regular file: " + rel)
    return p.read_bytes()

# Individually reviewed synthetic URL credentials in regression tests. Scope
# exact matched substring hash AND test path; never permit a real credential by
# broad filename/pattern exclusion. All other matches block the release.
FIXTURE_EXCEPTIONS = {
    # Deliberately fake .invalid URL fixtures for Markdown redaction; exact substring hashes.
    ("tests/markdown-code-tui.py","embedded-url-credential","dee95cbda659d401c77148ab7b0e9a0d78413668c397e0787415e4706fd088a5"),
    ("tests/markdown-code-tui.py","embedded-url-credential","7fe4a7fb62b7883e7ce16b4e2ecb9e70f662508849a7ab16084563771608ea7b"),
    ("engine/tests/route-profiles.test.mjs","openai-token","3d123d12ae21ddddc88bc259ee62de8508a72a8ce8b0bd9fba88bd3c162dbac8"),
    ("engine/tests/worktree-lifecycle.test.mjs","private-key","3021d90eb9437b2d8f30e8363695c4418b5e5f1870801b5c317e9398ee0f572d"),
    ("engine/tests/dependency-graph.test.mjs","embedded-url-credential","093866188144b0216fb125431572e8ac2df8980dfeeb6ebeb3d9f3987d1e4c1d"),
    ("engine/tests/git.test.mjs","embedded-url-credential","d75feb350e6b6493f6215c277754056ee6fdb31188c1c816eeefaa58a0dc3a75"),
    ("engine/tests/model-preferences.test.mjs","embedded-url-credential","093866188144b0216fb125431572e8ac2df8980dfeeb6ebeb3d9f3987d1e4c1d"),
    ("engine/tests/provider-config.test.mjs","embedded-url-credential","093866188144b0216fb125431572e8ac2df8980dfeeb6ebeb3d9f3987d1e4c1d"),
}

def scan(rel: str, data: bytes):
    # Names and rule names only. Never include captured credential strings.
    for name, pattern in SECRETS.items():
        for match in re.finditer(pattern,data):
            if (rel,name,sha(match.group(0))) not in FIXTURE_EXCEPTIONS:
                reject("Potential credential: " + rel + " (" + name + ")")

def candidates(root: Path):
    found = set()
    for rel in PERMITTED:
        if (root / rel).is_file():
            found.add(rel)
    for prefix in (*PREFIXES,"docs/","reports/"):
        start = root / prefix
        if not start.exists(): continue
        for current, dirs, files in os.walk(start, followlinks=False):
            dirs[:] = sorted(x for x in dirs if x not in BLOCKED_PARTS and not x.startswith(".env"))
            for name in files:
                rel = (Path(current) / name).relative_to(root).as_posix()
                if permitted(rel):
                    found.add(rel)
    return sorted(found)

def review_candidate(root: Path):
    return {"schema": 1, "status": "pending-review", "reviewer": "", "review_note": "",
            "files": {rel: {"sha256": sha(read_safe(root,rel)), "origin": "UNREVIEWED"}
                      for rel in candidates(root)}}

def check_review(root: Path, review: dict):
    if review.get("schema") != 1 or review.get("status") != "approved" or not review.get("reviewer") or not review.get("review_note"):
        reject("Release origin review is unapproved; inspect every included path and attest independent/public rights")
    files = review.get("files")
    if not isinstance(files, dict) or not files:
        reject("Missing reviewed file table")
    required = {"README.md", "package.json", "package-lock.json", "engine/package.json",
                "engine/package-lock.json", "build.mjs", "launch.mjs", "engine/tsconfig.json",
                "vell", "vell.cmd", "install.cmd", "scripts/install.mjs", "scripts/production-release.py"}
    if not required.issubset(files): reject("Required release file missing from review")
    seen = set()
    for rel, info in files.items():
        if not permitted(rel) or rel.casefold() in seen: reject("Unapproved or case-colliding release file: " + rel)
        seen.add(rel.casefold())
        if not isinstance(info, dict) or info.get("origin") not in ORIGINS:
            reject("Unresolved source provenance: " + rel)
        data = read_safe(root, rel)
        if sha(data) != info.get("sha256"): reject("Source changed since approval: " + rel)
        scan(rel, data)
    # Every engine and renderer source must be included; a review cannot hide
    # an active source file behind npm/tsc's broader glob during the build.
    for rel in candidates(root):
        if rel.startswith(("engine/src/", "src/vell/")) and rel not in files:
            reject("Unreviewed source in active tree: " + rel)
    return files

def locks(root: Path):
    components = {}
    for lock in LOCKS:
        data = json.loads(read_safe(root,lock))
        if data.get("lockfileVersion") != 3: reject("Require lockfile v3: " + lock)
        for key, item in data.get("packages",{}).items():
            if not key: continue
            if not key.startswith("node_modules/") or item.get("link"): reject("Non-registry lock entry")
            name = key.rsplit("node_modules/",1)[-1]
            resolved = item.get("resolved","")
            if not resolved.startswith("https://registry.npmjs.org/") or not re.fullmatch(r"sha512-[A-Za-z0-9+/]{86}==",item.get("integrity","")):
                reject("Missing pinned registry integrity for " + name)
            license = item.get("license")
            if license not in LICENSES: reject("Review dependency license before release: " + name)
            components[(lock,key)] = {"name":name,"version":item["version"],"integrity":item["integrity"],
                                      "license":license,"url":resolved,"optional":bool(item.get("optional")),
                                      "lockfile":lock,"location":key,
                                      "dependencies":item.get("dependencies",{}),"optionalDependencies":item.get("optionalDependencies",{}),
                                      "peerDependencies":item.get("peerDependencies",{}),"peerDependenciesMeta":item.get("peerDependenciesMeta",{}),
                                      "platformBound":bool(item.get("os") or item.get("cpu") or item.get("libc"))}
    return components

def package_root(location: str):
    parts=location.split("/")
    last=max(i for i,x in enumerate(parts) if x=="node_modules")
    return "/".join(parts[:last+3 if parts[last+1].startswith("@") else last+2])

def dependency_location(root: Path, deps: dict, importer: str, name: str):
    # Node looks for node_modules at each ancestor package directory. All
    # resolved packages must exist in the lock and fresh isolated install.
    parts=importer.split("/") if importer else []
    for i in range(len(parts),-1,-1):
        if i and parts[i-1]=="node_modules": continue
        loc="/".join(parts[:i]+["node_modules",name])
        key=("package-lock.json",loc)
        if key in deps and (root/loc/"package.json").is_file(): return key
    return None

def runtime_closure(root: Path, deps: dict, initial: set):
    seen=set(); pending=list(initial)
    while pending:
        key=pending.pop()
        if key in seen: continue
        d=deps[key]
        if d["platformBound"]:reject("Platform-specific runtime package requires a separate platform release: "+d["name"])
        seen.add(key)
        for name in sorted(set(d["dependencies"])|set(d["optionalDependencies"])|set(d["peerDependencies"])):
            found=dependency_location(root,deps,d["location"],name)
            optional=name in d["optionalDependencies"] or d["peerDependenciesMeta"].get(name,{}).get("optional")
            if found is None and not optional: reject("Missing locked transitive runtime dependency: "+name)
            if found is not None:pending.append(found)
    return seen

def bundle_check(root: Path, reviewed: dict, deps: dict):
    meta_path = root/"dist/main-build.json"
    if meta_path.is_symlink() or not meta_path.is_file() or meta_path.stat().st_size > MAX_FILE: reject("Invalid build metafile")
    meta = json.loads(meta_path.read_text())
    if not meta.get("inputs") or not meta.get("outputs"): reject("Missing renderer build closure")
    used = set()
    for raw in meta["inputs"]:
        rel = raw.replace("\\","/")
        if rel.startswith("node_modules/"):
            location=package_root(rel)
            key=("package-lock.json",location)
            if key not in deps: reject("Renderer includes unlocked npm package: " + location)
            used.add(key)
        elif rel.startswith("src/vell/") and rel in reviewed:
            pass
        else:
            reject("Renderer includes non-independent/unreviewed build input: " + rel)
    builtins=set(json.loads(subprocess.check_output(["node","-p","JSON.stringify(require('node:module').builtinModules)"],cwd=root,text=True)))
    for output, obj in meta["outputs"].items():
        if output.replace("\\","/") != "dist/vell.mjs": reject("Unexpected renderer output: " + output)
        for item in obj.get("imports",[]):
            p = item["path"]
            if not item.get("external"): reject("Unresolved split bundle")
            # Built-ins can be plain legacy names or node: prefixed. Actual
            # portable smoke is run without node_modules below.
            if p.startswith("../engine/dist/"):
                clean_path(p[3:].replace("engine/dist/","engine/src/"))
            elif p.startswith("node:") or p in builtins:
                pass
            elif re.fullmatch(r"(?:@[A-Za-z0-9_.-]+/)?[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_./-]+)?",p):
                parts=p.split("/")
                name="/".join(parts[:2]) if p.startswith("@") else parts[0]
                key=dependency_location(root,deps,"",name)
                if key is None:reject("Renderer imports unlocked external package: "+name)
                used.add(key)
            else:
                reject("Unexpected executable module import in renderer")
    return runtime_closure(root,deps,used)

def runtime_modules(root: Path, deps: dict, used: set):
    output={}
    for key in sorted(used):
        loc=deps[key]["location"];folder=root/loc
        for current,dirs,files in os.walk(folder,followlinks=False):
            dirs[:]=sorted(d for d in dirs if d!="node_modules")
            for d in dirs:
                if (Path(current)/d).is_symlink():reject("Symlink in installed runtime module")
            for name in files:
                p=Path(current)/name;rel=p.relative_to(root).as_posix()
                if any(part in {".git",".aws",".ssh",".codex"} or part.startswith(".env") for part in PurePosixPath(rel).parts):
                    reject("Sensitive path in runtime npm package")
                st=p.lstat()
                if p.is_symlink() or not stat.S_ISREG(st.st_mode) or st.st_size>MAX_FILE:
                    reject("Unsafe runtime package file")
                if p.suffix.lower() in {".node",".dll",".so",".dylib",".exe"}:
                    reject("Native runtime module requires platform-specific release")
                data=p.read_bytes();scan(rel,data);output[rel]=data
    return output

def notices(root: Path, deps: dict, used: set):
    result = {}
    for key in sorted(used):
        dep=deps[key]
        folder=root/dep["location"]
        info=json.loads((folder/"package.json").read_text())
        if info.get("name") != dep["name"] or info.get("version") != dep["version"] or info.get("license") != dep["license"]:
            reject("Installed package does not match lock: " + dep["name"])
        files=[]
        for p in folder.iterdir():
            if re.match(r"(?i)^(license|licence|copying|notice)(?:[._-].*)?$",p.name) and p.is_file() and not p.is_symlink():
                files.append(p)
        if not files:
            # Upstream npm 3.2.1 tarball omits the MIT notice. Verified against
            # facebook/yoga tag v3.2.1 commit 042f5013152eb81c1552dec945b88f7b95ca350f.
            if dep["name"]=="yoga-layout" and dep["version"]=="3.2.1":
                fallback=root/"notices/public/yoga-layout-3.2.1-LICENSE.txt"
                if sha(fallback.read_bytes())!="52412d7bc7ce4157ea628bbaacb8829e0a9cb3c58f57f99176126bc8cf2bfc85":
                    reject("Yoga pinned upstream license digest mismatch")
                files=[fallback]
            else: reject("Missing full bundled dependency license notice: " + dep["name"])
        base="notices/npm/"+dep["name"].replace("/","__")+"@"+dep["version"]+"/"
        for p in files:
            blob=p.read_bytes()
            if not blob or len(blob)>MAX_FILE: reject("Invalid dependency notice")
            result[base+p.name]=blob
        result[base+"package-info.json"]=dump(dep)
    return result

def file_entries(root: Path, reviewed: dict):
    return {rel:read_safe(root,rel) for rel in sorted(reviewed)}

def lock_report(root: Path, deps: dict, used: set, reviewed: dict):
    return {"schema":1,"lockfiles":{lock:sha(read_safe(root,lock)) for lock in LOCKS},
            "dependencies":[dict(v,bundled=(k in used)) for k,v in sorted(deps.items())],
            "vendored_files":{p:v["sha256"] for p,v in reviewed.items() if p.startswith("engine/vendor/tokenizer/")},
            "scope":"Pinned npm lock and reviewed vendor digests; not an authorship certification or vulnerability scan"}

def sbom(version: str, deps: dict, used: set, reviewed: dict, scope: str):
    components=[]
    for key,d in sorted(deps.items()):
        if scope=="runtime" and key not in used: continue
        ref=d["lockfile"]+":"+d["location"]
        components.append({"type":"library","bom-ref":ref,"name":d["name"],"version":d["version"],
                           "licenses":[{"expression":d["license"]}] if " OR " in d["license"] else [{"license":{"id":d["license"]}}],
                           "purl":"pkg:npm/"+d["name"].replace("@","%40")+"@"+d["version"],
                           "properties":[{"name":"vell:integrity","value":d["integrity"]},
                                         {"name":"vell:scope","value":"bundled" if key in used else "build-or-optional"}]})
    for name,version_,license_ in [("js-tiktoken","1.0.21","MIT"),("base64-js","1.5.1","MIT")]:
        if not any(p.startswith("engine/vendor/tokenizer/") for p in reviewed): reject("Vendor tokenizer provenance absent")
        components.append({"type":"library","bom-ref":"vendor:"+name,"name":name,"version":version_,
                           "licenses":[{"license":{"id":license_}}],"purl":f"pkg:npm/{name}@{version_}",
                           "properties":[{"name":"vell:scope","value":"vendored/analyzed adaptation"}]})
    return {"bomFormat":"CycloneDX","specVersion":"1.6","version":1,
            "metadata":{"component":{"type":"application","name":"Vell","version":version}},
            "components":components}

def isolated_env(stage: Path, cache: str|None):
    # Build/test process cannot inherit API keys, tokens, git credentials, or
    # npm auth settings from developer environment.
    env={k:v for k,v in os.environ.items() if k in ("PATH","SYSTEMROOT","WINDIR","COMSPEC","PATHEXT","TEMP","TMP","TMPDIR","LANG","LC_ALL")}
    home=stage.parent/"home"; home.mkdir(exist_ok=True)
    env.update(HOME=str(home),USERPROFILE=str(home),VELL_STATE_DIR=str(home/"vell"),
               npm_config_userconfig=str(home/".npmrc"),npm_config_globalconfig=str(home/"npmrc-global"),
               npm_config_registry="https://registry.npmjs.org/",npm_config_ignore_scripts="true")
    if cache:env["npm_config_cache"]=str(Path(cache).resolve())
    return env

def run(args, cwd: Path, env: dict):
    print("+", " ".join(args), flush=True)
    subprocess.run(args,cwd=cwd,env=env,check=True)

def write_files(root: Path, entries: dict):
    for rel,data in sorted(entries.items()):
        # Entries are generated only by validated release paths or fixed names.
        p=root/rel; p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(data)
        if rel in {"vell","build.sh","launch.mjs"}: p.chmod(0o755)

def zip_release(out: Path, entries: dict):
    entries=dict(entries)
    entries["SHA256SUMS.txt"]="".join(sha(data)+"  "+rel+"\n" for rel,data in sorted(entries.items())).encode()
    out.parent.mkdir(parents=True,exist_ok=True)
    # Fixed metadata, sorted inventory, STORE for compressor-version independence.
    # Reproducible for byte-identical input contents; build identity checked separately.
    for rel,data in sorted(entries.items()):
        scan(rel,data)
    with zipfile.ZipFile(out,"x",compression=zipfile.ZIP_STORED) as z:
        for rel,data in sorted(entries.items()):
            info=zipfile.ZipInfo(rel,(1980,1,1,0,0,0))
            info.create_system=3; info.external_attr=((0o100755 if rel in {"vell","build.sh","launch.mjs"} else 0o100644)<<16)
            z.writestr(info,data)
    return sha(out.read_bytes())

def release(root: Path, out: Path, cache: str|None, offline: bool):
    review=json.loads(read_safe(root,REVIEW)); reviewed=check_review(root,review)
    deps=locks(root); source=file_entries(root,reviewed)
    version=json.loads(source["package.json"])["version"]
    if not re.fullmatch(r"\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?",version): reject("Invalid release version")
    if json.loads(source["engine/package.json"])["version"]!=version: reject("Version mismatch")
    source[REVIEW]=dump(review)
    with tempfile.TemporaryDirectory(prefix="vell-release-") as temp:
        stage=Path(temp)/"source"; stage.mkdir(); write_files(stage,source)
        env=isolated_env(stage,cache)
        npm="npm.cmd" if os.name=="nt" else "npm"
        install=[npm,"ci","--ignore-scripts","--no-fund","--no-audit"]+(["--offline"] if offline else [])
        run(install,stage,env); run(install,stage/"engine",env)
        run([npm,"run","build"],stage/"engine",env)
        run(["node","build.mjs"],stage,env)
        # The source-only stage cannot access any unshipped private src directories.
        used=bundle_check(stage,reviewed,deps)
        extra=notices(stage,deps,used)
        run([npm,"test"],stage,env)
        run([sys.executable,"-m","unittest","discover","-s","scripts","-p","test_production_release.py"],stage,env)
        run([sys.executable,"-m","unittest","discover","-s","scripts","-p","test_release_version.py"],stage,env)
        run([sys.executable,"-m","unittest","discover","-s","scripts","-p","test_npm_package.py"],stage,env)
        run([sys.executable,"-B","benchmarks/scripts/test_major_02.py"],stage,env)
        if sys.platform.startswith("linux"):
            run([sys.executable,"tests/production-acceptance.py","--out",str(Path(temp)/"acceptance.json")],stage,env)
            run([sys.executable,"tests/opencode-recovery-tui.py"],stage,env)
            run([sys.executable,"tests/connections-tui.py"],stage,env)
            run([sys.executable,"tests/live-stream-tui.py"],stage,env)
            run([sys.executable,"tests/operator-workspace-tui.py"],stage,env)
            run([sys.executable,"tests/tool-routing-tui.py"],stage,env)
            run([sys.executable,"tests/codex-continuity-tui.py"],stage,env)
            run([sys.executable,"tests/mcp-call-tui.py"],stage,env)
            run([sys.executable,"tests/swarm-managed-tui.py"],stage,env)
            run([sys.executable,"tests/workspace-ui-tui.py"],stage,env)
            run([sys.executable,"tests/theme-tui.py"],stage,env)
        run(["node","scripts/production-quality.mjs"],stage,env)
        runtime={}
        for p in ("launch.mjs","vell","vell.cmd","install.cmd","scripts/install.mjs","README.md","LICENSE","NOTICE",
                  "docs/installation.md","reports/platform-compatibility.md","reports/production-readiness.md","scripts/verify-package.mjs"):
            if p in source: runtime[p]=source[p]
        for p in reviewed:
            if p.startswith("engine/src/") and p.endswith(".ts"):
                target=p.replace("engine/src/","engine/dist/",1)[:-3]+".js"
                if not (stage/target).is_file(): reject("Engine compilation omitted reviewed source " + p)
                runtime[target]=(stage/target).read_bytes()
            if p.startswith(("engine/vendor/tokenizer/","engine/notices/","docs/","reports/")):runtime[p]=source[p]
            if p.startswith("assets/"):runtime[p]=source[p]
        runtime["engine/package.json"]=dump({"name":"@vell/engine","version":version,"private":True,"type":"module","license":json.loads(source["engine/package.json"]).get("license","UNLICENSED"),"engines":{"node":">=22.18.0"}})
        runtime["dist/vell.mjs"]=(stage/"dist/vell.mjs").read_bytes()
        runtime.update(runtime_modules(stage,deps,used))
        shared={"DEPENDENCY-LOCK.json":dump(lock_report(stage,deps,used,reviewed)),
                "BUILD-PROVENANCE.json":dump({"schema":1,"version":version,"review_sha256":sha(source[REVIEW]),
                                               "inputs":{p:v["sha256"] for p,v in reviewed.items()},
                                               "scope":"Isolated source-only build, local tests, runtime smoke. Review attestation is not legal proof of rights."})}
        source.update(extra);source.update(shared);runtime.update(extra);runtime.update(shared)
        source["SBOM.cdx.json"]=dump(sbom(version,deps,used,reviewed,"source"))
        runtime["SBOM.cdx.json"]=dump(sbom(version,deps,used,reviewed,"runtime"))
        runtime_stage=Path(temp)/"runtime";runtime_stage.mkdir();write_files(runtime_stage,runtime)
        run(["node","launch.mjs","version"],runtime_stage,env)
        run(["node","launch.mjs","help"],runtime_stage,env)
        # Ensure terminal renderer syntax is valid in the standalone artifact.
        # Actual PTY verification remains an additional platform gate.
        run(["node","--check","dist/vell.mjs"],runtime_stage,env)
        if sys.platform.startswith("linux"):
            run([sys.executable,str(stage/"scripts/runtime-smoke.py"),str(runtime_stage)],runtime_stage,env)
        for label,entries in (("Source",source),("Runtime",runtime)):
            p=out/f"Vell-{version}-{label}.zip"
            print(zip_release(p,entries)+"  "+p.name)

def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("--root",type=Path,default=ROOT)
    sub=p.add_subparsers(dest="command",required=True)
    c=sub.add_parser("candidate");c.add_argument("--output",type=Path,required=True)
    sub.add_parser("check")
    r=sub.add_parser("release");r.add_argument("--output",type=Path,required=True);r.add_argument("--npm-cache");r.add_argument("--offline",action="store_true")
    args=p.parse_args();root=args.root.resolve()
    try:
        if args.command=="candidate":
            with args.output.open("xb") as f:f.write(dump(review_candidate(root)))
        elif args.command=="check":
            files=check_review(root,json.loads(read_safe(root,REVIEW)));deps=locks(root)
            print(f"Reviewed release input: {len(files)} files, {len(deps)} locked dependency records")
        else:release(root,args.output.resolve(),args.npm_cache,args.offline)
    except (OSError,ValueError,KeyError,subprocess.CalledProcessError) as e:
        p.exit(1,"Release gate failed: "+str(e)+"\n")
if __name__=="__main__":main()
