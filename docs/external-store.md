# External executable configuration and run history

Vell stores explicit user trust decisions for external executables and bounded run history in a versioned local JSON store. It has no external-provider credential field, token loader, OAuth cache, authentication database or implicit project configuration discovery. Authentication is the external tool's own supported workflow; no authentication bypass is provided.

## Configuration and scope

Default directory: `~/.vell/external` (override with an explicit absolute `VELL_EXTERNAL_STATE_DIR`). The store rejects state directories inside the active canonical workspace, including paths through existing symlinked ancestors, before creating them.

Programmatic API:

```ts
const store = await ExternalStore.open(workspace.root);
await store.setExecutable("codex", "/usr/local/bin/codex"); // explicit user action
const entries = await store.listExecutables();
const configured = await store.getExecutable("codex");
await store.removeExecutable("codex"); // explicit user action
```

The one global `executables.json` configuration contains schema version 1 and at most one entry per supported adapter (`codex`, `claude`), with provider name, canonical absolute executable path, and configured timestamp only. There are no command arguments, environment assignments, credential fields, account IDs, or token-file paths. Invalid/unknown fields fail closed. Provider config is shared across workspaces; run histories are separate.

Adding a path requires an explicit user-set absolute path. The store resolves a symlink once at add time, then verifies a canonical regular executable with OS execute access each time it is retrieved. On POSIX, this allows actual executable programs and shebang scripts. On Windows, only an actual `.exe` is accepted; shell wrappers (`.cmd`, `.bat`) are not. The external adapter is responsible for argument handling and no-shell launch. State/config reads never launch executables or perform provider requests. A path validation is not a software publisher signature, malware scan, or binary integrity pin. Configure a known vendor-installed executable outside mutable repositories; user or local process replacement at the same canonical path can change the executable. An executable replaced by a symlink to another path is rejected.

## Run records

```ts
const run = await store.startRun("codex");
// Only explicitly user-authorized prompt and sanitized summaries/events:
await store.appendRun(run.id, {kind: "user", text: "Explain the project"});
await store.appendRun(run.id, {kind: "assistant", text: verifiedSummary});
// Status from the real subprocess/adapter; completed requires actual zero exit.
await store.finishRun(run.id, "completed", 0);
const history = await store.listRuns(30);
const saved = await store.loadRun(run.id);
```

Use `failed` or `cancelled` for real failures, launch errors or cancellations. A known nonzero exit code or null when unavailable may be attached to a failed/cancelled record. Terminal records cannot be edited or reused for execution. Each record has a distinct random UUID, canonical workspace, provider, creation/update/finish timestamps, status, transcript and truncation metadata. The workspace path hashes to its own history directory. Records are never replayed.

A running record belonging to an earlier or different process is exposed as historical `interrupted`, with no invented completion timestamp or exit code. Merely opening/reading this record makes **no** changes to its on-disk content, invokes no subprocess, and cannot append or resume it. The store tracks process ownership in memory; it does not prove that a different process is dead or coordinate a live run across processes.

Transcript entries accept only kind and text. The library can store `user`, `assistant`, `event`, `stdout`, or `stderr` entries, but the managed caller should submit sanitized summaries/events and explicitly requested prompt text only. Do not store raw auth/debug output, credentials, configuration dumps, or full subprocess environments. This storage is **unencrypted local conversation data**, not a credential vault or universal secret detector. A prompt or model summary can itself contain sensitive material; callers control what is stored and can disable run persistence. Review before export or sharing.

Resource bounds:

- 32 KiB configuration file; 2 MiB maximum individual run record.
- 512 transcript entries, 16 KiB per entry, 256 KiB total transcript UTF-8 text.
- UTF-8 truncation preserves whole code points; omitted bytes are counted and truncation explicitly marked.
- At most 1,000 scanned entries and 200 compatible records per listing; the retrieved set is sorted by update time.
- Same-process FIFO for each record/config file, including multiple concurrent stdout/event updates, with at most 128 pending operations per file. Overload fails rather than building an unbounded queue.
- There is no automatic destructive deletion of past runs; directory-wide lifetime storage is not capped.

## Storage safety and limits

POSIX directories must be privately owned by the current user, mode 0700 or stricter; regular state files must be mode 0600 or stricter. No-follow open where supported, bounds, strict UTF-8 JSON decoding, path/record identity checks and symlink/hardlink rejection protect state reads. Writes use a fresh random private temporary file in the state directory, flush before publication, verify the existing record identity again, then use an exclusive hard-link publication for a new record or atomic rename for an update. Concurrent in-process operations are serialized. A replaced state directory is rejected. Malformed JSON is reported without echoing its content.

Portable filesystem checks do not provide an inter-process transaction, an OS sandbox or a race-proof namespace. External processes can race the final rename or alter an executable between validation and launch; another process holding old state may later attempt an update. First creation requires hard-link support. Windows ACL/effective execution validation was not tested on a native Windows host, so POSIX permission and Linux symlink checks should not be represented as Windows security verification.

## Verification

`node --test tests/external-store.test.mjs` passed all **12 tests** on the Linux Node 24 host after compiling the store with the engine's strict TypeScript settings. Tests use regular temporary files and a real shebang fixture; they cover explicit global add/remove and no project-config discovery, executable validation and substitution, state confinement/private modes, concurrent updates, actual run records and terminal transitions, workspace isolation, an independently launched Node process leaving a running record interrupted on recovery, UTF-8 truncation/counters, symlink/hardlink attacks, and unknown metadata rejection. They neither inspect authentication caches nor make live provider requests.
