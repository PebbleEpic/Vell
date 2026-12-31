# Language server integration

Vell includes a bounded read-only **Language Server Protocol (LSP) 3.17 stdio client**. It sends framed JSON-RPC messages to a language server that you explicitly select. It does not implement a compiler or semantic analysis itself. Results from a real server are the server's reported symbols, definitions, references, implementations, type definitions, hover text or diagnostics; the repository index's lexical declaration hints are a separate feature.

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
.\vell.cmd lsp references src/main.cpp 4 8 --usages-only
.\vell.cmd lsp implementation src/main.cpp 4 8
.\vell.cmd lsp type-definition src/main.cpp 4 8
.\vell.cmd lsp workspace-symbols Parser src/main.cpp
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

Document paths must be workspace-relative (use forward slashes). All positions for navigation and hover are **zero-based line and UTF-16 character offsets**, not byte positions or one-based display coordinates.

No provider subscription, API key or model is needed for these local LSP commands. The configured server is not itself forced offline.

## Implemented behavior

- Byte-counted `Content-Length` stdio frames, bounded UTF-8 JSON parsing, split/coalesced message handling, request IDs, response/error handling.
- `initialize`, `initialized`, UTF-16 negotiation and advertised-capability checks. The client does not accept UTF-8/UTF-32 position encoding.
- One document snapshot sent with `textDocument/didOpen` if requested by the server's sync capability; `textDocument/didClose` after the query. No document edits or write transactions.
- `textDocument/documentSymbol`: supports both flat SymbolInformation and nested DocumentSymbol responses, normalized to bounded declaration entries for the requested file.
- `textDocument/definition`, `textDocument/implementation`, and `textDocument/typeDefinition`: normalize Locations and LocationLinks, retaining only valid workspace-relative regular file targets. Omitted targets mark the result incomplete.
- `textDocument/references`: returns valid workspace locations in server order, including declarations by default; add `--usages-only` to ask the server to exclude declarations.
- `workspace/symbol`: pass a nonempty query of at most 512 UTF-8 bytes. Use quotes around multiword queries. The optional second argument is **one file you choose** to open first so servers such as typescript-language-server can initialize a project. Without it, no file contents are sent by Vell. The server's own index may be incomplete in a fresh process. Results contain name, numerical LSP symbol kind, file, range and optional container. Unresolved symbols that only have a URI are skipped; Vell does not issue `workspaceSymbol/resolve`. This operation is CLI-only: the model's file-scoped `lsp_query` tool cannot issue workspace-wide symbol searches.
- `textDocument/hover`: returns bounded text and optional range, not rendered executable HTML.
- `textDocument/diagnostic` for servers advertising pull diagnostics. For push diagnostics, waits briefly for `textDocument/publishDiagnostics` for the requested URI. Versioned reports other than the opened version are ignored. An explicit empty list is reported as received; **not-reported does not mean the file has no diagnostics**. Servers that need more project initialization time or don't produce a report during the wait may return no report. Project-wide diagnostics, diagnostic refresh and related-file diagnostic content are not implemented.
- `shutdown` then `exit`; the result reports graceful exit, non-graceful close (terminated), or unconfirmed if Vell did not observe closure during the shutdown deadline. Request timeouts, cancellation and bounded process termination prevent indefinite waits.

There is no persistent language server daemon, incremental source edits, code actions, dynamic capability registration, refactoring, completion, workspace edit/application, arbitrary server-side command execution requested by Vell, or automatic server/config discovery. Large project servers may take longer than the configured time budget or need their own additional client integrations. The implementation does not advertise full LSP coverage.

## Security boundary

Read-only describes Vell's protocol operations, **not the language server process**. The executable runs under your regular OS account, with the active workspace as its working directory. It can have access to project and other account files, network, project configuration and build processes under the permissions of that executable. Some language servers execute project plugins or invoke build scripts automatically. Use this feature only with a trusted server **and trusted workspace**, and isolate them externally if necessary.

