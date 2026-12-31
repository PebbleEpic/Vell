# Appearance

The **Ember** theme is Vell's default after 0.2.4. Its dark navy surfaces
are deliberately differentiated: canvas, sidebar, code panel, input
field, selected rows. Copper identifies controls and mode, blue indicates
links and active tools, green/red denote actual successful/failed
operations, and code tokens have distinct readable colors. Fjord, Iris
and Graphite change these consistent semantic roles rather than just
one accent.

- `/theme`: browse themes with actual palette swatches.
- `/theme ember`, `/theme fjord`, `/theme iris`, `/theme graphite`: apply
  an explicit choice.
- Ctrl+X then T: open the theme picker while idle.
- Click the current theme in a wide terminal header to open the picker.
  The two-row header shows the current workspace/branch and session title
  beside the folded V. Existing Commands and Sessions controls remain.
  In the picker, a mouse click highlights; Enter applies.

Switching changes the visual tree, not the active provider, conversation
history or the user input draft. It returns the transcript to live view.
No prompt is sent, external app launched, or tool approved by selecting
a theme. Appearance choices are disabled during a pending approval or
active inference.

The user preference file is `appearance.v1.json` beneath the normal
user state directory, or a user-supplied absolute `VELL_STATE_DIR`.
It contains only a schema version and one of four allowed theme names.
Missing preferences do not write anything at startup. A valid choice is
saved by atomic replacement; unsafe, corrupt, oversized or linked state
is rejected rather than silently overwritten. If saving fails, Vell
continues with the user's temporary selection and reports the failure.
`--no-save` suppresses reading and writing appearance state.
`VELL_THEME` is an environment override at launch; invalid choices fall
back to a valid saved preference or Ember. The application does not write
to a terminal emulator's settings or project files.

Code highlighting is an independently authored, bounded lexical pass,
not an AST parser or compiler. It recognizes JS/TS, Python, Rust, common
C-like languages, shell and JSON fences. It does not execute code, fetch
resources, or remove text. Unknown, over-budget or unsuitable fences
remain plain. In `NO_COLOR` or dumb terminals it skips lexical decoration.
The public launcher normalizes a user's explicit no-color preference
before loading Ink. Literal diff markers and textual status remain visible.
Full validation used Linux PTYs with local deterministic model fixtures.
