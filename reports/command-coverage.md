# Command acceptance audit — 0.10.0 development preview (functional basis of 0.0.1)

This is an engineering coverage inventory, not certification of complete product parity. The public launcher was exercised with deterministic local fixtures through both ordinary subprocesses and a genuine POSIX PTY. No private source archive, paid account, live inference provider, GitHub publication, or official login was invoked.

## Entrypoints, parsing and failure handling

- Static help is available through `vell help [COMMAND]`, `vell COMMAND --help` and `-h` for all 28 command families below. Commands with their own help verb also resolve statically. Help and version do not initialize a workspace, read provider credentials, start processes or access state. JSON help/version emit an info-event JSON line; the POSIX launcher was exercised directly. Native `.cmd` and PowerShell wrapper execution remains unverified.
- Common options and the literal `--` delimiter are validated before workspace, configuration, state or network initialization. Subcommand arity, missing prompts, unsupported verbs, invalid modes, and malformed numeric LSP arguments are rejected instead of silently ignoring extra operands. Child executable argv and prompt flags remain literal after `--`. `compare` accepts explicit `run OBJECTIVE`, `verify OBJECTIVE`, `list`, or `show ID`; unknown verbs **never** become tasks. Singular `goal OBJECTIVE` and `workflow FILE` remain documented intentional shorthand.
- Any JSON terminal is noninteractive, including when its streams are attached to a genuine TTY. Chat/setup/resume require interactive non-JSON mode. Commands requiring explicit disclosure or mutations fail or deny in noninteractive mode; native `run`/`plan` can still return model events. Explicit `--mode auto`/`bypass` retain their bounded documented local read/edit allowances, not permission to bypass web, Git, external tools or command approvals. A model turn ending with exit zero is not proof all requested operations succeeded: actual tool outcomes remain visible.
- No-save skips conversation/task evidence writes; imported persistent goals/compare alternatives and saved-session/checkpoint mutations cannot be combined with no-save. Resume requires access to a saved session and the original provider/model; choose a new no-save chat instead of silently loading or modifying saved history. Explicit configuration commands (MCP/external add/remove) can still persist their explicitly requested settings. Read-only configuration queries may open/create private config directories. No implicit provider switching.
- Human native turn summaries show reported execution/token/tool counts rather than a redundant “Response complete” message. JSON info-event compatibility and actual process exit codes are retained. Failure status and reason are preserved. Catalog results cannot print an exact configured model-credential echo. Git and catalog commands include cancellation propagation; the real verification supervisor was cancelled by SIGINT and verified not to perform a delayed effect.

## Command matrix

**Actual CLI** = launched the public entrypoint, not only an imported parser. **Fixture** = deterministic HTTP/local protocol child with known responses; no authenticated live model/server inferred. **TUI/core** = additional existing acceptance or direct runtime tests, not proof that every possible standalone CLI invocation was executed.

