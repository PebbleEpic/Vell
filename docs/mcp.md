# Model Context Protocol (MCP)

Vell can discover and call tools on a local subprocess. It supports a bounded **2026-07-28 stateless stdio** tools subset and the **2025-11-25**, **2025-06-18**, and **2025-03-26** initialization-based tool protocols. It does not connect to remote MCP endpoints or automatically install servers.

## Configure and use a local server

Install a server yourself from a trusted source, inspect its code/install process, and use its absolute executable path. Vell does not download MCP servers or execute installation scripts.

```text
vell mcp add my-server -- /absolute/path/to/trusted-server --your-server-argument
vell mcp list
vell mcp doctor
vell mcp inspect my-server
vell mcp call my-server list_formats '{}'
vell mcp remove my-server
```

On Windows the source-edition launcher is `.\vell.cmd`; e.g. `.\vell.cmd mcp add my-server -- "C:\Program Files\TrustedServer\server.exe" --your-server-argument`. Use the real command and argument values for your chosen server, not the illustrative path above. The `--` delimiter stops Vell's own option parser. The executable must be an absolute local path (not PATH search, a relative executable, or a network share); arguments are passed explicitly with `shell: false`. If your trusted server is a script, the executable is its absolute interpreter and the script is an argument. Use absolute paths for script arguments too; the process starts in the current workspace.

- **add** records a unique server name and exact argv; it launches nothing.
- **list** shows configured server names and executable paths (not arguments); it launches nothing.
- **doctor** checks whether each configured executable is accessible; it launches nothing and does not establish protocol compatibility.
- **inspect NAME** explicitly starts that configured local executable, negotiates the MCP version, enumerates its tool names/descriptions, and shuts down. A successful inspect is a real process and protocol test but does not call a server tool.
- **call NAME TOOL JSON_OBJECT** asks you to approve the exact operation in an interactive terminal, then re-discovers that tool on the same connection before sending one call. The example assumes the server advertised a tool called `list_formats`. Use a single quoted JSON object in your shell. Vell displays bounded output locally; this CLI command needs no model or API key. It does not permit unattended approval. Do not pass secrets on the command line: OS process lists and shell history can expose them.
- **remove NAME** deletes that registration; it launches nothing.

Configuration is a versioned JSON file at `~/.vell/config/mcp.json`. An explicit `VELL_MCP_CONFIG_DIR` absolute directory override may be set outside the workspace; neither override nor default can resolve inside the current workspace. The store does not discover or honor repository-provided `.mcp.json`, IDE plugin configs, or model-written server registrations. Atomic replacement, exclusive update lock, bounded parsing and regular-file/no-symlink checks guard the config. A lock left by a crashed writer should be removed only after separately verifying that no Vell process is using it. Windows permission semantics are not verified.

## Runtime boundary

`McpClient.connect()` spawns a deliberately configured child process and probes for the server’s wire protocol before making any tool request. The process is not left running between commands.

| Response to `server/discover` | Vell behavior |
| --- | --- |
| Valid modern discovery with the supported revision | Use per-request version, capabilities and client identity metadata. No initialize handshake. |
| Non-modern JSON-RPC error, or a silent probe (at most 1.5 s) | Try legacy initialization once, on the same pipe. No second process. |
| Recognized modern error, invalid discovery, unsupported modern version, or broken transport | Stop. Do not downgrade and do not attempt the tool. |

A late response from a silent probe cannot be mistaken for the reply to another request. Modern `input_required` and unknown result types stop the operation: Vell neither follows prompts from the server nor resubmits the tool. Cache hints are validated but catalogues are not shared across launches.

`listTools()` verifies the server advertised the tools capability, fetches the bounded catalogue with pagination, and rejects duplicate or malformed names and schemas. `callTool()` is restricted to names discovered on that same subprocess connection, requiring a new catalogue if the server reports changes. Results retain text and structured content, label `isError`, and count omitted non-text blocks rather than returning arbitrary images, audio, or binary content. Tool argument objects are bounded; the server validates its own JSON schema. No remote schema fetching or local execution of schema metadata is performed.

The built-in agent adapter (`mcp_list` / `mcp_call`) and local CLI call share the same execution review and project policy. The preview identifies the executable, working directory, argv, tool and JSON arguments. Embedders must obtain permission before opening a connection and for each operation; the low-level protocol class does not implement UI authorization. Do not grant authority based on the server's description or read-only/destructive annotations. Configured servers can behave arbitrarily; their tool output, instructions and descriptions are untrusted data. Do not automatically execute actions requested in those data. Legacy clients respond to ping, observe list changes and decline unimplemented server requests. In stateless mode a server JSON-RPC request is a protocol violation; Vell closes the connection without sending any data in response.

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
node --test tests/mcp.test.mjs tests/mcp-modern.test.mjs
```

These tests use local Node child processes, no network and no third-party executable. They check both protocol eras, actual wire metadata and pagination, structured results, rejected modern requests, quiet/late legacy replies, permissions, no duplicate effects, fragmentation and resource limits. Shell quoting and OS process behavior can differ; native Windows and live third-party MCP servers have not been validated here.

## Primary specifications consulted

- [MCP 2025-11-25 lifecycle](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle)
- [MCP 2025-11-25 transports](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)
- [MCP 2025-11-25 tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)
- [MCP 2025-11-25 security best practices](https://modelcontextprotocol.io/docs/2025-11-25/tutorials/security/security_best_practices)
- [MCP 2026-07-28 stdio and backwards compatibility](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/stdio)
- [MCP 2026-07-28 message schema](https://modelcontextprotocol.io/specification/2026-07-28/schema)
- [MCP version negotiation](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning)
- [Official MCP TypeScript SDK v1 compatibility scope](https://ts.sdk.modelcontextprotocol.io/)
