# Isolated task workbenches

Vell can create a persistent isolated local Git checkout, retain its files across pauses and interrupted runs, and promote a reviewed commit into the original checkout. It is a deliberately narrow alternative to running unrelated coding tasks in one dirty directory.

## Quick start

Start from the **root of a standalone Git checkout** on a named branch with an existing commit. Keep its tracked files, index and non-ignored files clean. An interactive terminal is required for changes.

    vell worktree create "Fix notification retry behavior"
    vell worktree list
    vell worktree status <id>
    vell worktree path <id>

Creation shows the exact destination, baseline commit and checkout scope before any Git registration is made. A workbench has its own detached HEAD, index and files. Vell writes the checked-out tree under its private user registry, not under the original project.

The approval response shows the new task directory. Open that directory in another terminal and run Vell normally there:

    cd "/the/isolated/path/that/vell/printed"
    vell

Existing Vell file operations can target that selected directory. The original standalone Git tool is intentionally not extended to accept arbitrary linked Git metadata. Use installed Git directly in the isolated directory to inspect and commit **one** coherent task. Review the local change and stage exactly the files you intend to promote:

    git status
    git diff
    git add -- src/notification.ts tests/notification.test.ts
    git commit -m "Fix notification retries"

Return to the original project:

    vell worktree diff <id>
    vell worktree promote <id>
    vell worktree status <id>
    vell worktree remove <id>

Git and the platform's Vell launcher must be available on PATH. These examples use shell syntax suitable for most PowerShell and POSIX shells; use the actual absolute directory, ID and source paths from your task. Nothing in these commands sends changes to a remote repository.

## Lifecycle

| State | Meaning | Next step |
| --- | --- | --- |
| creating | Ownership record written; checkout may be incomplete | Recover after all affected processes stop |
| ready | Verified checkout and administrative linkage | Work, review, promote, cancel or remove if unchanged |
| cancelled | Paused; local changes and commits are preserved | Recover reactivates; unchanged workbench may be removed |
| promoting | Exact reviewed commit recorded before Git fast-forward; final receipt pending | Recover, not repeat blindly |
| promoted | Original named branch and clean checkout verified at reviewed target commit | Remove if ownership and clean state still match |
| removing | Approved Git removal started; outcome not yet recorded | Recover |
| removed | Checkout and registration are absent, record retained | Read status or list |
| interrupted | An incomplete creation is retained | Inspect; make a fresh workbench if no checkout exists |

**Status** reports original/candidate HEAD, branch, registration, baseline match, recorded promotion and bounded local status including ignored paths. It does not imply that an agent ran tests. **Diff** requires a clean, committed candidate and prints the full accepted patch, complete commit object and SHA-256 review fingerprint. It does not upload code to a model.

**Cancel** is a persistent, nondestructive pause. It does not terminate someone else's editor, shell, Git process, or running model. Close affected processes yourself before recovery and removal. The ordinary Ctrl-C path requests cancellation of the current Vell command and leaves any interrupted operation in its recorded pending state. Cancellation may have occurred after Git made a local change; inspect the receipt and actual Git state before proceeding.

## Promotion policy

Promotion in this version is intentionally conservative:

- The original directory and Git administrative directory must retain their identity.
- The original named branch must be at exactly the original baseline commit, clean and without a pending Git operation.
- The isolated directory must still be the registered Vell-owned detached worktree. It must have **one** commit directly on the baseline, and a clean non-ignored worktree and index.
- A complete local review must fit the bounds. The final tree is checked again; raw change records, textual Git statistics, changed blobs, and the exact patch must agree.
- Changes are restricted to regular, portable source paths accepted by Vell's workspace path rules. Binary data, symlinks, submodules, executable additions, executable-mode changes, sensitive paths, unsafe terminal content, credential-like blobs and checkout-transformed Git blobs are rejected.
- Before interactive approval, Vell verifies that none of the changed paths would overwrite an unrelated local file, ignored file, link or directory. After approval, it checks project identity, HEAD, clean state, candidate identity and review fingerprint again.
- Vell uses a pinned full commit ID, an ordinary local Git fast-forward with ignored-file overwrite disabled, and then checks the resulting branch, commit and clean state. There is no rebase, forced update, automatic stash, automatic merge commit, conflict resolution, destructive reset or remote push.

A one-commit limit is important: reviewing only the final combined tree of multiple commits could hide intermediate changes such as a secret committed and removed later. Consolidate your own isolated history manually before requesting promotion. A no-op commit is not promotable. Unreviewed changes, unrelated histories or a new original commit require a fresh workbench or manual Git reconciliation. No automatic patch fallback is attempted.

This is not an OS sandbox: Git worktrees share the object store, local repository metadata, and the user's account privileges. Running an unrestricted application or a separately approved command in the isolated directory can still act outside that directory. The workbench itself does not automatically run commands, invoke model providers, install libraries, copy untracked secrets, share files, or configure services.