| Command family | Actual CLI acceptance | Boundary / remaining verification |
|---|---|---|
| `help`, `version` | Static root/topics, missing workspace, JSON, native POSIX launcher; direct compiled engine JSON help. | Windows native wrapper still untested. |
| `chat`, `setup`, `resume ID` | Headless and JSON reject immediately; actual PTY JSON chat rejects. Existing real TUI captures and resume/provider flow exercised separately. | Live provider login and native Windows/macOS TUI unverified. |
| `run PROMPT`, `plan PROMPT` | Actual custom loopback API with literal flags, JSON event parse, standard Code denies write; Plan rejects unexpected effect; explicitly selected Bypass performs a bounded disposable text write but still denies shell. | Fixture protocol/model responses, not coding quality or live inference. Explicit provider mode/approval required. |
| `providers [list|doctor]`, `doctor`, `agents`, `tools` | Actual CLI local runtime/preset/role/tool inspection; credential presence only; no key echo. | No live provider connection/eligibility claim. |
| `models [list|refresh]` | Actual HTTP catalogue, duplicate/invalid limits tested by existing core suite; credential-like exact echo filtered at CLI display. | Provider-specific live catalogue, entitlements and inference unverified. |
| `models favorites [toggle]`, `recent`, `default [set|clear]` | Real preference state across independent processes; no provider request for local read/mutation; temporary no-save toggle. | Storage is native preference state, not authenticated account manager. |
| `sessions [list|search QUERY|rename ID TITLE|branch ID [TITLE]|export ID|export-history ID]` | Real saved model fixture conversation, list, search, rename, branch, export and validated history; invalid/no-save mutation arguments blocked. | Exports are private and not automatically safe to share. |
| `external [discover|list|add|remove|status|run|runs|inspect]` | Actual installed-executable Codex protocol fixture, explicitly trusted path, stdin prompt, status/run/list/inspect, no-save run, config removal, unconfigured errors. No launch during discovery/configuration. | Claude restricted adapter separately covered by existing core fixtures. No live account, consumer Claude subscription bypass, or additional unsupported adapter. |
| `auth [status PROVIDER|login codex [device]]` | Actual status through configured dummy Codex executable; unavailable status, noninteractive login and unsupported Claude consumer route refused. | Actual official login and device authorization deliberately not performed. |
| `teams [list|run FILE]` | Real command headless rejects; actual PTY graph approval denial prevents all fixture provider requests. | Existing team runtime and mixed-provider TUI fixture exercise positive DAG/handoff; not live provider interoperability. |
| `goal OBJECTIVE`, `goals list|create|start|show|progress|export|templates|template|pause|cancel` | Actual local goal create/inspect/export/template and pause/cancel state; PTY start saves goal then declined execution remains paused, zero model calls. | Persistent goals require save, stage review and bounded provider use. |
| `goals import|run|resume|retry|recover`, `workflow FILE`, `workflows <action>` | Headless execution/import/retry/recovery refused; explicit workflow aliases and malformed operands audited. | Existing goal-state/runtime integration and actual TUI import + approved DAG/verification give positive coverage. Standalone positive retry/recover PTY not claimed. |
| `dependencies FILE`, `impact FILE` | Actual local relationships from two imported TypeScript files; malformed path/operand rejected. | Bounded lexical analysis, not full AST/compiler or semantic graph. |
| `verify [CHECK ...|latest]` | Actual headless verification denies execution; real PTY declines then approves real npm script, streams output, preserves latest result; SIGINT cancelled sleeping check and no delayed marker. | Selection only; no automatic install, speculative tests, model quality, or OS isolation claim. |
| `review [TASK]` | Headless disclosure refused; real PTY declined review before any HTTP call. | Existing verification fixture and TUI exercise approved fresh same-provider review with actual Git/file evidence; no live-model review guarantee. |
| `compare [run OBJECTIVE|verify OBJECTIVE|list|show ID]` | Real static usage/strict verbs, list/show-missing, headless run/verify refused; real PTY initial approval denied before model request. | Existing compare-runtime tests exercise two real disposable source candidates and verification; no positive standalone compare PTY or OS sandbox claim. |
| `git [status|branches|history|show|blame|diff|remotes]` | Actual disposable local Git repository with commit, working-copy diff, status, history, branch, show, blame, staged/unstaged output. | Remote discovery sanitizes metadata, not fetch/push. Core tests exercise config/path guards. |
| `git stage|unstage|branch-create|branch-switch|commit` | Real headless denial and PTY approval/denial; actual index, local commit hash/message and HEAD branch checked. | Commit needs repository-local author configuration because global Git config is intentionally ignored. No remote publishing, destructive reset, or unapproved writes. |
| `checkpoints [list|undo|redo|resolve|forget]` | Actual list; no-save mutations and malformed operands refused. Existing checkpoint tests verify real reviewed restoration and unresolved-record reconciliation. | Standalone positive restore/reconcile PTY not claimed. Existing handler returns a human denial/no-eligible result without changing files; legacy zero exit on those textual no-effect outcomes means scripts must inspect returned message rather than treat exit zero as a successful restoration. |
| `mcp [list|add NAME -- EXE ARG...|doctor|inspect NAME|remove NAME]` | Actual registered dummy local MCP child, list/doctor without launch, explicit inspect launches and returns tool schema, remove; missing configuration and literal child arguments covered. | MCP only supports explicit local subprocess configuration; remote/current broader protocols not certified. |
| `lsp [list|inspect|symbols FILE|definition FILE LINE0 CHAR0|hover FILE LINE0 CHAR0|diagnostics FILE]` | Actual framed local LSP child fixture, initialize/read/shutdown; list without launch, all five live protocol operations, missing config, unsafe path and invalid zero-based coordinates. | External user-installed language server required; fixture is not a real language analyzer. |

