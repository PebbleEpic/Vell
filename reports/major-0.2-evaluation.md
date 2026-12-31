# Vell 0.2 evaluation: precise transport, reactive coding, and policy

This report measures the native Vell harness, not model intelligence. The
comparison uses the exact **released 0.1.0 runtime** and a compiled 0.2.0
runtime snapshot, both with the same scripted loopback provider and
controlled synthetic repositories. It deliberately separates task
correctness, raw wire measurements, tool exposure, latency and overhead.

## Methodology and reproduction

From the 0.2.0 source tree after compiling it:

```sh
python3 -B benchmarks/scripts/test_major_02.py
python3 -B benchmarks/scripts/major-0.2.py \
  --baseline-zip /path/to/Vell-0.1.0-Runtime.zip \
  --candidate . --out /tmp/vell-020-unique-evidence \
  --trials 7 --reactive-trials 3
```

The old runtime artifact is extracted unchanged in a temporary directory.
Its archive checksum manifest is verified entry-by-entry, with strict
archive entry/path bounds and complete file coverage. The compiled candidate
is copied separately, and content fingerprints before/after the copy and
after execution must agree. No new code is overlaid on the old runtime.
Every launch uses that arm's own original `launch.mjs`. The default and
`VELL_TOOL_SELECTION=full` arms share the exact same candidate snapshot;
only that environment switch differs.

The previous common startup, turn, target-directory listing, and coding
fixtures remain unchanged and are reused explicitly. New reactive fixtures
require the actual agent to perform work through its native CLI, parser,
provider stream, registry, policy and terminal approval handling. The
scripted provider responds from the **observed prior tool results**, not
merely requested arguments. The test only advances when returned content
matches independently specified evidence. Every expected file is checked
exactly; Python test commands are run against the fixture before and after
the turn by the harness, independently of agent claims. No downloaded
executables, user files, model APIs, credentials or external providers
are accessed.

For ordinary tasks, three arms are compared: released 0.1.0, 0.2.0
default selective tool advertising, and 0.2.0 full-schema opt-out.
Order rotates across repeats; each trial has its own synthetic workspace
and private HOME. The Git fixture is an explicitly initialized private
repository with no remote. Its committed HEAD and clean status are checked
after the run. It cannot touch the developer's actual checkout.

### Reactive fixtures

| Fixture | Required evidence and independent check |
| --- | --- |
| Narrow list | Real directory result contains both planted filenames, unchanged tree |
| Narrow read (plan mode) | Actual project version from file contents, unchanged tree |
| Narrow find | Actual repository index locates planted symbol and its file |
| Implicit Git lookup | Read project version, identify actual local branch, preserve exact Git HEAD and tracked files |
| Fix and verify | Inspect buggy implementation, run a real failing assertion, approve exact patch, rerun passing assertion, verify exact repaired tree |
| Recover ambiguous edit | Observe actual ambiguous-match failure, reread unchanged source, make scoped replacement, verify staging changed while production did not |
| Multi-file repair | Real failing test, inspect both files, approve both exact changes, rerun passing test and verify complete file tree |
| Restrictive policy (candidate only) | Reviewed policy creation and path denial; actual edit blocked with no write approval; audit demonstrates not-executed; unchanged tree |
| Discovery plus policy (candidate only) | Read allowed file, discover previously hidden Git schema, then actual Git action denied by persistent policy; audit shows not-executed, no Git approval, unchanged Git repository |

The test fixture does not accept a virtual discovery's text claim alone.
When a schema is absent, it invokes only the actually advertised virtual
discovery interface, with the known authorized category. It verifies that
the canonical schema is returned **and** actually present on the subsequent
provider request before sending the next normal call.

The 8 independent pure harness tests check transport byte-span parsing,
tool result pairing, discovery semantics and exact fixture expectations.
They are in addition to the actual CLI integration trials.

### Measurement definitions

- **Wire bytes:** actual HTTP POST JSON body size, as received by the local
  fixture server. Schema and message bytes are the exact UTF-8 spans of
  the top-level `tools` and `messages` values, measured in that original
  JSON byte stream, not approximated by pretty-printing or reserialization.
  These are not model tokenizer counts or provider bills.
- **Exposed tools:** observed tool schema names on the request. The
  nonrequired count compares against the set of tools the scripted
  scenario actually needs; it is not an assertion that every other tool is
  unsafe or universally irrelevant. The discovery schema is counted in
  the total but excluded from nonrequired-tool counts.
- **Aggregate wire bytes:** sum of every request in that trial, including
  follow-up tool results and discovery requests. A smaller first request
  can be offset by extra requests, so both first-request and aggregate
  measurements matter.
