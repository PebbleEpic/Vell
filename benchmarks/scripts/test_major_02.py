#!/usr/bin/env python3
"""Independent pure harness tests; the major-0.2 CLI performs the integration runs."""
import importlib.util
import json
import pathlib
import sys
import unittest

sys.dont_write_bytecode=True
spec=importlib.util.spec_from_file_location("major02",pathlib.Path(__file__).with_name("major-0.2.py"))
major=importlib.util.module_from_spec(spec)
sys.modules[spec.name]=major
spec.loader.exec_module(major)

class TransportTests(unittest.TestCase):
    def test_spans_preserve_actual_utf8_wire_not_reserialized(self):
        raw=' {"messages": [ {"content":"a\\\"😀"} ], "tools" : [  ], "stream": true } '.encode()
        lengths=major.spans(raw)
        self.assertEqual(lengths["messages"],len('[ {"content":"a\\\"😀"} ]'.encode()))
        self.assertEqual(lengths["tools"],4)
        self.assertEqual(lengths["stream"],4)
    def test_reject_duplicate_field_and_invalid_root(self):
        for source in [b'{"a":1,"a":2}',b'[1]',b'{"a":1,}',b'{"a":1} 3']:
            with self.assertRaises((RuntimeError,ValueError,IndexError)):
                major.spans(source)
    def test_tool_evidence_requires_actual_paired_result(self):
        assistant={"role":"assistant","tool_calls":[{"id":"c","function":{"name":"read_file"}}]}
        result={"role":"tool","tool_call_id":"c","content":"actual"}
        self.assertEqual(major.observed_tools([assistant,result]),[("read_file","actual")])
        with self.assertRaises(RuntimeError):major.observed_tools([result])
        with self.assertRaises(RuntimeError):major.observed_tools([assistant])
    def test_lookup_only_advertised_and_known_groups(self):
        schema={"discover_tools":{"parameters":{"properties":{"groups":{"type":"array","items":{"enum":["git","all"]}}},"required":["groups"]}}}
        self.assertEqual(major.discovery_call(schema,"git_branches"),("discover_tools",{"groups":["git"]}))
        self.assertIsNone(major.discovery_call(schema,"web_fetch"))
        self.assertIsNone(major.discovery_call({},"git_branches"))
    def test_refuse_to_continue_on_wrong_tool_result(self):
        fixture=major.scenario_definitions()[0]
        body={"messages":[{"role":"assistant","tool_calls":[{"id":"c","function":{"name":"list_files"}}]},
                          {"role":"tool","tool_call_id":"c","content":"wrong result"}],"tools":[]}
        with self.assertRaisesRegex(RuntimeError,"evidence"):
            major.reply_for(fixture,body,[])
    def test_resume_after_actual_list_evidence(self):
        fixture=major.scenario_definitions()[0]
        body={"messages":[{"role":"assistant","tool_calls":[{"id":"c","function":{"name":"list_files"}}]},
                          {"role":"tool","tool_call_id":"c","content":"notes.txt tool.ts"}],"tools":[]}
        self.assertEqual(major.reply_for(fixture,body,[]),("",{},major.MARKER))
    def test_discovery_requires_next_actual_schema(self):
        fixture=next(s for s in major.scenario_definitions() if s.name=="implicit-git-lookup")
        messages=[
          {"role":"assistant","tool_calls":[{"id":"r","function":{"name":"read_file"}}]},
          {"role":"tool","tool_call_id":"r","content":'version = "1.7"'},
          {"role":"assistant","tool_calls":[{"id":"d","function":{"name":"discover_tools"}}]},
          {"role":"tool","tool_call_id":"d","content":json.dumps({"availableNow":["git_branches"],"note":"next request"})},
        ]
        body={"messages":messages,"tools":[]}
        with self.assertRaisesRegex(RuntimeError,"actual|reflected"):
            major.reply_for(fixture,body,[])
        body["tools"]=[{"function":{"name":"git_branches"}}]
        self.assertEqual(major.reply_for(fixture,body,[]),("git_branches",{},""))
    def test_fixture_expected_changes_and_approval_sequence(self):
        cases=major.scenario_definitions()
        self.assertEqual(len(cases),7)
        self.assertEqual(len(set(s.prompt for s in cases)),len(cases))
        repair=next(s for s in cases if s.name=="fix-and-verify")
        self.assertEqual(len(repair.steps),4)
        self.assertTrue(all(s.approval for s in repair.steps))
        ambiguous=next(s for s in cases if s.name=="recover-ambiguous")
        self.assertIsNone(ambiguous.steps[1].approval)
        self.assertIn("production = 20",ambiguous.final["settings.py"])
        self.assertIn("staging = 10",ambiguous.final["settings.py"])

if __name__=="__main__":unittest.main()
