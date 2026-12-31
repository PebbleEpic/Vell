# Repository indexing and project evidence performance

Vell 0.2 improves local repository retrieval while preserving the existing repository index and project brief APIs. These are filesystem/lexical-data measurements, not model reasoning, semantic search or end-to-end provider latency claims.

## What changed

The earlier repository index performed full root, ancestry and canonical-path validation for every scanned file, including warm cache hits. Vell now validates each directory and, on Linux, pins its descriptor for enumeration and relative metadata inspection. It sorts bounded candidate paths, dispatches metadata and cold reads in small ordered batches (at most 12 concurrent operations per batch), and performs full ancestry/identity checks on the actual returned evidence. Candidate source reads still use the existing checked Workspace API. A file whose identity changes during or after a read is dropped rather than returned as stale evidence.

The content identity includes device, inode, mode, link count, size, nanosecond modification and change times. Reused metadata never grants access outside the selected project. Root replacement, symlinks, linked files, directory replacement and changed directory listings are rejected. An incomplete scan reports truncation. A cancelled traversal waits for its outstanding bounded batch to settle, and never commits its partial cache. The limit remains 2,000 files/directories, 10,000 directory entries and symbols, 8 MiB attempted content bytes, 128 KiB per source file and 24 KiB output.

The process-local symbol cache can retain recent entries across narrower queries instead of discarding all other scopes. It is bounded by file and symbol count and contains no raw source text. Cache entries are used only when the current metadata identity matches. Exact filename/identifier matches still rank ahead of prefixes and substrings. Split identifier queries such as "verify checkout token" can also find camel-case or snake-case declarations. Explicit filename strings preserve their literal matching behavior. Symbol hints remain lexical guesses, not an AST or compiler-resolved symbol table.

The project brief uses the same bounded validated inventory, deterministic candidate byte reservations and parallel checked source reads. Candidate breadth is spread over the first two directory levels; explicit path anchors remain highest priority. The local brief cache retains only normalized term hashes, line boundaries, identity metadata and a source digest, not full source strings or excerpts. It is limited to 120 cached files and 2 MiB of typed-array data with a further per-file hash cap. Hashes can prioritize candidate reads from previously observed content, but never constitute evidence. Every selected source file is reread, checked, credential-filtered, and hashed; actual lexically matching terms and line excerpts are recovered from that current text. Hash collisions cannot fabricate a match. Only after approval is an attached brief revalidated against the current source, including exact selected excerpt ranges and text. Oversized lines are explicitly marked as omitted, not fabricated.

This cache can improve a subsequent query for an opaque filename seen earlier. It may change the bounded candidate sample for a different, non-path query; it does not guarantee exhaustive results. Explicit path-anchor queries do not use previous-content hints to alter their candidate sample. Cached source digest and current file identity are checked independently; a stale observation cannot be used for a new excerpt.

Both caches are memory-only. No index database, filesystem watcher, background scanning process or persistent project data is installed. No source is sent to any external service by these APIs, and existing user approval boundaries remain unchanged. A conservative credential pattern and sensitive path-name guard excludes likely private/credential content from automatic evidence and declaration extraction. It is intentionally **not** a comprehensive secret scanner, nor a replacement for reviewing the exact attachment before submitting it to a provider.

Linux descriptor anchoring rejects a swapped intermediate symlink before enumerating it. Other operating systems use checked-before/after directory access and per-candidate canonical validation. These checks are defense in depth, not a guarantee against another hostile local process or a substitute for OS isolation. The cache is an observed snapshot, not a promise that a local file cannot change after its final verification. Native Windows/macOS scan performance was not measured.

## Measured result

Raw repeated measurements and archive identities: [benchmarks/index-regression-results.json](../benchmarks/index-regression-results.json).

Baseline was extracted directly from Vell's released 0.1.0 artifacts:

- Runtime ZIP SHA-256: `2a25ecc0ab37492878b1c64e8c5539b6ec9b26ba787ea7ca1f771dd662e30b7a`
- Source ZIP SHA-256: `c344df5d55b4f31c78e740638cc089cd943138ac74b0ffe6919f343bbe39ab12`

The actual corpus was the 114-file `engine/src` directory from the released source ZIP. A separately reported generated fixture contains 1,537 deterministic TypeScript modules distributed across 32 directories. Nine timed trials per operation per version and corpus were run in alternating order, following one discarded warmup pair. "Cold" means an empty application index/cache, not cleared operating-system page cache. "Warm" symbol queries reuse the same application index with a different query. The warm project brief repeats the same query in the same Workspace. Actual known target paths were asserted in every trial. Every produced brief was independently checked against its source after its timed operation. No model was contacted; filesystem operations ran against local files on Linux.

Median latency in milliseconds:

| Operation | Released source 0.1 | 0.2 | Generated fixture 0.1 | 0.2 |
|---|---:|---:|---:|---:|
| Cold symbol index | 78.469 | 55.685 | 1148.851 | 647.580 |
| Warm symbol query | 19.642 | 11.136 | 307.542 | 37.360 |
| File-only query | 18.051 | 9.833 | 305.095 | 34.905 |
| First project brief | 60.259 | 81.346 | 80.466 | 66.277 |
| Repeated project brief | 63.788 | 36.899 | 76.513 | 63.903 |

The 1,537-file warm symbol query was 8.23× faster by measured median; the actual released-source warm query was 1.76× faster. File-only queries still read zero content. Both versions read zero source bytes on both warm symbol workload queries, so the measured index improvement comes from bounded concurrent metadata validation, not skipping unchanged file checks altogether. The actual released-source project brief examined 60 candidates and 710,591 bytes in both versions and both repeated trials. The generated brief examined 60 candidates and 83,320/83,782 bytes respectively; the breadth sample changed slightly and target evidence still verified.

The actual first brief was **slower** in this run (81.346 vs 60.259 ms), reflecting the new lexical-hint construction and stricter final evidence validation. Its repeated operation was faster (36.899 vs 63.788 ms). These results do not justify claiming that every repository or every first-run brief is faster. Individual p95 latencies and raw timings are in the JSON artifact.

## Reproduction

From a checked-out 0.2 source directory with Node and the engine dependencies installed:

```sh
npm --prefix engine run build
BASE="$(mktemp -d)"
unzip -q /path/to/Vell-0.1.0-Runtime.zip 'engine/dist/*' 'engine/package.json' -d "$BASE"
unzip -q /path/to/Vell-0.1.0-Source.zip 'engine/src/*' -d "$BASE"
node benchmarks/index-regression.mjs "$BASE/engine/dist" ./engine/dist "$BASE/engine/src" 9
```

The generated fixture is built in a temporary directory by the benchmark and removed after execution. Artifacts and local project source are not uploaded. To repeat the focused correctness tests:

```sh
node --test engine/tests/repository-index.test.mjs engine/tests/project-brief.test.mjs engine/tests/index-incremental020.test.mjs engine/tests/brief-incremental020.test.mjs
```

33 focused tests passed during development (16 existing and 17 new). Tests include changed source detection, cache scope and identity, cancellation, bounded parallel dispatch, hardlinks and replaced directories, an actual intermediate symlink swap, sensitive names and credential-bearing content, collision-safe hashed retrieval, stale and forged excerpt verification, breadth fallback and warm context relevance.