- Common timings use the existing monotonic spawn-to-exit/wait4 method.
  Reactive coding includes real PTY interaction and command execution, but
  excludes fixture setup and independent before/after assertions. Timing
  includes local mock transport, not remote inference. Common wait4 RSS
  is a measured-process sample, not summed process-tree memory.
- The policy microbenchmark separately exercises the **actual compiled**
  policy loader and decision API at zero (absent), one, and 128 rules.
  After 15 warmups per case, 200 measurements per case alternate order.
  It does not include audit publication, tool execution, or CLI startup,
  nor does it provide a historical 0.1 policy speedup for a feature that
  did not exist there.
- Repository index benchmarking has its own separate reproducible harness;
  it must be interpreted with its stated filesystem, corpus, cache and
  warmup assumptions rather than merged into CLI latency.

These timings are descriptive measurements on one machine. CPU load,
filesystem cache state, source verification and process scheduling vary.
Report medians and nearest-rank p95 values; do not market a few
milliseconds as a statistically established speedup. Likewise do not equate
the fixed-provider result with autonomous coding ability or superiority
over Hermes, Codex, Claude Code or any real LLM.

## Other independent local measurements

These are distinct microbenchmarks and safety/protocol tests run on the
same development effort. They use different workloads; their numbers must
not be averaged into the end-to-end CLI measurements.

### Context accounting and adapter schema cost

The root context measurement uses
[`benchmarks/scripts/context-cost-0.2.mjs`](../benchmarks/scripts/context-cost-0.2.mjs):
20 interleaved rounds of 500 actual context-accounting calls over the
same 70 messages and tool schemas. The old implementation comes from the
exact released 0.1.0 runtime ZIP. The before/after context snapshots were
identical in this fixture; median wall time per 500 calls fell from
**12.735 ms to 2.426 ms** (5.25× faster, approximately 81% less local
accounting wall time). This is CPU-side accounting only, not model
context compression, inference speed or live provider latency.

The separate dual-adapter measurement in
[`docs/tool-selection.md`](../docs/tool-selection.md) captures 48 actual
serialized local fixture HTTP requests across the OpenAI and Anthropic
adapters, using full vs selectively advertised schemas with non-tool
request fields unchanged:

| Actual initial wire bytes across 12 tasks/adapter | Full | Selected | Reduction |
| --- | ---: | ---: | ---: |
| OpenAI adapter | 153,376 | 107,231 | 30.09% |
| Anthropic adapter | 142,711 | 100,017 | 29.92% |

Those measurements include deliberately ambiguous and plan-mode fallbacks.
The 21 targeted selection tests cover virtual expansion, protocol history,
actual agent integration, mode restriction and approval preservation.
Provider-specific token framing or actual billed token use was not
measured. See the reactive comparison below for total bytes across
multiple tool calls, including discovery overhead.

### Process supervision: deliberate safety cost

The process runner benchmark in
[`docs/process-reliability.md`](../docs/process-reliability.md) and
[`engine/tests/process-benchmark.mjs`](../engine/tests/process-benchmark.mjs)
interleaves the old and new Node command runners after three warmups per
version. The old process.js and limits.js were byte-verified against the
released runtime; the isolated benchmark copy changed only the relative
limits import to an absolute import of those identical bytes. This is
separate from the unmodified archive used in the CLI A/B test. Each
sample checks actual status and output:

| Workload | Samples per arm | 0.1 median ms | 0.2 median ms | Change |
| --- | ---: | ---: | ---: | ---: |
| Immediate Node command | 30 | 27.11 | 62.80 | +131.65% |
| Fixed 200 ms workload | 12 | 222.73 | 254.41 | +14.22% |
| 1 MiB stdout | 12 | 23.10 | 49.62 | +114.81% |

This observed slowdown is real and is not hidden. The revised subprocess
supervisor retains a process-group anchor during a running command to
avoid untrustworthy PID reuse and improve cancellation/timeout evidence.
The extra JavaScript process adds startup cost, particularly for very short
commands. Five sampled summed group RSS observations per version during
a 350 ms command wait yielded 26.38 → 56.12 MiB (one versus two processes);
summed RSS includes shared pages and is **not** unique physical memory.
Escaped process groups are not guaranteed cleaned up; natively verified
Windows descendant behavior is still outstanding. This remains a safety
tradeoff, not a security-sandbox claim.

### Change-set durability: measured batch overhead

