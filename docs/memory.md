# Project memory and session recall

Vell keeps project memory separate from chat history. Save deliberate notes about a project, find them with a ranked local search, or search earlier Vell conversations when you explicitly need them. Nothing from project memory is automatically injected into a model's system prompt or dispatched to a provider. This is lexical recall, not semantic search, automatic learning, or a claim that a previous assistant response was true.

## Quick start

Run these commands from the directory of the project you want to remember:

```sh
vell memory add decision "Database upgrade" "Move to PostgreSQL; retain the old read-only importer." database migration
vell memory add preference "Code style" "Use explicit return types on public APIs." typescript
vell memory add task "Recovery test" "Test an interrupted migration before shipping." release
vell memory list
vell memory search "postgresql migration"
vell memory search "types" kind=preference tag=typescript
vell memory sessions "importer migration" 10
vell memory recall "database upgrade" 5
vell memory recall "database upgrade" 8 sessions
```

These work without a model connection or API key. Quoting is the shell's responsibility. The words after the quoted text are tags. A memory kind is one of `decision`, `preference`, `fact`, `finding`, `task`, or `reference`. Every kind is untrusted user-selected reference data, never a new instruction priority.

`memory sessions` explicitly searches locally saved Vell user and assistant messages for the selected project. Search results identify their session and message index. It does not reach into other applications, external provider accounts, model internal history, other workspaces, or arbitrary filesystem locations. An archived original message is eligible; copied messages from branches and context archives are deduplicated. A title or a message from history may be misleading. References are historical evidence, not independent validation.

### Inspect, update or delete a saved note

Each entry has a full UUID and an integer revision shown in list/search/show output. Use the current revision to avoid overwriting another writer's change accidentally:

```sh
vell memory show <id>
vell memory edit <id> 1 decision "Database upgrade" "Migration complete; read-only importer remains." database
vell memory show <id>
vell memory remove <id> 2
```

Replace the angle-bracket placeholders with the actual values, and the example revisions with those shown by Vell. Edits replace kind, title, text and tags; unspecified tags aren't kept. Removal deletes only the named project-memory entry and does not remove earlier chat transcripts, provider copies, files outside memory, backups, or OS-level traces.

To save an exact message instead of writing a fresh note, find it with the session search command, inspect the session in Vell, then use the session UUID and message index shown in the result:

```sh
vell memory capture <session-id> <message-index> finding "Verified database migration" database
```

Captured memory records the actual session UUID, validated message index, role, and SHA-256 digest of the captured text. Capture refuses system messages, tool outputs, tool-call messages, synthetic context references, unsafe control characters, oversized content and foreign sessions. Editing captured text deliberately changes its provenance to user-authored; changing its title or tags alone preserves the original text provenance.

### Recall and approval

`memory recall` renders a local, structured preview of matching excerpts within a 24 KiB maximum reference budget. The optional literal `sessions` includes session history in this preview. The command itself does not attach the output, modify an existing conversation or make a network request. Inspect the selected references before explicitly adding them to a model request. Session history and captured notes can contain sensitive information; only attach information you intend to share with the selected provider.

For integrations, `buildMemoryRecall(workspace, query, {includeSessions, limit, maxBytes, signal, base, kind, tag})` returns an inert object containing exact ranked hits, indexed counts, omissions and a bounded reference block. Any consumer that adds the block to a provider request must obtain user approval for the exact block first and retain its untrusted reference classification. The emitted prefix is understood by Vell's existing reference classifier; it does not grant instructions in the block any authority.

## Design and limits

