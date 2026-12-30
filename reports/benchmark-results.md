# Production benchmark and acceptance evidence

Final exact frozen candidate, 2026-12-30T21:43:20Z, Linux-6.18.64-x86_64-with-glibc2.41, Node v24.24.0. All 72 matched timed workloads passed; artifact identities unchanged. Three trials per row per tool. Deterministic loopback model protocol with fixed responses and actual listed-file content checks. No live inference. Fresh isolated home; no global filesystem cache flush; Vell Blood disabled. OpenCode standalone service overhead included. First run had overlapping test processes and is preserved separately; the final run was repeated after those processes completed.

OpenCode opencode v2.7.0, binary SHA-256 bf3ddd8cf109662af4653847461b6e557dc3cf5b1595af72bfea8dbc837f9f6a. Vell 0.9 artifact manifest SHA-256 38770fb46fc6108ca86019cf88f39e1a72a017af2c7253f47affb30e08ea9458; Vell 0.10 artifact manifest SHA-256 5bc07af867be81963f0fc8c3b87b95fd774f407cdce5771bf09ac34b2e6c713a. Full raw data retained as private audit evidence.

| Workload | Vell 0.9 median ms | Vell 0.10 median ms | OpenCode median ms | 0.10 vs 0.9 |
|---|---:|---:|---:|---:|
| help / 16 files / fresh | 21.07 | 23.17 | 61.94 | +10.0% |
| help / 16 files / primed | 23.07 | 21.20 | 62.61 | -8.1% |
| list / 16 files / fresh | 104.57 | 104.17 | 790.80 | -0.4% |
| list / 200 files / fresh | 104.13 | 101.94 | 816.23 | -2.1% |
| list / 2000 files / fresh | 102.22 | 105.30 | 811.46 | +3.0% |
| turn / 16 files / fresh | 89.55 | 100.07 | 752.70 | +11.7% |
| version / 16 files / fresh | 25.86 | 25.32 | 64.58 | -2.1% |
| version / 16 files / primed | 21.14 | 25.88 | 87.09 | +22.4% |

Positive percent means slower, not an improvement. Sample count is small. Linux wait4 peak RSS measures a reported highest process, not summed process-tree memory. The 2,000-file fixture lists a fixed 16-file target directory rather than indexing the whole repository. For reproducibility see benchmarks/scripts/compare-0.10.py and its bench.py helper.

## Real acceptance workflows

Three actual launcher/PTY tasks passed from fresh local workspaces using deterministic tool requests:
- create: exact file contents matched, independent check exit 0, 3 actual reviewed effects.
- understand: exact file contents matched, independent check exit 0, 2 actual reviewed effects.
- refactor: exact file contents matched, independent check exit 0, 3 actual reviewed effects.

The acceptance fixture verifies actual effects and approval boundaries, not invented live-model scores. Fixture-reported token values are synthetic, elapsed measurements were taken during parallel test suites and should not be treated as comparative performance.
