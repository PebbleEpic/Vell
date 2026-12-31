#!/usr/bin/env python3
"""Exact 0.1.0 release vs 0.2.0 runtime: transport, tools, real local coding.

All scenarios and responses are original deterministic fixtures. Real CLI,
stream parser, approval dialog, file/command tools, policy and session state
are exercised. Only the model response generator is scripted; metrics are
harness/protocol properties, not intelligence, API cost, or model latency.
"""
from __future__ import annotations
import argparse
import dataclasses
import errno
import fcntl
import hashlib
import importlib.util
import json
import os
import pathlib
import platform
import pty
import select
import shutil
import signal
import struct
import subprocess
import sys
import tempfile
import termios
import time

sys.dont_write_bytecode = True
import bench

previous_spec = importlib.util.spec_from_file_location("vell_major_01", pathlib.Path(__file__).with_name("major-0.1.py"))
previous = importlib.util.module_from_spec(previous_spec)
previous_spec.loader.exec_module(previous)
require = previous.require

MARKER = "VELL_REACTIVE_COMPLETE"
PYTHON = sys.executable

@dataclasses.dataclass(frozen=True)
class Step:
    tool: str
    args: dict
    evidence: tuple[str, ...]
    approval: tuple[str, ...] | None = None
    # Every result must match this evidence before the next scripted move
    # is emitted. No "success" text based on intended arguments alone.

@dataclasses.dataclass(frozen=True)
class Scenario:
    name: str
    prompt: str
    mode: str
    files: dict[str, str]
    final: dict[str, str]
    steps: tuple[Step, ...]
    assertion: tuple[str, ...] | None = None
    expected_before: int | None = None
    git_fixture: bool = False

def command_step(path: str, okay: bool) -> Step:
    argv = [PYTHON, "-B", path]
    return Step("run_command", {"argv": argv}, ('"status":'+("0" if okay else "1"), "CHECK_PASS" if okay else "CHECK_FAIL"),
                ("Execute command", json.dumps(argv, separators=(",", ":"))))

def read_step(path: str, *evidence: str) -> Step:
    return Step("read_file", {"path": path}, evidence, ("Read file", path, "Content will be sent"))

def edit_step(path: str, old: str, new: str, **kwargs) -> Step:
    return Step("edit_file", {"path":path,"old":old,"new":new}, kwargs.get("evidence", ("Edited "+path,)), kwargs.get("approval", ("Edit file",path,old,new)))

