# Vell 0.2.4 — Appearance

Continuation of verified Vell 0.2.3, source SHA-256
`9516819743209753179dcc13468362ea5baad89ff0408e670ccc34552364a9ef`.
The user disliked the flat monochrome look; this patch retains the
functional UI and adds a different, more expressive visual system rather
than importing a UI or branding package.

- Four independent theme token sets, Ember default. Semantic accents
  distinguish prompts, commands, adapter/tool activity, review outcomes,
  context warnings, inline code and syntax. Canvas, sidebar, selection
  and composer are separate surfaces. The animated V remains.
- Theme picker with swatches and a wide-terminal header entry; Ctrl+X T,
  slash commands, local persistent state. Existing drafts and provider
  sessions remain in place. Bounded private settings file with strict enum,
  no read-time write, atomic replacement and no-save behavior.
- Lossless display-only lexical color for six common language families.
  Grapheme-aware wrapping, tabs and redacted autolinks preserved. Unknown
  language, oversized blocks and over-budget messages use literal fallback.
  No downloads, plugins or dependencies added.
- NO_COLOR and TERM=dumb now reach Ink's color detector via an early
  process-local opt-out; semantic text/status markings remain. A mouse
  affordance is not advertised if mouse reporting is disabled.

Changed source/test lines against verified 0.2.3 publication tree:
914 additions + 93 deletions (1007), 24 code files; docs and generated
release metadata excluded. Patch version under the requested threshold.

## Local verification

Linux, Node 24.24.0. 970 of 970 native-development tests passed including
the optional installed Codex parser-only probe. New palette contrast tests
require a 4.5:1 minimum for meaningful text on all relevant surfaces.
Appearance storage tests cover privacy, no-save, malformed/oversized
state, symlink/linked cases, atomic concurrent replacement and user-state
scoping. Lexical tests cover syntax classes, multiline context, wrapping,
literal fallback and bounded work.

Actual Vell launcher PTY test switched between four live themes,
preserved the current transcript, unsent draft and underlying source
bytes, restarted to verify the last stored preference, verified the
environment override / no-save isolation, and confirmed no-color
output. The optional visual capture path also clicks the actual theme
header control using rendered terminal coordinates. Only the two deterministic local tool fixture requests were
sent, with no provider requests on selection. Real terminal captures
were replayed in xterm/Chromium and visually inspected for Ember, Fjord,
Iris, Graphite, the appearance picker and narrow layout. Additional actual
launcher PTY tests checked five lexical roles plus both diff signs as
distinct foreground colors, NO_COLOR default foreground, CJK, line
numbers, resizing and link redaction.

The production release gate repeats the isolated locked build, all tests,
local coding acceptance, existing tool/managed/chat terminal regressions,
new theme PTY, engine coverage and runtime smoke. The hosted model
accounts, native user's Windows hardware and macOS were not exercised
locally. No claim of model intelligence, speed or competitive parity.
