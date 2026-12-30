# Modes, local checkpoints and developer workflows

Vell defaults to **Code**. The mode selector is available using `/mode` (or the mode indicator when mouse is enabled), or explicit `--mode code|plan|auto|bypass|read-only`.

| Mode | Local content reads | Bounded text changes | Commands, Git, MCP, LSP and web |
|---|---|---|---|
| Code | Review | Review exact preview | Review |
| Plan | No tools; plans only | No | No |
| Auto | Explicitly selected mode allows ordinary bounded project reads and search | Review | Review |
| Bypass | Explicitly selected mode allows ordinary bounded project reads | Allows supported text replacement/creation and one directory creation, with existing argument, path, size and stale-file checks | Review |
| Read-only | Review | No | Only approved read-only Git/web tools; no generic commands or external executable tools |

Auto/Bypass are **not** OS sandboxes and are not permission to run arbitrary shell commands without review. The mode switch explains and asks for consent; explicit command-line mode is direct selection. They are reset to Code on persisted resume and provider/model switches. Delegated specialist content reads and all cross-provider handoffs stay reviewed. No mode can bypass a denied operation by retrying, switch a provider account, reveal credentials or disable host policies. Noninteractive review requests deny by default; explicit Auto/Bypass gives only the above allowlist. The Registry enforces mode even outside the agent loop.

## Exact file checkpoint and restoration

Eligible existing-file text edits made with Vell's write/edit/structured patch tools create a checkpoint of before and after content (combined up to 32 KiB, valid reviewable UTF-8). Saved sessions use a private workspace-scoped local journal; `--no-save` uses in-process memory. The pending journal entry is written before the effect, and actual current contents are verified afterward. Checkpoints are bounded to 24 records, with resolved history evicted only at capacity. Use `/checkpoints` for the list and `/undo` or `/redo` for the latest appropriate exact file change. The full review must pass before the restoration, and the file is checked again for concurrent changes. If any unrelated modification changes the expected file contents, restoration is refused rather than partially merging or overwriting it.

From a terminal, `vell checkpoints list` prints IDs for explicit individual operations. `vell checkpoints undo ID` and `redo ID` select an eligible checkpoint, with actual approval. After a crash, unresolved **pending/uncertain** records are never replayed. Inspect the workspace, then `vell checkpoints resolve ID` can reconcile a record when current content exactly matches a recorded snapshot, or `vell checkpoints forget ID` can explicitly mark the record superseded without modifying a project file. Confirmations are required for these metadata changes.

Scope: existing eligible single-file replacements only. No deletion of created files, arbitrary shell-command rollback, Git checkout reversal, multi-file atomic transactions, or remote-provider effect restoration. Large files or unreviewable encodings are not represented as eligible checkpoints. The journal contains exact private project text; it is not encrypted, a signing system or OS-isolated vault. Cross-process final validation and rename are not a full transaction. Native Windows execution is not validated.

## Local project and command intelligence

`inspect_project` is an approved tool that reads bounded root manifest metadata and detects package managers, declared dependency ranges and candidate build/test/lint/typecheck commands. It does not run scripts, install packages, claim installed versions, or read hidden files. Tool output is untrusted; candidate commands remain subject to separate approval.

Approved generic commands now stream bounded complete stdout/stderr lines into their real running tool event, with throttled local rendering, redaction, cancellation, timeout and the actual bounded final exit code/results. The existing terminal tool inspector can be opened during a turn; partial lines are withheld until complete or final result to avoid chunk-split credential echoes. The process is not a full terminal PTY, no background job shell is added, and Windows subprocess-tree supervision is unverified.

Read-only specialists remain isolated. The new **Researcher** role can use only explicitly approved public web search/fetch plus bounded manifest and project reads. The **Reviewer** role can inspect scoped local Git history/diff; neither role can write, execute shell, recursively delegate or transfer private code without consent. Managed adapter teams retain their narrower external restrictions.
