#!/usr/bin/env python3
"""Compare the released Vell 0.0.9 runtime ZIP with a compiled candidate snapshot.

Linux only (wait4, PTY). Requires Python 3.11+ and Node >=22.18.0.
Uses the repository's original offline fixture server and coding regressions;
no API credentials, external provider calls, source overlay, or third-party
benchmark tasks. The old ZIP is extracted and executed unchanged.
"""
from __future__ import annotations
import argparse
import hashlib
import json
import math
import os
import pathlib
import platform
import shutil
import statistics
import subprocess
import sys
import tempfile
import threading
import time
import zipfile

sys.dont_write_bytecode = True
import bench
import coding_fixture

def require(condition: bool, reason: str) -> None:
    if not condition:
        raise RuntimeError(reason)

def version(root: pathlib.Path, node: str, env: dict[str, str]) -> str:
    return subprocess.check_output([node, str(root / "launch.mjs"), "version"], text=True, env=env, timeout=10).strip()

def tree_identity(root: pathlib.Path) -> dict:
    parts = ("launch.mjs", "package.json", "dist", "engine/package.json", "engine/dist", "engine/vendor", "engine/native")
    files = {}
    for segment in parts:
        base = root / segment
        for file in sorted(base.rglob("*")) if base.is_dir() else [base]:
            if file.is_file() and not file.is_symlink():
                files[file.relative_to(root).as_posix()] = bench.sha(file)
    encoded = json.dumps(files, sort_keys=True, separators=(",", ":")).encode()
    return {"sha256": hashlib.sha256(encoded).hexdigest(), "files": len(files), "core_js_bytes": sum((root / f).stat().st_size for f in files if f.startswith("engine/dist/") and f.endswith(".js")), "manifest": files}

def extract_baseline(archive: pathlib.Path, target: pathlib.Path) -> dict:
    with zipfile.ZipFile(archive) as z:
        entries = z.infolist()
        require(len(entries) <= 30_000 and sum(i.file_size for i in entries) <= 1_000_000_000, "Baseline archive exceeds safe bounds")
        names = [i.filename for i in entries]
        require(len(names) == len(set(names)), "Duplicate archive entry")
        for entry in entries:
            pure = pathlib.PurePosixPath(entry.filename)
            require(not pure.is_absolute() and ".." not in pure.parts and "\\" not in entry.filename, "Unsafe archive path")
            require((entry.external_attr >> 16) & 0o170000 != 0o120000, "Archive contains symlink")
        z.extractall(target)
    lines = (target / "SHA256SUMS.txt").read_text().splitlines()
    verified = set()
    for line in lines:
        digest, name = line.split("  ", 1)
        p = pathlib.PurePosixPath(name)
        require(not p.is_absolute() and ".." not in p.parts and "\\" not in name and name not in verified, "Unsafe baseline checksum path")
        require(bench.sha(target / name) == digest, "Baseline archive checksum mismatch: " + name)
        verified.add(name)
    all_files = {p.relative_to(target).as_posix() for p in target.rglob("*") if p.is_file()}
    require(all_files == verified | {"SHA256SUMS.txt"}, "Baseline checksum coverage incomplete")
    return {"zip_sha256": bench.sha(archive), "zip_bytes": archive.stat().st_size, "verified_files": len(verified)}

def snapshot_candidate(source: pathlib.Path, target: pathlib.Path) -> dict:
    # Copy only launchable runtime material. Never touch the user's projects,
    # credentials, session directories, source control, or external app state.
    before = tree_identity(source)
    for relative in ["launch.mjs", "package.json", "dist", "engine/package.json", "engine/dist", "engine/vendor", "engine/native", "node_modules"]:
        src, dst = source / relative, target / relative
        if not src.exists():
            continue
        dst.parent.mkdir(parents=True, exist_ok=True)
        if src.is_dir():
            shutil.copytree(src, dst, symlinks=True)
        else:
            shutil.copy2(src, dst)
    after = tree_identity(source)
    copied = tree_identity(target)
    require(before == after == copied, "Candidate changed during snapshot; retry after compilation stops")
    return copied