[`docs/change-sets.md`](../docs/change-sets.md) records three warmups and
25 fresh temporary-workspace/journal timed batches per width. Each file
is approximately 2 KiB with one exact hunk, and the harness confirms bytes
after timing. The benchmark lives at
[`engine/tests/change-recovery.benchmark.mjs`](../engine/tests/change-recovery.benchmark.mjs).

| Width | 0.1 median / p90 ms | 0.2 median / p90 ms |
| --- | ---: | ---: |
| Two files | 14.09 / 18.86 | 12.82 / 14.35 |
| Eight files | 45.77 / 55.12 | 47.44 / 75.84 |

The two-file median improved, whereas the larger batch median and tail
became slower. The recovery journal adds intentional durable verification
boundaries; an exact successful batch does not prove compiled code is
correct or guarantee recovery under arbitrary concurrent-writer or power
loss conditions. This is not a filesystem-wide transaction. The 30
targeted tests exercise real crashes, external edits, journal transitions,
approval boundaries and actual SQLite-backed recovery state.

### Repository indexing and brief retrieval

The separate [index regression harness](../benchmarks/index-regression.mjs)
and [methodology](../docs/index-performance.md) compare the exact released
runtime with the new implementation using both the released engine's 114
source files and a distinct deterministic 1,537-file synthetic fixture.
The source archive SHA-256 is
`c344df5d55b4f31c78e740638cc089cd943138ac74b0ffe6919f343bbe39ab12`.
Both versions were tested on the identical corpus. Nine alternating trials
per arm followed a discarded warmup pair; application cache state was
controlled, but the OS page cache was not reset. All known-target and
post-brief verification probes passed.

| Workload | Actual corpus 0.1 → 0.2 median ms | Synthetic corpus 0.1 → 0.2 median ms |
| --- | ---: | ---: |
| Cold index | 78.469 → 55.685 | 1,148.851 → 647.580 |
| Warm index, different query | 19.642 → 11.136 | 307.542 → 37.360 |
| File-only search | 18.051 → 9.833 | 305.095 → 34.905 |
| First project brief | 60.259 → 81.346 | 80.466 → 66.277 |
| Repeated project brief | 63.788 → 36.899 | 76.513 → 63.903 |

The large synthetic warm index was 8.23× faster in this local fixture;
the actual released source warm index was 1.76× faster. Both old and
new warm index searches did zero symbol-source reads. Actual brief
coverage matched (60 candidates and 710,591 bytes); first brief latency
on the real corpus regressed from 60.259 to 81.346 ms (+35.0%) despite
repeated brief latency improving. This is a genuine tradeoff rather
than claiming every scenario is faster. The raw evidence is
[`benchmarks/index-regression-results.json`](../benchmarks/index-regression-results.json).

## Final frozen runtime measurement

Run started 2026-12-31T04:18:34Z. Linux-6.18.64-x86_64-with-glibc2.41; AMD EPYC 9V45 96-Core Processor;
9 CPUs in process affinity; v24.24.0; Python 3.12.16.
All measured launch/runtime manifests remained unchanged: True

Exact released runtime ZIP: 16,934,754 bytes; 5,283 checksum-verified files.
SHA-256: 2a25ecc0ab37492878b1c64e8c5539b6ec9b26ba787ea7ca1f771dd662e30b7a

| Artifact | Released 0.1.0 | Frozen candidate 0.2.0 |
| --- | --- | --- |
| Selected runtime SHA-256 | 6db529398f13cf7218ac8a2090394e339f6a611c8bed28ec03135ef07311495e | 6f0fcf958831406f143149ccb3425b1fe74822f62732ba412aa864ae14cd7de0 |
| Compiled engine JavaScript bytes | 1,287,499 | 1,426,945 |
| Selected launch/runtime manifest files | 124 | 153 |

### Existing common runtime compatibility

**112/112** timing trials passed (56 each).
Each validated successful CLI exit and expected fixture evidence.

| Workload | 0.1 median ms | 0.2 median ms | Median change | 0.1 p95 ms | 0.2 p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| version fresh (16 fixture files) | 23.137 | 21.016 | -9.17% | 45.871 | 23.104 |
| version primed (16 fixture files) | 20.950 | 23.008 | +9.82% | 23.071 | 25.269 |
| help fresh (16 fixture files) | 25.135 | 23.266 | -7.44% | 29.310 | 25.552 |
| help primed (16 fixture files) | 21.029 | 23.062 | +9.67% | 27.310 | 47.921 |
| turn fresh (16 fixture files) | 103.879 | 87.404 | -15.86% | 124.823 | 92.184 |
| list fresh (16 fixture files) | 110.997 | 96.316 | -13.23% | 125.028 | 104.126 |
| list fresh (200 fixture files) | 112.514 | 100.148 | -10.99% | 119.813 | 111.649 |
| list fresh (2000 fixture files) | 122.727 | 95.745 | -21.99% | 131.334 | 125.029 |