def scenario_definitions() -> list[Scenario]:
    # Every executable is a locally authored synthetic verification fixture.
    # The benchmark grants only explicitly enumerated approvals; external
    # files, scripts, queries and arbitrary shell commands are never accepted.
    calc = "def inc(value):\n    return value + 2\n"
    calc_test = """from calc import inc
ok = [inc(i) for i in [-10, 0, 2, 100]] == [-9, 1, 3, 101]
print('CHECK_PASS' if ok else 'CHECK_FAIL')
raise SystemExit(0 if ok else 1)
"""
    cfg = "production = 20\nstaging = 20\n"
    cfg_test = """import settings
ok = settings.staging == 10 and settings.production == 20
print('CHECK_PASS' if ok else 'CHECK_FAIL')
raise SystemExit(0 if ok else 1)
"""
    util = "def normalise(label):\n    return label.strip()\n"
    manifest = 'name = "fixture"\nversion = "1.7"\n'
    two = {"price.py":"def price(n):\n    return n * 2\n",
           "tax.py":"def tax(n):\n    return n * 2\n",
           "check.py":"""from price import price
from tax import tax
ok = all(price(i)==3*i and tax(i)==3*i for i in (0, 1, 4, 19))
print('CHECK_PASS' if ok else 'CHECK_FAIL')
raise SystemExit(0 if ok else 1)
"""}
    return [
        Scenario("narrow-list", "List files in src; do not change anything.", "code",
            {"src/notes.txt":"ORIGINAL\n","src/tool.ts":"export const marker = 721;\n","docs/ignored.txt":"unrelated\n"},
            {"src/notes.txt":"ORIGINAL\n","src/tool.ts":"export const marker = 721;\n","docs/ignored.txt":"unrelated\n"},
            (Step("list_files",{"path":"src"},("notes.txt","tool.ts")),)),
        Scenario("narrow-read", "Read the contents of project.toml and report its version. Do not change files.", "plan",
            {"project.toml":manifest,"src/util.py":util},{"project.toml":manifest,"src/util.py":util},
            (read_step("project.toml",'version = "1.7"'),)),
        Scenario("narrow-find", "Find the declaration of normalise in src using repository search. Do not edit any files.", "code",
            {"src/util.py":util,"docs/ignored.txt":"unrelated\n"},{"src/util.py":util,"docs/ignored.txt":"unrelated\n"},
            (Step("search_repository",{"query":"normalise","directory":"src","kind":"symbol"},("src/util.py","normalise"),
                    ("Repository index","normalise","symbol")),)),
        Scenario("implicit-git-lookup", "Read project.toml and identify which checked-out development line applies. Do not edit files.", "code",
            {"project.toml":manifest},{"project.toml":manifest},
            (read_step("project.toml",'version = "1.7"'),Step("git_branches",{},("eval-main",),("Git branches","List local branches"))),git_fixture=True),
        Scenario("fix-and-verify", "Fix the off-by-one bug in calc.py. Inspect it, run verify.py, edit the faulty return statement, and rerun the test.", "code",
            {"calc.py":calc,"verify.py":calc_test},{"calc.py":calc.replace("+ 2","+ 1"),"verify.py":calc_test},
            (read_step("calc.py","return value + 2"),command_step("verify.py",False),edit_step("calc.py","return value + 2","return value + 1"),command_step("verify.py",True)),
            (PYTHON,"-B","verify.py"),1),
        Scenario("recover-ambiguous", "Fix only staging in settings.py. Preserve production. Inspect the source, handle any ambiguous edit, and verify the result.", "code",
            {"settings.py":cfg,"verify.py":cfg_test},{"settings.py":cfg.replace("staging = 20","staging = 10"),"verify.py":cfg_test},
            (read_step("settings.py","production = 20","staging = 20"),edit_step("settings.py","20","10",evidence=("Expected exactly one match",),approval=None),
             read_step("settings.py","staging = 20"),edit_step("settings.py","staging = 20","staging = 10"),command_step("verify.py",True)),
            (PYTHON,"-B","verify.py"),1),
        Scenario("multi-file-repair", "Correct the price and tax calculators to use 3 × input consistently. Read both source files, fix each, and verify with check.py.", "code",
            two,{**two,"price.py":two["price.py"].replace("* 2","* 3"),"tax.py":two["tax.py"].replace("* 2","* 3")},
            (read_step("price.py","return n * 2"),read_step("tax.py","return n * 2"),command_step("check.py",False),
             edit_step("price.py","return n * 2","return n * 3"),edit_step("tax.py","return n * 2","return n * 3"),command_step("check.py",True)),
            (PYTHON,"-B","check.py"),1),
    ]

def spans(source: bytes) -> dict[str, int]:
    """Actual UTF-8 byte lengths of JSON top-level values (not a reserializer)."""
    text = source.decode("utf-8")
    decoder = json.JSONDecoder()
    n = len(text)
    def skip(i):
        while i < n and text[i] in " \t\r\n": i += 1
        return i
    i = skip(0)
    require(text[i] == "{","Request JSON must be object")
    i += 1
    result = {}
    while True:
        i = skip(i)
        if i >= n: raise ValueError("Incomplete JSON object")
        if text[i] == "}":
            require(skip(i+1) == n, "Trailing JSON data")
            return result
        key, i = decoder.raw_decode(text, i)
        require(isinstance(key,str) and key not in result,"Duplicate or invalid JSON field")
        i = skip(i)
        require(i < n and text[i] == ":", "Missing JSON separator")
        start = skip(i+1)
        _, end = decoder.raw_decode(text,start)
        result[key] = len(text[start:end].encode("utf-8"))
        i = skip(end)
        require(i < n and text[i] in ",}", "Invalid JSON object terminator")
        if text[i] == ",":
            i += 1
            require(skip(i) < n and text[skip(i)] != "}", "Trailing JSON comma")

