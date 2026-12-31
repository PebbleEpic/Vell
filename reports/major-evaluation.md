# Vell 0.1.0 evaluation — released baseline versus major runtime

**Conclusion:** This snapshot adds substantial working local workflow
capabilities while retaining the tested behavior of Vell 0.0.9. The common
offline workload is essentially unchanged in wall-time and memory overhead.
It is **not** evidence that Vell produces better code than Claude Code, Codex,
or Hermes Agent. Nobody ran a competing live model or authenticated account.

## Reproduction and provenance

Run the benchmark on Linux after compiling the candidate:

```sh
python3 -B benchmarks/scripts/major-0.1.py \
  --baseline-zip /path/to/Vell-0.0.9-Runtime.zip \
  --candidate . --out /tmp/vell-major-a-b-unique \
  --trials 7 --coding-trials 3
```

The baseline was the actual released runtime ZIP (not a backport or a
recompiled baseline with new wrappers), 16,172,766 bytes, SHA-256:

```text
a772198d8b2241719f3f1794187e5a459caf940185300d247f312a7fc920b7db
```

All 5,228 files listed in its checksum manifest were verified. The ZIP was
extracted as-is in a private temporary directory. The 0.1.0 candidate was
copied into another temporary directory from its compiled runtime tree. The
benchmark invoked each version's real `launch.mjs` entrypoint using the
same local Node runtime. No baseline source or executable code was changed;
both measured launch/core/vendor file manifests were unchanged at the end.

| Provenance | Released 0.0.9 | Measured 0.1.0 snapshot |
| --- | ---: | ---: |
| Selected runtime manifest files | 79 | 131 |
| Compiled engine JavaScript bytes | 855,963 | 1,282,377 |
| Runtime manifest SHA-256 | `29e60c7cb825fd3bb8c75df2101e7674d718c8b760f0b83b36a9528cedfbe434` | `2f0032f4c9e42a3de2155c7eaf644ca8968b3fd926eeb44928529c673383fb64` |

The candidate compiled engine is 49.8% larger, but the lazy launcher avoids
loading all the new modules on ordinary fast paths. This table identifies the
snapshot timed on 2026-12-31 03:47 UTC, not an assertion that a future rebuilt
package has precisely these bytes or measurements.

Environment: Linux 6.18.64, x86-64, glibc 2.41, AMD EPYC 9V45, nine CPUs in
process affinity, Node 24.24.0, Python 3.12.16. Other development activity and
OS background scheduling were not fully controlled. Neither page cache nor
CPU caches were flushed. These are descriptive repeated measurements, not a
statistical proof of equivalence or significance. No Windows/macOS timings.

The harness reuses the original `bench.py` protocol fixture and
`coding_fixture.py` tasks and exact PTY approval matcher. Each trial gets a
fresh private HOME; primed version/help trials first run the identical
command once in their private HOME. Arm order alternates. The HTTP server
binds loopback only and sends deterministic completion events; no external
provider requests, real model inference, credentials or billing. The
mock provider's usage fields are synthetic numbers excluded from performance
claims. Native Blood search is disabled identically in both arms.

## Common runtime timing

**112/112** measured trials passed: 56 each across eight workload cells
and seven repeats. In addition to successful exit, the fixture validated
the marker response and, for list workloads, actual target-file results.

Wall time is monotonic spawn-to-exit using the original wait4 runner.
The 95th percentile at seven samples is the maximum (nearest-rank).
Memory is wait4's maximum RSS for the measured process, not an aggregate
process-tree measurement. Directory listing requests list the 16 files in
`src`; 200 and 2,000 count the total repository fixture files, **not**
a claim to benchmark whole-repository indexing.

| Workload | 0.0.9 median ms | 0.1.0 median ms | Median change | 0.0.9 p95 ms | 0.1.0 p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Version, fresh HOME | 26.346 | 25.962 | -1.46% | 78.131 | 54.604 |
| Version, primed HOME | 33.585 | 27.841 | -17.10% | 58.188 | 60.716 |
| Help, fresh HOME | 25.149 | 25.255 | +0.42% | 25.402 | 29.579 |
| Help, primed HOME | 23.303 | 24.545 | +5.33% | 31.581 | 31.697 |
| Mocked turn | 98.700 | 98.630 | -0.07% | 105.829 | 109.199 |
| List target in 16-file repo | 106.174 | 105.989 | -0.17% | 128.190 | 131.270 |
| List target in 200-file repo | 109.840 | 110.207 | +0.33% | 145.495 | 169.926 |
| List target in 2,000-file repo | 105.977 | 106.261 | +0.27% | 116.583 | 112.128 |