def fixture_server(server):
    worker = threading.Thread(target=server.serve_forever, daemon=True)
    worker.start()
    return worker

def close_fixture(server, worker):
    server.shutdown()
    server.server_close()
    worker.join()

def write_json(path: pathlib.Path, value: object):
    path.write_text(json.dumps(value, indent=2, ensure_ascii=False) + "\n")

def timing(values):
    xs = sorted(values)
    return {"median": statistics.median(xs), "min": xs[0], "max": xs[-1], "p95": xs[math.ceil(len(xs) * .95)-1]} if xs else None

def summarize(rows):
    groups = {}
    for row in rows:
        groups.setdefault((row["arm"], row["task"], row.get("size", 0), row.get("state", "fresh")), []).append(row)
    result = []
    for (arm, task, size, state), all_rows in sorted(groups.items()):
        ok = [r for r in all_rows if r["success"]]
        result.append({"arm": arm, "task": task, "size": size, "state": state,
            "trials": len(all_rows), "successes": len(ok),
            "elapsed_ms": timing([r["elapsed_ms"] for r in ok]),
            "maxrss_kib": timing([r["maxrss_kib"] for r in ok if "maxrss_kib" in r]),
            "provider_requests": sum(len(r["http"]) for r in all_rows),
            "request_bytes": sum(h.get("request_bytes", 0) for r in all_rows for h in r["http"])})
    return result

def timed_common(root, arms, node, count, out):
    s = bench.Fixture()
    worker = fixture_server(s)
    base = f"http://127.0.0.1:{s.server_port}/v1"
    rows = []
    try:
        for size in (16, 200, 2000):
            workspace = root / f"repo-{size}"
            bench.ensure_workload(workspace, size)
            tasks = ("version", "help", "turn", "list") if size == 16 else ("list",)
            for task in tasks:
                for repeat in range(count):
                    names = list(arms)
                    if repeat % 2: names.reverse()
                    for name in names:
                        for state in ("fresh", "primed") if task in ("version", "help") else ("fresh",):
                            home = root / f"{task}-{size}-{repeat}-{name}-{state}"
                            env = bench.environment(home, base, "vell")
                            argv = bench.cli(arms[name] / "launch.mjs", None, "vell", task, workspace, node)
                            prime = bench.execute(argv, workspace, env, bench.TIMEOUT) if state == "primed" else None
                            mark = len(s.records)
                            run = bench.execute(argv, workspace, env, bench.TIMEOUT)
                            http = s.records[mark:]
                            success = run["status"] == 0 and not run["timeout"] and (prime is None or prime["status"] == 0)
                            if task == "version":
                                success = success and run["stdout"].startswith("vell ")
                            elif task == "help":
                                success = success and "Usage:" in run["stdout"]
                            elif task == "turn":
                                success = success and bench.MARKER in run["stdout"] and any(h.get("intended") == "turn" for h in http)
                            elif task == "list":
                                success = success and bench.MARKER in run["stdout"] and any(h.get("listing_valid") is True for h in http)
                            row = {"arm": name, "task": task, "size": size, "state": state, "repeat": repeat + 1, "success": success, "http": http, "prime": prime, **run}
                            rows.append(row)
                            print(name, task, size, state, repeat + 1, run["elapsed_ms"], "OK" if success else "FAIL", flush=True)
        write_json(out / "common-trials.json", rows)
        return rows
    finally:
        close_fixture(s, worker)