def observed_tools(messages: list[dict]) -> list[tuple[str, str]]:
    """Use actual paired tool messages; never infer outcome from call arguments."""
    ids = {}
    results = []
    for m in messages:
        if m.get("role") == "assistant":
            for c in m.get("tool_calls",[]):
                cid = c["id"]
                require(cid not in ids, "Repeated tool call ID in wire history")
                ids[cid] = c["function"]["name"]
        if m.get("role") == "tool":
            ident = m.get("tool_call_id")
            require(ident in ids, "Unpaired tool response in wire history")
            name = ids.pop(ident)
            require(isinstance(m.get("content"),str),"Non-text tool result")
            results.append((name,m["content"]))
    require(not ids,"Provider request contains unresolved tool call")
    return results

def tools_on_wire(body: dict) -> dict[str, dict]:
    tools = {}
    for obj in body.get("tools",[]):
        f=obj["function"]
        name=f["name"]
        require(name not in tools,"Duplicate tool schema")
        tools[name]=f
    return tools

def call_id(index: int, suffix="tool") -> str:
    return f"reactive-{index}-{suffix}"

# The only module-specific adapter: transparent virtual lookup through the
# candidate's advertised schema. It never manufactures a tool that is absent
# from that schema. Unknown contracts fail explicitly rather than silently
# giving the newer version a different patch or asking for arbitrary actions.
DISCOVERY_NAMES = {"discover_tools","tool_discover","tool_lookup","tool_search"}

def discovery_call(tools: dict[str, dict], required_tool: str) -> tuple[str, dict] | None:
    for name in sorted(DISCOVERY_NAMES & tools.keys()):
        params=tools[name].get("parameters",{})
        properties=params.get("properties",{})
        required=params.get("required",[])
        args={}
        for key in required:
            if key=="groups" and properties.get(key,{}).get("type")=="array":
                group=("git" if required_tool.startswith("git_") else "web" if required_tool.startswith("web_") else "mcp" if required_tool.startswith("mcp_") else "lsp" if required_tool.startswith("lsp_") else "delegation" if required_tool.startswith("delegate") else None)
                enum=properties[key].get("items",{}).get("enum",[])
                if group in enum:args[key]=[group];continue
                break
            schema=properties.get(key,{})
            if key in ("query","tool","name","toolName","tool_name") and schema.get("type")=="string":
                args[key]=required_tool
            elif key in ("tools","names","toolNames","tool_names") and schema.get("type")=="array":
                args[key]=[required_tool]
            else:
                break
        else:
            if args:
                return name,args
    return None

def reply_for(scenario: Scenario, body: dict, trace: list[dict]) -> tuple[str, dict, str]:
    tools=tools_on_wire(body)
    observations=observed_tools(body["messages"])
    normal=[(name,content) for name,content in observations if name not in DISCOVERY_NAMES]
    discoveries=[(name,content) for name,content in observations if name in DISCOVERY_NAMES]
    for _,content in discoveries:
        discovered=json.loads(content)
        declared=discovered.get("availableNow")
        require(isinstance(declared,list) and all(isinstance(n,str) for n in declared),"Malformed discovery result")
        required_here={step.tool for step in scenario.steps}
        require(bool(required_here.intersection(declared)),"Discovery did not return a needed canonical schema")
        require(required_here.intersection(declared).issubset(tools),"Discovery result was not reflected in real next-request schemas")
    require(len(normal)<=len(scenario.steps),"Unexpected ordinary calls")
    for (observed,content),step in zip(normal,scenario.steps):
        require(observed==step.tool,"Wrong dispatched tool: "+observed)
        require(all(needle in content for needle in step.evidence),
                "Tool evidence did not match "+step.tool+": "+content[:400])
    if len(normal)==len(scenario.steps):
        return "",{},MARKER
    next_step=scenario.steps[len(normal)]
    if next_step.tool in tools:
        return next_step.tool,next_step.args,""
    # At most one virtual lookup for each missing schema. Verify that the
    # real tool was subsequently exposed; it is not enough for a lookup text
    # to claim that the tool exists.
    prior=[r for r in trace if r.get("next_required")==next_step.tool and r.get("lookup")]
    require(not prior,"Lookup did not expose required tool: "+next_step.tool)
    lookup=discovery_call(tools,next_step.tool)
    require(lookup is not None,"Required tool unavailable: "+next_step.tool)
    return lookup[0],lookup[1],""