The fresh/primed version outlier spread is noticeable. Do not advertise
the -17% primed version shift as a verified speedup. In common turn/list
workloads, median differences are less than 0.4%; the modest shifts can be
explained by run-to-run variation without a demonstrated causal performance
gain or regression.

| Median max RSS, KiB | 0.0.9 | 0.1.0 |
| --- | ---: | ---: |
| Version, fresh | 29,128 | 29,124 |
| Help, fresh | 29,252 | 29,376 |
| Mocked turn | 54,816 | 54,804 |
| 2,000-file target list | 55,284 | 55,432 |

Both versions issued seven HTTP requests for seven single-turn cases, and
14 requests for each seven-repeat listing cell. The measured HTTP payload
expanded slightly: average first-turn request size 13,602 → 14,007 bytes
(+405 bytes, +2.98%). A two-request listing turn totaled 27,842 → 28,652
bytes (+810 bytes, +2.91%). No measured usage/token-cost delta follows from
these byte counts.

## Coding behavior

**12/12** coding trials passed (six per arm, three repeats for each original
task). The agent received a fixed patch proposal through the actual provider
stream, reviewed it through a real PTY, and executed its normal approved
editor. Independent Python assertions failed before repair and passed
afterward. Every expected on-disk file matched exactly, no unexpected files
were created, and every expected approval was granted only for the exact
synthetic edit. Both arms issued 15 total provider requests across their six
coding trials.

| Test | 0.0.9 pass | 0.1.0 pass | 0.0.9 PTY median ms | 0.1.0 PTY median ms |
| --- | ---: | ---: | ---: | ---: |
| Off-by-one repair | 3/3 | 3/3 | 117.247 | 107.934 |
| Two-file rate correction | 3/3 | 3/3 | 136.671 | 147.198 |

PTY wall time includes terminal interaction and simulated user approval; it
does not include independent pre/post Python checks or process-tree memory.
The tasks are deterministic fixtures, not a test of autonomous code
generation. The opposite timing shifts and small sample size do not support
a general coding-performance claim.

## New capability evidence

The released 0.0.9 runtime returned status 2 for each of eight new command
probes. The measured 0.1.0 snapshot passed all eight; these are capability
checks (not timing comparisons to unsupported commands).

| Probe | 0.0.9 | 0.1.0 | Verified observable |
| --- | --- | --- | --- |
| `vell eval list` | unsupported | pass, 71.56 ms | Found context-retention fixture |
| `vell memory add …` | unsupported | pass, 70.90 ms | Persisted synthetic decision with tag |
| `vell memory search ALDER_721` | unsupported | pass, 64.74 ms | Fresh process recovered exact saved text and source revision |
| `vell brief search settlementEpoch` | unsupported | pass, 66.61 ms | Returned ledger.ts evidence for exact planted declaration |
| `vell route list` | unsupported | pass, 66.69 ms | Properly reported empty configured routes |
| `vell automation list` | unsupported | pass, 62.45 ms | Properly reported absent ledger |
| `vell skillpack list` | unsupported | pass, 64.47 ms | Properly reported empty library |
| `vell eval run builtin 3 report.json` | unsupported | pass, 596.95 ms | Created real JSON report; checked all 48 trial outcomes |

These are one-run smoke observations and do not establish latency
distributions or full feature correctness. Empty-state route, schedule and
skillpack checks do not exercise live route execution, scheduled effects, or
skill import; consult their dedicated tests instead. This specific cross-
version harness did not exercise Git worktree promotion.

The evaluation report contained 48/48 passing native runtime trials (16
original cases × three repetitions), 129 scripted requests and 84 actual
tool outcomes. Twelve tool errors were deliberate expected outcomes, such as
a failing verification before repair. Measured parent turn wall time had
median 2.80 ms, p95 47.86 ms and total 392.04 ms. The exported JSON file was
143,628 bytes. Its SHA-256:
```text
f43d480490273d230fd0b272f0e0dbbb9e836470476d8131b1c2d236a7ae1af0
```

An actual temporary Sessions store archived old context each time in the
context fixture. Each trial omitted 102 older messages from the active
window and retained the earlier required compatibility identifier on the
actual provider wire and in the saved archive. Locally **estimated** context
counts dropped from 230,358 to 135,195, not actual model-billed tokens.
No live-provider quality assertion is made.

## Capability coverage versus other agents

The following contrasts are **documented product capabilities**, not
measurements or exhaustive checklists. Absence of a tested feature in this
table does not mean a competitor lacks it. Verified on 2026-12-31 using
primary vendor documentation.

