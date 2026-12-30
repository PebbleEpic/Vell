# Repository dependency graph (0.9)

Vell now indexes bounded lexical file references in the selected workspace, reuses unchanged source entries, re-resolves their literal targets against each fresh file inventory, and traverses actual reverse edges for change impact. It does not execute imports, load package managers or run project configuration.

## Usage

- `/dependencies path/to/file.ts` inspects direct references and reverse dependents locally; `/impact path/to/file.ts` traverses reverse dependencies up to the UI's bounded depth.
- The native agent tool `repository_dependencies` accepts `{path, directory?, direction?, depth?, limit?}`. Directions are `dependencies`, `dependents`, `both` (default), and `impact`. Impact uses breadth-first traversal and includes the shortest discovered depth and the real reference that leads toward the queried file. Depth is 1–4; output limit is 1–100. The optional directory must contain the target and bounds inventory/reads. References leaving the scope are not resolved.
- Native agent use requires a read approval that describes source and path disclosure. The typed local TUI action shows data locally and does not transmit it to a provider.

## Evidence and supported lexical references

| Language | Supported candidates | Important limitations |
|---|---|---|
| JS / TS | Ordinary static ESM imports, side-effect imports, re-exports, bare syntactic `require()` and `import()` with one literal argument; relative files, extension and index candidates; TS source substitution for `.js`, `.mjs`, `.cjs` | Package aliases and absolute/bare imports are classified external, not resolved. Multiple plausible local candidates are ambiguous. Computed arguments are dynamic. Escaped or unsupported literals are not fabricated. No scope/shadowing analysis for `require`. |
| Python | `from .module import name` and `from . import a, b` including parent-relative and parenthesized imports | Absolute imports may be installed packages or local aliases, so are not resolved. Relative candidate existence is not a Python runtime resolution proof; imported attributes can differ from modules. |
| Rust | Top-level out-of-line `mod name;`, conventional `name.rs` or `name/mod.rs` | Inline module nesting, `#[path]` overrides, macro expansion, conditional compilation and `use` symbol resolution are not implemented. A candidate is not proof of an active compiled module. |

Every reported reference contains its actual source file and one-based line number. Resolved edges have a unique safe target in the current bounded inventory; ambiguous edges present candidates without fabricating a target. Other states distinguish `dynamic`, `external`, `unresolved`, `unsafe` and `unsupported`. Remote URL literal contents are omitted. Comments, ordinary strings, JS regex forms, templates and recognized JSX regions are excluded from token guesses; template/JSX interpolation bodies are intentionally opaque. JS lexical syntax can be ambiguous and unsupported or invalid source can be missed. There is no Tree-sitter, AST, semantic dependency resolution, compiler module resolution, symbol-level call hierarchy, or claim of completeness.

## Resource and cache controls

Maximum 2,000 files, 2,000 directories, 10,000 visited entries, depth 16, 2 MiB cumulative path metadata, 128 KiB per source, 8 MiB source reads per refresh, 128 references per file, 10,000 total references and 24 KiB edge output. The cache stores only bounded literal reference metadata, not whole source, and identity includes device/inode/mode/link-count/size/mtime/ctime. Unchanged source references are reused; destination additions/deletions/renames cause re-resolution even if importers were not edited. A cancelled traversal does not publish its partial cache. Scoped paths, hidden/protected paths, symlinks, hardlinks, unsafe traversal and oversized source are excluded under existing workspace rules. `stats.skipped` includes intentional exclusions; `truncated` marks bound/incompleteness conditions. Absence of a reported edge is not evidence of no dependency. As with the workspace index, concurrent filesystem updates are best-effort observed rather than a race-proof OS snapshot.

## Verification

`node --test engine/tests/dependency-graph.test.mjs`: 13/13 passed on Linux. The tests cover JS/TS syntax, lexical false-positive guards, dynamic references, ambiguous and unsafe candidates, reverse cycles/shortest depth, fresh destination re-resolution, same-size edited source with restored mtime, scope/link protection, Python/Rust candidates, output/read caps, approval and cancellation.

Controlled local fixture: `node benchmarks/scripts/dependency-graph-0.9.mjs` creates 1,000 files and 999 actual relative reference edges in a temporary workspace. Cold run: 641.717 ms / 1,000 source reads / 55,248 source bytes. Five warm runs: median 121.827 ms / zero source reads; a one-source edit took 114.388 ms / one source read / 54 bytes and changed the observed reverse impact. Raw JSON: `benchmarks/raw-results/dependency-graph-0.9.json`. This is a local filesystem/cache test, not a claim of model speed, token savings, or competing-agent performance.

Implementation is original Vell TypeScript, following the existing `repository-index.ts` workspace path and file identity discipline. Blood's reference graph separates proven and candidate edges; that design principle informed explicit lexical resolution statuses and reverse traversal. No upstream code or proprietary parser is copied into this module.

