# Targeted line-range inspection

The native `read_file` tool accepts a path as before. For precise source
inspection, the model can additionally specify both inclusive one-based
line numbers:

```json
{"path":"src/main.ts","startLine":151,"endLine":165}
```

Range limits: 200 lines per request, 2,000,000 maximum line number,
32 MiB maximum local file size, and a 24 KiB bounded serialized result
before credential redaction. Full-file reads retain their original 128 KiB
input limit and bounded tool output. Range mode reads the source with a
64 KiB chunk buffer and strict streaming UTF-8 decoding; only selected
complete lines are returned. Skipped lines are not accumulated. LF and
CRLF are distinguished, including an unterminated final line; the BOM
is preserved. A line too large for a safe complete response is rejected.
No file modification occurs.

The response records `lines` (number, text, ending), `nextLine`,
`limited`, `eof` and scanned bytes. When an output cap is reached,
`nextLine` points to the first omitted full line. On a requested range
boundary, `nextLine` is the next candidate line, not a guarantee that
it exists. `eof` is conservative; if false, the rest of the file may
not have been scanned or validated. Invalid UTF-8/NUL in the scanned
prefix is rejected. A later range is a separate snapshot; not an
immutable whole-file view. The file identity, modification metadata
and path are checked before and after scanning. This retains the
existing Workspace path guards and is not race-proof OS confinement.

Same path-scoped policy and mode-based approval as ordinary reads.
Specialists can also request a range, subject to their own approval
and context limits. The TUI shows the requested path/range and actual
returned line count. No unseen line is sent as selected result data.

## Local measurement

`cd engine && node tests/range-read-benchmark.mjs` repeats a controlled
local tool comparison with no model requests. On Node 24/Linux, 25
warm trials per case: for a 20,984-byte source file, full read returned
20,984 response bytes versus 1,053 bytes for selected 10 lines (95.0%
less response data). Median local execution 0.554 ms versus 0.537 ms;
that near-equal difference is not a speed claim. A 5+ MiB fixture was
rejected by full-read limit but a 10-line range at line 80,001 returned
1,121 bytes successfully, median 3.42 ms. These are local response
bytes, not measured LLM tokens, provider speed, or intelligence.
Raw observations in benchmarks/range-read-0.2.1.json.
