# Unused-code and reachability review

No source is deemed dead, insecure, or safe to delete solely because it is absent from a static import traversal. Dynamic entrypoints, development tools, platform-specific modules, subprocess entrypoints, optional providers, generated output, and externally invoked command scripts may have zero inbound static imports while still being necessary.

The previous private archive was retained only in private history and its public distribution was not verified. All 1,902 archived-original source paths are intentionally excluded from the production candidate, independent of reachability. The clean candidate's remaining source is analyzed from CLI roots, actual bundle input metadata and test roots; unresolved imports, computed calls and test-only paths are explicit review queues. See the generated file inventory and dependency graph for the complete path-level classification.

Recommended action: keep verified active modules, retain applicable tests and reproducible build tools, manually inspect unproven reachability before removal, and re-run clean builds and targeted tests after each change. Remove stale historical materials from the public candidate rather than implying they represent current-runtime evidence. A scope classification is not a recommendation to delete user data.

<!-- AUDIT-SNAPSHOT-BEGIN -->
## Measured reachability review

Unproven/other-role review queue: **5 files**. No automatic removal recommendation.
- `BUILD-PROVENANCE.json` — other-reviewed-needed; inspect role and redistribution rights
- `DEPENDENCY-LOCK.json` — other-reviewed-needed; inspect role and redistribution rights
- `install.cmd` — other-reviewed-needed; inspect role and redistribution rights
- `release-review.json` — other-reviewed-needed; inspect role and redistribution rights
- `SBOM.cdx.json` — other-reviewed-needed; inspect role and redistribution rights

Type-only contracts (not runtime dead code):
- `engine/src/core/types.ts`
- `engine/src/external/types.ts`

Explicit smoke/build entries remain available even when absent from normal runtime imports:
- `src/vell/smoke.tsx`

Computed dependency call sites (6):
- `engine/src/core/token-context.ts:193` — require
- `engine/tests/token-context.test.mjs:162` — require
- `scripts/audit-production.cjs:10` — require
- `tests/source-bridge.test.mjs:11` — dynamic-import
- `tests/terminal-input.test.mjs:5` — dynamic-import
- `tests/ui08-model.test.mjs:4` — dynamic-import

Local/undeclared import review queue (0):

Runtime SCC count: 0. Type-only and dynamically computed edges are excluded. A missing candidate literal test link is not equivalent to uncovered code because the terminal and command entrypoints are also exercised by executable/PTY tests.

Runtime source with no literal test path detected:
- `engine/src/cli/brief-command.ts`
- `engine/src/cli/compare-command.ts`
- `engine/src/cli/external-command.ts`
- `engine/src/cli/goal-command.ts`
- `engine/src/cli/main.ts`
- `engine/src/cli/operator-command.ts`
- `engine/src/cli/team-command.ts`
- `engine/src/core/stream-activity.ts`
- `engine/src/ui/terminal.ts`
- `src/vell/change-view.ts`
- `src/vell/context-panel.tsx`
- `src/vell/ink-adapter.tsx`
- `src/vell/live-progress.tsx`
- `src/vell/main.tsx`
- `src/vell/markdown.tsx`
- `src/vell/motion.tsx`
- `src/vell/presentation.tsx`
- `src/vell/review.tsx`
- `src/vell/source-bridge.ts`
- `src/vell/terminal-input.ts`
- `src/vell/tool-inspector.tsx`
- `src/vell/ui-model.ts`
- `src/vell/ui.tsx`
<!-- AUDIT-SNAPSHOT-END -->
