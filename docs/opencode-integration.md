# OpenCode inside Vell

Vell connects to the separately installed official OpenCode executable using the [OpenCode ACP interface](https://opencode.ai/docs/cli/acp/) and the public [Agent Client Protocol v1](https://agentclientprotocol.com/protocol/v1/session-setup). It is not a reimplementation of OpenCode, private provider API or token importer. OpenCode owns the model/account, context, files and tools. Vell is a client that renders responses and forwards specific approval requests.

## Setup

1. Install OpenCode through its [official instructions](https://opencode.ai/docs/). Run `vell external discover` for candidate paths. Select its native executable (Windows `opencode.exe`); shell wrappers are not launched.
2. Explicitly review the path, then use `vell external add opencode ABSOLUTE_EXE` or the installed provider picker. Vell does not install OpenCode or verify publisher signatures.
3. Run `vell auth login opencode` from a real terminal. The official executable performs its own interactive `auth login`; Vell does not collect passwords, OAuth tokens, authentication files or copy subscriptions. Use only provider accounts/plans authorized in OpenCode.
4. Choose OpenCode in Vell's chat. Approve the first launch and prompt disclosure. Choose Trust project to remember the scoped launch; later user prompts start the installed app automatically. Individual ACP tool permissions are still reviewed. The CLI equivalent is `vell external run opencode "Explain this project"` (interactive only).
5. Enter further prompts in the same managed chat. Vell resumes that external session when the agent advertises `session/resume`, or loads it if `loadSession` is supported. Replay is suppressed so older messages do not appear as new answers. An absent/failed continuation is an error, not a silent new session. No cross-provider history import.

The model/effort selector uses the explicit `configOptions` advertised by the installed OpenCode agent. Omit overrides to respect its current selection. Vell uses the official [session configuration](https://agentclientprotocol.com/protocol/v1/session-config-options) request and validates that the agent confirms an advertised value before sending the prompt. Account availability is not inferred from a listed model. The CLI `--model` and supported `--effort` values are checked the same way. `vell external status opencode` confirms version output only, not authentication or inference success.

## Permission and data boundaries

- Explicit launch review is required, with a displayed trusted executable path, workspace and prompt disclosure. The child is launched as exactly `opencode acp` through stdin/stdout NDJSON, with no shell expansion, no automatically forwarded Vell/API-key environment variables, no additional directory grants, and no Vell-provided MCP servers.
- The client does **not** advertise file or terminal callback capabilities. Requests for these or other unsupported client capabilities return an error; no local Vell tool is invoked on their behalf. It does not advertise forms/secret capture or raw reasoning support.
- OpenCode's own tools, preexisting grants, global/project plugins, MCP servers and provider configuration run with the installed application's OS permissions. Vell cannot intercept actions the agent does not request approval for; use a trusted project/configuration and appropriate OpenCode permission rules. **This is not an OS sandbox.** Vell's native Code/Plan/Bypass mode is not translated into an external permission policy.
- For each ACP [permission request](https://agentclientprotocol.com/protocol/v1/tool-calls), Vell serializes human review of bounded full reported operation details (including known inputs/diffs/locations). Ambiguous, oversized, incomplete, unrelated or unreviewable requests are rejected/cancelled. Only an explicit yes can select the advertised one-time allow option; remembered/always-allow is never selected. Native automatic approval modes do not override that callback. Cancellation withdraws pending requests. Agent-provided descriptions are not independently verified.
- NDJSON frames, total traffic, stderr, answer, tools, permission count and runtime are bounded. Invalid frames, protocol mismatches, auth-required or other RPC failures, incomplete exits, non-completion stop reasons and unconfirmed child cleanup are failures. Cancellation sends session/cancel and closes the pipe; only the specific child is terminated if needed. No guarantee about external descendants.
- Only actual answer chunks and tool status are rendered; raw private reasoning, raw diagnostics and raw tool results are not relayed. Token usage appears only when reported by the external prompt result. This is not a full cost report for OpenCode subagents.
- `--no-save` prevents Vell run journaling, not OpenCode's own saved sessions. No automatic deletion or credential access; review OpenCode's own history settings. External session IDs are scoped to chat continuation. Concurrent team orchestration of OpenCode is not enabled in this release.

## Evidence

Deterministic fixture reproduces the documented ACP exchange through a real spawned executable, with actual per-operation approval, accepted/declined fixture edits, a denied file callback, model/effort negotiation, version-only probe, continuation, real usage fields, malformed/oversized/foreign-session rejection, authentication error, cancellation, timeout, and no-save/credential boundaries. Tests use no real account or paid model. No live OpenCode inference/sign-in, native Windows/macOS execution, or complete third-party client compatibility audit has been performed.

## Recover an OpenCode conversation after closing Vell

With local saving enabled, each completed turn records the actual ACP session ID and references to verified completed Vell run records in a private, workspace-scoped continuation checkpoint. Opening Vell in a trusted project restores the last completed OpenCode conversation and a bounded preview of its last 12 completed turns. The application does **not** launch OpenCode, replay a prompt or send history at startup. On the next submitted prompt, the installed agent receives the existing session ID via its advertised resume/load protocol. Model and effort overrides are restored only as user-selected settings; the agent must still advertise and confirm them. External session existence and authentication are not inferred from saved local data.

Before a prompt launches, Vell records a pending checkpoint under an exclusive, per-workspace continuation lease. A competing Vell process cannot advance that same saved conversation. If a turn fails or an owner process dies during a pending turn, automatic continuation is blocked. The historical completed run records remain inspectable. A stale owner is detected by OS process liveness checks, not by terminating the process; uncertain or reused PIDs fail closed. Use `/new` to explicitly start fresh; that clears only the continuation pointer, not local turn history or the external application's own saved sessions. A changed executable or workspace identity invalidates saved continuation.

Commands:

- `/sessions` displays the verified saved OpenCode continuation status.
- `/resume` loads the last completed continuation into the visible chat, without submitting a prompt.
- `/runs` and `/run NUMBER` inspect bounded local turn journal previews, including interrupted/failed runs. They do not execute a model or resubmit work.
- `/new` explicitly starts a fresh conversation. Under `--no-save`, no new continuation pointer is written or restored.

Codex and Claude managed run journals are inspectable using `/runs`; Vell does not claim cross-restart continuation support for those adapters. Standalone apps manage their own sessions.


## Reuse across interactive turns

The interactive Vell renderer owns one OpenCode ACP child connection for the same reviewed executable identity, workspace, and external session. The first prompt negotiates and creates or resumes the session. Subsequent explicitly submitted prompts reuse that live child and verified session instead of starting OpenCode on every message. A new model or effort uses the advertised ACP configuration for that session. Selection, cancellation, connection failures, provider switches, disconnect, new conversation and exit use the existing reviewed state and close the connection where applicable. A 5-minute idle timeout, bounded 128 turns and 32 MiB cumulative protocol traffic keep this finite; after idle expiration another explicit prompt may negotiate a new child and resume the same verified session. A failed/ambiguous turn is not replayed automatically; follow the recovery checkpoint. Native/headless one-shot CLI commands still use a fresh child.

The runtime marks an observed successful `end_turn` on a live process as protocol completion and stores a null exit code, rather than inventing process success; existing one-shot records still require actual exit code zero. Per-turn approval queues, output and time bounds are reset for each prompt; this does not authorize external actions or grant future ACP tool approvals. Vell's own journal and one-turn recovery lease still advance per completed turn.

Vell reports the actual connecting/ready/submitted states and OpenCode's documented retry metadata without raw provider responses or private reasoning. Observed HTTP 401, 402, 403, 429 and 5xx are distinguished; a 402 is payment-required evidence, not proof of a particular account's credit balance. OpenCode may schedule retries itself. Vell does not proactively retry failed or uncertain prompts.

The controlled local ACP fixture verifies four explicitly submitted turns with one spawn, one initialize, one new session, and zero resume requests, compared with four spawns, four initialize and three resume requests using the one-shot control. It also verifies per-turn approval, idle reconnect, cancellation, binary replacement protection, and exact protocol-completion journal fields. These are observed startup/negotiation counts, not real-model inference or provider latency benchmarks; network/model latency still applies.