Because external editors and Git processes do not participate in Vell's operation lease, stop other writers to both checkouts during promotion and removal. Vell performs identity and status rechecks, but cannot promise atomic isolation against an external process that changes files or Git metadata between validation and Git's operation. It also cannot prevent a malicious same-user process from tampering with the registry. Git errors or uncertain outcomes are surfaced, not disguised as success.

## Removal and recovery

Each task has an independent UUID, owner record, checkout identity and Git administrative linkage. Removal checks ownership, actual clean status (including ignored files), candidate HEAD and approval again. Only unchanged baseline workbenches or already-promoted task commits can be removed; for a promoted workbench its original branch must remain at the recorded commit. This is deliberately stricter than general Git worktree removal. Vell never uses force, recursively deletes the checkout itself, deletes branches, prunes all worktrees, or deletes an unverified path.

If create, promote or remove was interrupted, use:

    vell worktree status <id>
    vell worktree recover <id>

Recovery checks current evidence, not merely the previous state. For example, if a process died after Git fast-forwarded but before Vell saved the receipt, recovery verifies the original branch at the exact pending commit and records completion. If the original remains at the baseline, recovery can return the workbench to ready; a future promotion needs new approval. A partial or ambiguous operation is retained for manual inspection. Recovery never automatically retries a merge, deletes an index lock, resets a branch, or removes partial user data.

A per-project atomic process lease serializes Vell's workbench changes. Stale owner PIDs must be verified exited before a separate human-approved lease release. A PID being gone does not prove a spawned Git process has finished; make sure no associated Git process or external writer remains active. An alive or unverifiable owner blocks recovery. If a lease record itself is malformed, do not delete it blindly: close Vell and Git processes and inspect the registry. Invalid records and unexpected paths are deliberately not garbage-collected.

## Storage and supported repositories

By default, state is stored under:

    ~/.vell/worktrees/<canonical-project-hash>/<workbench-id>/
      record.json
      tree/

The registry and ownership records use restricted user permissions on POSIX, verified non-symlink directories, bounded regular files, exclusive creation and atomic record replacement. Windows inherits permissions from the user's profile; no claim of a Windows-specific ACL sandbox is made. The original repository's ordinary Git worktree registration resides in its existing .git/worktrees metadata. Approval previews and patches are not stored in ownership records.

Supported configuration in this release is limited to straightforward standalone repositories. Linked originals, external object stores, sparse or shallow clones, per-worktree configuration, config includes, custom filter drivers, unsupported config keys, unsafe or ambiguous filenames, checkout symlinks and submodules fail closed. Global and system Git configuration, repository hooks, remote protocols, credential prompts, custom diff execution and automatic maintenance are disabled in the workbench adapter. If your repository needs these features, continue using its normal Git workflow; Vell does not silently bypass the restriction.

| Resource | Limit |
| --- | --- |
| Creation tree | 20,000 regular tracked files; 512 MiB total blob bytes; 32 MiB per blob |
| Objective | 512 plain-text characters |
| Reviewed changes | 64 regular paths; one commit |
| Individual reviewed blob | 128 KiB |
| Commit review | 8 KiB |
| Full patch | 27 KiB; no truncation |
| Complete approval text | 40 KiB |
| Ownership record | 16 KiB |
| Git command duration | 30 seconds; bounded output; cancellation requests process cleanup |
| Registry listing | 512 entries |

These limits are safety and responsiveness bounds rather than advertised Git capacity. Repository installation size and available disk may differ from blob totals. A larger task can be split into smaller independently reviewed commits/workbenches.

## Provenance and verification

The design is original Vell code. It is inspired by public behavior, not copied implementation:

- [OpenAI: Run long horizon tasks with Codex](https://developers.openai.com/blog/run-long-horizon-tasks-with-codex) describes isolated runs and reviewable diffs as engineering workflow techniques.
- [Claude Code: Common workflows](https://code.claude.com/docs/en/common-workflows) describes separate Git worktrees for parallel tasks.
- [Git worktree documentation](https://git-scm.com/docs/git-worktree) explains linked checkout behavior; [git merge documentation](https://git-scm.com/docs/git-merge) documents fast-forward-only merging.
- Vell's existing tools/git.ts stays unchanged, retaining its standalone-repo restrictions. The existing core/compare-runtime.ts creates bounded independent source copies instead of persistent linked worktrees. The new adapter is deliberately separate and does not grant either implementation broader Git access.

Run the real temporary-repository lifecycle and adversarial tests from the engine directory:

    npm run build
    node --test tests/worktree-lifecycle.test.mjs

The suite exercises creation, denial, original and candidate edits, branch advancement, approval-window changes, independent worktrees, process lease exclusion, an actual killed lease owner, interrupted operation reconciliation, ignored paths, hardlinks, symlinks, binary data, credential-like data, terminal controls, conflict state, index flags, dangerous config, checkout hooks, path identity replacement and cleanup. A compiler pass and these local Git fixtures demonstrate the implemented behavior; they do not demonstrate live-provider quality, arbitrary repository compatibility, native Windows behavior, or OS-level sandboxing.