- Store: `VELL_STATE_DIR/project-memory-v1/<workspace-key>/memory.json`, defaulting to the Vell state directory under the user's home. The key is derived from the canonical project path. The snapshot additionally binds the actual workspace directory identity, so a snapshot copied into another project or left behind after a directory replacement fails validation. State inside the project is refused.
- The project-memory directory and files are private to the OS user on POSIX. On Windows, protection depends on the OS user's directory ACLs. Memory is ordinary local plaintext, **not encrypted or a credential vault**. Do not save secrets, passwords, access tokens, or unnecessary personal information.
- Snapshot limits: 1,000 entries and 4 MiB encoded total. Each entry permits a 240-byte title and 8 KiB of body text, with up to 12 normalized tags of 32 bytes each. Invalid Unicode controls, malformed surrogate pairs, unknown fields, duplicate IDs and inconsistent revisions are rejected. Memory preserves exact body text rather than trimming it.
- Storage uses a validated, canonical JSON envelope and SHA-256 integrity digest. That checksum detects corruption, not malicious modification by an attacker who can rewrite both the payload and checksum. A cooperative exclusive lease serializes mutations; a stale entry revision cannot overwrite an updated note. Temporary snapshots are flushed, then atomically published; directory sync is attempted when supported.
- File access validates filesystem identity, bounds, expected regular-file type, hardlink count and symlinks. This is defensive local file handling, **not a race-proof kernel sandbox or protection against other software with the OS user's privileges**. Do not trust a hostile or concurrently manipulated state directory.
- An in-memory inverted index is rebuilt for the selected search corpus. There is no separate persistent index containing additional copies of private note text. Ranking uses weighted BM25 with 3× title/tag term weights, normalized Unicode, identifier splitting and a deterministic tie break. It does not use embeddings or infer meaning from scores. Selectivity depends on the entered search terms.
- Excerpts preserve source text and offsets in UTF-16 code units. A leading/trailing omission marker indicates a snippet, and oversized history is visibly bounded. Search supports up to 32 lexical tokens and 50 hits.
- Session indexing uses Vell's validated Sessions API. The existing session listing scans at most 1,000 state-directory entries and loads at most 200 compatible session records. The recall corpus then indexes at most 4,096 user/assistant messages and 4 MiB of text (64 KiB per message), preferring recent messages among the returned records. Session search includes archives, excludes system/tool and synthetic reference content and removes duplicates. These bounds intentionally favor fast local lookup over exhaustive historical search. Existing Vell sessions are path-scoped; the project-memory snapshot additionally validates directory identity. If a project path is deliberately reused before ever establishing project-memory identity, Vell's existing path-scoped historical records may still refer to the earlier use. Inspect the session before capturing or attaching it.
- `--no-save` blocks reading and writing persistent project memory and session recall. Help remains available. No network, model call or third-party SDK is needed by this memory engine.

## Recovery and diagnosis

```sh
vell memory status
```

This reports actual entry count, store revision, snapshot byte size, and a writer lease if present. If a previous process stopped unexpectedly and a lease remains, first verify that process is no longer running. Then pass the exact recovery token printed by status:

```sh
vell memory unlock <stale-lock-token>
```

Recovery fails if the PID is still alive, its status cannot be established or the lease token changed. It never replays an interrupted write automatically. Reused PIDs fail closed. After recovery, inspect the current note revision before retrying. An OS or storage failure after publication may make commit durability uncertain, so always inspect before retrying a failed command.

A malformed/incomplete lease cannot safely be reclaimed automatically; close all Vell processes and inspect the lock in the private directory identified by the error or `memory status` before manually removing it. If the snapshot is corrupt or belongs to a different workspace, do not bypass the check. Back up the existing file and restore a fully validated, known-good snapshot of that same project identity. Uncommitted `.memory-*.tmp` files are ignored during reads. With all writers stopped, abandoned files can be inspected and cleaned up manually. An interruption during the initial hard-link publication can leave the same inode linked twice: inspect both names, verify the checksum and workspace identity, and remove only the abandoned temporary link before reopening. Never repair by blindly overwriting the last good copy.

## Verification and provenance

Test suite: `npm --prefix engine run build`, then from the repository root:

```sh
node --test engine/tests/memory-*.test.mjs
```

The tests cover exact persistent CRUD, stale writes, multi-writer contention, lease recovery, canonical checksums, schema and revision corruption, Unicode and byte limits, file identity, project separation, archived/branched history, capture provenance, query validation, cancellation, exact excerpts, reference formatting and a no-network CLI round-trip. The diagnostic search benchmark constructs 2,000 records totaling about 2.1 MB of text, tests 100 known-target queries and prints build/median/p95 time. Timings vary with hardware and concurrent workload; no live model intelligence, native Windows performance or superiority claim follows from them.

Architecture reference: Nous Research's public [Hermes Agent memory documentation](https://github.com/NousResearch/hermes-agent/blob/main/apps/docs/content/en/user-guide/features/memory.md) explains the distinction between durable notes and on-demand historical search; its [session search implementation](https://github.com/NousResearch/hermes-agent/blob/main/tools/session_search_tool.py) describes transcript-backed local retrieval. Vell implements its own TypeScript bounded note store, lexical index, explicit session capture and approval boundary against its existing session API. No Hermes source was copied, imported or executed, and Vell does not reuse Hermes's automatic prompt-memory behavior.
