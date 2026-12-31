# Vell 0.2.2 — mixed-provider orchestration verification

The user's direct example is implemented: while Codex is the active
Vell chat, asking to launch three Claude sessions and two OpenCode
sessions routes to the local swarm coordinator before any parent model
request. Only the user's own submitted prompt is parsed. No tool/model
output can trigger that routing. A count-only launch creates a draft
and asks for an objective; no empty paid prompt is submitted.

The active parent chat remains unchanged. All five independent turns
are admitted together after one reviewed graph disclosure. OpenCode
ACP permission requests are individually reviewed through one serialized
gate. Direct commands default to five concurrent jobs, bounded at eight
total. Exact executable identities and workspace binding are checked
before and after batch review and at dispatch. A detected path is used
for that batch only, never persisted as a registration or launch grant.
A changed registration prevents that detected launch.

For repository objectives the context engine builds a 4 KiB source
sample, disclosed exactly once for every route and revalidated before
execution. Claude's restricted tool-less bridge receives the selected
evidence instead of pretending it can inspect unprovided files. Other
objectives do not implicitly scan project content. Worker reports stay
local; /swarm share creates a reviewable draft, not an automatic model
call. The previous parent conversation is never sent to workers.

## Observations

- Real Linux process fixture: 3 Claude-compatible JSONL peers, 2
  independent OpenCode ACP peers, five distinct PIDs and provider session
  IDs; all five start events occur before the first end event. This
  shows concurrency, not paid model speed or reasoning quality.
- Batch denial launches no workers. Local fixture tests exercise missing
  configuration, executable rebinding, one-time detected path without
  persistent registration, no-save journals, abort cleanup, stale
  shared evidence and exact bounded per-worker handoff.
- Actual managed Codex terminal scenario: the parent first receives
  a fixture prompt, count-only natural request prepares a draft, denial
  starts nothing, five real worker peers launch together on approval,
  two separately reviewed permissions are denied, shared project
  evidence reaches every worker without parent-only text, report draft
  does not send to Codex, and a subsequent prompt still uses Codex.
- TUI job rows display observed public text/status/tool activity with
  distinct per-batch IDs; historical job rows are not overwritten.
- The normal conversation/mode system, explicit DAG team files,
  provider authentication and policy guardrails are preserved.

No live Claude, OpenCode or Codex model calls were made. Claude still
requires the documented Console API-key bridge; OpenCode has OS-authority
and its own account, not an independently verified read-only sandbox.
Workers are fresh bounded turns and are not persistent interactive tabs.
Native Windows/macOS execution and actual account availability cannot be
inferred from a Linux fixture. See [swarm guide](../docs/swarm.md).