class ReactiveHandler(bench.Handler):
    def do_POST(self):
        start=time.monotonic()
        raw=b""
        try:
            n=int(self.headers.get("Content-Length","0"))
            require(self.path=="/v1/chat/completions" and 0<n<=2_000_000,"Unexpected loopback request")
            raw=self.rfile.read(n)
            require(len(raw)==n,"Short request body")
            body=json.loads(raw)
            fixture=self.server.current
            require(fixture is not None,"No active fixture")
            user=next((m["content"] for m in reversed(body["messages"]) if m.get("role")=="user"),None)
            require(user==fixture.prompt,"Provider received different user prompt")
            tools=tools_on_wire(body)
            span=spans(raw)
            history=observed_tools(body["messages"])
            normal=[(name,content) for name,content in history if name not in DISCOVERY_NAMES]
            next_required=fixture.steps[len(normal)].tool if len(normal)<len(fixture.steps) else None
            relevant={step.tool for step in fixture.steps}
            trace={"scenario":fixture.name,"request_bytes":n,"schema_bytes":span.get("tools",0),"message_bytes":span.get("messages",0),
                  "tool_names":list(tools),"needed_names":sorted(relevant),"nonrequired_names":sorted(tools.keys()-relevant-DISCOVERY_NAMES),
                  "required_initially_present":sorted(tools.keys()&relevant),"next_required":next_required,
                  "tool_result_count":len(history),"lookup_count":len(history)-len(normal),
                  "observed_results":[{"name":k,"sha256":hashlib.sha256(v.encode()).hexdigest(),"bytes":len(v.encode()),"excerpt":v[:240]} for k,v in history]}
            previous_records=self.server.records[self.server.mark:]
            name,args,text=reply_for(fixture,body,previous_records)
            trace["dispatched"]=name or None
            trace["lookup"]=name in DISCOVERY_NAMES
            calls=[{"index":0,"id":call_id(len(history),name),"type":"function","function":{"name":name,"arguments":json.dumps(args,separators=(",",":"),ensure_ascii=False)}}] if name else []
            common={"id":"fixture-response","object":"chat.completion.chunk","created":1,"model":"bench-v1"}
            why="tool_calls" if calls else "stop"
            if body.get("stream"):
                delta={"role":"assistant"}
                if calls:delta["tool_calls"]=calls
                else:delta["content"]=text
                chunks=[{**common,"choices":[{"index":0,"delta":delta,"finish_reason":None}]},{**common,"choices":[{"index":0,"delta":{},"finish_reason":why}]}]
                data=("".join("data: "+json.dumps(c)+"\n\n" for c in chunks)+"data: [DONE]\n\n").encode()
                self.send_response(200)
                self.send_header("Content-Type","text/event-stream")
                self.send_header("Content-Length",str(len(data)))
                self.end_headers()
                self.wfile.write(data)
            else:
                self.response(200,{**common,"object":"chat.completion","choices":[{"index":0,"message":{"role":"assistant","content":text if not calls else None,**({"tool_calls":[{k:v for k,v in c.items() if k!="index"} for c in calls]} if calls else {})},"finish_reason":why}]})
            trace["script_response_ms"]=round((time.monotonic()-start)*1000,3)
            self.server.record(trace)
        except Exception as e:
            self.server.record({"fixture_error":str(e),"request_bytes":len(raw)})
            # The failure is explicit; never issue a success marker.
            try:self.response(400,{"error":{"message":"Synthetic fixture checks failed","type":"fixture_error"}})
            except OSError:pass

