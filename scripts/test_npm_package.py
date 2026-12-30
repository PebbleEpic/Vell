"""Unit tests for input integrity and deterministic npm archive construction."""
import importlib.util, hashlib, json, pathlib, tarfile, tempfile, unittest, zipfile
spec=importlib.util.spec_from_file_location("npm_package",pathlib.Path(__file__).with_name("npm-package.py"))
package=importlib.util.module_from_spec(spec);spec.loader.exec_module(package)

def sample(root,mutation=None):
    files={
      "launch.mjs":b"#!/usr/bin/env node\nconsole.log('fixture')\n","dist/vell.mjs":b"fixture",
      "engine/dist/cli/main.js":b"fixture","engine/dist/cli/args.js":b"fixture",
      "engine/package.json":package.jsonbytes({"version":"0.0.5"}),
      "SBOM.cdx.json":b"{}","BUILD-PROVENANCE.json":package.jsonbytes({"version":"0.0.5"})
    }
    deps=[]
    for name in ("ink","react","marked","string-width"):
        loc="node_modules/"+name
        dep={"bundled":True,"location":loc,"lockfile":"package-lock.json","name":name,"version":"1.0.0",
             "license":"MIT","integrity":"sha512-"+"A"*86+"==","url":"https://registry.npmjs.org/"+name}
        deps.append(dep);files[loc+"/package.json"]=package.jsonbytes({"name":name,"version":"1.0.0","license":"MIT"})
    files["DEPENDENCY-LOCK.json"]=package.jsonbytes({"dependencies":deps})
    files["SHA256SUMS.txt"]="".join(f"{package.sha(data)}  {name}\n" for name,data in sorted(files.items())).encode()
    if mutation:mutation(files)
    path=root/"runtime.zip"
    with zipfile.ZipFile(path,"w") as z:
        for name,data in files.items():z.writestr(name,data)
    return path

class PackagingTests(unittest.TestCase):
    def test_manifest_mismatch(self):
        with tempfile.TemporaryDirectory() as t:
            root=pathlib.Path(t)
            f=sample(root,lambda f:f.update({"launch.mjs":b"modified"}))
            with self.assertRaisesRegex(ValueError,"hash mismatch"):package.verified_runtime(f)
    def test_traversal(self):
        with tempfile.TemporaryDirectory() as t:
            root=pathlib.Path(t);f=sample(root,lambda f:f.update({"../evil":b"not allowed"}))
            with self.assertRaisesRegex(ValueError,"Unsafe archive path"):package.verified_runtime(f)
    def test_missing_file(self):
        with tempfile.TemporaryDirectory() as t:
            root=pathlib.Path(t);f=sample(root,lambda f:f.pop("dist/vell.mjs"))
            with self.assertRaisesRegex(ValueError,"coverage mismatch"):package.verified_runtime(f)
    def test_license_follows_reviewed_first_party_text(self):
        self.assertEqual(package.license_id({}),"UNLICENSED")
        with self.assertRaisesRegex(ValueError,"Unrecognized"):package.license_id({"LICENSE":b"wrong"})
        own=pathlib.Path(__file__).resolve().parents[1]/"LICENSE"
        if own.exists():self.assertEqual(package.license_id({"LICENSE":own.read_bytes()}),"MIT")
    def test_deterministic_tarball(self):
        with tempfile.TemporaryDirectory() as t:
            root=pathlib.Path(t);f=sample(root)
            a,v,count,h=package.make_archive(f,root/"a");b,_,_,h2=package.make_archive(f,root/"b")
            self.assertEqual(v,"0.0.5");self.assertEqual(count,4);self.assertEqual(h,h2);self.assertEqual(a.read_bytes(),b.read_bytes())
            with tarfile.open(a) as tar:
                manifest=json.load(tar.extractfile("package/package.json"))
                self.assertEqual(manifest["bin"],{"vell":"launch.mjs"})
                self.assertTrue(manifest["private"]);self.assertEqual(manifest["license"],"UNLICENSED")
                self.assertNotIn("scripts",manifest);self.assertEqual(tar.getmember("package/launch.mjs").mode,0o755)
                self.assertEqual(sorted(manifest["bundleDependencies"]),sorted(manifest["dependencies"]))
            with self.assertRaisesRegex(ValueError,"Refusing to replace"):package.make_archive(f,root/"a")
if __name__=="__main__":unittest.main()
