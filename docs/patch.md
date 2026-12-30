# Structured patches

Vell's structured patch engine prepares several exact fragment replacements in a single existing UTF-8 project file. All proposed modifications are shown before a write, then applied using the existing single-file atomic replacement path. It is not a multi-file transaction, fuzzy patch application, undo/redo system, or operating-system sandbox.

## Request

```json
{
  "path": "src/example.ts",
  "hunks": [
    {"old": "const retries = 2", "new": "const retries = 3"},
    {"old": "const timeout = 50", "new": "const timeout = 100"}
  ]
}
```

All fragments are matched against the **same original file**. Each nonempty old fragment must occur exactly once, even when matches overlap. Hunks must not overlap each other; adjacent hunks are permitted. A hunk cannot depend on previous hunks to create its match. A new fragment may be empty to remove text. No-op hunks and no-net-change results are rejected. Unrelated original text, valid UTF-8, LF/CRLF, and a missing terminal newline are preserved as supplied.

## Programmatic API and approval

```ts
import {preparePatch,commitPatch} from "./tools/patch.js";

const prepared = await preparePatch(workspace, request, signal);
const allowed = await approve(prepared.approval, signal);
if (allowed && !signal?.aborted) {
  await commitPatch(workspace, prepared, signal);
}
```

Preparation performs reads only; it returns immutable original and proposed text, source-ordered hunk records with one-based line/column positions (Unicode code points; end exclusive), a write-risk approval request, and a result summary. The preview uses complete JSON-quoted fragments so escaped CRLF, tab characters and trailing whitespace are inspectable, without guessing hunk boundaries from file contents. Approval must be performed by the caller; the engine does not impersonate a permission response. Never commit after denial. A prepared object cannot be forged through an equivalent JSON object or committed against a different Workspace instance. Commit is single-use and must reread/verify the captured byte-equivalent text and inode/timestamp identity immediately before handing off to Workspace.atomicWrite.

## Limits and security properties

- One existing file, 128 KiB maximum original and resulting text.
- 1–16 hunks, each old/new fragment limited to 8 KiB; entire escaped approval preview limited to 32 KiB. Oversized previews are rejected before permission is requested, never silently truncated.
- Workspace-relative safe paths only; traversal, denied secret paths, symbolic links, hard links and unlinked nonregular targets rejected using workspace checks plus bounded file descriptor reads.
- Strict UTF-8, no BOM (the existing workspace writer cannot preserve one), no lone UTF-16 surrogates, terminal controls, dangerous bidi overrides or bare CR.
- In-process structured commits to the same normalized path are serialized or rejected. A stale byte or identity change, including replacement with the same contents but a new inode, causes an error without performing the patch. No rollback by overwriting the user's edits.
- Cancellation is checked during preparation and immediately before the final write starts; a rename already underway cannot be cancelled or reversed safely.

**Limitation:** portable Workspace.atomicWrite validates and writes a same-directory temporary file, then renames it. This is a single-file atomic replacement, not a filesystem-wide compare-and-swap; an unrelated process or a different write tool can still race the last validation/rename boundary. Parent directory/link checks reduce but do not eliminate adversarial local filesystem races. There is no lock against external editors or other processes. Native Windows execution was not established in this Linux fixture run.

## Verification

From the engine directory:

```sh
npm run build
node --test tests/patch.test.mjs
```

The twelve tests passed on Node 24 (Linux): read-only preparation, explicit permit/deny caller behavior, exact approval detail, ambiguity/overlap/chaining rejection, adjacent hunks, Unicode/CRLF, bad encoding and controls, stale writes and inode replacement, bounds, forged or foreign preparation, cancellation, symlink swaps and concurrent structured commits. The programmatic tests use real temporary files, not simulated writes. Registry/UI integration is separately tested by the parent implementation.
