# Reviewed multi-file changes

Vell's apply_changes agent tool groups exact text replacements across existing files.
This is for related refactors such as changing a symbol and its callers. It is neither
a general patch interpreter nor an atomic filesystem transaction.

## Request shape

```json
{
  "files": [
    {"path": "src/example.ts", "hunks": [{"old": "function oldName()", "new": "function newName()"}]},
    {"path": "tests/example.ts", "hunks": [{"old": "oldName()", "new": "newName()"}]}
  ]
}
```

The tool accepts 2–8 existing bounded UTF-8 files, at most 16 hunks per file and
48 hunks in total. Each old fragment must be nonempty, present exactly once, and
non-overlapping with other hunks in that file. Individual files retain the existing structured
patch limit of 128 KiB. Combined reviewed preview bytes are capped at 96 KiB and combined
before/after contents at 1 MiB. The outer tool input remains capped at 64 KiB.
Duplicate case-equivalent paths, hard links, symbolic links, unreviewable control characters,
invalid encodings, BOM-containing documents and unsafe workspace paths are rejected.

The operation does not create files, directories, delete files, rename paths, modify binary
data, execute commands, or install dependencies. Large or unsupported edits must use other
explicitly reviewed workflows.

## Review before effects

Each file has its own complete exact-replacement preview. The preview quotes every old/new
fragment, including whitespace and line ending escapes. All approvals must succeed before
a durable intent record is created or any replacement occurs. If a configured sensitive text
redactor would change the preview, Vell refuses the change instead of showing an incomplete
representation of the approved operation.

After approval, all files are checked against their original contents and identities.
One persistent unresolved-record gate serializes cooperating multi-file change tools per
workspace. Vell rechecks all files after taking that gate, and again before each single-file
replacement. The existing structured patch writer validates the original identity/content and
uses the workspace's bounded atomic single-file replacement. A stale or externally changed
file is not blindly overwritten.

The approval also describes the limited compensation policy: if a later replacement fails or
the user interrupts the operation, Vell may try to undo the exact, confirmed earlier writes.
This never authorizes restoring some unrelated historical edit.

## Outcomes

- **applied**: all individual writes completed and their captured exact post-write contents
  and file identities passed final verification. It does not establish that code builds or tests pass.
- **denied**: at least one review was declined or unavailable before execution.
- **cancelled**: cancelled before dispatching a file replacement.
- **unchanged**: all-before or pre-write checks stopped the operation before dispatch.
  Another program may still have edited the files.
- **rolled_back**: the operation failed or was interrupted; the confirmed earlier writes
  were restored and all original file contents were re-observed.
- **partial**: not every replacement or restoration could be completed safely. One or more
  exact file states diverged, and Vell stopped rather than overwrite potentially unrelated work.
- **uncertain**: a write, compensation, or durable journal operation could not be verified.
  Inspect actual files and the audit ledger before doing anything further.

When compensating, Vell works backwards through the confirmed written files and checks the
captured exact post-write identity and contents. A user edit, an unsafe path or even a
same-content replacement with a different inode is not automatically restored. Vell verifies
each compensation afterward. If recording the durable boundary itself fails, Vell does not
initiate further writes, including rollback writes.

The file-system operations never become one cross-file transaction. Another process may
modify a file after approval, just before an OS rename, during rollback, or after final
verification. The file checks reduce common races but do not make an OS-level compare-and-swap
or prevent hostile same-user filesystem access. A failure after an external effect but before
a journal update is inherently uncertain. The tool never reports success from a mere intent.

## Inspect and reconcile

From the same project directory:

```sh
vell changes list
vell changes show <id>
vell changes reconcile <id>
```

Use a full ID or at least its first eight characters. The list shows historical record status.
Show compares current bounded file contents with the approved before/after SHA-256 hashes.
It also reports the actual observed digest when the file can be safely read. It does not store
or print file contents.

The ledger stores intent hashes, file paths, per-file effect states, final observations, process
ID and revision. No before/after text, prompts, models, API keys or executable script bodies
are stored by this feature. It is **not a content backup** or an undo mechanism after process
interruption. Preserve your source with version control or your own backups. The single-file
checkpoint tools are a separate feature.

A crash leaves its unresolved intent record. The tool does not replay incomplete changes or
guess which write finished. Reconciling an unresolved record asks for explicit approval and:

1. Refuses a record still owned by a live or uncheckable process.
2. Shows every original/desired/current observed hash and historical file status.
3. Rechecks the actual observed digests after approval.
4. Acknowledges the observations in metadata and releases the unresolved-record gate.

Reconcile does not write any project files, cancel another process, or retroactively claim that
every edit succeeded. Inspect source diffs manually; fix remaining files as a separate reviewed
operation. A closed process ID may be recycled by the OS, so reconciliation can conservatively
remain blocked if that numeric PID exists again. Do not kill an unrelated process to unblock it.

## Persistence and limits

The local SQLite journal lives under the configured Vell state base (default ~/.vell/state),
inside a change-sets workspace-identity-specific subdirectory. It is bound to the canonical
workspace path and directory identity. The database is limited to 8 MiB and 512 records. An
unresolved record blocks subsequent multi-file changes; completed records are never silently
removed. When capacity is reached, the tool fails before dispatching a write.

SQLite transactions use full synchronous rollback journaling. The audit ledger is private on
POSIX, rejects unsafe state links, checks directory and file identity, and never loads SQLite
extensions or user-specified SQL. This protects cooperative tool execution on a trusted local
filesystem, not another program running with the same OS user permissions or network share
semantics. Windows ACL behavior and native Windows file effects remain to be tested.

No-save mode refuses durable multi-file changes and journal reconciliation, rather than
pretending to offer crash recovery without persisted intent. Read-only list and show do not
create or modify state. Use the existing reviewed single-file edits for no-save sessions.

## Test evidence

Run from engine:

```sh
npm run build
node --test tests/change-set*.test.mjs
```

The tests operate on actual temporary workspace files and SQLite ledgers. They exercise exact
review ordering, denied approvals, stale preflight, same-content inode replacement, a failure
on the second file with verified compensation, external edits preserved during compensation,
cancellation, unsafe path rejection, read-only no-save behavior, durable unresolved records
after a separate process exits, and recovery without file mutation. Additional tests cover
an observed digest changing while reconciliation awaits approval, six independent processes
competing for one unresolved-record gate, and a journal permission failure after a file write.

A successful batch verifies file contents, not compiler correctness. Follow with Vell's
reviewed verification workflows or your normal build/test process.