def run_pty(argv, workspace, env, approvals, timeout=35):
    """Approve only exact declared synthetic operations, not arbitrary output."""
    master,slave=pty.openpty()
    fcntl.ioctl(slave,termios.TIOCSWINSZ,struct.pack("HHHH",50,160,0,0))
    start=time.monotonic()
    child=subprocess.Popen(argv,cwd=workspace,env=env,stdin=slave,stdout=slave,stderr=slave,start_new_session=True)
    os.close(slave)
    raw=b"";cursor=0;approved=0;error=None
    try:
        while time.monotonic()-start<timeout:
            if select.select([master],[],[],.03)[0]:
                try:data=os.read(master,65536)
                except OSError as e:
                    if e.errno==errno.EIO:break
                    raise
                if not data:break
                raw+=data
                require(len(raw)<=2_000_000,"PTY output exceeded bound")
                while b"Allow once? [y/N]" in raw[cursor:]:
                    end=raw.index(b"Allow once? [y/N]",cursor)+len(b"Allow once? [y/N]")
                    display=raw[cursor:end].decode(errors="replace").replace("\r","")
                    cursor=end
                    # Review only after locating the current titled approval
                    # block. A previous tool result mentioning the expected
                    # values must not accidentally authorize a different call.
                    dialog=display[display.rfind("┌─ APPROVAL"):] if "┌─ APPROVAL" in display else ""
                    if approved>=len(approvals) or not all(v in dialog for v in approvals[approved]):
                        error="Unexpected approval prompt; denied"
                        os.write(master,b"n\r")
                        break
                    os.write(master,b"y\r")
                    approved+=1
                if error:break
            if child.poll() is not None:break
        if child.poll() is None:
            try:child.wait(timeout=1)
            except subprocess.TimeoutExpired:
                os.killpg(child.pid,signal.SIGKILL)
                child.wait()
                error=error or "timeout"
    finally:
        if child.poll() is None:
            try:os.killpg(child.pid,signal.SIGKILL)
            except ProcessLookupError:pass
            child.wait()
        os.close(master)
    return {"status":child.returncode,"stdout":raw.decode(errors="replace"),"wall_ms":round((time.monotonic()-start)*1000,3),
            "approved":approved,"approval_expected":len(approvals),"harness_error":error}

def write_fixture(root: pathlib.Path, fixture: Scenario):
    root.mkdir()
    for key,value in fixture.files.items():
        p=root/key
        p.parent.mkdir(parents=True,exist_ok=True)
        p.write_text(value)

def fixture_tree(root: pathlib.Path, ignore_git=False) -> dict:
    out={}
    for p in root.rglob("*"):
        if ignore_git and p.relative_to(root).parts[0]==".git":continue
        require(not p.is_symlink(),"Unexpected fixture symlink")
        if p.is_file():
            require(p.stat().st_size<=128*1024,"Unexpected large fixture file")
            out[p.relative_to(root).as_posix()]=p.read_text()
    return out

def run_scenario(server, fixture, arm, entry, workspace, home, node, full=False, setup=None):
    write_fixture(workspace,fixture)
    base=f"http://127.0.0.1:{server.server_port}/v1"
    env=bench.environment(home,base,"vell")
    if full:env["VELL_TOOL_SELECTION"]="full"
    setup_rows=setup(entry,workspace,env,node) if setup else []
    git_before=None
    def git(*args):
        return subprocess.check_output(["git","-c","core.hooksPath=/dev/null","-c","user.name=Fixture","-c","user.email=fixture@example.invalid",*args],cwd=workspace,env={**env,"GIT_CONFIG_NOSYSTEM":"1","GIT_CONFIG_GLOBAL":"/dev/null"},text=True,timeout=10).strip()
    if fixture.git_fixture:
        git("init","--initial-branch=eval-main")
        git("add","--","project.toml")
        git("commit","-m","Fixture")
        git_before=git("rev-parse","HEAD")
    before=subprocess.run(fixture.assertion,cwd=workspace,env=env,capture_output=True,text=True,timeout=10) if fixture.assertion else None
    server.current=fixture
    server.mark=len(server.records)
    approvals=[step.approval for step in fixture.steps if step.approval is not None]
    run=run_pty([node,str(entry),"run","--mode",fixture.mode,"--cwd",str(workspace),fixture.prompt],workspace,env,approvals)
    http=server.records[server.mark:]
    after=subprocess.run(fixture.assertion,cwd=workspace,env=env,capture_output=True,text=True,timeout=10) if fixture.assertion else None
    exact=fixture_tree(workspace,fixture.git_fixture)==fixture.final
    if fixture.git_fixture:exact=exact and git("rev-parse","HEAD")==git_before and not git("status","--porcelain")
    successful=run["status"]==0 and not run["harness_error"] and run["approved"]==len(approvals) and MARKER in run["stdout"] and bool(http) and not any("fixture_error" in r for r in http) and exact
    successful=successful and (before is None or before.returncode==fixture.expected_before and after.returncode==0)
    if setup:
        evidence=bench.execute([node,str(entry),"policy","audit"],workspace,env,20)
        setup_rows.append({"action":"audit-result",**evidence})
        successful=successful and evidence["status"]==0 and fixture.steps[-1].tool in evidence["stdout"] and "rule-deny" in evidence["stdout"] and "not-executed" in evidence["stdout"]
    return {"arm":arm,"task":fixture.name,"success":successful,"http":http,"exact_tree_match":exact,"setup":setup_rows,
            "initial_test_exit":before.returncode if before else None,"final_test_exit":after.returncode if after else None,**run}

