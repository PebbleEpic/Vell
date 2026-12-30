"""Metadata audit regression tests; no source module or external provider executes."""
import hashlib, json, pathlib, shutil, subprocess, tempfile, unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
SCANNER = ROOT / "scripts/audit-production.cjs"
TYPESCRIPT = ROOT / "engine/node_modules/typescript"

class AuditTests(unittest.TestCase):
    def setUp(self):
        if not TYPESCRIPT.is_dir():
            self.skipTest("pinned TypeScript dependency not installed")
        self.tmp = tempfile.TemporaryDirectory(prefix="vell-audit-fixture-")
        self.addCleanup(self.tmp.cleanup)
        base=pathlib.Path(self.tmp.name); self.root=base/"project"; self.private=base/"private"
        (self.root/"scripts").mkdir(parents=True)
        (self.root/"engine/node_modules").mkdir(parents=True)
        # Copy the pinned parser (small synthetic fixture; no package installation).
        shutil.copytree(TYPESCRIPT,self.root/"engine/node_modules/typescript")
        shutil.copyfile(SCANNER,self.root/"scripts/audit-production.cjs")
        self.write("package.json",'{"name":"fixture","private":true,"type":"module"}')
        self.private.mkdir()

    def write(self, name, text):
        f=self.root/name;f.parent.mkdir(parents=True,exist_ok=True);f.write_text(text)

    def scan(self, *args):
        return subprocess.run(["node",str(self.root/"scripts/audit-production.cjs"),*args],
                              capture_output=True,text=True,timeout=15)

    def graph(self):
        return json.loads((self.root/"reports/dependency-graph.json").read_text())

    def test_graph_type_only_and_cycle(self):
        self.write("engine/src/core/a.ts",'import "./b.js";\nimport {type T} from "./types.js";\nconst p=import(process.argv[0]);\n')
        self.write("engine/src/core/b.ts",'export * from "./a.js";\n')
        self.write("engine/src/core/types.ts",'export type T=string;\n')
        r=self.scan("--require-clean");self.assertEqual(r.returncode,0,r.stderr)
        d=self.graph()
        self.assertEqual(d["cycles"],[["engine/src/core/a.ts","engine/src/core/b.ts"]])
        self.assertTrue(any(e["typeOnly"] and e["target"]=="engine/src/core/types.ts" for n in d["nodes"] for e in n["edges"]))
        self.assertEqual(len(d["dynamic"]),2) # fixture dynamic + scanner parser require
        self.assertFalse(d["missing"])

    def test_missing_local_fails_gate_without_claiming_archive_check(self):
        self.write("src/bad.ts",'import "./absent.js";\n')
        r=self.scan("--require-clean")
        self.assertNotEqual(r.returncode,0,r.stderr)
        self.assertEqual(self.graph()["missing"][0]["type"],"unresolved-local")
        f=json.loads((self.root/"reports/file-inventory.json").read_text())
        self.assertFalse(f["coverage"]["archiveReferenceAvailable"])
        self.assertIsNone(f["coverage"]["presentArchivedCount"])

    def test_package_candidate_list_requires_classified_files(self):
        self.write("src/ok.ts","export const x=1;")
        listing=self.private/"source-paths.json"
        listing.write_text(json.dumps(["src/ok.ts","reports/file-inventory.json","missing.ts"]))
        r=self.scan("--package-list",str(listing),"--require-clean")
        self.assertNotEqual(r.returncode,0,r.stderr)
        inventory=json.loads((self.root/"reports/file-inventory.json").read_text())
        self.assertEqual(inventory["coverage"]["packaging"]["unclassifiedCandidatePaths"],["missing.ts"])
        listing.write_text(json.dumps(["src/ok.ts","reports/file-inventory.json"]))
        r=self.scan("--package-list",str(listing),"--require-clean")
        self.assertEqual(r.returncode,0,r.stderr)
        inventory=json.loads((self.root/"reports/file-inventory.json").read_text())
        self.assertEqual(inventory["coverage"]["packaging"]["classifiedCandidatePaths"],1)
        self.assertEqual(inventory["coverage"]["packaging"]["derivedReportCandidatePaths"],1)

    def test_private_hash_match_blocks_even_renamed_path(self):
        text="export const original=123;\n"
        self.write("src/renamed.ts",text)
        archive={"sourceArchiveSha256":"fixture","files":[{"path":"src/original.ts","bytes":len(text.encode()),"lines":1,"sha256":hashlib.sha256(text.encode()).hexdigest()}]}
        (self.private/"archive-file-inventory.json").write_text(json.dumps(archive))
        r=self.scan("--private-out",str(self.private),"--require-clean")
        self.assertNotEqual(r.returncode,0,r.stderr)
        self.assertFalse((self.root/"reports/file-inventory.json").exists())
        actual=json.loads((self.private/"candidate-file-inventory.json").read_text())
        self.assertEqual(actual["coverage"]["presentArchivedCount"],1)
        (self.root/"src/renamed.ts").unlink()
        r=self.scan("--private-out",str(self.private),"--require-clean","--require-archive-reference")
        self.assertEqual(r.returncode,0,r.stderr)
        public=json.loads((self.root/"reports/file-inventory.json").read_text())
        self.assertTrue(public["coverage"]["archiveReferenceAvailable"])
        self.assertEqual(public["coverage"]["presentArchivedCount"],0)
        self.assertNotIn("src/original.ts",(self.root/"reports/file-inventory.json").read_text())

if __name__=="__main__":
    unittest.main()
