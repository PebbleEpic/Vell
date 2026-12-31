# Progressive tool-schema selection

Vell 0.2 reduces avoidable model-request payload by selecting the schema set
for a turn. The model still has the same canonical permission surface within
the active mode; selection **is not authorization**, a sandbox, or a way to
bypass user approval.

## Default and opt-out

By default, clear, narrow tasks can start with a compact set of schemas.
Ambiguous, broad, composite, oversized, unknown-language, continuation, and
instruction-like requests use the full current mode allowlist. Vell does not
attempt to guess which valid tools are unnecessary for an open-ended goal.
For example, `continue`, `run`, `tool`, `bugfix`, and “build the whole app”
remain full-schema turns.

To opt out explicitly:

```powershell
$env:VELL_TOOL_SELECTION = "full"
vell
```

```sh
VELL_TOOL_SELECTION=full vell
```

Full mode still respects the active Vell mode, project policy, tool validation,
and all existing approval requirements. It does not mean unrestricted
execution. Previously used discovery protocol entries remain representable
when a session is resumed.

## Policy and lifecycle

The first request of a focused code turn retains ordinary project
inspection, indexing, search, plan tracking, dependency inspection, exact
file edits, multi-file change sets, directory creation, command verification,
Git status and diffs, subject to the mode's existing restrictions.
Specialized schemas are grouped into:

| Group | Capabilities |
| --- | --- |
| Git | History, blame, branches, local index and commits |
| Web | Public technical research and documentation reads |
| MCP | Explicitly configured external MCP tools |
| LSP | Explicitly configured language server |
| Delegation | Isolated specialist jobs |

Explicit named capability cues include the matching specialized groups.
For example, an explicit Git history request includes Git's specialized
schemas; a normal `src/parser.ts` edit need not carry all web and MCP
schemas on every request. Already used canonical tool names and successful
virtual discovery results in the serialized conversation keep their permitted
groups available on later turns. Unknown historical or future registry tools
cause full fallback rather than being silently dropped. Old tool calls do not
grant permissions when the active mode changes.

In compact requests the model sees a small virtual `discover_tools` schema
that describes the **mode-available groups**, not every hidden tool's name
or parameter schema. It can request one or several groups, or `all` alone:

```json
{"groups":["web","lsp"]}
```

This operation declares the corresponding canonical tool schemas on the
**next** request and returns the newly visible tool names. It does not invoke
those tools, launch executables, access the network, read or change the
workspace, or grant permission. Expansion is monotonic within the turn.
It cannot reveal mode-forbidden capabilities. An earlier valid discovery
result may retain its groups in a resumed session even if no such tool was
invoked yet. A damaged discovery result triggers full mode-safe fallback
instead of silently forgetting capability.

Calls in a provider reply are validated as a complete batch against the exact
schemas declared for that request. A hallucinated or hidden tool call cannot
be smuggled into the same batch as the discovery request. Invalid discovery
arguments return an error without expanding anything. Discovery consumes a
normal model step and tool-call allowance; it does not run an unmetered
inference loop or retry the provider automatically.

Vell's existing registry, policy checks, approval logic, path validation, and
mode allowlist remain responsible for actual effects. The router cannot
override them. Neither prose in a tool result nor untrusted project guidance
is parsed as routing instructions.

The compact set is accepted only if its serialized schema JSON, including
discovery, is at least 256 bytes and 5% smaller than the full current-mode
set. The selector does not rewrite descriptions or weaken parameter schemas.
A future model or provider may respond differently to dynamic schemas; full
mode always remains available.

## Verification and measurements

Run from the engine directory:

```sh
npm run build
node --test tests/tool-selection.test.mjs tests/tool-selection-agent.test.mjs tests/tool-selection-payload.test.mjs
```

Tests exercise focused/ambiguous intent, core schema preservation, all five
specialized groups, mode confinement, malformed or adversarial expansion
attempts, resumed session protocol history, unknown-schema fallback, full
opt-out, and complete-batch rejection before any effects. Agent integration
tests use the actual runtime, local workspace, saved session and approval
gate. They verify that discovery persists across requests and that expanded
delegation still requires the ordinary approval.

### Controlled adapter request benchmark

The reproducible payload test captures actual serialized HTTP request bodies
from both production adapters using a local fixture server. It sends the same
system text and user prompt twice, with full versus selected schemas, and
asserts that every non-tool request field is unchanged. No external inference,
billing, provider usage, or live-model performance is claimed.

The corpus contains twelve tasks per adapter: nine clearly scoped tasks,
two broad/ambiguous tasks and one plan-mode task. There are 48 captured HTTP
requests total. Sample run:

| Adapter / metric | Full | Selected | Saved |
| --- | ---: | ---: | ---: |
| OpenAI wire request bytes | 153,376 | 107,231 | 30.09% |
| OpenAI diagnostic JSON BPE tokens | 31,127 | 21,889 | 29.68% |
| OpenAI serialized tool bytes | 150,556 | 104,411 | 30.65% |
| OpenAI diagnostic tool BPE tokens | 30,538 | 21,300 | 30.25% |
| Anthropic wire request bytes | 142,711 | 100,017 | 29.92% |
| Anthropic diagnostic JSON BPE tokens | 29,318 | 20,675 | 29.48% |
| Anthropic serialized tool bytes | 139,855 | 97,161 | 30.53% |
| Anthropic diagnostic tool BPE tokens | 28,693 | 20,050 | 30.12% |

Local o200k_base encoding counts the exact JSON text received by the
fixture. That is a reproducible diagnostic, **not** an authoritative count
of either provider's framed tool tokens, and it is not Claude's tokenizer.
Provider-reported input usage remains a distinct measurement.

OpenAI example request bodies, including the synthetic discovery schema:

| Task | Full schemas | Selected schemas | Full bytes | Selected bytes |
| --- | ---: | ---: | ---: | ---: |
| Focused local fix | 34 | 18 | 14,149 | 7,935 |
| File inspection | 34 | 18 | 14,110 | 7,896 |
| Unit tests | 34 | 18 | 14,106 | 7,892 |
| Git branches | 34 | 28 | 14,108 | 11,079 |
| Official documentation | 34 | 20 | 14,138 | 9,109 |
| MCP inspection | 34 | 20 | 14,134 | 8,703 |
| Language server symbols | 34 | 19 | 14,132 | 8,455 |
| Delegated review | 34 | 20 | 14,134 | 9,165 |
| Read-only inspection | 20 | 12 | 8,347 | 4,979 |
| Broad app build | 34 | 34 | 14,139 | 14,139 |
| Ambiguous continuation | 34 | 34 | 14,096 | 14,096 |
| Plan mode inspection | 9 | 9 | 3,783 | 3,783 |

These values describe initial request payload on this corpus. Real tasks
that expand specialized groups may use another model step and eventually
expose all schemas, so this benchmark does not promise 30% lower overall
latency, cost, or token usage across every workload. The mixed-corpus test
has a 10% reduction guard for initial request bytes and diagnostic BPE
counts. Broad and plan-mode fallback requests must remain byte-identical to
their corresponding full mode allowlist. Exact measurements are emitted
from the test rather than inferred from schema counts.
