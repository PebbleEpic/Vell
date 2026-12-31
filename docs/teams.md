# Cross-provider teams

Vell runs explicit, versioned team graphs. A team runs native read-only Vell specialists or dispatches to the supported, separately installed external executors (Codex, Claude Code and OpenCode ACP). The scheduler invokes real executor callbacks; it does not simulate agents or convert consumer subscription credentials into API credentials. Authentication, availability, model compatibility, isolation, and cancellation depend on the selected adapter. Claude Code bridge currently requires supported Console API-key authentication; see the external-adapter documentation for precise restrictions.

## Explicit graph input

Use a JSON file the user deliberately selects with the team command:

~~~sh
vell teams run examples/team.example.json
~~~

A repository's config is inert data. Vell does not search for graphs, install executables, trigger teams at startup, or execute embedded config fields. Verify the entire graph, configured executable paths, exact provider/model selection, and costs before approval. Use existing, user-authorized local installations. For native jobs the CLI requires an exact configured provider and model; for external jobs the provider label must match its managed executor.

Example graph:

~~~json
{
  "version": 1,
  "concurrency": 2,
  "deadlineMs": 300000,
  "jobs": [
    {
      "id": "navigation",
      "executor": "native",
      "provider": "openrouter",
      "model": "YOUR_CONFIGURED_MODEL_ID",
      "role": "explorer",
      "task": "Map the project's authentication entry points.",
      "timeoutMs": 120000
    },
    {
      "id": "tests",
      "executor": "codex",
      "provider": "codex",
      "role": "test-planner",
      "task": "Read the authentication test suite and propose coverage improvements."
    },
    {
      "id": "review",
      "executor": "claude",
      "provider": "claude",
      "role": "reviewer",
      "task": "Review the authorized evidence for concrete correctness issues. Do not modify the project.",
      "dependsOn": ["navigation", "tests"]
    }
  ]
}
~~~

Replace the example native model ID with a real model from your configured provider. An omitted external model uses that adapter's configured/default model; inspect the executable's authentication and model selection first. Provider access and billing are not implied by a graph.

The available review-oriented roles are explorer, reviewer, test-planner, and researcher. These are task descriptions, not an OS sandbox. The first two jobs in this example may execute concurrently. The final review waits for successful results from both, then obtains approval for their bounded evidence before sending any of it to the different route. No parent transcript is included.

## Preparing installed providers

Run `vell external discover` to see paths without launching anything. Register each trusted official executable once:

```text
vell external add claude ABSOLUTE_EXE
vell external add opencode ABSOLUTE_EXE
```

Each approved managed job starts its own fresh turn. Three Claude and two OpenCode jobs can overlap in one Vell terminal; no worker takes over the foreground provider conversation. This does not open five interactive windows, transfer the parent transcript, or silently send results back to the parent provider. Claude uses a restricted, tool-disabled, non-persistent turn and needs supported Claude Console API-key authentication. OpenCode creates a new ACP session per worker in the reviewed workspace: it uses its installed CLI configuration and retains the user's OS authority. OpenCode plugins or pre-authorized tools might act without requesting Vell permission. Review your installed agent and workspace independently; never treat a role name as confinement.

Vell shows all declared jobs and configured or one-time detected executable paths together before launch. Afterwards it checks the exact reviewed executable and workspace identities again before starting pending work. It never substitutes another provider, downloads an executable, or starts a partial batch when a requested executable is unavailable. A discovered path is explicitly reviewed, used only for the batch, and never registered automatically. Each saved managed worker has its own Vell run record (`vell external runs`); with `--no-save` Vell does not journal worker runs, but the installed CLI may still retain its own data.

## Cross-provider evidence

The scheduler does not automatically forward provider transcripts, raw subprocess streams, internal tool logs, credentials, or arbitrary result objects. Each completed job supplies only a redacted, bounded summary. The graph authorization permits jobs on the chosen routes; it does not implicitly permit cross-routing their results.

Every dependency where the executor, provider, or model changes requires an explicit, separately approved handoff. A dependency involving an external executable also requires approval even when both jobs name the same provider/model: the adapter's actual account and endpoint may differ. The exact same native provider/model route may receive its bounded prerequisite summary under the approved graph without an additional handoff.

Handoff review receives stable source/destination job IDs, route metadata, and the **exact** concise summary that would enter the destination's explicit input, after redaction/truncation. Approval cannot modify the evidence object. If more than one prerequisite crosses a route, each is separately approved. No destination callback starts unless all required handoffs have been approved. A denied edge blocks that destination and its descendants; an approval error is reported as a failure, not falsely described as a user denial.