## Reproduce

From a built checkout at the project root, on Linux:

```sh
node --test engine/tests/cli-audit.test.mjs
python3 tests/cli-approval-audit.py
```

The Node suite is ten integration groups covering hundreds of real public-launch invocations across the 28 command families, including strict invalid cases, deterministic loopback HTTP, actual Git state, native session/preference state, and real local MCP/LSP/Codex fixture processes. The POSIX PTY suite uses five acceptance groups and independently checks actual verification output, saved status, filesystem/index/HEAD state, and zero model requests on declined graph/review operations. No screenshot or mock button is used as a substitute for observed effects.

Recorded results:
- `../evidence/cli-audit-node24-0.10.txt`: 10/10 groups passed.
- `../evidence/cli-approval-audit-node24-0.10.txt`: five PASS acceptance groups.
- `../evidence/final-node22.txt`, `../evidence/final-node24.txt`: integrated **391/391** passing tests on each runtime at the audited checkpoint, including this CLI audit.
- Separate user-facing TUI acceptance evidence appears in the integrated production reports. Actual native Windows/macOS execution, official live login, paid inference, arbitrary real repos/servers and comprehensive production security remain unverified.

## 0.0.3 command additions

`vell providers test` explicitly requests selected endpoint metadata; `vell effort` shows supported levels, `--effort LEVEL` sets an explicit validated setting, `vell external open ID ABSOLUTE_EXE` launches independently controlled approved standalone apps. `/key`, `/test-connection`, `/apps`, `/effort` and `/commands` are native TUI flows. Real connection-cli fixture verifies GET-only behavior, 401 and credential redaction. Real standalone PTY tests verify approval/denial, no arbitrary argv, exact cwd, and no API key forwarding. Native Windows execution and authenticated provider inference are not established.

## 0.0.4 OpenCode and install

`/connect opencode` selects the discovered native executable in Vell; the user reviews the path and approves the prompt before launch. The managed chat shows external status, negotiated model/effort options and specific tool-permission requests. `vell external run opencode PROMPT` and `vell auth login opencode` are interactive only. `/help` and `/commands` filter to applicable commands. `install.cmd` registers a user launcher; uninstall is `install.cmd --uninstall`. Deterministic local ACP and installer tests do not verify an authenticated OpenCode account or native Windows registry.

## 0.0.6 commands

`/trust status`, `/trust revoke [APP|all]`, `/disconnect`, `/launch APP`, `/pwd`, `/version` and `/clear` are implemented in the actual terminal dispatcher. `/commands connect|chat|project` shows applicable grouped commands; unsupported app-specific commands are not advertised. The launch trust PTY checks real external child launches, first review, subsequent no-review launch, fresh individual tool review, restart restoration, revocation, and standalone foreground handoff.

## 0.0.7 session recovery

Managed OpenCode now supports `/sessions` (checkpoint status), `/resume` (restore only completed local continuation), `/runs` and `/run NUMBER` (read-only bounded journal previews), and `/new` (reset pointer without deleting local history). Codex/Claude expose local run inspection only. Actual terminal fixture verifies restart history, no replay, session/load and interruption behavior. The real recovery PTY is a Linux isolated-source packaging gate.
