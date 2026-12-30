# Production readiness

**Reviewed engineering candidate, not certification of production/security readiness.**

| Release gate | Evidence required |
|---|---|
| Source provenance | Independent renderer/engine reviewed, exact paths and content digests; no private archive files shipped. Owner chose MIT for original code; independent source and third-party license review retained. |
| Dependencies | Exact npm lock integrity, runtime closure, full public notices, CycloneDX inventory and vendor attribution. Current root + engine npm audits exited zero with zero advisories at test time; not a guarantee against unknown vulnerabilities. |
| Build/test | Isolated npm ci with lifecycle scripts disabled, engine/TUI builds, unit tests, loaded-engine coverage floors 85/75/85, local startup median <=500 ms. |
| Acceptance | Linux PTY three-task deterministic actual file/command evidence plus standalone runtime composer and input smoke. |
| Package integrity | Separate source/runtime portable archives, deterministic metadata, per-file manifest and whole archive digest. No private screenshots, original source, raw evidence or unrebuilt native helper. |
| CI | Local pinned-action Linux/macOS/Windows configuration; remote workflow execution not asserted. |

Do not release if a mandatory check fails. Record final source-only results and archive digests separately (review files cannot hash themselves). Coverage, secret scanning and test results reduce risk without proving absence of defects or complete feature parity. Live inference, native Windows/macOS and independent security audit remain unresolved unless separately evidenced.

See [platform compatibility](platform-compatibility.md), [source provenance](source-provenance.md), [integration status](integration-status.md), [production packaging](../docs/production-release.md).

Candidate checkpoint: Linux Node 24.24.0 and 22.18.0 each passed all 391 tests; the three actual-launch acceptance tasks passed, with independent expected-file and process checks. Both npm registry advisory scans returned zero advisories. Four static-audit fixture tests and ten release-gate tests passed. Actual package verification is a separate final gate.

First-release numbering: the independently audited 0.10.0 development preview is now 0.0.1. Runtime/source version labels changed consistently, and the 2,500-line release policy and read-only version recommendation tool were added. Historical benchmarks and screenshots retain their preview version and are not new performance measurements. Five release-version tests passed. The clean first-release build and checks are run separately.

## 0.0.2 Windows process-tree hotfix