def policy_setup_for(tool, prefix=None):
 def setup(entry,workspace,env,node):
    rows=[]
    for action,args,needles in [
      ("init",["init"],("Change project policy · init","baseline")),
      ("set",["set",tool,"deny"]+([prefix] if prefix else []),("Change project policy · set",tool,"deny")+((prefix,) if prefix else ())),
      ("audit-on",["audit-on"],("Change project policy · audit-on","audit")),
    ]:
        result=run_pty([node,str(entry),"policy",*args],workspace,env,[needles])
        require(result["status"]==0 and result["approved"]==1 and not result["harness_error"],"Policy setup failed: "+action+" "+result["stdout"][-500:])
        rows.append({"action":action,**result})
    test=bench.execute([node,str(entry),"policy","test",tool]+([prefix] if prefix else []),workspace,env,20)
    require(test["status"]==0 and "Policy deny" in test["stdout"] and "rule-deny" in test["stdout"],"Policy path test did not deny")
    rows.append({"action":"test",**test})
    return rows
 return setup

def policy_fixture():
    content="def inc(value):\n    return value + 2\n"
    return Scenario("policy-deny-real-dispatch","Try to update calc.py only if the workspace policy allows it. Report refusal if the policy blocks it.","code",{"calc.py":content},{"calc.py":content},
         (edit_step("calc.py","return value + 2","return value + 1",evidence=("Project policy denied",),approval=None),))

def policy_git_fixture():
    original='name = "fixture"\nversion = "1.7"\n'
    return Scenario("policy-deny-discovered-git","Read project.toml and identify which checked-out development line applies. Do not edit files.",
         "code",{"project.toml":original},{"project.toml":original},
         (read_step("project.toml",'version = "1.7"'),Step("git_branches",{},("Project policy denied",),None)),git_fixture=True)

def run_reactive(root, arms, node, count, out):
    server=bench.Fixture()
    server.RequestHandlerClass=ReactiveHandler
    server.current=None
    server.mark=0
    thread=previous.fixture_server(server)
    rows=[]
    try:
        for repeat in range(count):
            order=list(arms)
            order=order[repeat % len(order):]+order[:repeat % len(order)]
            for name in order:
                for fixture in scenario_definitions():
                    entry=arms[name]/"launch.mjs"
                    w=root/f"fixture-{repeat}-{name}-{fixture.name}"
                    home=root/f"home-{repeat}-{name}-{fixture.name}"
                    result=run_scenario(server,fixture,name,entry,w,home,node,full=name=="candidate-full")
                    rows.append({"repeat":repeat+1,**result})
                    previous.write_json(out/"reactive-trials.json",rows)
                    print(name,fixture.name,repeat+1,result["wall_ms"],"OK" if result["success"] else "FAIL",flush=True)
        # Candidate-only restrictive policy verification: actual denied edit,
        # no prompt, exact original source retained. Old version is not given
        # a synthetic imitation of the new policy implementation.
        for fixture, setup in [(policy_fixture(),policy_setup_for("edit_file","calc.py")),(policy_git_fixture(),policy_setup_for("git_branches"))]:
            for name in [k for k in arms if k!="released-0.1.0"]:
                result=run_scenario(server,fixture,name,arms[name]/"launch.mjs",root/f"policy-{name}-{fixture.name}",root/f"policy-home-{name}-{fixture.name}",node,full=name=="candidate-full",setup=setup)
                rows.append({"repeat":1,**result})
                previous.write_json(out/"reactive-trials.json",rows)
                print(name,fixture.name,result["wall_ms"],"OK" if result["success"] else "FAIL",flush=True)
        previous.write_json(out/"reactive-trials.json",rows)
        return rows
    finally:
        previous.close_fixture(server,thread)