List workloads target the same 16 files; repository total size varies.
This is not a benchmark of scanning or indexing the entire repository.

| Median max RSS (KiB) | 0.1 | 0.2 |
| --- | ---: | ---: |
| version (16 fixture files) | 29,612 | 29,612 |
| help (16 fixture files) | 29,612 | 29,612 |
| turn (16 fixture files) | 55,328 | 51,480 |
| list (2000 fixture files) | 56,176 | 52,580 |

### Original coding compatibility

**12/12** original coding trials passed,
with real failing pre-test, approved edits, passing post-test and exact final source.

| Fixture | 0.1 pass | 0.2 pass | 0.1 PTY median ms | 0.2 PTY median ms |
| --- | ---: | ---: | ---: | ---: |
| bugfix | 3/3 | 3/3 | 109.118 | 102.107 |
| multi_file | 3/3 | 3/3 | 167.792 | 136.267 |

### Reactive CLI transport and task outcomes

**67/67** actual reactive trials passed, including four candidate-only policy trials.
Every fixture tree matched exactly; Git fixtures retained the same HEAD and clean source state.

- released-0.1.0: 21/21 trials; 81 actual HTTP requests; 0 lookup calls.
- candidate-default: 23/23 trials; 90 actual HTTP requests; 4 lookup calls.
- candidate-full: 23/23 trials; 86 actual HTTP requests; 0 lookup calls.

First request: schema count / exact tools-array bytes

| Fixture | 0.1 | 0.2 default | 0.2 full |
| --- | ---: | ---: | ---: |
| narrow-list | 34 / 13,887 | 18 / 7,673 | 34 / 13,887 |
| narrow-read | 9 / 3,561 | 9 / 3,561 | 9 / 3,561 |
| narrow-find | 34 / 13,887 | 34 / 13,887 | 34 / 13,887 |
| implicit-git-lookup | 34 / 13,887 | 18 / 7,673 | 34 / 13,887 |
| fix-and-verify | 34 / 13,887 | 18 / 7,673 | 34 / 13,887 |
| recover-ambiguous | 34 / 13,887 | 28 / 10,858 | 34 / 13,887 |
| multi-file-repair | 34 / 13,887 | 34 / 13,887 | 34 / 13,887 |

Whole first request / aggregate bytes across all actual requests

| Fixture | 0.1 bytes | 0.2 default bytes | 0.2 full bytes | Default vs full aggregate |
| --- | ---: | ---: | ---: | ---: |
| narrow-list | 14,876 / 30,045 | 8,662 / 17,617 | 14,876 / 30,045 | -41.36% |
| narrow-read | 4,586 / 9,451 | 4,586 / 9,451 | 4,586 / 9,451 | +0.00% |
| narrow-find | 14,922 / 30,416 | 14,922 / 30,416 | 14,922 / 30,416 | +0.00% |
| implicit-git-lookup | 14,927 / 45,617 | 8,713 / 43,515 | 14,927 / 45,617 | -4.61% |
| fix-and-verify | 14,949 / 78,267 | 8,735 / 49,869 | 14,949 / 80,939 | -38.39% |
| recover-ambiguous | 14,957 / 94,179 | 11,928 / 76,673 | 14,957 / 94,847 | -19.16% |
| multi-file-repair | 14,963 / 111,487 | 14,963 / 114,827 | 14,963 / 114,827 | +0.00% |

Initial nonrequired tool schemas (relative to the prescribed fixture steps)

| Fixture | 0.1 | 0.2 default | 0.2 full |
| --- | ---: | ---: | ---: |
| narrow-list | 33 | 16 | 33 |
| narrow-read | 8 | 8 | 8 |
| narrow-find | 33 | 33 | 33 |
| implicit-git-lookup | 32 | 16 | 32 |
| fix-and-verify | 31 | 14 | 31 |
| recover-ambiguous | 31 | 24 | 31 |
| multi-file-repair | 31 | 31 | 31 |

Actual task wall time through the PTY / request count

