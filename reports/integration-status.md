# Integration status and audit evidence

This audit is a static source inventory and structural graph joined to observed build metadata. It is not an assertion that every line executed, every feature is complete, or no vulnerability exists.

- Executable roots: project launch/build wrappers, UI bundle entry and engine CLI; actual bundle inputs are read from generated esbuild metadata.
- Literal import/export graph: TypeScript AST processes JS/TS sources, records local targets, package declarations, type-only edges, unresolved imports and computed calls; strongly connected components include literal runtime edges only. Generated engine output maps back to its matching TypeScript path as an explicitly inferred compiler correspondence.
- Test paths: inventory entries identify tests whose literal dependency closure reaches the source (including generated compiler correspondence). That is candidate test evidence, not line/branch coverage. Final actual Node, PTY, build and security logs are authoritative for test execution outcomes.
- Every regular file in scope receives one role/provenance/action classification. Installed dependencies, tool caches, and designated evidence/output folders are explicitly excluded and counted; reports themselves are excluded to avoid recursive self-hashing. No symlinks are followed. Archive-original path/hash metadata is separate and private; release files must contain none.
- Python, shell, PowerShell, Blood, JSON, images, text assets and documentation are classified; the TypeScript AST graph does not claim full-language coverage of these file types.
- External packages are distinguished as declared/lockfile observed, builtins, undeclared, and unresolved. No module is imported or executed to produce static graph results.
- Dynamic import/require expressions, optional native helper subprocesses, platform-specific providers, tool executable discovery, plugin loading, lifecycle hooks and network dependencies require runtime evidence. A zero unresolved static-import result would not prove these are available or safe.
- New UI, authenticated provider, benchmark, native helper and Windows verification claims require candidate-specific evidence. Final Linux candidate logs `evidence/final-node22.txt` and `evidence/final-node24.txt` each record 391/391 passing tests; `tests/production-acceptance.py` executed create, understand and refactor fixture tasks successfully (retained local final evidence). The public Ink UI has separate PTY suites and real terminal captures. These private working evidence files are excluded from the release archive; reproducible tests and summary reports are included according to the package allowlist. Native Windows/macOS and real account inference are not established by those checks.

Run the scanner after final clean build and package filtering. See `file-inventory.json`, `dependency-graph.json`, and `unused-code.md` for generated evidence and unresolved items. The final archive manifest should be matched against classified regular files and explicitly listed exclusions/derived audit reports.

<!-- AUDIT-SNAPSHOT-BEGIN -->
## Measured static snapshot

Project package: `@vell/cli`, version `0.2.0`. Parser: TypeScript 5.9.3.

| Evidence | Count |
|---|---:|
| Regular files classified | 630 / 630 |
| TypeScript/JavaScript AST source files | 261 |
| AST syntax diagnostics | 0 |
| Unresolved/undeclared literal import candidates | 0 |
| Computed require/import sites | 13 |
| Literal runtime import SCC cycles | 0 |
| Actual local UI bundle input files (build metadata) | 16 |
| Runtime-reachable source files | 148 |
| Runtime source with candidate literal test path | 125 / 148 |
| Type-only contracts | 2 |
| Unproven/other-role review queue | 6 |
| Known archived-original full-file/path matches | not compared |
| Archived-original inputs named by build metadata | not compared |

Source-package allowlist snapshot: **401 classified regular files + 16 derived audit/report paths = 417 candidate paths**; 0 unclassified candidate paths. 229 other working-tree regular files are classified but not selected. Review/package hashes are generated separately after these reports; report paths are explicitly excluded from self-hashing.

| Lockfile | Package records | Required missing runtime declaration edges |
|---|---:|---:|
| `engine/package-lock.json` | 3 | 0 |
| `package-lock.json` | 76 | 0 |
| `tests/visual-renderer/package-lock.json` | 22 | 0 |

The lock declaration closure includes optional/platform definitions and is not an installed module execution trace. Candidate test links are structural evidence; actual integration, PTY, build and platform verification remain separate. Excluded directories are counted in `file-inventory.json`, including evidence/report/cache files observed before report regeneration.
<!-- AUDIT-SNAPSHOT-END -->
