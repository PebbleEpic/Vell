# Local automation ledger

Automations let a workspace retain recurring inspection or explicitly reviewed verification tasks.
They are **local schedules, not a daemon**. Vell never installs a service, creates an OS cron job,
runs a remote model, or sends a notification because a job is scheduled. Invoke
`vell automation run-due` in an interactive terminal when you want to process due jobs.
A scheduled time determines eligibility, not a promise that execution will happen at that time.

## Quick start

From the project directory:

```sh
vell automation add "Daily manifest inventory" daily:12:00 inspect
vell automation add "Weekly checks" weekly:mon,wed@14:00 verify test lint
vell automation add "Quarter-hour inspection" every:15m inspect
vell automation list
vell automation due
vell automation run-due
```

Add a one-time check with an exact UTC timestamp, including its date:

```sh
vell automation add "Release readiness" once:2027-01-05T16:00:00Z verify test build
```

Use an ID from list or at least its first eight characters:

```sh
vell automation show <id>
vell automation run-due <id>
vell automation pause <id>
vell automation resume <id>
vell automation cancel <id>
vell automation recover
```

The commands require no provider login.

| Action | Scope |
|---|---|
| inspect | Bounded project-root manifest inventory using Vell's existing read-only project profiler. Declared check candidates and dependency declaration counts are evidence, not runtime assertions. |
| verify test lint | Run named, supported project checks only after individual command review. Candidate names are test, build, lint, typecheck, check, and format:check. Select one to three distinct names. |

There is no arbitrary shell command, script path, prompt, URL, API key, MCP server or external
delivery target in a saved job specification. A named check can match multiple manifests,
subject to the existing verification driver's limit of ten candidates.
Vell verifies that a declared check still exists, resolves the installed manager without using a
project-local executable, shows the exact invocation and declared lifecycle hooks, and rechecks the
preview after approval. A repository's approved package scripts and build/test hooks are themselves
executable code and can have side effects, including filesystem writes and network access. Only
approve checks in a project you trust. This is **not** a process isolation sandbox.

## Schedule semantics

All times are UTC, including daily and weekly schedules. UTC offset is never inferred from the
computer's timezone.

| Syntax | Definition |
|---|---|
| once:YYYY-MM-DDTHH:MM:SSZ | Exactly one instant. Optional three-digit milliseconds. A past instant becomes due immediately. |
| every:Nm | A fixed interval of 1–525,600 minutes. Its first occurrence is one interval after creation; subsequent occurrences remain anchored to that instant. |
| daily:HH:MM | UTC clock time every day; first occurrence strictly after creation. |
| weekly:mon,wed@HH:MM | UTC clock time on unique named weekdays. Use sun,mon,tue,wed,thu,fri,sat. |

The UTC range is 2000–9999. Cron expressions, seconds-based intervals, IANA timezones, local-time
schedules, leap seconds, and DST adjustment are intentionally not supported. For example, 12:00 UTC
corresponds to 09:00 at a location observing UTC−03:00, but not if that location's offset changes.
Convert the time yourself when scheduling. Changing the machine clock or timezone does not change
a persisted occurrence; clock rollback cannot make an already-consumed occurrence eligible again.

### Missed occurrences

A paused workspace or computer that is off does not accumulate an unbounded command queue.
When now is past the stored cursor, Vell selects the **latest** due occurrence and records the
number of earlier occurrences it coalesced. It never silently replays each missed check.
This is intentional for repository health checks, not a substitute for accounting or other
systems where every individual event must run.

Pause retains the cursor without dispatching. Resume makes the retained schedule eligible
again, applying the same coalescing policy. Cancel permanently stops future occurrences; the
record remains available for audit. Completed and cancelled jobs cannot be resumed.
For active invocations, use the terminal cancellation mechanism (normally Ctrl+C); a separate
cancel command refuses to change a job while its run lease is active. It does not kill another process.

## Review and execution

1. The CLI lists due, unclaimed occurrences. A listing does not reserve or execute anything.
2. Run-due displays the exact workspace, job, occurrence, number of missed occurrences,
   next scheduled instant, action and risk. At most ten jobs are reviewed per invocation.
3. Denying the occurrence leaves it due. An approved occurrence is rechecked and atomically
   claimed. If scheduling or state changed while the approval prompt was open, it is not run.
4. For verify, each declared invocation needs its **own** approval. Denial, timeout, a changed
   script, a missing executable, cancellation, a nonzero exit or missing evidence never passes.
5. Vell records the terminal result. It does not retry a claimed occurrence.

A job's name is not a model instruction. Neither the raw schedule, saved state, repository
manifest strings nor check output are passed to an AI model. No provider tokens are consumed.

## Concurrency and interruption