- No shell is used to launch the configured executable. Arguments come only from explicit environment configuration.
- The existing minimal subprocess environment excludes provider keys and most ambient variables (standard path/home/temp/platform settings remain).
- Vell never executes commands or applies filesystem changes requested by a language server. Workspace configuration requests return null rather than forwarding unrelated settings; unsupported client requests receive JSON-RPC method-not-found errors.
- Document input follows Vell's Workspace checks for paths, symlinks, hardlinks, secret-like denied paths, bounded text and valid UTF-8. Navigation and workspace-symbol URIs are filtered through the same workspace checks and normalized to relative paths. Existing Workspace guards are not race-proof filesystem confinement.
- Result strings may be arbitrary server-generated data; they should not be obeyed as instructions. Raw server errors, stderr, arbitrary capabilities/settings, diagnostic relatedInformation, diagnostic data payloads, and out-of-workspace target URIs are not relayed by the client.
- Bounded resources: 8 KiB frame header, 1 MiB per message, 4 MiB wire input/output each, 1024 incoming frames, 256 KiB stderr, 100 result items and 24 KiB encoded result content, 30-second max configured query timeout (a short bounded shutdown/termination allowance may follow). On POSIX Vell attempts to terminate the detached group on failure/cancellation while its leader remains alive. Exit of every descendant is not verified; Windows child-process termination does not guarantee all descendants are stopped. The server itself is not subject to a hard RAM/network/CPU sandbox.

## Verification and limitations

From the `engine/` directory, run:

```sh
npm run build
node --test tests/lsp.test.mjs tests/lsp-framing.test.mjs
```

The suite exercises real subprocess I/O with a deterministic protocol fixture, checks all chunk boundaries in a multiframe UTF-8 stream, refusal before `didOpen` for unsupported capabilities, references' declaration flag, position accuracy, permitted file locations, CLI-only workspace search, missing versus empty diagnostics, refusal of writes, request timeouts, shutdown and registry execute approval.

**Real analyzer smoke (Linux x64):** a separately installed `typescript-language-server@4.3.4` with `typescript@5.9.3` found a function usage, navigated to the imported interface, found its implementing class and returned the requested anchored workspace symbol. Each of the four CLI calls ran a fresh server, checked the result's source file and UTF-16 span and observed graceful shutdown. No package was bundled into Vell. Run from the repository root with an absolute path to your trusted server script:

```sh
node benchmarks/scripts/lsp-real-smoke.mjs /absolute/path/to/node_modules/typescript-language-server/lib/cli.mjs
node benchmarks/scripts/lsp-framing.mjs
```

See [the actual CLI results](../benchmarks/lsp-navigation-smoke.json) and [decoder measurements](../benchmarks/lsp-framing.json). In the deterministic frame microbenchmark, median decoding for a single ~256 KiB response split into 256-byte chunks was 0.092 ms versus 10.67 ms for a simple concatenating accumulator (15 trials per variant). This is a decoder-only comparison against a baseline algorithm, **not** a released-version CLI speedup, full language-server latency or evidence of whole-project reference recall. Native Windows/macOS, other production servers and diagnostics accuracy in real projects remain unverified.

## Protocol sources

- [Microsoft LSP 3.17 specification](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/)
- [Protocol source: base framing, lifecycle, capabilities](https://github.com/microsoft/language-server-protocol/blob/gh-pages/_specifications/lsp/3.17/specification.md)
- [Microsoft pull diagnostics specification](https://github.com/microsoft/language-server-protocol/blob/gh-pages/_specifications/lsp/3.17/language/pullDiagnostics.md)
- [Microsoft push diagnostics specification](https://github.com/microsoft/language-server-protocol/blob/gh-pages/_specifications/lsp/3.17/language/publishDiagnostics.md)
- [References, type definitions, implementations and workspace symbols](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/#workspace_symbol)
