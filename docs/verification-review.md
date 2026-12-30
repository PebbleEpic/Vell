# Vell 0.9: Verification and independent code review

Vell can now run a real, explicitly approved verification pass and a separate read-only reviewer. These are developer workflows, not automatically satisfied completion gates. A report only says what actually ran; it does not imply production quality or successful tests which were never executed.

## Verification

Interactive commands:

- `/verify`: discover supported root manifest candidates, review and individually approve the checks.
- `/verify test` (or `/verify build lint`): restrict the run to the named declared candidates. If several ecosystem candidates share a name, each is separately reviewed.
- `/verify latest`: inspect the previous saved local report; no execution.
- CLI equivalents: `vell verify`, `vell verify test`, `vell verify latest`. No-save mode does not write or load persistent verification evidence.

Candidate discovery reuses the existing static `inspectProject` profile. Node projects with common scripts in `package.json` offer test/build/lint/typecheck/check/format:check through the package manager inferred from the root lockfile. Cargo projects offer `cargo check` and `cargo test`; Go projects offer `go test ./...`. Python and native build manifests are noted but not assigned speculative commands. No arbitrary command text, project-specific shell expression, dependency install or shell launcher is accepted by this runner.

For each check, Vell resolves an installed executable outside the workspace, displays exact argv and the relevant manifest; package scripts include their declared pre/post lifecycle scripts. The package manager can still invoke repository scripts, hooks, user configuration, child processes, writes or network operations with the OS user's permissions. This is **not a sandbox**: do not approve a command in an untrusted repository. Vell does not execute anything automatically. The approval preview is revalidated against the current manifest, candidate and executable identity after approval; a stale or unavailable check is refused. That validation is bounded and is not protection against all possible concurrent filesystem changes.

Checks run sequentially: up to ten candidates, each bounded to 30 seconds and 16 KiB combined stdout/stderr through the existing no-shell, minimal-environment process supervisor. A timeout, output cap, non-zero exit, signal, denial, stale declaration, unavailable executable, cancellation, or never-run command is explicitly distinguished. Only an observed clean exit zero marks a check passed. Cancel stops the active supervisor, leaving remaining checks not run. Streaming output is line-buffered and bounded; the known Vell provider/search environment credential values and configured model-key redactor are applied before display/storage, including keys split across process chunks. This is not general secret detection. OS-specific process-tree cancellation has not been proven on Windows.

When session saving is enabled, one bounded latest-report record is written in the private per-workspace Vell state directory (not the repository), with POSIX 0600 files and 0700 directories. It records candidate/selection counts, actual argv, statuses, durations, exit codes, bounded output, notes, and timestamp. The writer checks directory and target identity, rejects symlinks/hardlinks/non-private records and mismatched POSIX ownership, and publishes an atomic temporary-file replacement; the reader checks size and identity and validates the report schema. It is neither an immutable audit log nor a signature. A historical report is evidence of a previous local run; it does not prove the current checkout is unchanged. No-save runs do not create reports. If storage fails, the verification result remains available and the failure is disclosed.

## Independent review

Use `/review` or `/review Focus on serialization correctness` (CLI: `vell review [focus]`). A local inspection first collects bounded actual Git status and staged/unstaged diffs when a standalone supported Git repository is present, plus a prior saved verification summary when available. Missing, stale, or unsupported evidence is marked explicitly. The user reviews a bounded disclosure preview addressed to the currently selected provider/model before any model request. No private context is automatically transferred to another model or provider. The reviewer then runs in a fresh same-provider conversation (no parent transcript) using the existing bounded reviewer specialist, with at most four provider requests and six read-only calls. Each content read receives explicit approval. Only list/read/search and safe read-only Git operations are exposed; write/edit/execute/delegate or arbitrary web operations cannot dispatch. The resulting findings are model analysis grounded in actual supplied snippets and the reviewer's observed reads, not proof of code correctness or a claim that tests were executed by review. No external account is accessed by local snapshot preparation.

## Provenance and validation

Original implementation using Vell's existing `inspectProject`, `runProcess`, `invokeGit`, and `runDelegation`. The Aider linter/check workflow and separate review/implementation stages were inspected as references (`aider/linter.py`, `aider/coders/architect_coder.py` at commit 5dc9490bb35f9729ef2c95d00a19ccd30c26339c); no upstream code copied.

Run after engine compilation: `node --test engine/tests/verification.test.mjs`. Tests exercise real package-manager process exits, declared scope and lifecycle approval, streaming output, approval denial, changed-manifest refusal, deadlines/output cap/cancellation, split-key redaction, workspace-scoped private local record/symlink refusal, real local Git diff/status, and actual fresh read-only reviewer protocol calls with a deterministic provider fixture and actual source reads. No paid provider/model call, native Windows/macOS runtime execution, cross-provider review, arbitrary test-framework discovery, or guaranteed full-code review is claimed.

### Windows timeout and cancellation (0.0.2)

A timed-out, output-limited or cancelled verification now attempts to end the exact active process tree on Windows with the system taskkill tool; it waits for the helper and direct process close before returning. Direct-child fallback and unconfirmed-cleanup reporting are bounded. Deliberately detached/access-denied descendants are not guaranteed to terminate. The original Windows report showed EBUSY from verification fixture cleanup; native Windows rerun is required to confirm this fix.