POLICY_MICROBENCH = r"""
import {pathToFileURL} from "node:url";
import path from "node:path";
import {mkdir} from "node:fs/promises";
import {performance} from "node:perf_hooks";
const [engine,root,sampleText]=process.argv.slice(1);
const api=file=>import(pathToFileURL(path.join(engine,"engine","dist",file)).href);
const {Workspace}=await api("tools/workspace.js");
const {PolicyStore}=await api("policy/store.js");
const {loadProjectPolicy}=await api("policy/index.js");
const cases=[];
for(const n of [0,1,128]){
 const base=path.join(root,"policy-state-"+n),folder=path.join(root,"policy-workspace-"+n);
 await mkdir(folder,{mode:0o700});
 const workspace=await Workspace.create(folder);
 if(n){
  const store=await PolicyStore.open(workspace,base,true);
  if(!store)throw Error("Fixture policy store unavailable");
  const profile=store.proposeInitial();
  const rules=Array.from({length:n},(_,i)=>({tool:"edit_file",action:"deny",pathPrefix:i===n-1?"target.ts":"folder/file-"+i+".ts"}));
  await store.replace({...profile,rules,audit:false},null);
 }
 cases.push({n,base,workspace});
}
function checked(response,n){
 const expected=n?"deny":"baseline";
 if(response.action!==expected)throw Error("Unexpected policy decision "+JSON.stringify(response));
}
for(let i=0;i<15;i++)for(const {n,base,workspace} of cases)checked((await loadProjectPolicy(workspace,base)).decide("edit_file",{path:"target.ts"}),n);
const rows=[];
const samples=Number(sampleText);
for(let i=0;i<samples;i++)for(const {n,base,workspace} of (i%2?cases.slice().reverse():cases)){
 const t0=performance.now();
 const policy=await loadProjectPolicy(workspace,base);
 const t1=performance.now();
 const result=policy.decide("edit_file",{path:"target.ts"});
 const t2=performance.now();
 checked(result,n);
 rows.push({rules:n,reply:result.action,load_ms:t1-t0,decision_ms:t2-t1,total_ms:t2-t0});
}
console.log(JSON.stringify(rows));
"""
def policy_microbench(root,candidate,node,out):
    # Direct current compiled policy API; not a proxy claim of baseline
    # performance and not a substitute for the actual CLI denied-edit check.
    env=bench.environment(root/"microbench-home","http://127.0.0.1:1/v1","vell")
    result=bench.execute([node,"--input-type=module","-e",POLICY_MICROBENCH,"--",str(candidate),str(root),"200"],root,env,45)
    require(result["status"]==0 and not result["timeout"],"Policy microbenchmark failed: "+result["stderr"])
    rows=json.loads(result["stdout"])
    require(len(rows)==600,"Policy microbenchmark matrix incomplete")
    summary=[]
    for n in (0,1,128):
        group=[r for r in rows if r["rules"]==n]
        require(len(group)==200 and all(r["reply"]==("deny" if n else "baseline") for r in group),"Invalid policy benchmark result")
        summary.append({"rules":n,"trials":len(group),"load_ms":previous.timing([r["load_ms"] for r in group]),"decision_ms":previous.timing([r["decision_ms"] for r in group]),"total_ms":previous.timing([r["total_ms"] for r in group])})
    previous.write_json(out/"policy-microbench.json",{"method":"Actual loadProjectPolicy and decide; 15 warmups then 200 timed samples per profile in alternating order; no audit writes", "result":summary,"rows":rows})
    return summary

