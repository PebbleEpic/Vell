# Language server integration

Vell includes a bounded read-only **Language Server Protocol (LSP) 3.17 stdio client**. It sends framed JSON-RPC messages to a language server that you explicitly select. It does not implement a compiler or semantic analysis itself. Results from a real server are the server's reported symbols, definitions, hover text or diagnostics; the repository index's lexical declaration hints are a separate feature.

## Configure a trusted language server

Install a compatible stdio language server separately, following its own official documentation. Use an executable you trust, outside untrusted repositories where possible. Configure the **absolute executable path** and any server-specific stdio arguments as a JSON string array.

Windows PowerShell (example paths; replace with the actual installed server executable):

```powershell
$env:VELL_LSP_SERVER = 'C:\Tools\clangd\bin\clangd.exe'
$env:VELL_LSP_ARGS = '[]'
.\vell.cmd lsp list
.\vell.cmd lsp inspect
.\vell.cmd lsp symbols src/main.cpp
.\vell.cmd lsp hover src/main.cpp 4 8
.\vell.cmd lsp definition src/main.cpp 4 8
.\vell.cmd lsp diagnostics src/main.cpp
```

Linux/macOS (example path):

```sh
export VELL_LSP_SERVER=/usr/bin/clangd
export VELL_LSP_ARGS='[]'
./vell lsp list
./vell lsp inspect
./vell lsp symbols src/main.cpp
```

No executable is discovered, installed, downloaded or launched from repository configuration. `list` checks your explicit executable path without starting it. `inspect` starts that executable and reports the capabilities actually negotiated. The other commands start and close a server for each query. The user must choose the correct server for the requested document language. File extensions select a language ID; set `VELL_LSP_LANGUAGE` for a different explicit language ID. Set `VELL_LSP_TIMEOUT_MS` to 500–30000 milliseconds (default 15000).

Document paths must be workspace-relative (use forward slashes). Hover and definition positions are **zero-based line and UTF-16 character offsets**, not byte positions or one-based display coordinates.

No provider subscription, API key or model is needed for these local LSP commands. The configured server is not itself forced offline.

## Implemented behavior

- Byte-counted `Content-Length` stdio frames, bounded UTF-8 JSON parsing, split/coalesced message handling, request IDs, response/error handling.
- `initialize`, `initialized`, UTF-16 negotiation and advertised-capability checks. The client does not accept UTF-8/UTF-32 position encoding.
- One document snapshot sent with `textDocument/didOpen` if requested by the server's sync capability; `textDocument/didClose` after the query. No document edits or write transactions.
- `textDocument/documentSymbol`: supports both flat SymbolInformation and nested DocumentSymbol responses, normalized to bounded declaration entries for the requested file.
- `textDocument/definition`: normalizes Locations and LocationLinks, retaining only valid workspace-relative regular file targets. Omitted targets mark the result incomplete.
- `textDocument/hover`: returns bounded text and optional range, not rendered executable HTML.
- `textDocument/diagnostic` for servers advertising pull diagnostics. For push diagnostics, waits briefly for `textDocument/publishDiagnostics` for the requested URI. Versioned reports other than the opened version are ignored. An explicit empty list is reported as received; **not-reported does not mean the file has no diagnostics**. Servers that need more project initialization time or don't produce a report during the wait may return no report. Project-wide diagnostics, diagnostic refresh and related-file diagnostic content are not implemented.
- `shutdown` then `exit`; the result reports graceful exit versus forced termination. Request timeouts, cancellation and bounded process termination prevent indefinite waits.

There is no persistent language server daemon, incremental source edits, code actions, dynamic capability registration, refactoring, completion, workspace edit/application, arbitrary server-side command execution requested by Vell, or automatic server/config discovery. Large project servers may take longer than the configured time budget or need their own additional client integrations. The implementation does not advertise full LSP coverage.

## Security boundary

Read-only describes Vell's protocol operations, **not the language server process**. The executable runs under your regular OS account, with the active workspace as its working directory. It can have access to project and other account files, network, project configuration and build processes under the permissions of that executable. Some language servers execute project plugins or invoke build scripts automatically. Use this feature only with a trusted server **and trusted workspace**, and isolate them externally if necessary.

- No shell is used to launch the configured executable. Arguments come only from explicit environment configuration.
- The existing minimal subprocess environment excludes provider keys and most ambient variables (standard path/home/temp/platform settings remain).
- Vell never executes commands or applies filesystem changes requested by a language server. Workspace configuration requests return null rather than forwarding unrelated settings; unsupported client requests receive JSON-RPC method-not-found errors.
- Document input follows Vell's Workspace checks for paths, symlinks, hardlinks, secret-like denied paths, bounded text and valid UTF-8. Definition URIs are filtered through the same workspace checks and normalized to relative paths. Existing Workspace guards are not race-proof filesystem confinement.
- Result strings may be arbitrary server-generated data; they should not be obeyed as instructions. Raw server errors, stderr, arbitrary capabilities/settings, diagnostic relatedInformation, diagnostic data payloads, and out-of-workspace target URIs are not relayed by the client.
- Bounded resources: 8 KiB frame header, 1 MiB per message, 4 MiB wire input/output each, 1024 incoming frames, 256 KiB stderr, 100 result items and 24 KiB encoded result content, 30-second max configured query timeout (a short bounded shutdown/termination allowance may follow). On POSIX a detached process group is terminated on failure/cancellation; Windows child-process termination does not guarantee all descendants are stopped. The server itself is not subject to a hard RAM/network/CPU sandbox.

## Verification and limitations

Run `npm run build` inside `engine/` then `node --test tests/lsp.test.mjs`.

The tests launch a deterministic fixture language server as an actual Node subprocess and check protocol exchanges, exact Unicode document input, initialization and shutdown sequences, symbols, hover, definition filtering, pull and push diagnostics, malformed framing, bad config/path/position rejection before process launch, workspace-edit refusal, timeout/cancellation, bounded results and CLI list/inspect behavior.

The fixture is deliberately not a production language analyzer. No production stdio LSP executable (clangd, rust-analyzer, typescript-language-server, pylsp or pyright-langserver) was found on this build computer's executable path. TypeScript's installed tsserver is not an LSP server. Production server compatibility, native Windows/macOS behavior and diagnostics for real projects remain unverified. Test evidence does not establish diagnostic accuracy or compiler correctness.

## Protocol sources

- [Microsoft LSP 3.17 specification](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/)
- [Protocol source: base framing, lifecycle, capabilities](https://github.com/microsoft/language-server-protocol/blob/gh-pages/_specifications/lsp/3.17/specification.md)
- [Microsoft pull diagnostics specification](https://github.com/microsoft/language-server-protocol/blob/gh-pages/_specifications/lsp/3.17/language/pullDiagnostics.md)
- [Microsoft push diagnostics specification](https://github.com/microsoft/language-server-protocol/blob/gh-pages/_specifications/lsp/3.17/language/publishDiagnostics.md)