def coding_trials(root, arms, count, out):
    # Reuse the original fixture descriptions, actual provider stream and
    # exact approval matcher. Independently execute each synthetic Python
    # assertion before/after, compare every file, and reject extra artifacts.
    s = bench.Fixture()
    s.RequestHandlerClass = coding_fixture.CodingHandler
    worker = fixture_server(s)
    base = f"http://127.0.0.1:{s.server_port}/v1"
    python = shutil.which("python3")
    rows = []
    try:
        for repeat in range(count):
            for name in list(arms)[::(-1 if repeat % 2 else 1)]:
                for task, spec in coding_fixture.TASKS.items():
                    workspace = root / f"coding-{repeat}-{name}-{task}"
                    workspace.mkdir()
                    for file, content in spec["files"].items():
                        (workspace / file).write_text(content)
                    env = bench.environment(root / f"coding-home-{repeat}-{name}-{task}", base, "vell")
                    command = [python, "-B", "-c", spec["test"]]
                    before = subprocess.run(command, cwd=workspace, env=env, capture_output=True, text=True, timeout=10)
                    mark = len(s.records)
                    run = coding_fixture.vell_run(arms[name] / "launch.mjs", workspace, env, "VELL-CODE-" + task + ": " + spec["prompt"], spec["edits"])
                    http = s.records[mark:]
                    after = subprocess.run(command, cwd=workspace, env=env, capture_output=True, text=True, timeout=10)
                    expected = spec["files"].copy()
                    for file, old, new in spec["edits"]:
                        expected[file] = expected[file].replace(old, new)
                    actual = {p.relative_to(workspace).as_posix(): p.read_text() for p in workspace.rglob("*") if p.is_file() and not p.is_symlink()}
                    matched = actual == expected
                    success = before.returncode != 0 and after.returncode == 0 and matched and run["status"] == 0 and not run.get("harness_error") and run["approved"] == len(spec["edits"]) and "BENCH_CODE_DONE" in run["stdout"]
                    rows.append({"arm": name, "task": task, "repeat": repeat + 1, "success": success, "http": http, "initial_test_status": before.returncode,
                        "final_test_status": after.returncode, "exact_tree_match": matched, "unexpected_files": sorted(set(actual)-set(expected)), **run})
                    print(name, task, repeat + 1, "OK" if success else "FAIL", flush=True)
        write_json(out / "coding-trials.json", rows)
        return rows
    finally:
        close_fixture(s, worker)

