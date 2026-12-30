# Model Context Protocol (MCP)

Vell supports user-configured local **stdio** MCP clients using newline-delimited UTF-8 JSON-RPC 2.0. This is a tested **compatibility subset of the 2025-11-25 specification**, with negotiation down to 2025-06-18 or 2025-03-26 for the common tool protocol. The **2026-07-28** specification introduced a different stateless lifecycle and retired the initialization handshake; that new lifecycle is not implemented here. A server must support the older handshake to be usable.

## Configure and use a local server

Install a server yourself from a trusted source, inspect its code/install process, and use its absolute executable path. Vell does not download MCP servers or execute installation scripts.

```text
vell mcp add my-server -- /absolute/path/to/trusted-server --your-server-argument
vell mcp list
vell mcp doctor
vell mcp inspect my-server
vell mcp remove my-server
```

On Windows the source-edition launcher is `.\vell.cmd`; e.g. `.\vell.cmd mcp add my-server -- "C:\Program Files\TrustedServer\server.exe" --your-server-argument`. Use the real command and argument values for your chosen server, not the illustrative path above. The `--` delimiter stops Vell's own option parser. The executable must be an absolute local path (not PATH search, a relative executable, or a network share); arguments are passed explicitly with `shell: false`. If your trusted server is a script, the executable is its absolute interpreter and the script is an argument. Use absolute paths for script arguments too; the process starts in the current workspace.

- **add** records a unique server name and exact argv; it launches nothing.
- **list** shows configured server names and executable paths (not arguments); it launches nothing.
- **doctor** checks whether each configured executable is accessible; it launches nothing and does not establish protocol compatibility.
- **inspect NAME** explicitly starts that configured local executable, completes the MCP handshake, enumerates its tool names/descriptions, and shuts down. A successful inspect is a real process and protocol test but does not call a server tool.
- **remove NAME** deletes that registration; it launches nothing.

Configuration is a versioned JSON file at `~/.vell/config/mcp.json`. An explicit `VELL_MCP_CONFIG_DIR` absolute directory override may be set outside the workspace; neither override nor default can resolve inside the current workspace. The store does not discover or honor repository-provided `.mcp.json`, IDE plugin configs, or model-written server registrations. Atomic replacement, exclusive update lock, bounded parsing and regular-file/no-symlink checks guard the config. A lock left by a crashed writer should be removed only after separately verifying that no Vell process is using it. Windows permission semantics are not verified.

## Runtime boundary

`McpClient.connect()` spawns a deliberately configured child process and negotiates the compatible protocol using `initialize` and `notifications/initialized`. `listTools()` verifies the server advertised the tools capability, fetches the bounded catalogue with pagination, and rejects duplicate or malformed names and schemas. `callTool()` is restricted to names discovered on that same subprocess connection, requiring a new catalogue if the server reports changes. Results retain text and structured content, label `isError`, and count omitted non-text blocks rather than returning arbitrary images, audio, or binary content. Tool argument objects are bounded; the server validates its own JSON schema. No remote schema fetching or local execution of schema metadata is performed.

When embedding this client in the agent runtime, obtain explicit user approval for starting the configured command **and** for each specific tool call and its arguments. Do not grant authority based on the server's description or read-only/destructive annotations. Configured servers can behave arbitrarily; their tool output, instructions and descriptions are untrusted data. Do not automatically execute actions requested in those data. The client refuses server-initiated sampling, elicitation, roots, and other unsupported methods (responding with JSON-RPC method-not-found); it handles ping and observes tool-list-change notifications.

This is **not an OS sandbox**. An explicitly launched server can read or change files, start subprocesses, use network connections, and act with the operating-system user's authority, even before MCP initialization. It may load its own config files from the workspace independently of Vell. Vell starts it without a shell and with a reduced environment, so ordinary configured provider API key variables are not inherited, but filesystem credential stores or credentials explicitly supplied as argv may remain accessible to the server. Never put secrets in server argument lists. No MCP-specific secret injection or remote authentication is implemented.

The supported subset includes:

- A 15-second default timeout for each request (configurable via API, 100–60,000ms), and an independent 45-second connection deadline. Timeout or external cancellation stops waiting, signals `notifications/cancelled` for an active non-initialize request when possible, and closes the connection. Never automatically retry a tool: it may already have executed.
- Maximum 256 KiB per wire message, 2 MiB traffic each direction per connection, 256 received messages, ten pages/100 discovered tools, 32 KiB JSON arguments and schema size, 32 registered servers. The config is bounded at 256 KiB. Stderr is drained, bounded and ignored, not mistaken for wire JSON or forwarded to the model.
- Graceful stdin close, brief exit wait, then SIGTERM/SIGKILL escalation on POSIX (group termination for the detached child process); Windows uses child-process termination. Escaped grandchildren and external effects cannot be guaranteed to stop. No Windows Job Object or restricted token is claimed.
- No automatic reconnect, retry, background server, remote HTTP/SSE, OAuth, resources/prompts, binary rendering, server sampling, server-initiated resource discovery, subscriptions or task-augmented calls.

## Reproducible verification

```sh
cd engine
npm run build
node --test tests/mcp.test.mjs
```

The focused suite passed **11 of 11 tests** on Node 24.24.0/Linux. Fixtures are actual spawned Node subprocesses; no network or downloaded code is involved. The suite covers non-execution of add/list/doctor/remove, ignored repo config, config path/symlink defenses, real initialization/discovery/call, UTF-8 framing, no inherited mock provider secret, version negotiation, pagination, ping/sampling denial, catalogue invalidation, malformed/oversized frames, sanitized errors, graceful shutdown, cancellation and timeout without effect retries, and explicit CLI inspect launching the fixture. Native Windows and real third-party MCP servers remain unverified.

## Primary specifications consulted

- [MCP 2025-11-25 lifecycle](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle)
- [MCP 2025-11-25 transports](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)
- [MCP 2025-11-25 tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)
- [MCP 2025-11-25 security best practices](https://modelcontextprotocol.io/docs/2025-11-25/tutorials/security/security_best_practices)
- [MCP 2026-07-28 stdio and backwards compatibility](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/stdio) (new protocol explicitly **not** implemented)
- [Official MCP TypeScript SDK v1 compatibility scope](https://ts.sdk.modelcontextprotocol.io/)