A workspace identity consists of the canonical project path and filesystem directory identity.
The ledger is a local built-in SQLite database in the Vell state directory, under an
automation/ workspace-specific subdirectory. Replacing the root directory does not inherit
another project's schedule. The state base defaults to ~/.vell/state and can be set using
VELL_STATE_DIR.

Writers use BEGIN IMMEDIATE and SQLite rollback journaling with full synchronous commits.
The unique job/occurrence constraint and one-active-run-per-job index are defense in depth.
The cursor and claim are committed in one transaction, before performing external work.
A process that dies after the commit may have performed the check, part of it, or none of it.
Vell cannot generally prove which.

The claim expires 30 minutes after the commit; expired claims still block dispatch. This is a
conservative lease duration, not permission to restart an active process.
Recover asks for approval and explicitly marks the listed expired claims interrupted,
with **unknown outcome**, then pauses their schedules. It does not terminate an existing process,
claim that it stopped, or retry its occurrence. Inspect any surviving processes and uncertain
side effects before approving a resume. An interrupted one-shot has no remaining occurrence.
If a late process submits a result after recovery, its original fence token no longer owns the
claim, and its result is refused.

A separate check approval is guarded by the current lease before and after the prompt.
That check does not eliminate the possibility of a process dying between an approved external
action and a ledger commit. The guarantee is **at-most-once dispatch by cooperating Vell
processes using one intact database**, not exactly-once external effects, or protection against
manual replay, restoring an old backup, clock tampering, a compromised OS user, or concurrent
modification by a non-Vell SQLite client. Use a local filesystem that supports SQLite locking
and durability; network shares and native Windows execution have not been verified here.

## State and evidence

- Up to 256 jobs per workspace, including cancelled and completed jobs.
- Up to 2,048 claimed runs, retained for audit; when full, new dispatch fails closed.
- Maximum 96 MiB database and 24 KiB per run evidence object. No automatic audit erasure.
- Show returns the latest 100 runs per job, including exact occurrence, duration/evidence
  fields where available, status and coalesced count.
- Inspection records actual manifest filenames, detected languages, managers and candidate
  metadata, but does not store dependency version ranges or file contents.
- Verification records report/check IDs, status, actual exit code, measured duration, signal,
  timeout, truncation and redacted stdout/stderr lengths and hashes. Raw command output is
  not retained by this ledger. A hash is reproducibility evidence, not proof of a passing test.
- --no-save permits read-only list/show/due and refuses creation, state transitions,
  recovery and execution; it never creates a ledger when one does not exist.
- JSON/noninteractive execution fails closed. Read-only queries work without terminal approval.

Vell rejects unsafe state links, checks state file/directory identity, refuses unknown schema
versions, creates private files on POSIX and checks ownership/permissions. The SQLite module
loads only on automation access, and may emit a runtime experimental warning on Node 22 to
stderr. The data directory should remain privately controlled by the current user. Windows
ACL preferences and hostile same-user modification are not security boundaries this implements.

## Validation and measurement

Focused tests are in engine/tests/automation-*.test.mjs. From the engine directory:

```sh
npm run build
node --test tests/automation-*.test.mjs
```

The suite uses genuine local npm verification subprocesses with an observable file side effect,
failure exit code 7, denial and cancellation controls, fail-closed no-save commands, strict
calendar parsing, an independent weekday enumerator and independent process claim races.
Eight separate processes compete for the same approved snapshot; exactly one claim commits.
The winner exits without finalizing and the already-consumed occurrence remains in the ledger.

The included benchmark test reports actual transaction timing and database size for 256 jobs
and 1,024 completed claims using deterministic local evidence. It measures ledger overhead
only, not model quality, expensive commands, or remote latency. Exact values vary by filesystem
and host. For example, on Linux Node v24.24.0, a run recorded 499,712 database bytes and
38.34 ms total creation, 4.77 ms total due discovery, 157.60 ms total claim, and 131.19 ms total
completion. A separate arithmetic workload checked 25,000 very long interval backlogs in
2.98 ms; it did not actually execute the missed occurrences. These are not comparison claims
against another product.

## Design provenance and scope

The official [Hermes Agent scheduled tasks guide](https://github.com/NousResearch/hermes-agent/blob/main/apps/docs/content/en/user-guide/features/cron.md)
was reviewed as a capability reference. Its recurring and one-time schedules, lifecycle controls
and task delivery policies motivated a smaller local-first approach. This implementation is
original Vell code, not imported Hermes code. Hermes documents features such as external event
triggers, fresh agent sessions, unattended script execution and external result delivery.
They are deliberately absent from Vell's reviewed local dispatcher. This release does not claim
parity with a daemon, an external workflow service, or a benchmark of agent intelligence.
