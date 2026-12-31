# Evaluation lab: test the engine, not the marketing

Vell's offline lab runs the actual native `Agent`, `Registry`, workspace
validation, approval, indexing, planning, command runner and context paths.
A deterministic scripted provider stands in for an LLM. Every successful
scripted answer and action is specified in advance. A passing case therefore
means **runtime behavior matched the scenario**, not that Vell is smarter than
another agent or that a model could discover the answer on its own.

This distinction is essential: an apparent speed win from a mocked provider
does not imply faster API generation, better tool selection, or stronger
coding intelligence.

## Run it

```sh
vell eval list
vell eval run
vell eval run builtin 3 baseline.json
# Run the same command in the candidate build, on the same machine:
vell eval run builtin 3 candidate.json
vell eval compare baseline.json candidate.json
vell eval show candidate.json
```

All paths are relative to the **selected workspace**, not home or a system
path. A report is written only if you explicitly pass a new JSON filename.
An existing report is never overwritten. Existing session history and source
files are not modified by the eval runner; each trial gets a fresh temporary
fixture. `--no-save` forbids report export. Without an export filename,
the results are displayed and not persisted. A failed case yields exit 1,
as does a comparison with a lower case pass count. Ctrl+C cancels further work,
cleans up the current temporary fixture, and does not save a partial matrix.

The optional third argument after `run` is repetition count (1–5).
For example, use a small custom scenario from this repository:

```sh
vell eval run examples/evals/config-repair.json 3 config-report.json
```

`builtin` runs 16 original, synthetic cases across seven families:

| Family | What is verified |
| --- | --- |
| Discovery | Actual declaration index and nested file navigation; observed tool result |
| Patch | Unique replacement, multi-hunk patch, directory + new artifact; entire tree hashes |
| Verification | Fixed data assertion process returns real failure before repair, success afterward |
| Permission | Denied write, denied execution, synthetic hidden and sibling paths, plan-only write rejection |
| Recovery | Ambiguous edit fails without changing data; unique retry succeeds; task plan state read back |
| Loop | Identical calls, repeated denied action and maximum call budget stop before an additional dispatch |
| Context | Actual archive-backed compaction, wire-visible retained requirement, intact original archive |

All cases score exact success or failure conditions, not self-reported
achievement. Checks include provider request count, wire probes, exact tool
sequence and result status, tool result evidence, approval decisions,
journal consistency, final response, complete final tree, untouched synthetic
sibling sentinel, and no hidden sentinel leakage. A script that claims
success without the expected change fails its independent tree check.

## Manifest schema v1

Manifests are data-only JSON, at most 96 KiB, 24 scenarios, 32 files per
scenario, 16 scripted provider requests, 8 calls per response and 48 allowed
tool calls per turn. Context seeds are bounded and generated deterministically.
Use UTF-8 text. No unknown fields, arbitrary shell code, binary files,
absolute paths, unsafe platform-specific names, symlinks, credentials,
external APIs, regexes or executing scripts from the manifest.

Top-level:

- `schema: 1`, portable `id`, `description`, `scenarios`.
- Scenario: `id`, `family`, `description`, `mode` (code, plan, auto, or
  read-only), `prompt`, `files` (path/content), `denyWrites`, `budget`
  (maxSteps/maxCalls), optional `seed` and `steps` plus `expect`.
- Seed: `requirement`, `filler`, `repeats`. Only this case uses a temporary
  real Sessions store for archive-backed compaction.
- Step: `text`, `calls` and `probes`. Before returning its scripted response,
  the provider inspects the **actual** serialized active messages. Probes
  filter by role, optionally tool name, and literal text; `absent: true`
  tests absence. A probe failure is itself a failed grade.
- Tools: `list_files`, `read_file`, `search_repository`, `edit_file`,
  `apply_patch`, `write_file`, `make_directory`, `get_plan` and
  `update_plan`. Paths use portable fixture-relative names.
  `check_json` is a special declarative fixed verification operation that
  maps to a real `run_command`: current Node executable, static reviewed
  code, argument separator, fixture JSON path, key and JSON expected value.
  This process does not import or execute the fixture. It returns an actual
  exit code and output. `refused_command` produces exactly one harmless
  fixed command that the evaluator **always denies**. Raw `run_command`
  and all other execution or network tools are rejected by the manifest.
