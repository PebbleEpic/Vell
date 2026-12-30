# Vell 0.10 development-preview terminal integration coverage (functional basis of 0.0.1)

## Independent source boundary
The app no longer needs the archived source renderer, Yoga port, private service adapters, style components, filename index or history utilities. `src/vell/ink-adapter.tsx` is a first-party React façade over public Ink 6.6.0. The package was fetched through the official public npm registry, its packaged MIT notice inspected, and installed with lifecycle scripts disabled. First-party source uses React 19.3.1, Ink 6.6.0, marked 18.4.5, string-width 8.1.0 and esbuild 0.28.2, all exact direct dependency versions. Public package notices remain applicable. Root lockfile integrity metadata covers every non-optional package: 50 entries, declared licenses MIT, ISC, or MIT OR CC0-1.0. Only esbuild declared an install script in the non-optional dependency subset; installation ran with scripts disabled. This is not a complete supply-chain security assessment.

The build enforces its own source boundary; relative imports from outside `src/vell/` fail, and the generated esbuild input manifest is checked again at completion. Main bundle has 12 first-party source inputs, with public packages externalized and engine references resolving through the internal `@vell/engine/` build alias. The runtime does require the locked public packages installed. The original archive is unnecessary to build and run.

## Real coverage

| Area | Verification |
| --- | --- |
| Startup, shell and palette | Real local Linux PTY entrypoint, animated faceted V, dark charcoal user prompt, neutral assistant, inverse cursor, no-color and narrow terminal fallback. |
| Context and approvals | `tests/vell08-ui.py` actual Code/Auto/Plan, rejected Bypass, approved file edit, keyboard tool inspector, split/unified diff, context panel, fuzzy model switch with retained conversation, Git-aware status, checkpoint undo/redo, narrow layout; no-color baseline. |
| Large output scrolling | `tests/production-scroll.py` real 40-paragraph local model result; effective terminal frame verified paragraph 40 visible and paragraph 1 clipped at tail, paragraph 1 visible and 40 clipped after PgUp, then Ctrl+E bottom, and narrow context-page navigation. |
| File finder and context references | `tests/vell09-files.py` actual first-party fuzzy nested filename search, no implicit read/send, approved and denied attachment, exact request context, history recall, spaced path quote, draft cancel, narrow layout. |
| Preference management | `tests/vell09-preferences.py` actual favorites and project default persist across restart, no key/endpoint URL saved. |
| Managed external bridge | `tests/managed-tui.py` actual selected local fixture executable, denial does not launch, approved fixture launches, no native provider dependency. |
| Workflow integration | `tests/vell09-workflows.py` actual terminal dependencies inspector, reviewed npm test, approved read-only reviewer, imported durable DAG, actual independent approved check and persisted completed goal. |
| Independent UI utilities | Node test suite: 21/21 pass, including input grammar, bounded ring, Unicode label truncation, exact diff and file finder. |

Screenshot evidence was produced by replaying actual captured terminal bytes in xterm, not drawing the Vell UI in HTML. The screenshots retain original terminal output and local-fixture labels. Captures made before the final 0.10.0 version bump are previous-build verification evidence, not release screenshots.

## Command/input audit and known limits

- Visible local command help reflects native dispatch, which invokes real engine operations. Managed sessions explicitly refuse native-only commands; no implicit cross-provider history. Mode transitions retain the existing reviewed policy.
- Model/provider/file/history/tool picker selection, compaction, approval paging, scrollback, prompt history, and tool split/unified detail use keyboard commands. Public Ink 6.6 does not expose a stable mouse hit-testing API. Mouse tracking is disabled and inert click callbacks removed rather than showing controls that pretend to react. Terminal selection remains native. Keyboard access is a genuine supported alternative; mouse-click interaction is **not implemented in 0.10**.
- Markdown supports literal text, headings, emphasis, code blocks, list entries, and plain tables. It uses public marked tokens, renders no HTML and executes no links. Full syntax-highlighted Markdown, nested layout fidelity and all terminal-specific input sequences are not claimed.
- Renderer inputs sanitize control characters; file references and output display are separate from provider-side content. Input cursor movement is codepoint-based, visual wrapping handles width using the public string-width package. Modifier availability depends on the terminal emulator. Shift+Enter must be emitted by the host terminal; legacy terminals may not distinguish it. Native Windows rendering and interactive login remain unverified.
- Real provider authentication, actual paid/API latency, all engine command combinations, comprehensive security, cross-platform native rendering, and accessibility on every terminal have not been established from fixture tests.

### Reproduce the visual/scrollback check

The default UI unit suite does not need a browser. For the optional actual terminal-replay test, include `tests/visual-renderer/v08-locate.cjs`, `terminal.html`, `package.json` and `package-lock.json` in the source distribution. Install these exact locked public fixture dependencies with lifecycle scripts disabled:

```sh
npm --prefix tests/visual-renderer ci --ignore-scripts
python3 tests/production-scroll.py
```

The test imports the loopback server and process harness from `tests/vell08-ui.py`. The terminal capture uses a local bundled headless Chromium and xterm; this environment must support its launch. It does not make a live model request. Generated raw frames and PNGs are evidence outputs, not build inputs.

## 0.0.3 input and setup update

Vell-owned raw terminal decoder adds Backspace/forward Delete distinction (DEL, BS, CSI 3~), bounded bracketed paste and keyboard shortcuts; seven unit tests passed. New Linux PTY fixture exercised actual Backspace/Delete, cursor changes, multiline paste with no automatic submission, installed-app discovery, OpenCode exact standalone instructions, unsupported effort notice and GPT-5.2 High selection without HTTP. Existing Code/Auto/Plan, Bypass denial, tool inspector, Git/diff, context, model switch, undo/redo, narrow/monochrome and managed PTY regression passed. These are Windows common input encodings replayed over Linux PTY, not native Windows verification. Provider connection testing uses only documented metadata requests; manual reasoning effort is capability-gated.

### 0.0.4 integrated OpenCode

A local ACP fixture in a real Linux terminal exercises detected executable prefill, explicit launch denial before process start, tool permission approval and denial, session continuation, advertised model and effort selection, activity display and cancellation. Managed-mode command hints and help reflect supported actions. These tests do not establish live authentication or native Windows terminal behavior.

### 0.0.6 tool inspector and launch review

The launch-only review offers a separately labeled third choice (never available for ordinary file/tool approvals). The first project grant requires a reviewed selection and Enter. Subsequent prompts run the trusted adapter, while its individual ACP permission callbacks remain unchanged. Actual Linux PTY fixtures cover trust, restart and revocation. On supported terminals, tool rows are read-only mouse hit targets derived from the rendered layout, with Ctrl+O fallback; agent-reported metadata does not imply independent evidence.
