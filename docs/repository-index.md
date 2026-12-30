# Repository index

The index provides bounded, incremental filename and candidate declaration discovery in the active workspace. It is not a parser, language server, embedding index, or semantic reference graph. Use results to locate likely files and then inspect the source. Heuristic matches can be incomplete or false positives (e.g. strings, multiline declarations, unusual formatting, inactive code).

## Interface

~~~ts
const index = new RepositoryIndex(workspace);
const result = await index.search({
  query: "parseConfig",
  directory: ".",
  kind: "all", // file | symbol | all
  limit: 40,
}, signal);
~~~

Results contain exact workspace-relative filenames and candidate declaration names, kinds and 1-based lines. The query is a case-insensitive literal substring (no user-controlled regex). Exact names and basenames rank before prefixes, then substrings, followed by stable path/line ordering. Qualified names are not inferred. Unknown extensions remain discoverable by filename only. Candidate patterns cover common declaration syntax in JavaScript/TypeScript, Rust, Python, Go, C/C++, C#, Java, Swift, Kotlin, shell, SQL, Lua/Luau and PowerShell.

Every query enumerates the selected directory using the same `Workspace` validation as ordinary file tools. Symbol queries verify regular-file metadata before and after reading, and reuse bounded in-memory symbol entries only while device, inode, mode, link count, size, modification time and change time remain identical. Edits, deletion, renames and replacements are rediscovered. The cache never stores source text, persists no files, and successful searches replace it with entries for the current scope. Stat identity is an optimization, not an adversarial content-integrity guarantee. A fresh file read is still required before making edits. A filename-only query performs no content reads and leaves the symbol cache unchanged.

The content budget applies to new reads each search, rather than charging retained metadata and names again. A second successful query can therefore finish indexing unchanged files after the first budget-limited query. Result ordering is deterministic over the files actually examined; a bounded, partially scanned directory cannot promise its results include every matching entry.

## Limits and safeguards

- At most 10,000 directory entries visited, 2,000 indexed files, 2,000 queued directories, depth 16.
- At most 8 MiB of newly requested file payloads per traversal; 128 KiB per candidate source.
- At most 128 declarations per file, 10,000 declarations across a search, 100 returned hits, 24 KiB encoded result hits.
- Existing Workspace path validation excludes its denied hidden, credential and dependency paths, dangerous names and outside paths. Non-regular and hardlinked files are excluded; symlink directory/file entries are not followed. Unknown secrets in ordinarily named source can still contain sensitive information. Do not treat the path filter as content redaction.
- Cancellation checked throughout traversal and between I/O operations; asynchronous I/O already started may complete. Cancelled searches do not commit their temporary caches.
- Safety uses the existing Workspace read and traversal controls, not an OS sandbox or race-proof filesystem confinement. Do not run against adversarially mutating filesystem trees.

Output metadata: `visited` is raw directory entries examined; `files` is validated regular paths encountered, including non-code files; `reused` and `read` count candidate file entries reused and newly decoded, respectively; `bytesRead` counts newly decoded UTF-8 payload bytes (excluding an optional UTF-8 BOM); `skipped` counts excluded or unreadable entries; `symbols` counts candidate declarations in the bounded index. `stats.truncated` indicates incomplete traversal or content coverage; the top-level `truncated` also includes omitted results due to hit or result-size limits. It does not indicate all possible language declarations were found.

## Verification

The deterministic tests use temporary repositories, verify exact candidate/path ordering and zero warm content reads, edit a same-size file while restoring mtime, rename and remove files, reject traversal and special path types, test secret path names, skip invalid and oversized text, exercise the symbol/result and read budgets, and cancel a refresh while a file read is in progress.
