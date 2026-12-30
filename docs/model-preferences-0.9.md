# Persistent native model preferences

Vell 0.9 saves **user choices**, not model access or authenticated account state. Provider catalogue entries remain in the existing bounded in-memory catalogue; prices, reasoning capability, tool/image support, and account entitlement are not inferred from a saved preference.

## Use

- Open the model picker with `/model`. Select a catalogued or exact manually chosen model. Favorites and recent choices are matched only within the selected provider and endpoint.
- Press **Ctrl+F** on a model to toggle its favorite status. Favoriting does not launch inference or change the active model.
- Press **Ctrl+G** on a model to explicitly save it as the working project's default. The current model is not automatically switched by that action.
- `/model-default` saves the selected model for that project; `/model-default clear` removes the default.
- Restarting Vell preserves favorite ordering and recent-model ordering. The active model is never inferred from recency alone.
- On startup, a project default is considered only if there is no explicit `--model` or `VELL_MODEL`, and it must match the selected/configured provider and the exact endpoint identity. An explicit provider mismatch, changed custom endpoint, unavailable credentials, unsupported setup or resumed existing session prevents that default from silently changing the active model. The stored endpoint hash is not sufficient to reconstruct or switch an endpoint.
- `--no-save` keeps preferences only in memory for the current CLI process; existing disk preferences are not read or changed.

Headless commands:

```powershell
.\vell.cmd models favorites
.\vell.cmd models recent
.\vell.cmd models default
.\vell.cmd models default clear
.\vell.cmd --provider openai --model gpt-4o models favorites toggle
.\vell.cmd --provider openai --model gpt-4o models default set
```

The two mutations requiring a model use an existing explicit native configuration. Read/clear commands need no configured provider or credential. These operations neither call model APIs nor prove an account has model access. The technical headless listing prints a short endpoint hash prefix to distinguish otherwise similar preferences; no actual endpoint URL is recovered or displayed. Favorites are not a model routing system.

## Identity and private local state

Storage defaults to the user-owned `~/.vell/state/model-preferences.v1.json` (or user-selected `VELL_STATE_DIR`). The versioned document contains:

- Up to 50 explicit favorites. Adding a 51st requires removing one first.
- Up to 24 distinct recent model selections, newest selection first, automatically dropping the oldest past the cap. These are selections, **not measured inference successes**.
- Up to 128 explicit per-project defaults keyed by the SHA-256 of absolute canonical workspace path. Creating another requires clearing an existing default.
- A total 256 KiB byte limit.

Each entry has only the native provider name, SHA-256 identity of canonical endpoint URL and exact model identifier. No endpoint URL, raw workspace path, API key, auth token, provider client, user chat contents, entitlement, price, tool capability, or arbitrary config is serialized. Exact tuple matching prevents confusing identically named models on different custom endpoints. Hashes are identity keys, **not encryption** or authentication. Model identifiers may themselves be private names: only supply legitimate model IDs, never API keys or secrets. Obvious credential-looking IDs are rejected without reading credential sources.

This store is a separate implementation from session persistence and does not use repository configuration to discover a default. It checks stable directory/file identities, rejects symlinks and hardlinks to preference files, bounds read bytes, validates strict UTF-8/JSON and known schema/field types, and creates files mode `0600` on POSIX. Existing state files with group/other permissions are rejected on POSIX; a state directory must be owner-controlled and not group/other writable. Windows ACL privacy is not verified or claimed by POSIX mode checks.

Writes use a private same-directory temporary file and sync before atomic publication/replacement. Each transaction reloads latest disk state under an exclusive writer lock, so simultaneous cooperating Vell processes do not overwrite stale snapshots. Readers check file identity before/after read and retry bounded transient replacements; malicious/corrupt state is never read as preference data or silently overwritten. The initial exclusive hard-link publication can momentarily produce two links; readers retry, and a confirmed persistent hardlink is rejected. A no-op recency update does not rewrite the data file. Preference snapshots are detached copies. Concurrent UI instances reload on mutation or explicit refresh; no background watcher/network call.

