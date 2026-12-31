# Vell 0.2.1 — Connected Workspace: engineering and evaluation

This patch follows the exact public 0.2.0 source archive (SHA-256
8810136b0d5a93b60e7cb735187f0c9d5a2fcf94aa7b857cd286f484d9d198af),
with the prior publication commit as its repository baseline.
Only independently authored Vell code, previously reviewed public
dependencies and test/documentation artifacts are included.

## Implemented behavior

- Modern MCP stateless 2026-07-28 stdio discovery and per-request
  version/capability metadata, legacy 2025-11-25/earlier fallback under
  compatible errors or an unanswered probe. Bounded linear-time newline
  framing, no task/elicitation auto-continuation. A local call launched by
  explicit CLI or native TUI user action requires the same Registry approval
  and restrictive policy as agent-driven MCP calls. Cancellation signals
  one pending call, never retries an effect.
- LSP protocol support for references, implementations, type definitions,
  and explicit CLI workspace symbols, with path normalization, limits,
  advertised-capability checks and bounded frame parsing. Agent operations
  remain file-scoped. Workspace-wide symbol query is only an explicit user
  CLI action. Production TypeScript server verified locally, not assumed
  compatible with every language server.
- Native and delegated agents support bounded targeted source line reads.
  Large source files no longer need to fit the former 128 KiB full-file
  cap for read-only inspection; a range never implicitly modifies contents.
- Codex's older unsupported command flags are replaced by documented
  restricted options. Exact native UUID conversation continuation is
  opt-in, scoped to the reviewed executable, workspace and selected model
  in the same Vell process. It still launches a new CLI process per turn,
  and is separate from OpenCode's persistent ACP process. A failed or
  uncertain turn is not replayed. Known API environment credential text
  is protected across visible managed output chunks.
- Claude managed error categories report documented auth, billing,
  rate-limit, invalid-request, server, turn and spend limit conditions
  without printing raw errors as model messages.

## Evidence

The development suite passed **919/919** tests with the trusted locally
installed Codex CLI argv-parser probe enabled. The ordinary portable
suite skips that opt-in test if no trusted executable is supplied.
Two additional real Linux PTY scenarios verified exact native Codex
fixture thread reuse, explicit refusal/reset and no automatic replay;
and that a declined MCP TUI call launches no process, whereas an approved
JSON call executes exactly once. They are part of the isolated release gate.

Four actual Linux CLI LSP queries against separately installed
typescript-language-server 4.3.4 / TypeScript 5.9.3 returned the expected
UTF-16 source positions and graceful shutdown. Reproduce using
`benchmarks/scripts/lsp-real-smoke.mjs`; exact observed locations are in
`benchmarks/lsp-navigation-smoke.json`. This is not a model intelligence test.

For one 262,180-byte JSON message split into 256-byte chunks, 15 decoder
trials had median 10.673 ms for a concatenating-accumulator *surrogate*
versus 0.092 ms for the new incremental frame decoder. This is a decoder
microbenchmark, not a whole-project latency or speed multiplier.
`benchmarks/lsp-framing.json` retains raw observations.

A controlled read of 10 selected source lines returned 1,053 bytes
instead of the full file's 20,984 bytes (95.0% less actual response data).
A separate 5+ MiB file returned a range at line 80,001, while the old
full-file limit rejected it. See `benchmarks/range-read-0.2.1.json`;
no live token or provider inference measurements were made.

## Limits and provenance

Provider-owned Codex storage persists after disabling continuation.
Do not change the signed-in account during an active continuation.
The actual installed Codex 0.172.0-alpha.2 accepted all new fixed argv
sets in parser-only checks. It did not complete an isolated local
inference probe because the CLI's own filesystem sandbox setup failed;
paid/live account inference remains unverified. Native Windows/macOS
execution is subject to platform release checks. No universal safety,
model performance, security audit or competitive superiority is claimed.
Protocol and implementation references are in the corresponding docs.