def capabilities(root, arms, node, out):
    # New command checks are not compared as speedups to missing functionality.
    # Both versions are invoked unmodified with a private synthetic home.
    observations = []
    workspace = root / "capability-workspace"
    workspace.mkdir()
    (workspace / "ledger.ts").write_text("export const settlementEpoch = 721;\n")
    unavailable = "http://127.0.0.1:1/v1"  # closed local endpoint; no remote requests possible
    for name, arm in arms.items():
        env = bench.environment(root / f"capability-{name}", unavailable, "vell")
        steps = [
            ("new-eval-list", ["eval", "list"], lambda r: r["status"] == 0 and "context-retention" in r["stdout"]),
            ("memory-persist", ["memory", "add", "decision", "Vell fixture architecture", "Retain compatibility marker ALDER_721", "fixture"], lambda r: r["status"] == 0 and "Memory saved" in r["stdout"]),
            ("memory-recall", ["memory", "search", "ALDER_721"], lambda r: r["status"] == 0 and "ALDER_721" in r["stdout"]),
            ("brief-source-evidence", ["brief", "search", "settlementEpoch"], lambda r: r["status"] == 0 and "ledger.ts" in r["stdout"] and "settlementEpoch" in r["stdout"]),
            ("route-list", ["route", "list"], lambda r: r["status"] == 0),
            ("automation-list", ["automation", "list"], lambda r: r["status"] == 0),
            ("skillpack-list", ["skillpack", "list"], lambda r: r["status"] == 0),
        ]
        # An actual exported runtime replay report is the strongest CLI proof.
        steps.append(("eval-run-and-export", ["eval", "run", "builtin", "3", name+"-eval.json"], lambda r: r["status"] == 0 and "48/48" in r["stdout"]))
        for task, args, judge in steps:
            data = bench.execute([node, str(arm / "launch.mjs"), *args], workspace, env, 60)
            success = judge(data)
            if task == "eval-run-and-export" and success:
                report_path = workspace / (name+"-eval.json")
                if not report_path.is_file():
                    success = False
                else:
                    report = json.loads(report_path.read_text())
                    trials = report["trials"]
                    success = len(trials) == 48 and all(t["pass"] for t in trials)
                    data["eval_report"] = report
                    data["eval_report_bytes"] = report_path.stat().st_size
                    data["eval_report_sha256"] = bench.sha(report_path)
            observations.append({"arm":name,"task":task,"success":success,**data})
            print(name, task, data["status"], "OK" if success else "not supported/failed", flush=True)
    write_json(out / "capability-trials.json", observations)
    return observations

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--baseline-zip", type=pathlib.Path, required=True)
    p.add_argument("--candidate", type=pathlib.Path, required=True)
    p.add_argument("--out", type=pathlib.Path, required=True)
    p.add_argument("--trials", type=int, default=7)
    p.add_argument("--coding-trials", type=int, default=3)
    args = p.parse_args()
    require(platform.system() == "Linux", "Linux wait4/PTY harness only")
    require(1 <= args.trials <= 30 and 1 <= args.coding_trials <= 10, "Invalid repeat count")
    require(not args.out.exists(), "Choose a new evidence directory")
    node = shutil.which("node")
    require(bool(node and shutil.which("python3")), "Node and Python required")
    args.out.mkdir(parents=True)
    with tempfile.TemporaryDirectory(prefix="vell-major-compare-") as tmp:
        root = pathlib.Path(tmp)
        arms = {"released-0.0.9": root/"baseline", "major-candidate": root/"candidate"}
        baseline = extract_baseline(args.baseline_zip.resolve(), arms["released-0.0.9"])
        candidate = snapshot_candidate(args.candidate.resolve(), arms["major-candidate"])
        versions = {name: version(arm, node, bench.environment(root / f"version-{name}", "http://127.0.0.1:1/v1", "vell")) for name,arm in arms.items()}
        require(versions["released-0.0.9"] == "vell 0.0.9", "Wrong baseline version")
        identities = {name: tree_identity(arm) for name,arm in arms.items()}
        cpumodel = next((l.split(":",1)[1].strip() for l in pathlib.Path("/proc/cpuinfo").read_text().splitlines() if l.startswith("model name")), "unknown")
        meta = {"utc":time.strftime("%Y-%m-%dT%H:%M:%SZ",time.gmtime()),"platform":platform.platform(),"cpu":cpumodel,
                "affinity_cpus":len(os.sched_getaffinity(0)),"python":platform.python_version(),"node":bench.version([node,"--version"]),
                "node_sha256":bench.sha(node),"baseline_archive":baseline,"candidate_runtime":candidate,"versions":versions,
                "identities":identities,"repeat_count":args.trials,"coding_repeat_count":args.coding_trials,
                "method":"Unmodified baseline runtime archive, isolated compiled candidate snapshot, alternating order, fixed local loopback provider. Monotonic spawn-to-exit with wait4; RSS is highest observed child, not process tree. Coding fixtures use PTY and actual pre/post Python tests (no RSS)."}
        write_json(args.out/"environment.json",meta)
        common = timed_common(root, arms, node, args.trials, args.out)
        coding = coding_trials(root, arms, args.coding_trials, args.out)
        caps = capabilities(root, arms, node, args.out)
        meta["runtime_snapshots_unchanged"] = all(tree_identity(arm)==identities[name] for name,arm in arms.items())
        write_json(args.out/"environment.json",meta)
        write_json(args.out/"common-summary.json",summarize(common))
        write_json(args.out/"coding-summary.json",summarize(coding))
        write_json(args.out/"capability-summary.json",[{k:r[k] for k in ["arm","task","success","status","elapsed_ms","maxrss_kib"]} for r in caps])
        require(meta["runtime_snapshots_unchanged"],"Runtime snapshot changed during measurement")
        require(all(r["success"] for r in common+coding),"Common/coding regression detected")
        require(all(r["success"] for r in caps if r["arm"]=="major-candidate"),"Candidate capability check failed")

if __name__ == "__main__":
    main()