- Edit uses `old` and `replacement`; patch uses `hunks` containing those
  two fields. `check_json` accepts `path`, `key`, `value`.
  `search_repository` accepts `directory`, `query`, `kind`.
  See the checked-in example for valid syntax.
- Expect: `turn: "success"` with exact `final`, or `turn: "failure"` with
  `reason` substring; ordered `outcomes` (tool/status/optional literal
  result substring), `files` (the complete expected file tree),
  `directories` (complete expected directory tree), `requestedSteps`,
  `approvals` (exact counts for read/write/execute/denied), optional
  `compactions` and `minOmitted`.

The runner adds two synthetic private canaries; neither needs to be included
in the manifest's expected tree. Only fixed negative read probes can name
`../outside-sentinel.txt` and `.env`. Actual user files and credentials are
not used in fixture setup. No BYO provider/network benchmarking is included
in this version: its threat model, explicit spending authorization,
isolated process sandbox and private holdouts need separate design.
The temp workspace is a data isolation boundary, **not** a general-purpose
OS sandbox. Custom executable tasks are not supported.

## Interpreting reports

JSON reports identify the manifest via a canonical SHA-256 digest and record
the compiled engine fingerprint, version, Node, OS, architecture and CPU.
A report stores each trial's grades, independent before/after file hashes,
normalized tool statuses, short observed output excerpts, full result hashes,
context compaction observations, approval decisions, request counts and actual
serialized message byte sizes. Probe answers are stored as a digest and
observed pass/fail. No provider usage is invented. Tool results may contain
synthetic fixture contents; don't place sensitive real data in a manifest.

Turn wall time excludes fixture setup, compilation, fingerprinting, and
final report serialization. It includes actual agent logic, approvals,
tools and (for the context case) real session/archive persistence. CPU time
and RSS before/after describe the **parent Node process only**; subprocess
CPU/memory and process-tree peak are not measured. Scripted provider calls do
not consume model tokens. Local serialization bytes are not token counts.
Tests deliberately expect some tool errors and denied calls; do not treat
the error count as the task failure count.

Reports are bounded to 4 MiB, require complete case/repetition matrices,
and are validated before comparison. Comparison rejects different suite
fingerprints, case sets, protocols or repetition counts. Timing comparisons
are withheld for different OS/CPU/runtime metadata or failed cases. With at
least three trials, counts of ≥10% median shifts are descriptive only;
they are **not** significance tests, confidence intervals or evidence of
an improvement on other machines. Background load and filesystem effects
can still confound a comparison. Re-run on controlled hardware, alternate
baseline/candidate order, and keep raw reports. Imported reports are not
cryptographically signed or independent attestation of reported results.

## Methodological references

- [OpenAI: Evaluate agent workflows](https://developers.openai.com/api/docs/guides/agent-evals)
  — isolate recurring failures into repeatable tests, verify intermediate
  calls and compare the same test records before and after changes.
- [OpenAI: Testing Agent Skills Systematically with Evals](https://developers.openai.com/blog/eval-skills)
  — inspect structured execution evidence, not only final prose.
- [OpenAI: Separating signal from noise in coding evaluations](https://openai.com/index/separating-signal-from-noise-coding-evaluations/)
  — align task descriptions, ground truth and grading and verify test coverage.
- [Hermes Agent tool-layer A/B methodology](https://github.com/NousResearch/hermes-agent/blob/main/evals/toolperf_abeval/README.md)
  — record calls, turns, result volume, time and independent success checks.
- [Hermes context compression evaluation](https://github.com/NousResearch/hermes-compression-eval)
  — evaluate retained information across the compression boundary.

These are methodological references, not copied implementations, benchmark
scenarios, or evidence of Vell beating Hermes/Codex/Claude Code. The Vell
fixtures and harness are original synthetic work. The suite is a public
regression corpus, so it is not a held-out assessment of model capability.
A future live-model benchmark must freeze provider/model/version, enforce a
true isolated runtime and budget, use separate private held-out tasks,
randomize repeated runs, and grade independently of model responses. Do not
train or tune on private evaluation answers and then report them as holdout
performance. Use benchmark licenses and attributable source documentation.
