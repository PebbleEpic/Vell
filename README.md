<div align="center">

<img src="assets/vell-mark.svg" width="92" alt="Vell">

# Vell

**A terminal coding agent built around your projects, models, and decisions.**

Local-first workflow · Provider choice · Reviewed tools · Durable context

[Install](#install) · [Connect a model](#connect-a-model) · [Commands](#commands) · [Build](#build-from-source)

</div>

Vell combines a compact, customizable terminal interface with an independent TypeScript agent engine. Work with APIs, a local inference server, or supported installed coding agents. Choose your model, see what is happening, and control changes to your repository.

## New in 0.2.5 — Engine Reliability

- Strict tool arguments are validated before any operation in a model batch
  receives approval; malformed or duplicate batches are rejected.
- Parent and specialist model requests and tool calls share turn budgets.
- Completed interrupted-batch evidence remains available through
  `vell sessions evidence SESSION` and paginated local inspection.
- Context accounting reuses bounded, mutation-checked measurements for
  retained messages. See the [local benchmark](benchmarks/context-message-meter-0.2.5.json)
  and [engine guide](docs/engine-admission.md).

## 0.2.4 — Appearance

Vell now uses **Ember**, a dark ink-blue palette with warm copper controls,
ice-blue links and distinct tool states, by default. The other built-in
themes are Fjord (sea glass), Iris (lavender), and Graphite (neutral).
Open `/theme` or press **Ctrl+X**, then **T** to choose one. Your theme is
stored as a single local user preference; no conversation, model, API key,
or project setting is changed. `--no-save` keeps the choice temporary.
Set `VELL_THEME=ember|fjord|iris|graphite` (choose one) to override the
saved theme at startup. The original animated V remains on welcome screens; active sessions use a
compact folded mark, workspace breadcrumb, prominent title and dedicated
header controls without repeated keyboard-hint clutter.

Code fences now have a bounded, dependency-free lexical color pass for
common JS/TS, Python, Rust, C-like, shell, and JSON fences. Unknown and
large fences stay literal; diff signs retain semantic colors. `NO_COLOR`
and dumb terminals remain uncolored. See [appearance](docs/appearance.md).

## 0.2.3 — Terminal Workspace

Vell's interactive terminal now has an adaptive, monochrome session rail
with the actual provider and model, context planning estimate, last
provider receipt when available, real tool/worker activity, and project
location. It hides automatically on smaller terminals and during an
approval so the reviewed operation always gets the full viewport.

- `Ctrl+X`, then `P`: searchable command palette. Selecting a command
  inserts an editable draft; it never runs a command on selection.
- `Ctrl+X`, then `B`: toggle the session rail for this process. Its
  automatic minimum is 116 columns by 27 rows.
- `Ctrl+X`, then `L`: saved session/managed history picker; the existing
  `Ctrl+S` shortcut is unchanged.
- `Ctrl+X`, then `N`: insert a new-session command for manual submission.
- Existing `Ctrl+P` files, `Ctrl+O` tools, `Ctrl+K` context, and
  `Ctrl+R` prompt recall continue to work.
- Compact model/connection/command lists, mouse highlighting without
  implicit execution, a charcoal composer with active context, quieter
  session chrome, and width-aware code panels.

Use `/palette` or `/sidebar` instead of a leader shortcut if preferred.
Read [terminal workspace](docs/terminal-workspace.md) for behavior and scope.

## 0.2.2 — Agent Swarm

Ask Vell directly, even inside a managed Codex chat:

```text
Launch 3 Claude sessions and 2 OpenCode sessions to review the project
```

Five fresh independent worker turns run concurrently after batch review.
A request without an objective prepares a local draft, not an empty paid
session. Use `/swarm 3 claude 2 opencode : objective` or
`vell swarm plan|run 3 claude 2 opencode : objective`. The active chat
stays separate, job states and observed public activity remain visible,
and OpenCode permission requests are reviewed individually.
`/swarm share` inserts a bounded report draft into the active composer;
submitting is explicit, never automatic.

For code/project objectives, Vell prepares a bounded local source brief
for review once, then sends only the exact approved evidence. This is
especially useful for restricted tool-less Claude workers. A compatible
installed executable is discovered from PATH/common locations if not
configured, visible in the review and used once without registration.
No authentication credentials are copied or provider substituted.

See [swarm usage and limits](docs/swarm.md). Claude supports the existing
Console API-key bridge only; OpenCode uses its own account and OS
permissions. Fresh workers are not resumable interactive tabs or a
sandbox. No live account inference is claimed by local fixtures.

## Previous: 0.2.1 — Connected Workspace

Vell now supports targeted line-range reads for large source files, updated MCP stdio negotiation, more semantic language-server navigation, and opt-in native Codex thread continuity.

- **Read only the relevant lines.** Native agents can return an inclusive line range with exact line endings, explicit pagination, and a bounded UTF-8 prefix scan for files up to 32 MiB. Full-file behavior and path approval rules are unchanged.
- **MCP compatibility.** Modern 2026-07-28 stateless stdio and legacy handshake interoperability; `vell mcp call SERVER TOOL JSON` and `/mcp call` execute only after review. Unsupported interactions are not automatically replayed.
- **Navigate actual code.** References, implementations, type definitions, and explicit workspace-symbol search, backed by your configured language server. Real TypeScript server smoke checks are documented.
- **Codex continuity.** `/codex-session on` enables reviewed native thread reuse within the current Vell process. Explicit opt-in only, read-only restrictions reapplied, failures block continuation. No arbitrary session import or automatic replay.
- **Public streaming safety.** Known configured credentials are screened across managed text chunks; no private reasoning text is surfaced.

See [targeted context](docs/range-read.md), [MCP](docs/mcp.md), [LSP](docs/lsp.md), and [Codex](docs/codex-integration.md). Live account inference and native Windows behavior are not claimed by the local fixtures.

## Previous: 0.2.0 — Adaptive Runtime

Vell's second major release focuses on **less wasted context, faster local inspection, safer execution, and honest recovery**, not another layer of cosmetic features.

- **Adaptive tools.** Narrow, clearly scoped native requests advertise a smaller schema set. Missing capabilities can be discovered for the next request; ambiguous prompts retain the complete mode allowlist. Discovery never changes permission rules. Set `VELL_TOOL_SELECTION=full` to opt out.
- **Lower context overhead.** Immutable canonical schema token counts are cached by encoding; mutable schemas are always measured afresh. Unknown model context windows remain estimates. The context panel shows the actual selected tool scope separately from full capability planning.
- **Fast local inspection.** Bounded parallel metadata checks, relevance-based incremental indexes and exact evidence revalidation; no speculative project execution.
- **Provider transport.** More precise identity, cancellation, timeouts and safe failure evidence. A bounded catalogue GET retry may recover transient failures; paid generation POSTs and incomplete streams are never replayed automatically.
- **Command supervision.** POSIX owned process groups with explicit cleanup evidence, bounded byte accounting, safe UTF-8 streaming and cancellation. Windows direct-child termination reports descendant uncertainty; this is not a sandbox.
- **Safer changes.** Multi-file writes maintain durable pre-dispatch intent and compare exact ownership before compensation. `vell changes plan ID` inspects recovery evidence without modifying files.
- **Live project policy.** No cached negative policy result. Re-check after an approval before dispatch; a newly installed denial overrides a prior approval.

See [adaptive tool routing](docs/tool-selection.md), [provider reliability](docs/provider-reliability.md), [change sets](docs/change-sets.md), [process reliability](docs/process-reliability.md) and [evaluation evidence](reports/major-0.2-evaluation.md). Controlled local protocol benchmarks do not establish live-model superiority over another agent.

## Previous: 0.1.0 — Vell Workbench

A major local-agent architecture release, designed for deliberate, inspectable work across providers.

- **Workspace intelligence:** bounded lexical project briefs, exact path/line/digest evidence, scoped project guidance, and explicit native context attachment.
- **Memory:** durable project-scoped records and session search, indexed lexical recall, exact user-reviewed attachments, recoverable storage.
- **Skillpacks:** immutable reviewed Markdown skill versions and provenance, bounded reference selection, explicit session-to-draft capture, deterministic skill evaluations.
- **Worktrees:** managed detached Git task isolation and explicit reviewed promotion of a safe direct commit.
- **Routes:** native exact provider/model routing profiles, capability verification, per-run usage budgets and independent disclosure.
- **Automation:** persistent UTC recurring job ledger, at-most-once claims, explicit reviewed due execution and failure recovery.
- **Evaluation lab:** original reproducible offline coding and safety tasks with evidence reports, comparisons and cancellation.
- **Project policies:** restrictive per-project native tool rules, with visible decisions and no implicit permission grants.
- **Multi-file change sets:** coordinated complete reviews, all-file preflight, status journals and cautious compensating rollback.
- **Workspace menu:** /workspace or Ctrl+W, with terminal-friendly discovery for the new modules.

No unverified claim of general model superiority: see [evaluation lab](docs/evaluation-lab.md) and measured [major release evaluation](reports/major-evaluation.md).

### Previous: 0.0.9

- Live public assistant text and observed work activity across hosted APIs, local inference, OpenCode ACP, Claude Code stream-json and compatible Codex JSONL events.
- Managed-turn default increased from two to fifteen minutes; bounded configurable deadline (up to one hour) and honest wait states when no public update arrives.
- OpenRouter's final streaming usage frame handled without rejecting a valid response.
- Interrupted OpenCode work retains the draft, shows one recovery notice, and never resubmits automatically. Partial public output is retained for failed-run inspection.
- Providers that return buffered responses or completed-only messages are labeled accurately; standalone handoffs are not intercepted.

### Previous: 0.0.8

- Persistent OpenCode ACP: one live subprocess for consecutive prompts in a verified conversation, per-tool approvals retained. Codex and Claude remain one-shot adapters.
- Session header and Ctrl+S: switch native sessions or inspect verified managed history.
- Markdown chat rendering with headings, lists, code and compact tools.
- `/connections`: 25 direct provider presets, editable masked in-memory keys, explicit catalogue checks and provider switching. Twelve installed app integrations (three managed).
- `/update check` and `/update install`: automatic release detection; explicit approval and SHA-256 verification before installing a managed user-setup update. No automatic prompt retries.
- Windows EXE installer includes a native Vell process launcher; Node 22.18+ remains required. Unsigned installer.

## Install

Requires [Node.js](https://nodejs.org/) **22.18 or newer**. No Vell account is required.

| Platform | Recommended distribution |
| --- | --- |
| Windows | Windows EXE installer or setup archive (per-user; no execution-policy change) |
| Linux | Linux setup archive, Debian package, or npm |
| macOS | macOS PKG, setup archive or npm |
| All | npm tarball or portable runtime ZIP |

### npm (Windows, Linux, macOS)

Download the npm **.tgz** from the same reviewed release. Run the following from the directory containing it:

```sh
npm install -g ./vell-cli-0.2.5.tgz --ignore-scripts --no-audit --no-fund
vell version
vell
```

On Windows, use `npm.cmd` and `vell.cmd` if PowerShell blocks npm's standard unsigned scripts. Prefer the Windows setup archive for a standalone CMD-only launcher. The tarball includes the compiled runtime and locked public runtime dependencies; no source build or package install hooks. The tarball is not a claim that the package has been published to the npm registry.

### Standalone setup

Download `Vell-0.2.5-User-Setup.zip` and extract it. On Windows, run `Install-Vell.cmd`; on Linux/macOS, run `sh install-vell.sh`. It verifies every bundled runtime file, stages a permanent user-owned copy, and registers the launcher. Run `vell version` to verify. Linux additionally supports the actual Debian package `vell_0.2.4_all.deb`. No Node runtime is bundled; keep your own Node installation up to date.

### Portable runtime

Extract the **Runtime** ZIP. On Windows run `.\vell.cmd version` or `.\install.cmd` to register the extracted directory with a user-scoped CMD launcher. On Linux/macOS run `./vell version`. Open a new terminal after installing a launcher and run:

```sh
vell setup
vell
```

See [installation, integrity verification, updating and removal](docs/installation.md), including how to resolve old `vell.ps1` conflicts without loosening PowerShell execution policy.

## Connect a model

### Native API and local models

Run `vell setup` for the provider and model picker. API keys can be supplied using the appropriate environment variable or masked, current-session input. For exact endpoint and compatibility information, see [provider configuration](docs/providers.md).

| Connection | Providers |
| --- | --- |
| Hosted API | OpenAI, Anthropic, Groq, OpenRouter, NVIDIA, DeepSeek, Z.AI, Z.AI Coding, Moonshot, Mistral, Gemini |
| Additional hosted APIs | Together, Fireworks, Cerebras, xAI, Hugging Face, DeepInfra, SambaNova, Novita, SiliconFlow, Perplexity Orchestrator, Vercel AI Gateway |
| Local inference | Ollama, LM Studio |
| Custom | Explicit OpenAI-compatible or Anthropic-compatible endpoints |

Select real model IDs and check that your provider supports standard tool calls. Availability, context limits, pricing and access depend on the provider. Vell does not supply API quota, transfer subscriptions to APIs, or automatically download local models.

## Installed coding agents

`vell external discover` finds supported executables, including common Windows installation folders. Discovery itself does not execute them or access their credential stores.

- **OpenCode:** an official ACP v1 process bridge allows supported OpenCode turns to appear in Vell, with external-session status and tool events. OpenCode controls its own authentication, models, configuration and execution authority; Vell is not its sandbox. Sign in through OpenCode's official flow.
- **Codex / Claude Code:** separately configured, restricted installed-agent bridges. They use the documented external application's authentication and protocol.
- **Antigravity CLI (agy), Gemini CLI, Pi, Copilot, Cursor CLI, Aider, Amp, Qwen Code, Kiro CLI:** standalone terminal handoff only. Vell does not pretend these are native model adapters.

**Connect OpenCode inside Vell:** install OpenCode via its official installer and sign in there if needed. Start `vell`, type `/connect opencode`, review the detected executable, and press Enter to trust it. Send a prompt. On the first launch review, select **Trust project** (3 then Enter after reading the disclosure), or Allow once; the reply, model options, tool updates and requested permissions appear in the Vell terminal. No separate OpenCode terminal is needed for normal supported turns. OpenCode may still carry its own execution permissions and save its own state.

Trust is bound to the selected app executable and workspace. In that project Vell restores the trusted managed connection on next startup and starts the app automatically when you send a prompt. A changed executable/workspace requires a new review; OpenCode's individually requested permissions are still presented. Use `/trust status`, `/trust revoke` or `/disconnect` to control it. Completed OpenCode conversations also recover across restarts when saving is enabled, without replaying prompts; interrupted turns require an explicit `/new`. Inspect local turn evidence with `/runs` and `/run NUMBER`. For standalone apps, select them in `/apps` or use `/launch antigravity` to hand the terminal to the installed CLI, without copying a command.

See [installed-agent setup and boundaries](docs/installed-agents.md). Never trust an executable merely because its name matches an application.

## Workbench commands

From an active Vell console, use **/workspace** (Ctrl+W) to discover the modules. Each CLI handler also works locally from an ordinary terminal; inspection commands do not require a paid account.

| Module | Example | Purpose |
| --- | --- | --- |
| [Project brief](docs/project-brief.md) | vell brief search authentication | Exact local file/line evidence |
| [Memory](docs/memory.md) | vell memory search "auth session" | Explicit cross-session project recall |
| [Skillpacks](docs/skillpacks.md) | vell skillpack list | Reviewed versioned references |
| [Worktrees](docs/worktrees.md) | vell worktree list | Safe isolated Git task bench |
| [Routes](docs/routes.md) | vell route list | Explicit native provider profiles |
| [Automation](docs/automation.md) | vell automation due | Durable, reviewed scheduled work |
| [Evaluation lab](docs/evaluation-lab.md) | vell eval run builtin 3 | Reproducible offline runtime tests |
| [Policy](docs/policy.md) | vell policy status | Restrictive native tool decisions |
| [Change sets](docs/change-sets.md) | vell changes list | Inspect coordinated edit evidence |

Use **vell help MODULE** for complete syntax. In a native conversation, /brief attach QUERY, /memory attach "QUERY" [sessions], and /skillpack attach NAME QUERY show the exact reference and provider destination before attachment; nothing is sent until a subsequent explicit user prompt. Installed-agent sessions retain their own context and permissions.

## Commands

```sh
vell
vell setup
vell run "Explain the build error"
vell plan "Review this repository's architecture"
vell --help
vell help external
```

| Area | Commands |
| --- | --- |
| Providers | `vell providers list`, `vell providers doctor`, `vell providers test` |
| Models | `vell models list`, `vell models refresh`, `vell effort` |
| Projects | `vell dependencies FILE`, `vell impact FILE`, `vell verify` |
| Sessions | `vell sessions list`, `vell resume ID` |
| Agents | `vell agents`, `vell external discover`, `vell external list` |
| Local checks | `vell doctor`, `vell version` |
| Full guide | `vell help`, `vell help COMMAND`, `/commands` in chat |

### Inside the terminal

| Action | Shortcut |
| --- | --- |
| Search and select models | `/model` |
| Attach an actual file | Ctrl+P, `/files` |
| Recall prompts | Ctrl+R, `/prompts` |
| Context breakdown and compaction | Ctrl+K, `/context`, `/compact` |
| Tool calls and reviewed changes | Ctrl+O, `/tools` |
| Execution modes / supported effort | `/mode`, `/effort` |
| Durable goals and progress | `/goal OBJECTIVE`, `/goals`, `/progress` |
| Git, undo and checkpoints | `/git`, `/undo`, `/redo`, `/checkpoints` |
| Session navigation | `/sessions`, `/branch`, `/new` |
| Installed agents | `/apps` |

Use the current command help for additional operations. Backspace and forward Delete are distinct input operations. Reasoning effort is shown only where implemented for the exact provider/model. `auto` leaves that choice to the API; unsupported explicit settings fail rather than being silently discarded.

## Engine

- [Context management](docs/CONTEXT-0.8.md): token-aware budgeting, labeled estimates and provider-reported counts, active context and separately retained history.
- [Sessions](docs/sessions.md), [dependency graph](docs/dependency-graph-0.9.md), model preferences and explicit file attachments.
- [Delegation](docs/delegation.md), [teams](docs/teams.md), [goals](docs/GOALS.md): bounded specialists, reviewed workflows and recovery.
- [Patches](docs/patch.md), [Git](docs/git-0.8.md): reviewed local edits and checkpoints.
- [Verification](docs/verification-review.md), [compare](docs/compare.md): selected checks and isolated candidate evidence.
- Explicitly configured [MCP](docs/mcp.md), [LSP](docs/lsp.md) and approved public [web research](docs/web-research.md).

### Permissions and privacy

Code is the default mode. Plan supports approved local investigation; Auto permits bounded reads; Bypass permits bounded text operations without individual approval and requires explicit confirmation. Commands and other higher-risk operations retain review. Application permissions are **not** an operating-system sandbox. External applications have their own independent permissions; approving their connection grants them their normal local process authority.

The selected provider receives the prompts and relevant context you submit. API credentials are not harvested from other apps. Local Vell history is separate from project files (default `~/.vell`). External applications may retain separate history and perform authorized operations outside Vell's state. See [provider security](docs/providers.md) and [installed-agent boundaries](docs/installed-agents.md).

## Troubleshooting

- **401 Unauthorized:** replace the correct API credential using the provider's documented key flow. A web subscription is not an API key. Run `vell providers test`; a successful catalogue request does not guarantee inference entitlement.
- **403 / 402:** check model access and account permissions / billing respectively.
- **Effort unavailable:** choose `auto` or an exact model with implemented support. Vell does not fabricate proprietary model settings.
- **Command not found / unsigned PowerShell script:** use `.\vell.cmd`, verify the launcher with `Get-Command vell -All`, and follow the [installation guide](docs/installation.md#windows-troubleshooting). Do not weaken your execution policy.
- **External application missing:** install it from the official publisher, run `vell external discover`, and review the exact executable path.

## Build from source

Use the separate **Source** ZIP or an authorized checkout. See [GitHub repository and release setup](docs/github.md). Dependency versions are locked; no install hooks are needed.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm --prefix engine ci --ignore-scripts --no-audit --no-fund
npm --prefix engine run check
npm --prefix engine run build
npm run build
npm test
node launch.mjs version
```

On Windows, use `npm.cmd` in place of `npm` when the PowerShell wrapper is blocked. Run `.\install.cmd` after compiling to register the command. The optional Linux x64 Blood helper is not necessary for the TypeScript runtime. [Production packaging](docs/production-release.md) describes integrity checks, origin review and local release verification.

## Verification and notices

Test fixtures exercise real local protocol, process and filesystem effects. Their results do not establish live-model quality, authenticated access, or native Windows/macOS compatibility. See [production readiness](reports/production-readiness.md), [platform verification](reports/platform-compatibility.md), and [version policy](docs/VERSIONING.md).

Vell's clean distribution includes independent source and reviewed public dependencies; it does not include the older private source archive. Public third-party components retain their applicable notices. Vell’s original code is licensed under [MIT](LICENSE), as selected by the project owner. Third-party components remain governed by their own licenses and notices. The license does not establish rights to unrelated or excluded source archives.
