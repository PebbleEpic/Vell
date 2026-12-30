# Persistent native goals and reusable JSON workflows (0.9)

Goals are durable local execution graphs, not free-running or permanently scheduled background tasks. The native engine executes a reviewed sequence of dependency-ready stages using the existing Agent, configured model, exact provider endpoint, separate persisted stage conversations and file-edit checkpoints. Each model stage and its normal consequential reads, writes, external operations and commands retain the applicable individual approvals. Commands are not launched just because a project manifest or workflow contains them.

## Commands

- `vell goals start "Fix auth and add tests"` (or interactive `/goal ...`) creates and then requests approval to run a fixed feature workflow.
- `vell goals create "Describe the objective"` saves without running anything; no model credentials needed to create.
- `vell goals templates` lists 12 built-in prompt templates. `vell goals template bugfix "..." ` saves a particular one.
- `vell goals import path/to/workflow.json` validates and explicitly reviews a local JSON workflow without running it. Export with `vell goals export ID`. Adapt `examples/goal.example.json` to actual project paths and test commands before importing.
- `vell goals list`, `show ID` or `progress ID` inspect local records. Use a unique eight-or-more hexadecimal ID prefix, or the full UUID.
- `vell goals run ID` / `resume ID` reviews the complete graph and each pending stage again. Already successful stages are not repeated.
- `vell goals pause ID` / `cancel ID` request a token-bound control action when running. Progress confirms the durable state; a request alone does not prove a stopped process. Ctrl+C explicitly interrupts the active stage. Pausing during an active stage stops it but effects may remain, so explicit retry is needed.
- `vell goals recover ID` reviews stale execution state after the owning process is confirmed stopped. PID reuse or unknown process status refuses recovery. A crashed recovery-gate operation itself requires operator inspection; never delete locks while execution may be live.
- `vell goals retry ID STAGE` requires explicit acknowledgement of previous unknown/failed effects. It requeues only that stage and does not execute or restore any file. Invoke run/resume separately to review and start a new attempt.

`--no-save` refuses persistent goal execution. The provider/model and hashed exact endpoint are bound on first execution; no silent provider routing, subscription impersonation, credential transfer or cross-provider context handoff.

## Schema and limits

Version 1 accepts exact fields: title, objective, acceptance list, optional reservation budget, and 1–16 stages. Each stage has a unique ID, title, task, reviewed `code`, `plan` or `read-only` policy, dependency IDs, its own bounded native Agent budget, and optional explicit argv verification commands (up to four; code mode only). Unknown fields, duplicate IDs, unknown dependencies, cycles, bypass mode, excessive text and invalid budgets are refused. Validation admits DAG branches but **executes stages serially** in declaration order among ready stages. The existing isolated read-only teams feature provides separate parallel exploration. No autonomous dependency guessing, model-based semantic task decomposition, nested workflow recursion, unreviewed tool policy override, parallel write DAGs, conditional/YAML workflows or per-stage hidden model switching is implemented here.

Each started stage records a nonrefundable allocation of its permitted token and time budgets before sending the model request. This conservatively bounds repeated attempts even after a crash or provider use without reported usage. Reported usage is distinct from allocations and is not a strict billed-token guarantee for a single provider response; native request/call caps and timeouts also apply. A new attempt requires enough remaining budget. There is no loop that runs continuously or silently resets budgets.

A stage's native turn finishing is not independent proof of correctness. Denied/failed/cancelled tools or a failed check stop the graph and block dependencies. Separately approved verification uses exact argv, not shell interpretation, with bounded output and timeout; only a genuine exit-zero result without truncation/timeout is marked passed. The user must choose meaningful checks. Workflows with no independent executable checks end in `needs_review`, not `completed`. Even when the declared checks pass, acceptance criteria beyond them need human review. The default fixed templates do not infer tests or represent actual results as verified when they were not executed.

## Recovery, scope, provenance

Validated goal records are atomically stored under the local goal state directory (workspace-scoped, separate from project source); goal updates are optimistic revision checks plus a single exclusive workspace execution lease. Two goals sharing the same store/workspace cannot race writes through this runner. The workspace-level lease coordinates cooperating Vell processes only, not other apps or malicious local edits, multiple independent state directories, generic simultaneous chat sessions, process sandboxing or network filesystems with unsupported locking semantics. No provider credentials are serialized by the runtime; user-supplied workflow text and bounded evidence may themselves contain sensitive source or usernames and are not encrypted. Review exports before sharing.

The state machine records stage attempts, session IDs, reservation usage, reported provider totals, bounded final model reports, known approved edit path references and actual verification statuses/output. Paths come from real structured successful edit events, not guessed from text; shell effects, large patches and unrelated external changes may not be captured. Complete native session journal and file checkpoints remain separate local records. Running/verifying attempts persist before effects. Explicit stale-process recovery marks uncertain unfinished attempts interrupted and never reruns them. Earlier completed stages and attempts remain intact. No process-tree guarantees beyond the existing process runner; native Windows behavior remains unverified.

Static engineering references (not executed or copied into this lane):

| Source | Relevant design | Vell implementation |
|---|---|---|
| Codex pinned `cfbdbdcc4a6308425c91e70d30fca332f1bdd530`, `codex-rs/ext/goal/src/tool.rs` lines 213–317 | Objective/budget validation and user/system-controlled goal state | Structured local state, explicit approval, bounded budgets; no Codex goal implementation code copied |
| Codex same pin `agent-graph-store/src/local.rs` lines 10–100 and `core/src/agent/control/spawn_guard.rs` lines 1–122 | Durable edges and provisional child cleanup ownership | Validated DAG and workspace execution lease; no parallel child spawn integration in this lane |

Verification: deterministic local provider fixtures and actual native Agent write/check results in `engine/tests/goals.test.mjs`. No paid model inference, registry publication, GitHub push or real Windows execution claimed.