User's real native Windows 0.0.1 build succeeded; tests: 368 passed, 21 skipped, 2 failed with EBUSY during timeout/cancellation fixture directory removal. The generic supervisor previously killed only the direct child on Windows, leaving npm shell/Node descendants possible. Now it first invokes the OS's taskkill utility by exact owned PID with /T /F, waits for the helper and process close, and reports unconfirmed cleanup on failure. No shell, image-name matching, privilege escalation or broad process killing. Test cleanup allows bounded filesystem-lock retries only after behavior assertions. Two added cross-platform nested-process tests assert no delayed descendant side effect and cwd removal. Native Windows retest is still required; this is best-effort process-tree cleanup, not a Windows Job Object sandbox or guarantee for escaped processes. [Microsoft taskkill documentation](https://learn.microsoft.com/windows-server/administration/windows-commands/taskkill).

## Provider / input upgrade

Four more documented API destinations and explicit metadata-only connection checks; seven installed-agent discovery variants, of which OpenCode, Antigravity CLI, Gemini CLI, Pi and Copilot are independently controlled standalone tools. Codex/Claude retain existing restricted managed routes. Reasoning effort is explicitly capability-gated. The raw terminal decoder distinguishes Backspace and forward Delete, and brackets paste. New fixture tests verify the actual key decoder and request protocol; live credentials and native Windows terminal remain unverified.

Version decision: 856 meaningful code lines changed from 0.0.2 to 0.0.3 (764 additions, 92 deletions across 24 files, excluding release-version metadata and generated artifacts). Therefore patch increment, not a minor increment, per the owner's 2,500-line rule.

0.0.3 final cloud Linux Node 24 suite: 416/416 tests passed. Actual final-version PTY input regression and standalone approval/denial test passed. Actual terminal screenshots use local fixture installations and do not represent detected apps on the user's PC. No real provider credential, live inference, Windows/macOS terminal or third-party app account was exercised.

## 0.0.4 managed OpenCode and Windows launcher

OpenCode now connects in the terminal using documented ACP v1 and an installed native executable. User approves the exact launch and prompt; specific ACP permission requests are individually reviewed. Model and effort selection use advertised options, and continuation uses the negotiated session protocol. External configuration, preauthorized tools and plugins remain outside Vell's authority; no external sandbox or live account verification is claimed. Antigravity and other standalone integrations remain labeled as such. Three direct provider presets (DeepInfra, SambaNova and Novita) raise the total to 22; authenticated catalogue validation and credential-specific errors were improved.

The unsigned PowerShell wrapper was removed. The user-level Windows installer updates PATH using a managed CMD shim and preserves unrelated entries and registry value type without changing execution policy. Five installer regression tests passed; native Windows execution is pending CI/user confirmation.

Release version: 0.0.4; 983 meaningful source/test lines changed (897 added and 86 deleted, excluding version labels and generated files). The integrated Linux Node 24 suite passed 431/431 tests before final version stamping, including actual spawned ACP fixture and existing CLI command audits. Final package gates are executed from the reviewed source-only archive. No real account, paid inference, or native Windows/macOS execution was performed.

## 0.0.5 distribution and first-party license

The project owner explicitly selected MIT for the independent Vell original code. The root license does not cover the excluded historical archive or overwrite existing third-party terms. The distribution source includes Git ignore rules, setup documentation and a manually triggered, read-only packaging workflow.

The npm tarball is created only from the manifest-verified reviewed runtime, bundles the exact public runtime closure and includes no lifecycle hooks. The packer validates an actual offline global installation into an isolated empty-cache prefix, installed command and uninstall; no registry name/ownership or publication is asserted. The platform setup verifies every bundled runtime file before creating a user-owned versioned installation and safe launcher. A Debian package and macOS-native package recipe are included. Node is an explicit separate prerequisite; no Windows executable or notarized macOS package is fabricated.

Five Python packaging tests and three standalone installer unit tests passed. Actual fresh release packaging and installed-entrypoint smoke are separate final gates. Linux setup and package verification can be reproduced locally; native Windows/macOS and provider-authentication tests remain outstanding.

## 0.0.6 installed-agent workflow

An explicit **Trust project** option on first launch prevents redundant approval prompts for the same canonical executable and workspace identity. A remembered managed provider is restored only in that trusted workspace, without spawning until the user submits a prompt. Changed executable/workspace identity invalidates trust. `--no-save` grants only in-memory trust for the chat. Revocation is available; OpenCode tool permission callbacks are unchanged and never auto-approved by the remembered launch. Standalone application selection now hands off the foreground terminal after scoped review, not a printed shell command.

OpenCode tool visibility is improved using bounded, redacted agent-reported metadata. Terminal mouse clicks inspect rendered tool rows without approving a request or launching a process; keyboard access remains. Local Linux terminal fixtures verify behavior. Live external accounts and native Windows/macOS remain unverified.

## 0.0.7 managed conversation recovery

Completed OpenCode turns now save an independently validated, workspace/executable-bound continuation pointer. A per-workspace exclusive lease and pending state prevent normal concurrent progression or automatic replay of interrupted work. Dead owners are checked for liveness and stale leases can be reclaimed; interrupted checkpoints require an explicit new conversation. Completed local run records remain separate from the pointer, and no saved state is transmitted until the user submits a new prompt. Real Linux PTY fixtures cover restored history, negotiated ACP session/load, no replay, run inspection and cancellation recovery. Three added store tests cover actual child-process death, lease exclusion, binding invalidation and failed-record rejection. No live account or native Windows/macOS behavior is claimed.
