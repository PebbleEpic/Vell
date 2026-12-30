import importlib.util
import pathlib
import unittest
spec=importlib.util.spec_from_file_location("version",pathlib.Path(__file__).with_name("release-version.py"))
v=importlib.util.module_from_spec(spec);spec.loader.exec_module(v)
class ReleaseVersionTests(unittest.TestCase):
    def test_patch(self):
        self.assertEqual(v.recommend("0.0.1",2499)["next"],"0.0.2")
    def test_minor_at_boundary(self):
        self.assertEqual(v.recommend("0.0.9",2500)["next"],"0.1.0")
    def test_minor_resets_patch(self):
        self.assertEqual(v.recommend("0.1.9",2501)["next"],"0.2.0")
    def test_invalid_input(self):
        for version in ["v0.1.0","0.0","00.1.0"]:
            with self.assertRaises(ValueError):v.recommend(version,1)
        with self.assertRaises(ValueError):v.recommend("0.0.1",-1)
    def test_paths(self):
        self.assertTrue(v.included("engine/src/core/agent.ts"))
        self.assertTrue(v.included("tests/smoke.py"))
        for p in ["dist/vell.mjs","package-lock.json","docs/demo.ts","engine/vendor/tokenizer/lite.cjs","node_modules/x.ts","assets/a.png","src/foo.generated.ts"]:
            self.assertFalse(v.included(p),p)
if __name__=="__main__":unittest.main()