| Fixture | 0.1 median ms / calls | 0.2 default median ms / calls | 0.2 full median ms / calls |
| --- | ---: | ---: | ---: |
| narrow-list | 114.195 / 2 | 100.992 / 2 | 95.588 / 2 |
| narrow-read | 108.131 / 2 | 105.913 / 2 | 92.430 / 2 |
| narrow-find | 112.934 / 2 | 105.849 / 2 | 105.480 / 2 |
| implicit-git-lookup | 159.451 / 3 | 132.254 / 4 | 141.904 / 3 |
| fix-and-verify | 165.948 / 5 | 194.928 / 5 | 195.640 / 5 |
| recover-ambiguous | 163.823 / 6 | 171.023 / 6 | 169.173 / 6 |
| multi-file-repair | 181.447 / 7 | 210.592 / 7 | 224.433 / 7 |

The narrow-list result saves 41.4% of complete wire bytes without an
extra request. Fix-and-verify saves 38.4% against the identical 0.2
full mode, but incurs slower local execution than the released old
runner (process supervisor changes intentionally add command overhead).
Implicit Git discovery adds one measured request and still saves 4.6%
of complete bytes versus full mode. The plan-only read already has a
small nine-tool set. Narrow-find and multi-file repair took conservative
full fallback in this corpus; neither has a schema reduction. The
ambiguous staging repair included the Git family, illustrating that
keyword routing deliberately overexposes some tools rather than
assuming a narrow intent. The full-mode command tasks use slightly
more aggregate message bytes than 0.1 because structured tool result
evidence expanded; identical schema counts alone do not imply identical
whole-turn cost. No live model output cost, intelligence or inference
speed is measured.

### Restrictive policy evidence and lookup overhead

- policy-deny-real-dispatch, candidate-default: 99.461 ms; 2 requests; 0/0 expected approvals; unchanged tree=True.
- policy-deny-real-dispatch, candidate-full: 104.445 ms; 2 requests; 0/0 expected approvals; unchanged tree=True.
- policy-deny-discovered-git, candidate-default: 157.246 ms; 4 requests; 1/1 expected approvals; unchanged tree=True.
- policy-deny-discovered-git, candidate-full: 147.634 ms; 3 requests; 1/1 expected approvals; unchanged tree=True.

In the discovered-Git policy case, the default arm really discovered
the canonical schema, attempted that call, then saw policy denial.
It did not get a Git action approval or execute the Git tool. The
local metadata audit confirmed the denied action as not-executed.
Approval counts shown are for agent turn, not the prior reviewed policy setup.
This is an additional restrictive check, not a general OS sandbox.

| Rules | Samples | Load median ms | Decision median ms | Combined median ms | Combined p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| 0 | 200 | 0.066405 | 0.000290 | 0.066681 | 0.104087 |
| 1 | 200 | 0.614442 | 0.001633 | 0.615674 | 0.807689 |
| 128 | 200 | 0.858896 | 0.039865 | 0.902892 | 1.098098 |

All 600 timed lookup decisions matched the real fixture policy.
No audit writes in the direct microbenchmark; persistent audited CLI
denials were checked separately above.

## Raw evidence checksums

The benchmark emits these full JSON files to the explicit fresh output
directory, including actual request evidence, exact tree checks,
nonzero outcomes, timing and artifact fingerprints. A future run will
naturally differ in timing, fixture Git commit IDs and timestamps.

| File | Bytes | SHA-256 |
| --- | ---: | --- |
| coding-summary.json | 1,320 | 2ba2e63696376a6c9a1cbfd205b88afc39419b89d3c0b7bc967566444a889fda |
| coding-trials.json | 27,680 | 796cdab33d9b1c9c9a367424df8bfef7b90f1059ec1e037d744f3823b7d91638 |
| common-summary.json | 6,604 | e36f7d6efa045c3349daf6dd81c8e5676ea95535e176efbce64290f52cc27bd7 |
| common-trials.json | 547,259 | 9c4f9d8128a9a812d8f55602ead6502fd9ea4231aa3c5b48aa0b8adee8f90091 |
| environment.json | 66,077 | 03ba6c421249071b5d3eed9c63c51a669b2257785fbbb772192cefd593347d72 |
| policy-microbench.json | 106,250 | d38f4f342cf90cd2fc05c575ce38ceccf3e30be91338fd7eba22171c9cc49765 |
| reactive-summary.json | 28,997 | a5c503ddd6c5705123d4aba89b4c76a3f6c8503bba2a55de8b8a3cab14dd3525 |
| reactive-trials.json | 878,302 | 68a096b41691bcf81c5c370ae7442490f7e0626dc022538076848075f5947f3f |

The final conclusion is measured local progress, not general model
superiority: exact released baseline compatibility passed, focused
schema selection reduces real transport, protected actions remain
blocked, and stronger process/recovery protections have documented
local runtime costs alongside the measured context/index improvements.
