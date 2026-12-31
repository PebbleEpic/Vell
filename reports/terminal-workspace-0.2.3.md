# Vell 0.2.3 — Terminal Workspace

## Scope and provenance

Continuation of the reviewed 0.2.2 release
(source SHA-256 `355cd64536c5dc8a0bbd8a6de53614d29ad39b6f0af246e6b7f56df5dc8583fc`).
The public [OpenCode terminal manual](https://opencode.ai/docs/cli/tui/)
was used as an interaction reference. No upstream implementation or private
source archive was imported. All new UI and test modules were authored
for Vell, with existing public MIT Ink and current locked dependencies.
No dependency was added.

Meaningful diff against the verified public 0.2.2 publication tree:
799 added and 90 removed source/test lines, through the base interface
change; documentation, screenshots, generated release review and dependency
metadata are excluded. This is below the user's 2,500-line minor threshold.

## Behavior

- Adaptive rail uses an explicit cell allocation, maximum 36 columns. The
  transcript, Markdown, composer and live operation display use the same
  width budget. Approvals get full width. Actual provider receipts are
  separate from local context estimates; managed context is opaque.
- Searchable command palette uses the existing visible command registry.
  It returns an undoable draft only. Keyboard and mouse selection cannot
  execute the command or accept a separate approval.
- Three-second leader key with explicit single-letter actions. Old
  shortcuts remain available and the leader doesn't run during approval.
- Compact searchable lists include exact model IDs, paths, and metadata.
  Click highlights via measured Ink layout, never implicitly submits.
- Numbered code panels, grapheme-aware wrapping, source-accurate tab stops,
  high-contrast monochrome diffs and static redacted link rendering.
- Session rail highlights actual visible tool/worker activity, not fake
  reasoning or made-up usage. Saved history switches without replay.

## Local development verification

Node 24.24.0 / Linux: 949 of 949 development tests passed (including
optional installed Codex parser-only compatibility). New pure tests checked
layout cell accounting across 32,964 width/height/visibility combinations,
leader grammar, palette ranking, sidebar row bounds and provider scope,
and code panel Unicode, tabs, line numbering and literal diff preservation.

Real launcher PTY checks completed: new workspace (including actual
mouse highlighting then explicit keyboard draft selection, no provider
request), nested Markdown and session restoration, code/diff/redaction
with CJK and narrow terminal, full Code/Auto/Plan and reviewed file-change
workflow, NO_COLOR fallback, deep transcript scroll. Actual local model
protocol fixtures were deterministic, not authenticated inference.
A wide 132×38 snapshot was replayed through xterm in real Chromium;
layout, composer gutter, code panel, context receipt and activity visually
inspected. The narrow 60×28 frame has no rail. No generated mockups.

The release pipeline separately repeats the complete locked install,
isolated build, unit tests, coding acceptance, existing provider/worker
PTY scenarios, and new terminal workspace PTY. Platform installers are
verified by CI. These checks do not establish native execution on the
user's PC or authenticated model access.

No competitive model-quality, token, or rendering-performance claim.