Handoff prompts are internally serialized. The CLI also serializes native Registry reads, incoming OpenCode permission requests (labelled by job), and handoffs through one terminal prompt. External executor security constraints belong to their audited adapters; a scheduler role name alone is not an OS permission boundary.

## Limits and lifecycle

| Item | Limit |
|---|---:|
| Version | 1 |
| Jobs | 1–8 |
| Concurrent admitted jobs | 1–8 (default 2) |
| Explicit task UTF-8 | 4 KiB per job |
| Per-job final summary, JSON encoded | 2 KiB |
| Combined predecessor evidence, JSON encoded | 3,584 bytes |
| Whole-team deadline | 1,000–3,600,000 ms (default 300,000) |
| Per-job timeout | 1,000–300,000 ms (default up to 120,000) |

The prerequisite evidence budget leaves room for the native specialist's bounded task plus its untrusted-evidence wrapper. Multiple predecessor summaries share the capacity instead of one crowding out the others. Reports preserve truncation markers where text is shortened. The scheduler validates graph structure, unique IDs, known edges, acyclicity, routing labels, read-only roles, size limits and timeouts before any executor call. Config fields that could specify command lines, executable paths, environment variables, credentials or permissions are rejected.

Actual job states:

- **queued**: waiting for a dependency or capacity.
- **running**: admitted and waiting for authorization or executing the selected callback.
- **completed**: the adapter returned a nonempty successful final summary.
- **failed**: adapter error, failed/malformed result, or approval channel failure.
- **blocked**: a prerequisite did not complete or required handoff was denied.
- **cancelled**: interrupted before or during execution.
- **timed-out**: an admitted job reached its own or the whole team's deadline.

Failure blocks descendants transitively but does not erase unrelated work. Result order is the graph's original input order regardless of execution completion order.

Deadlines and cancellation propagate AbortSignals to active and queued jobs and handoff approvals. An approval waiting behind another is skipped if cancelled. Adapters must honor the signal and terminate their own children; the scheduler does not pretend that an uncooperative process has been forcibly killed. Remote inference may already have begun and can still incur usage. Per-job timing includes approval/dependency handoff waiting after admission plus executor runtime.

Only validated provider/adapter-reported usage is totaled; missing or invalid usage is unknown, not a measured zero-cost request. Summaries and timing indicate actual result/control flow, not proven coding correctness, hidden reasoning, or comparative model capability. Native child usage may be incomplete if the provider omits usage fields.

## Runtime interface

The standalone scheduler in `engine/src/external/team.ts` exports:

- `validateTeamConfig(value)`: returns a normalized, validated version-1 graph.
- `runTeam(options)`: accepts the explicit graph, audited executor callback, cross-route approval callback, optional abort signal, redactor, and factual event listener.
- `TeamExecutionInput`: only the explicit task and authorized bounded predecessor summaries.
- `TeamExecutionResult`: a successful/failed summary, optional reason, optional reported token counts.
- `TeamRunReport`: input-ordered job outcomes, validated aggregate usage and count of usage-bearing results, cancellation reason where applicable.

The executor receives the declared route and read-only role. It must resolve only an authorized installed adapter or configured native provider; it must not interpret arbitrary task text as executable arguments or delegate recursively. No shell/config launch capabilities exist in the scheduler itself.

The scheduler is intentionally an in-memory bounded DAG, not a durable distributed queue, privileged agent cluster, or multi-writer system. Do not use it to permit simultaneous unreviewed workspace mutation. A failed or unverified result should be checked before subsequent implementation.

## Verification

Run from `engine/`:

~~~sh
npm run build
node --test tests/team.test.mjs tests/team-workers.test.mjs
~~~

Fourteen deterministic tests cover schema rejection, real overlapping mixed-route callbacks proved with synchronization barriers, exact handoff evidence and frozen previews, same-route policy, denied-edge propagation, serialized approvals, independent failure handling, approval channel errors, cancellation, job/team deadlines, queued approval cancellation, bounded/redacted data, adapter output filtering, and truthful event failure. The tests use injected deterministic executor callbacks; they do not execute live Codex or Claude Code accounts, prove remote provider availability, or benchmark model intelligence. Actual installed-executable protocol tests and any real-provider tests are separate.

Five additional POSIX integration cases launch local executable protocol fixtures through the actual supervisor and team entrypoint. A start barrier requires all five independent Claude/OpenCode worker turns to overlap; the tests inspect their different PIDs and session IDs, route permissions through a single reviewer, verify no-launch rejection after executable changes, and cancel active work without creating a Vell journal in no-save mode. Shared evidence is reviewed once and revalidated before dispatch; a first detected native path can be used for one reviewed batch without configuration. These are protocol tests, not authenticated model sessions or Windows process tests.

For conversational orchestration and one-time discovery of installed agents, see [Agent Swarm](swarm.md).
