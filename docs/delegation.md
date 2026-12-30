# Read-only specialist delegation

Vell can ask the currently selected model for a focused second opinion through a separate provider conversation. A specialist is **not** a new trained model, an independent operating-system worker, or a model with elevated authority. It uses the same configured API and model as the main agent; the caller sees additional real provider requests and their reported usage.

| Role | Actual guidance |
|---|---|
| Explorer | Map concrete entry points, interfaces, data flow, and dependencies |
| Reviewer | Look for evidence-supported correctness bugs, regressions, and security weaknesses; rank findings |
| Test planner | Inspect existing tests and interfaces; propose targeted test cases and observable assertions |

Specialists cannot edit, execute, browse, start subprocesses, delegate recursively, or change permissions. They receive a fresh system prompt and a bounded explicit task, **not** the parent transcript. Tool results remain untrusted project reference data.

## Runtime contract

`engine/src/core/delegation.ts` exports `runDelegation`, `DELEGATE_ROLES`, `DELEGATION_LIMITS`, and typed events and reports.

- It invokes the actual selected provider's `complete` transport. The provider receives only fresh schemas for `list_files`, `read_file`, and `search_text`. An independent runtime allowlist verifies every proposed call before invoking any of a batch. A malicious mixed read/write batch runs nothing, even if the provider mutates the schemas.
- The invocation callback must be the same permission-aware workspace registry used by the parent. List metadata is subject to its path controls; actual reads/searches require normal user approval. A denial immediately ends the specialist's run without retrying or executing later proposed calls.
- It accepts only unique call IDs and unique canonical read operations. Incorrect finish states, malformed/oversized arguments, unknown roles, and repeated requests are rejected. The provider cannot request progressively broader tool capabilities.
- Only the final bounded specialist summary and structured telemetry are returned to parent integration. Intermediate streamed child text does not become parent assistant output, and no simulated reasoning is shown. Tool timings are measured with a monotonic clock. Counts are actual invoked tools and provider request attempts.
- Cancellation propagates the supplied abort signal to the provider and registry. The provider's normal per-request timeout applies. Human approval can take longer than a provider request; there is no misleading whole-run hard timeout. Same-process integration remains cooperative, not a sandbox.

### Fixed child budgets

| Item | Limit |
|---|---:|
| Provider request attempts | 4 |
| Total accepted tool invocations | 6 |
| Task UTF-8 | 8 KiB |
| Serialized tool arguments | 4 KiB |
| Each tool result's content | 8 KiB |
| Final summary | 6 KiB |
| Serialized child conversation before each provider request | 96 KiB |

The final request is reserved for a report: a new tool batch requested in round four is refused instead of beginning work with no remaining report round. Oversized visible strings are truncated at UTF-8 boundaries. Optional credential redaction is applied to submitted task, tool content, intermediate text, and final result. Report fields disclose whether token usage was supplied by all completed provider requests; a missing usage value is not a verified zero-cost request.

These are orchestration, context and output-size budgets, **not** hard billed-token limits. Hosted models may bill inference and output differently. Parent orchestration should also cap the number of child runs per turn and account for their actual reported usage where available.

### Integration

The parent integrates the read-only runner through the same registry callback and signal to maintain approvals and cancellation:

~~~ts
const report = await runDelegation({
  provider,
  invoke: (call, signal) => registry.invoke(call, signal),
  role: "reviewer",
  task: "Inspect parser.ts and tests for incorrect empty-input handling.",
  signal,
  redact,
  onEvent: event => receiveActualProgress(event),
});
~~~

Optional `onEvent` notices reflect actual request and tool transitions. The report includes `ok`, `role`, `summary`, `steps`, provider usage, `usageReported`, `usageReports`, and bounded `trace` entries with tool name, status and measured duration. A successful report denotes a completed provider response, not guaranteed correct analysis, verified tests, or verified task completion.

## Reproducing the checks

From `engine/`:

~~~sh
npm run build
node --test tests/delegation.test.mjs
~~~

The twelve deterministic tests exercise actual Registry/Workspace reads and approvals on temporary projects, role-specific messages, isolated context, malicious mixed batches, attempted writes/commands/recursive calls, symlink/secret/path guards, user denial, duplicate operations, malformed data and provider finish states, fixed request/tool budgets, UTF-8 handling, credential redaction and cancellation. They use scripted provider replies, not a live AI model or paid endpoint. They establish orchestration behavior, not relative model coding intelligence.

## Current limits

Delegation is sequential so terminal approvals cannot overlap. It does not yet provide parallel independent model sessions, specialized write-capable agents, cross-agent messaging, per-child model selection, server-side token caps, or persistent child session history. These require additional engineering and tests, particularly concurrent permission handling, context isolation, and deterministic recovery.