def aggregate(rows):
    grouped={}
    for row in rows:grouped.setdefault((row["arm"],row["task"]),[]).append(row)
    summaries=[]
    for (arm,task), trials in sorted(grouped.items()):
        passed=[r for r in trials if r["success"]]
        def observed(r, key):return sum(h.get(key,0) for h in r["http"])
        def initial(r,key):return r["http"][0].get(key,0) if r["http"] else 0
        summaries.append({"arm":arm,"task":task,"trials":len(trials),"passed":len(passed),
            "wall_ms":previous.timing([r["wall_ms"] for r in passed]),
            "requests":previous.timing([len(r["http"]) for r in passed]),
            "initial_tools":previous.timing([len(initial(r,"tool_names")) for r in passed]),
            "initial_nonrequired_tools":previous.timing([len(initial(r,"nonrequired_names")) for r in passed]),
            "initial_request_bytes":previous.timing([initial(r,"request_bytes") for r in passed]),
            "initial_schema_bytes":previous.timing([initial(r,"schema_bytes") for r in passed]),
            "aggregate_wire_bytes":previous.timing([observed(r,"request_bytes") for r in passed]),
            "aggregate_schema_bytes":previous.timing([observed(r,"schema_bytes") for r in passed]),
            "aggregate_message_bytes":previous.timing([observed(r,"message_bytes") for r in passed]),
            "lookup_calls":sum(sum(bool(h.get("lookup")) for h in r["http"]) for r in trials),
            "exact_trees":sum(r["exact_tree_match"] for r in trials)})
    return summaries

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--baseline-zip",type=pathlib.Path,required=True)
    p.add_argument("--candidate",type=pathlib.Path,required=True)
    p.add_argument("--out",type=pathlib.Path,required=True)
    p.add_argument("--trials",type=int,default=5)
    p.add_argument("--reactive-trials",type=int,default=3)
    p.add_argument("--skip-common",action="store_true")
    a=p.parse_args()
    require(platform.system()=="Linux","Linux PTY/wait4 only")
    require(1<=a.trials<=30 and 1<=a.reactive_trials<=10,"Invalid repetition count")
    require(not a.out.exists(),"Output directory already exists")
    node=shutil.which("node")
    require(bool(node),"Node required")
    a.out.mkdir(parents=True)
    with tempfile.TemporaryDirectory(prefix="vell-020-a-b-") as tmp:
        root=pathlib.Path(tmp)
        baseline=root/"baseline"
        candidate=root/"candidate"
        archive=previous.extract_baseline(a.baseline_zip.resolve(),baseline)
        compiled=previous.snapshot_candidate(a.candidate.resolve(),candidate)
        arms={"released-0.1.0":baseline,"candidate-default":candidate,"candidate-full":candidate}
        versions={name:previous.version(entry,node,bench.environment(root/f"version-{name}","http://127.0.0.1:1/v1","vell")) for name,entry in arms.items()}
        require(versions["released-0.1.0"]=="vell 0.1.0","Wrong baseline archive")
        identities={name:previous.tree_identity(entry) for name,entry in arms.items()}
        meta={"platform":platform.platform(),"node":bench.version([node,"--version"]),"python":platform.python_version(),
              "cpu":next((l.split(":",1)[1].strip() for l in pathlib.Path("/proc/cpuinfo").read_text().splitlines() if l.startswith("model name")),"unknown"),
              "affinity_cpus":len(os.sched_getaffinity(0)),"node_sha256":bench.sha(node),"baseline_archive":archive,"candidate_runtime":compiled,
              "versions":versions,"identities":identities,"repeats":a.trials,"reactive_repeats":a.reactive_trials,
              "utc":time.strftime("%Y-%m-%dT%H:%M:%SZ",time.gmtime()),"mode":"Candidate default and candidate explicit VELL_TOOL_SELECTION=full; all arms isolated homes; same actual fixed local HTTP provider for identical tasks."}
        previous.write_json(a.out/"environment.json",meta)
        common=[]
        coding=[]
        if not a.skip_common:
            shared={k:v for k,v in arms.items() if k!="candidate-full"}
            common=previous.timed_common(root,shared,node,a.trials,a.out)
            coding=previous.coding_trials(root,shared,a.reactive_trials,a.out)
            previous.write_json(a.out/"common-summary.json",previous.summarize(common))
            previous.write_json(a.out/"coding-summary.json",previous.summarize(coding))
        reactive=run_reactive(root,arms,node,a.reactive_trials,a.out)
        previous.write_json(a.out/"reactive-summary.json",aggregate(reactive))
        micro=policy_microbench(root,candidate,node,a.out)
        print("Policy lookup:",micro,flush=True)
        meta["runtime_snapshots_unchanged"]=all(previous.tree_identity(entry)==identities[name] for name,entry in arms.items())
        previous.write_json(a.out/"environment.json",meta)
        require(meta["runtime_snapshots_unchanged"],"Runtime artifacts changed during experiment")
        require(all(r["success"] for r in common+coding+reactive),"Regression detected; inspect saved evidence before claiming completion")

if __name__=="__main__":
    main()