A fully published ordinary lock can be recovered after its age exceeds 30 seconds and the original PID is confirmed nonexistent with signal zero (existence check, **not a process kill**). Recovery attempts themselves are serialized by a second exclusive lock so concurrent recoverers cannot remove a new writer's lock. A malformed lock, live/unknown-owner lock, or interrupted hard-link/recovery acquisition is left untouched rather than guessed. If these exceptional states persist, first close all Vell processes, verify the named preference lock/temporary artifacts in the private state directory, and clean up only the confirmed orphaned preference artifacts. The store intentionally fails safely instead of attempting arbitrary cleanup or deleting project data. This is portable advisory coordination for cooperating Vell processes, not kernel-enforced exclusion against another same-user process actively altering state. Native Windows/multiple-filesystem behavior and crash durability through OS power loss are not verified.

The preference backend reads no credential values. Normal CLI startup may load its own configured provider key independently to connect, and existing provider catalogue code may maintain its separate request identity; preference state imports neither credentials nor that catalogue payload. This feature does not grant access, execute remote actions, or send repo content to another provider.

## Source inspection and architecture justification

No original inactive source or third-party provider/auth implementation was copied in this lane. The new local TypeScript persistence implementation is independently written from observed interaction/storage patterns.

| Source | Actual inspected path / behavior | Vell 0.9 adaptation |
|---|---|---|
| [OpenCode, pinned 1e7bf77](https://github.com/anomalyco/opencode/tree/1e7bf77ac1da756c0fe261b2cff316e0466bdcc1), MIT | [`packages/tui/src/model-preference.ts:45–65`](https://github.com/anomalyco/opencode/blob/1e7bf77ac1da756c0fe261b2cff316e0466bdcc1/packages/tui/src/model-preference.ts#L45-L65) identity/dedup/recency; [103–149](https://github.com/anomalyco/opencode/blob/1e7bf77ac1da756c0fe261b2cff316e0466bdcc1/packages/tui/src/model-preference.ts#L103-L149) serialized locks and atomic persistence; [`dialog-model.tsx:177–225`](https://github.com/anomalyco/opencode/blob/1e7bf77ac1da756c0fe261b2cff316e0466bdcc1/packages/tui/src/component/dialog-model.tsx#L177-L225) favorite/recent group dedup. | Vell adds hashed endpoint identity and project-local explicit default; rejects malformed private state rather than replacing it with an empty document. No dependency on OpenCode Flock, watcher or UI. |
| [T3 Code, pinned 4de76bf](https://github.com/pingdotgg/t3code/tree/4de76bffda40029beea14a3949a310d42b345341), MIT | [`packages/shared/src/serverSettings.ts:518–535`](https://github.com/pingdotgg/t3code/blob/4de76bffda40029beea14a3949a310d42b345341/packages/shared/src/serverSettings.ts#L518-L535) apply scoped preference changes; [`apps/web/src/hooks/useSettings.ts:481–525`](https://github.com/pingdotgg/t3code/blob/4de76bffda40029beea14a3949a310d42b345341/apps/web/src/hooks/useSettings.ts#L481-L525) acknowledgement and pending favorite choice by environment/provider/model. | Scoped explicit local edits with actual save acknowledgement; no foreign account store or credentials bridge. |

Exact old reference provenance/license checks are in [research-0.8.md](research-0.8.md). There is no new upstream-derived implementation or original active module count claim from this lane.

## Active integration and evidence

- Backend: `engine/src/core/model-preferences.ts`.
- Headless explicit commands: `engine/src/cli/model-preferences-command.ts`, dispatched by existing CLI entry.
- TUI preference initialization/controls and startup default: `src/vell/main.tsx` and `src/vell/ui.tsx`.
- Tests: `engine/tests/model-preferences.test.mjs` exercises real temporary state, restart, provider/endpoint isolation, project scoping, ordering, detached snapshots, strict malformed/relink/path guard tests, no-save isolation, concurrent writers in six genuine separate Node CLI runtime processes, stale-lock coordination, and headless preference commands with a credential accessor that throws if read. No live account authorization, external provider inference or native Windows is asserted.
