"""Independent tests for release fail-closed behavior; no source archive needed."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
import zipfile
spec=importlib.util.spec_from_file_location("release",Path(__file__).with_name("production-release.py"))
release=importlib.util.module_from_spec(spec);spec.loader.exec_module(release)

class ReleaseTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)
        for rel in ("README.md","package.json","package-lock.json","engine/package.json",
                    "engine/package-lock.json","build.mjs","launch.mjs","engine/tsconfig.json",
                    "vell","vell.cmd","install.cmd","scripts/install.mjs","scripts/production-release.py","src/vell/main.tsx"):
            self.put(rel,b"synthetic")
    def put(self,rel,data):
        p=self.root/rel;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(data)
    def approved(self):
        r=release.review_candidate(self.root)
        r.update(status="approved",reviewer="fixture",review_note="test only")
        for item in r["files"].values():item["origin"]="vell-independent"
        return r
    def test_candidate_pending(self):
        r=release.review_candidate(self.root)
        self.assertEqual(r["status"],"pending-review")
        with self.assertRaisesRegex(ValueError,"unapproved"):release.check_review(self.root,r)
    def test_mutation_fails_review(self):
        r=self.approved()
        release.check_review(self.root,r)
        self.put("src/vell/main.tsx",b"changed")
        with self.assertRaisesRegex(ValueError,"changed since approval"):release.check_review(self.root,r)
    def test_private_original_path_excluded(self):
        for rel in ["src/services/private.ts","reference/original.zip","evidence/raw.txt",
                    "screenshots/private.png","docs/architecture/private.json","tests/visual-renderer/private.js"]:
            self.put(rel,b"not releasable")
        candidate=release.review_candidate(self.root)
        self.assertFalse(any("private" in p or "original" in p or "raw.txt" in p for p in candidate["files"]))
    def test_windows_launcher_paths_reviewed_without_ps1_shadow(self):
        self.put("vell.ps1",b"legacy wrapper")
        candidate=release.review_candidate(self.root)
        self.assertNotIn("vell.ps1",candidate["files"])
        for path in ("install.cmd","scripts/install.mjs","vell.cmd"):
            self.assertIn(path,candidate["files"])
    def test_repo_license_and_gitignore_reviewed(self):
        self.put("LICENSE",b"MIT License fixture")
        self.put(".gitignore",b"node_modules/")
        candidate=release.review_candidate(self.root)
        self.assertIn("LICENSE",candidate["files"])
        self.assertIn(".gitignore",candidate["files"])
    def test_unreviewed_active_module_fails(self):
        r=self.approved();self.put("engine/src/new.ts",b"unreviewed")
        with self.assertRaisesRegex(ValueError,"Unreviewed source"):release.check_review(self.root,r)
    def test_secret_error_has_no_value(self):
        secret=b"ghp_"+bytes([97])*36
        self.put("src/vell/main.tsx",secret)
        with self.assertRaises(ValueError) as ctx:release.check_review(self.root,self.approved())
        self.assertNotIn(secret.decode(),str(ctx.exception))
        self.assertIn("github-token",str(ctx.exception))
    def test_safe_file_read_rejects_escape(self):
        with self.assertRaises(ValueError):release.read_safe(self.root,"../outside")
    def test_reproducible_zip(self):
        data={"one.txt":b"one","two.txt":b"two"}
        x=self.root/"x.zip";y=self.root/"y.zip"
        self.assertEqual(release.zip_release(x,data),release.zip_release(y,dict(reversed(list(data.items())))))
        with zipfile.ZipFile(x) as z:
            self.assertEqual(z.namelist(),["SHA256SUMS.txt","one.txt","two.txt"])
            self.assertIn(release.sha(data["one.txt"]),z.read("SHA256SUMS.txt").decode())
    def test_archive_scan_preflight(self):
        out=self.root/"blocked.zip"
        with self.assertRaises(ValueError):release.zip_release(out,{"bad.txt":b"gsk_"+b"a"*46})
        self.assertFalse(out.exists())
    def test_lock_rejects_non_registry(self):
        item={"name":"sample","version":"1.0.0","license":"MIT","resolved":"file:local",
              "integrity":"sha512-"+("A"*86)+"=="}
        for rel in release.LOCKS:self.put(rel,json.dumps({"lockfileVersion":3,"packages":{"node_modules/sample":item}}).encode())
        with self.assertRaisesRegex(ValueError,"integrity"):release.locks(self.root)
    def test_runtime_closure_nested_dependency(self):
        keys=[("package-lock.json","node_modules/ink"),("package-lock.json","node_modules/ink/node_modules/type-fest")]
        deps={keys[0]:{"name":"ink","location":keys[0][1],"platformBound":False,"dependencies":{"type-fest":"1.0.0"},"optionalDependencies":{},"peerDependencies":{},"peerDependenciesMeta":{}},
              keys[1]:{"name":"type-fest","location":keys[1][1],"platformBound":False,"dependencies":{},"optionalDependencies":{},"peerDependencies":{},"peerDependenciesMeta":{}}}
        self.put(keys[1][1]+"/package.json",b"{}")
        self.assertEqual(release.runtime_closure(self.root,deps,{keys[0]}),set(keys))
        deps[keys[1]]["platformBound"]=True
        with self.assertRaisesRegex(ValueError,"Platform-specific"):release.runtime_closure(self.root,deps,{keys[0]})

if __name__=="__main__":unittest.main()
