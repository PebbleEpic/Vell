# Local Git workflows

Vell 0.8 includes a permission-aware Git subsystem using an installed Git executable. It does not use a shell or implement a new Git object database.

## Commands

Run from the standalone repository root, or use `vell --cwd <repository> git …`.

| Inspect locally | Operation |
| --- | --- |
| `vell git status` | Branch, detached/unborn state, ahead/behind when supplied by Git, index and worktree status, untracked files |
| `vell git branches` | Local branches and actual commit IDs |
| `vell git history 20` | Last local commits; optionally add one file after count |
| `vell git show HEAD` | Commit metadata/message; optional safe file to include its patch |
| `vell git blame "src/file.ts" 1 20` | Committed line origins and text, at most 40 lines |
| `vell git diff` | Unstaged tracked changes |
| `vell git diff -- --staged` | Staged tracked changes (the `--` preserves the subcommand option) |
| `vell git remotes` | Remote names and sanitized transports/hosts; no network |

Mutating commands require a positive review response:

- `vell git stage "src/file.ts"` updates exactly that index entry (or a tracked deletion). Directories, wildcard staging, and whole-worktree staging are unsupported. File content is verified before and after approval, up to 128 KiB.
- `vell git unstage "src/file.ts"` restores only the index entry; the working copy must remain unchanged.
- `vell git branch-create feature/thing` creates a local branch at the reviewed HEAD without switching.
- `vell git branch-switch feature/thing` switches to an existing local branch only if the worktree is clean. It does not force, guess remotes, overwrite ignored files, or discard user changes. Unsafe paths, skipped index entries, symlink/submodule trees and very large comparisons are rejected.
- `vell git commit "message"` creates one approved local commit using the existing index and a bounded staged diff preview. It never stages unrelated changes or publishes. Configure Git identity in the repository itself (global configuration is not loaded by the adapter).

A typed local command displays output without model disclosure. Native agent tools `git_status`, `git_branches`, `git_history`, `git_show`, `git_blame`, `git_diff`, `git_stage`, `git_unstage`, `git_branch_create`, `git_branch_switch`, `git_commit` and `git_remotes` expose the same bounded functionality. Model-triggered Git reads get disclosure approval; mutations retain explicit review in every mode. Direct CLI writes deny without an interactive approval channel.

## Security and scope

The adapter selects an installed Git executable whose resolved absolute path is outside the project. It launches explicit argv without a shell. The environment excludes inherited Git overrides and credentials; system/global Git configuration, hooks, fsmonitor, external diff/text conversion, pagers, recursive submodules and remote protocols are disabled. Repositories using includes, executable filters, sparse/shared worktrees or external/promisor object stores are rejected. Git metadata identity/configuration and the selected index/worktree state are checked before writes. Remote discovery omits usernames, passwords, repository paths, URL queries and tokens.

Vell follows existing workspace path restrictions: hidden/protected names, credential extensions, unsafe traversal, links, directories for file actions, Windows device names and other denied paths are not exposed. Status reports the number of hidden/omitted entries without names. Diffs are bounded to safe paths; branch switching and commits conservatively reject ambiguous hidden status. Some otherwise-valid workflows (e.g. changing `.gitignore` or generated directories) therefore need the user's regular Git workflow. Shared worktree `.git` pointers, nested workspace roots, bare repositories, sparse checkouts, active merges/rebases and very large outputs are not supported. No fetch, pull, push, reset, branch deletion, stash, merge, rebase, PR publication, per-hunk staging, or worktree management is implemented. Commands have a 15-second timeout and 32 KiB display cap; internal inspections use larger bounded caps. A reached limit is reported as error, not successful truncated action.

Guardrails are not a complete sandbox. Filesystem users can race the final checks and a Git action; there is no cross-process transaction or race-proof guarantee. User-selected repository history and output remain untrusted text. Native Windows/macOS are unverified.

## Evidence

`node --test engine/tests/git.test.mjs` passed all 16 tests on Linux with Git 2.56.1 against disposable repositories. Coverage includes real status/diff/history/show/blame, protected/hidden paths, exact staging and unstage, tracked deletions, local branches/commit, denials and stale state, ignored-file overwrite refusal, assumed-unchanged flags, hook/filter/include safeguards, cancellation, environment isolation, remote metadata redaction and direct command permissions. No actual user's GitHub repository, account, or remote was changed.

