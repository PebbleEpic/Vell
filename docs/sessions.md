# Session management

Session records are stored locally with an explicit version-1 JSON schema. A SHA-256-derived workspace directory keeps session IDs scoped to the configured workspace; the stored provider, model and endpoint identity hash remain attached to each conversation. Recovery still validates tool-call/result pairs and discards a dangling final tool batch, marking an interrupted session even if its journal cannot establish whether a pending action ran. Previously approved filesystem effects are not rolled back.

## API

The engine exposes these operations on a `Sessions` instance:

```ts
const store = await Sessions.open(workspace.root);
const sessions = await store.search("architecture", 30);
const renamed = await store.rename(sessions[0].id, "Architecture review");
const branched = await store.branch(renamed.id, "Refactor exploration");
const json = await store.exportJson(branched.id);
```

- `rename(id,title)` updates the title and timestamp, preserving the original saved record/history (including a pending batch for recovery/audit). Explicit titles must be nonempty, at most 200 UTF-16 units and 512 UTF-8 bytes, and contain no controls, Unicode format/bidi controls, line/paragraph separators or lone surrogates. Legacy/automatic titles are sanitized when displayed or saved.
- `branch(id,title?)` creates a new independent, random session UUID without modifying the original. It copies validated conversation history including completed historical tool reports, workspace/endpoint affinity and mode. It clears the plan and tool journal because those represent actions in the original execution. It retains an inherited interrupted flag. Unpaired requests are discarded; completed paired results are preserved. Branching copies conversation context, **not** filesystem state or effects; there is no replay, checkpoint restoration, undo or automatic rerun.
- `search(query,limit=30)` searches title substrings case-insensitively within the current workspace's bounded listing (at most 1,000 scanned directory entries and 200 compatible session records), sorts that retrieved set by updated timestamp, and returns 1–200 maximum results. An empty query matches every retrieved title.
- `exportJson(id)` reads and validates an existing record, returning its canonical version-1 JSON as text. Callers should write it only to an explicitly chosen local destination or stdout. Export does not modify the saved record and excludes unknown storage metadata, API-key/configuration properties and unknown nested metadata. It **intentionally retains the conversation**, which can itself contain sensitive tool output, user-entered secrets, model IDs and workspace paths. It is not a universal secret detector or redactor; review before sharing.

## Storage guards

- State subdirectory and target identity checked before operations. Session IDs must match lowercase UUID syntax, and loaded records must match the workspace and ID.
- Bounded, strict UTF-8 reads with a 2 MiB limit, final-component no-follow open where the OS supports it, regular file and nlink validation, repeated inode/device/size/mtime/ctime validation and state-directory substitution checks. Incompatible records are skipped by listing and search.
- Save serializes the known v1 record fields and excludes arbitrary top-level properties. Writes use a fresh random temporary file with mode 0600 (POSIX), flush before replacement, and remove the temporary file. First creation uses an exclusive hard-link publication to prevent overwrite; updating an existing file uses atomic rename after a stale-identity check.
- Same-process concurrent updates to the same session path are rejected rather than silently overwriting an in-flight update. Since 0.7, saved and loaded session objects carry an in-memory revision (SHA-256 of the exact record); save refuses a record changed since load or last successful save. Reopen before editing a stale record. Export and branch are bounded snapshots.

**Limitations:** storage is local unencrypted JSON, not a keychain, signed log, database, or OS sandbox. The portable filesystem is not an inter-process transaction; unrelated processes can race the final validation/rename boundary, so simultaneous processes can still race between the final check and atomic rename. Exclusive creation requires filesystem hard-link support. No native Windows test, secure deletion, import, encrypted backup or cross-process collaboration claim. Existing workspace permissions and path checks remain in force. Keep the state directory private.

## Verification

`npm run build` and `node --test tests/session-management.test.mjs tests/core.test.mjs` in the engine directory passed all 31 tests on Node 24 Linux. The 11 new tests cover durable rename and unchanged transcript, invalid titles, independent branch IDs and history, interrupted recovery, bounded workspace search, intentional transcript retention and exclusion of configuration metadata in export, symlink/hardlink guards, state-directory substitution, private creation, concurrent mutation, and dangling-batch interruption. All real state files are temporary test data.

## 0.7 context archives

See [context and recovery](context-recovery.md). Context archives retain the validated historical transcript, tool journal and plan, unlike an ordinary conversation branch. Archives are private local JSON records and do not restore files or replay tools.