| Dimension | Vell 0.1.0 scope | Documented comparison |
| --- | --- | --- |
| Durable memory | Explicit workspace-scoped decisions, lexical search, exact session recall, no automatic instruction injection | [Claude Code](https://code.claude.com/docs/en/how-claude-code-works) documents automatic memory and saved session transcripts; [Hermes](https://hermes-agent.nousresearch.com/) documents persistent conversations, memories and skills; [Codex guidance](https://developers.openai.com/blog/run-long-horizon-tasks-with-codex) documents durable file-based planning/constraints |
| Skills | Reviewed local versioned Markdown snapshots with deterministic checks, no arbitrary hooks | [Claude Code](https://code.claude.com/docs/en/skills) and [Codex](https://developers.openai.com/plugins/concepts/skills) document conditional skill loading; [Hermes skill guidance](https://hermes-agent.nousresearch.com/docs/user-guide/skills/bundled/software-development/software-development-hermes-agent-skill-authoring) includes reusable scripts and optional bundled skills |
| Scheduling | Persistent reviewed ledger, explicit local due-run execution; no always-on background worker or cloud notification gateway | [Claude Code](https://code.claude.com/docs/en/overview) documents cloud/desktop schedules; [Hermes](https://hermes-agent.nousresearch.com/) documents unattended schedules through its gateway |
| Worktrees and collaboration | Reviewed detached local task workbenches, bounded read-only specialists, explicit safe promotion | [Codex remote/worktrees](https://developers.openai.com/blog/mastering-codex-remote-for-engineering) documents isolated worktree workflows; [Claude Code workflows](https://code.claude.com/docs/en/workflows) documents large scripted multi-agent workflows |
| Providers and routing | Explicit native provider/model profile review; no silent fallback, account-specific support still needs live verification | [Hermes](https://hermes-agent.nousresearch.com/) documents bring-your-own providers and optional hosted services. Its [marketplace router](https://hermes-agent.nousresearch.com/marketplace/model-router) is a separately documented plugin, not measured here |
| Execution boundary | Bounded workspace/path checks and explicit approvals; commands run with OS permissions, not a container sandbox | [Codex platform](https://developers.openai.com/blog/codex-as-a-platform) discusses configured execution boundaries and structured approval handling. [Hermes](https://hermes-agent.nousresearch.com/) advertises multiple execution backends including Docker; no equivalent isolation claim for Vell |
| Evaluation | Built-in original, offline runtime scenarios and independent outcome validation | [Codex skill eval guidance](https://developers.openai.com/blog/eval-skills) documents structured execution traces; [Hermes tool A/B](https://github.com/NousResearch/hermes-agent/blob/main/evals/toolperf_abeval/README.md) documents trace-based evaluations with real models; Vell has not conducted that kind of comparative live test |

Vell makes a useful local-first design tradeoff: explicit scope and
cross-provider workflow controls without pretending temporary directories are
an operating-system sandbox or test traces are model reasoning. Other
systems already have mature integrations, live evaluations, automated
scheduling or orchestration beyond the scope proven here. Real comparative
assessment would require licensed holdout tasks, the same provider and model
versions, independently graded results, controlled runtime isolation,
repeated runs, cost and time measurement, and appropriately configured
accounts. It has not been performed.

## Raw evidence

The script writes all observations, including nonzero exit statuses and
failed grades, to a fresh explicit output directory rather than embedding
private machine paths inside this document. The reproducible run used:

| File | Bytes | SHA-256 |
| --- | ---: | --- |
| environment.json | 38,893 | `dd6f22783b89fd0bd49875ac3bfcf3f4724e2378e72800134aacd5c22d485e11` |
| common-trials.json | 513,839 | `7278e187713f157cf50c420df26617796090895773c06a58906c337b949a97cb` |
| coding-trials.json | 27,665 | `706cd028a89eb6b41aff8d4b618b50aa6a054a7e51c5f8d8eb1ad7876224b4ae` |
| capability-trials.json | 320,089 | `812d638b379e39f76167876295bf483318ad93efaf4c15780676af60d1eefa2e` |
| common-summary.json | 6,587 | `faddb236afc96272a3011cb99c61689de8e979e5ce3b2f49ff3b39b43e6fe3d0` |
| coding-summary.json | 1,311 | `e7667fa562ecdc56ab3591589eac171f9d39049bf2c7188ff3fe78772821b843` |
| capability-summary.json | 2,527 | `02c566d390731da9c617c3b3031e7e6803344f80db363816e83f57ca19b97198` |

Hashes reflect the actual run and are not expected to repeat exactly: timing
samples, synthetic session identifiers, temporary paths and timestamps differ.
The benchmark script preserves raw output so a regenerated report can be
audited rather than trusting only the printed summary.
