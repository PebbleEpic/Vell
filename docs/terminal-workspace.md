# Terminal workspace

Vell 0.2.3 is an independent terminal interface using the existing public
Ink engine. Its design reference is [OpenCode's documented terminal
workflow](https://opencode.ai/docs/cli/tui/), not a source-code import.
All new presentation logic is Vell-owned; no new packages were added.

## Navigation

| Shortcut | Action |
| --- | --- |
| Ctrl+X then P, or /palette | Filter visible local commands by name or help text |
| Ctrl+X then B, or /sidebar | Toggle session rail for the current process |
| Ctrl+X then L, or Ctrl+S | Browse saved sessions / managed turns |
| Ctrl+X then N | Insert /new into the composer, never execute it |
| Ctrl+X then F, or Ctrl+P | Find project files |
| Ctrl+X then K, or Ctrl+K | Context details |
| Ctrl+X then O, or Ctrl+O | Tool activity |
| Ctrl+R | Recall previous prompts |
| PgUp/PgDn | Transcript scroll |
| Ctrl+E (empty draft) | Return to live transcript |
| Ctrl+U / Ctrl+Y | Undo / redo input changes |

The leader waits for a single letter for at most three seconds. Escape
cancels it. Unknown keys keep their normal behavior. The command palette
always inserts a draft and restores the previous one through input undo.
Press Enter in the composer to dispatch a reviewed command; approvals
remain exactly the same. Mouse click on a picker highlights a row only.
The visible header Commands and Sessions controls open local pickers.
No mouse action accepts a review or submits a prompt.

The optional rail appears at 116+ columns and 27+ rows. Narrow terminals
and approvals use the full chat width. Toggling the rail is in-process,
not saved to disk. The rail displays observed local activity and actual
visible tool/worker metadata. It does not imply that an inactive provider
is authenticated or that older tools are still running. Managed providers
own their internal context windows. Native context numbers are local
estimates even where tokenization is available; received usage is a
separate last-provider-report value. No costs or hidden reasoning are
fabricated.

Code panels use restrained monochrome surfaces, line numbers only when
there is enough room, grapheme-aware wrapping, semantic diff signs and
safe static link rendering. Link targets with recognizable credentials
are not displayed. This is not a universal secret-detection guarantee;
literal source snippets can still contain sensitive text.

## Scope

This is a UI and navigation patch. It keeps existing provider, model,
permission, context, session and mixed-provider swarm semantics. Existing
managed worker turns remain bounded tasks rather than persistent native
session tabs. The application does not bypass provider authentication,
access limits or tool approvals.
