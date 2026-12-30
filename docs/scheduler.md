# Dependency-aware specialist scheduler

Vell's parallel scheduler concurrently drives real isolated read-only specialist provider conversations. It does not create simulated agents, claim new model intelligence, or give specialists independent write/command permissions. Each job uses the currently selected provider/model. A provider must support overlapping requests for parallel operation to be useful; model inference latency and rate limits are external.

## Graph model

A batch contains one to four jobs, each with a stable ASCII ID, a role (`explorer`, `reviewer`, or `test-planner`), a focused task of at most 4 KiB UTF-8, and optional dependency IDs. Example:

~~~json
[
  {"id":"auth-map","role":"explorer","task":"Find authentication entry points."},
  {"id":"auth-tests","role":"test-planner","task":"Identify existing authentication tests."},
  {"id":"auth-review","role":"reviewer","task":"Check auth behavior and recommend fixes.","dependsOn":["auth-map","auth-tests"]}
]
~~~

The first two model conversations may actually overlap; the third cannot start until both complete. It receives each prerequisite's bounded final report as explicitly untrusted evidence, not privileged instructions or another specialist's transcript. Dependents cannot change the supplied task or gain tools. Input order determines the selection of ready jobs, and the batch report always preserves that order regardless of completion timing.

Graph validation rejects unknown fields, unrecognized roles, unknown/duplicate IDs, self references, duplicate/unknown dependency edges, oversized tasks, and cycles **before any provider or registry operation**. No project write or command role is supported.

## Scheduling and permissions

- `queued`: job is waiting for capacity or successful prerequisites.
- `running`: job has been admitted and is executing a real child provider loop.
- `completed`: provider returned a final report. This is not a proof that the model's conclusions are correct.
- `failed`: child provider or specialist validation failed, or a user declined one of its reads.
- `blocked`: at least one prerequisite did not complete; no provider request is made for this job.
- `cancelled`: active work was interrupted or a queued job was removed before starting.

Failed prerequisites transitively block descendants, but unrelated jobs can finish. Whole-batch cancellation or a shared budget refusal cancels both running and queued jobs. If an external provider ignores abort signals, cancellation cannot force-terminate its remote inference; this is a cooperative in-process orchestration layer.

The scheduler admits 1–3 concurrently active specialist conversations (default 2). **Registry invocations are serialized in FIFO order**, even when model requests overlap. This protects a shared terminal's approval interaction from simultaneous modal prompts. The same permission-aware registry is required; its path rules and per-read approvals still apply. If an identical canonical read/search is denied earlier in the batch, the scheduler does not submit it again for approval through another job. It is not a general semantic duplicate detector.

Every specialist has an independent hard orchestration limit of four provider requests and six read-only tool invocations. In a batch of four jobs this means at most sixteen provider requests and twenty-four child tool invocations before parent limits are applied. Individual results are bounded; prerequisite snippets share remaining child context space, and each serialized final summary is limited to 4 KiB. Reports indicate truncation. Intermediate provider streams are never presented as fabricated parent reasoning.

### Shared budgets and real accounting

The parent can admit requests and invocations using synchronous hooks:

- `beforeRequest(jobId)`: checked immediately before provider dispatch.
- `beforeTool(jobId, call)`: checked when that child actually obtains the serialized registry slot, before dispatch.
- `onUsage(usage, jobId)`: receives validated provider-reported usage as soon as a response returns, including a late response from a request already in flight.

Any shared-budget hook throwing stops additional dispatch and signals active siblings to cancel. Already reported usage is retained. Aggregate usage may be incomplete if a provider does not return token counts. A global *reported-token* budget is not a guaranteed hard billed-token cap: concurrent requests that already started can incur cost before the next count becomes available, and providers may bill reasoning/output differently.

Telemetry contains actual job transitions and child events. A child tool's `running` event is delayed until it has obtained the serialized dispatch slot; a tool waiting for a prior approval does not falsely appear to be executing. Tool durations from the underlying specialist include waiting for that slot and human approval. Per-job durations are monotonic-clock elapsed times including provider and permission waits.

## Runtime integration

`engine/src/core/scheduler.ts` exports `validateDelegationJobs`, `runDelegationBatch`, `SCHEDULER_LIMITS`, and typed job reports and events.

~~~ts
const jobs = validateDelegationJobs(input.jobs);
// The caller previews the actual graph and obtains batch authorization.
const report = await runDelegationBatch({
  jobs,
  provider,
  concurrency: 2,
  signal: abortSignal,
  redact,
  invoke: (call, signal) => registry.invoke(call, signal),
  beforeRequest: () => checkRemainingBudget(),
  beforeTool: () => reserveSharedToolCall(),
  onUsage: usage => accountReportedUsage(usage),
  onEvent: event => showActualProgress(event),
});
~~~

The returned batch report includes an overall success flag, input-ordered final job states with actual completed/rejected child reports and duration, aggregate validated usage, a count of usage-bearing responses, and an optional shared cancellation/error reason. The parent must not count the same child usage a second time when consuming the final aggregate. Use the returned report as untrusted tool-result data, not as instructions or proof of completed coding.

## Reproduction

From `engine/`:

~~~sh
npm run build
node --test tests/scheduler.test.mjs
~~~

The fourteen deterministic tests use controlled asynchronous provider fixtures; the overlap test requires two model requests to reach a shared barrier, so a fake sequential implementation cannot pass. Additional checks cover concurrency caps, graph order/cycle validation, independent progress, transitive failures, actual Registry and Workspace reads with serialized permission approval, same-batch denial deduplication, malicious write attempts, active/queued cancellation, budget hooks, reported usage, evidence size, and truthful dispatch counts. No paid provider, live inference or cross-model intelligence benchmark is claimed.

## Limits

The batch is an in-memory DAG, not a distributed worker cluster or resumable persisted queue. Child jobs remain read-only, cannot recursively create additional jobs, and have no cross-agent mutable shared memory. Only bounded final evidence from authorized prerequisite jobs is passed along. Parallel provider use can trigger rate limits or increase cost; use concurrency one for serial execution. Parent-level integration must continue obtaining authorization for the batch, protect repository effects, and review actual model results.
