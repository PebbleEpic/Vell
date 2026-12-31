# Agent Swarm — launch mixed installed-provider workers from Vell

A swarm is a locally coordinated, bounded set of independent provider turns.
It works while a native model, Codex, Claude or OpenCode is the active chat.
It is not a simulated model delegation, a new provider subscription, or a
collection of persistent interactive terminals.

## Usage

In the ordinary Vell composer, type:

```
Hey, launch 3 Claude sessions and 2 OpenCode sessions to review the project
```

Or use the explicit syntax:

```
/swarm 3 claude 2 opencode : review the authentication code
/swarm status
/swarm cancel
/swarm share
```

A count-only launch prepares a visible draft; the next ordinary message
supplies the objective. No subprocess or paid request is started for an
empty objective. Use `/swarm cancel` to discard the draft, or change
provider/new chat to reset it. The parser recognizes a constrained
direct user launch phrase, not quoted instructions, ordinary prompts,
model/tool output, or repository text. Use the explicit command for
other phrasing.

Command-line equivalents:

```sh
vell swarm plan 3 claude 2 opencode : "review the current codebase"
vell swarm run 3 claude 2 opencode : "review the current codebase"
```

Plan displays the normalized graph without scanning project content or
launching agents. Run requires an interactive review. Existing
`vell teams run FILE` still supports reviewed DAG graphs.

## What happens

- Vell generates independent exploration, review, test-planning and
  research roles; each receives the same explicit objective and its own
  focus. No parent conversation is silently forwarded.
- Each route resolves a previously configured executable, or the first
  launchable native candidate found by the bounded existing PATH/common
  location discovery. The exact path/source is shown for review; a
  detected executable is not proof of publisher or account authenticity.
  One-time discovery never writes an executable registration or grants
  persistent trust. If an existing registration appears before launch,
  the worker is refused. Select a specific trusted executable using
  `vell external add PROVIDER ABSOLUTE_EXE` when needed. No auto-install,
  login, credential extraction or provider substitution occurs.
- For an explicit project/code objective, Vell builds a local source
  brief using the guarded repository evidence engine. At most 1 MiB of
  candidate content is read and 4 KiB of shared output is included in the
  exact batch review. Only the reviewed source sample, not the parent
  chat, crosses provider boundaries. Stale evidence blocks dispatch.
  Non-project objectives do not trigger a scan. The sample is not an
  exhaustive repository analysis or evidence that tests ran.
- Up to eight workers per request, five admitted concurrently for direct
  swarm commands (additional workers queue). Advanced explicit team
  graphs can set a concurrency of up to eight. Each worker has a
  three-minute deadline, the batch ten minutes. Worker IDs, factual
  queued/running/completed/failed/cancelled/timed-out statuses and measured
  durations are shown. Observed managed public text and tool activity
  update each worker row/detail independently.
- An interactive batch approval enumerates all paths, worker tasks,
  shared evidence and cost/permission disclosures. OpenCode permission
  requests the host receives are reviewed separately in a serialized
  queue. Ctrl+C cancels the batch and propagates cancellation to the
  active adapters. No failed or cancelled worker is replayed automatically.
- Reports stay local initially, including honest incomplete states.
  `/swarm share` inserts a bounded draft (up to 14 KiB) into the existing
  active composer with untrusted-evidence guidance. Review and submit
  manually to send it to the current model. It never automatically
  hands the results to Codex or another model.

## Provider boundaries

Claude uses the existing Console API-key-only restricted bridge, with
no tools or session persistence. It sees the reviewed shared evidence
where applicable. Consumer-subscription Claude integrations are not
implemented here. Codex uses a restricted fresh ephemeral turn;
OpenCode uses an independent ACP session and its own account and
configured plugins/tools. OpenCode may retain provider-owned sessions
and pre-authorized operations can occur outside Vell's permission
callbacks. These are actual installed OS processes, not an OS sandbox,
not a concurrent multi-writer workspace guarantee. Only run trusted
executables and workspaces, and don't approve conflicting mutations.
Each worker may consume its own provider quota or billed usage.

Worker results and metadata are retained in the current Vell process;
normal saved external run journals are available when saving is enabled.
A worker is a fresh bounded task, not a permanently open/resumable
Claude or OpenCode chat tab. The active parent chat and native Codex
continuation identity are preserved.

## Verified evidence

`node --test engine/tests/swarm-intent.test.mjs engine/tests/swarm-context.test.mjs engine/tests/team-workers.test.mjs`
from the built repository. `python3 tests/swarm-managed-tui.py` drives
the real Vell TUI through the actual managed Codex fixture, launches
three Claude-compatible and two OpenCode ACP fixture subprocesses, and
verifies distinct PIDs/session IDs all start before any end. It also
verifies count-only draft, denial, shared evidence, no parent prompt
leakage, serialized ACP reviews, and report drafting without model
dispatch. The test does not authenticate or consume five live models.
Native Windows process behavior remains unverified by these POSIX
fixtures; release Windows installer smoke is separate.
