# Installed agents and independent terminal handoff

Vell discovers known executables in a bounded list of absolute PATH entries and common installation directories. This is filesystem metadata inspection, not installation, authentication, or a trust decision. Candidates located in the current project or resolving back inside it are rejected. The result identifies the canonical path and discovery origin. Windows shell shims are detected but not executed; a native executable is preferred if found. Native OpenCode npm payload paths at the conventional global npm prefix are searched without executing npm or reading credentials. Custom prefixes not in PATH may require adding their native binary directory to PATH.

| Installed application | Discovery name | Vell integration |
| --- | --- | --- |
| Codex | `codex` | Existing restricted managed bridge, official sign-in |
| Claude Code | `claude` | Existing restricted managed API-key bridge |
| OpenCode | `opencode` | Managed ACP chat and standalone terminal handoff |
| Google Antigravity CLI | `agy` (ID `antigravity`) | Standalone terminal handoff |
| Gemini CLI | `gemini` | Standalone terminal handoff |
| Pi | `pi` | Standalone terminal handoff |
| GitHub Copilot CLI | `copilot` | Standalone terminal handoff |

Run `vell external discover`, review the displayed executable path, and open a standalone application by providing its exact ID and path. For example, if the detected path is `/home/me/.local/bin/agy`:

```sh
vell external open antigravity /home/me/.local/bin/agy
```

In Windows PowerShell, quote a path containing spaces, e.g. `vell external open opencode "C:\Users\me\.opencode\bin\opencode.exe"`. The exact currently discovered candidate is required; no shell command or extra argument can be supplied. An interactive confirmation shows the executable and project before starting it. Decline or use headless/JSON mode and no process launches. The executable and workspace identity are rechecked after approval. Vell passes no prompt or model, and does not read or import saved authentication caches. The standalone process owns the terminal and any authentication, model availability, permission requests, account eligibility and charges. Its own configuration may still authorize actions or save history; Vell's `--no-save` cannot change that. Only minimal process and configuration-location / terminal environment variables are inherited; API keys, tokens and arbitrary CLI flags are omitted. No claim of OS sandboxing or application signature verification is made.

The [official Antigravity installation guide](https://antigravity.google/docs/getting-started/?app=antigravity&tab=cli) identifies the CLI separately from the desktop application/IDE, and specifies default binary locations `~/.local/bin/agy` and `%LOCALAPPDATA%\agy\bin`; both are covered. An `antigravity.exe` GUI is not assumed to be the CLI.

## Managed OpenCode, and why Antigravity remains standalone

Official documentation reviewed 2026-12-30:

- [OpenCode ACP](https://opencode.ai/docs/cli/acp/) documents the supported installed-agent protocol, official authentication, client permission requests and session continuation. Vell now uses this instead of attempting headless `run --format json` automation. The official [permission](https://opencode.ai/docs/permissions/), [config](https://opencode.ai/docs/config/) and [plugin](https://opencode.ai/docs/plugins/) documentation explains why this is not an OS sandbox: project and administrator settings, existing permissions and plugins may act independently. See [OpenCode integration](opencode-integration.md) for actual controls and limitations.
- [Antigravity headless mode](https://antigravity.google/docs/cli/headless/) documents JSON/stream JSON output and cached official sign-in. Headless defaults and preexisting permissions can authorize tools; denied approval requests can be soft-denied while the process exits successfully. A text response and successful exit do not prove no changes occurred. Vell leaves authentication, execution modes and approvals to the independent official terminal instead of simulating managed support.
- [Gemini CLI policy engine](https://geminicli.com/docs/core/policy-engine/) documents policy tiers and mode-specific approvals. [GitHub Copilot CLI installation](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli) documents official installations; the first-party app controls its own account and organizational permissions.

Pi is detected by executable metadata only; no assertion about its installed protocol or subscription access is made. None of these discovery results demonstrates authenticated access. Tests use local fixture executables rather than real accounts, so live inference, installed Windows/macOS execution and official sign-in remain unverified.


## Remember a launch for this project

In Vell's chat, the first launch review offers **Allow once** or **Trust project** (after reviewing the pages, press 3, then Enter). Persistent trust matches the exact configured canonical executable, its filesystem identity and the current workspace identity. The same verified connection is restored when opening Vell normally in this project; no process is started and no prompt is sent until the user submits a turn. Under `--no-save`, a new remembered choice lasts only for that chat. If the executable is replaced/updated or the project identity changes, the grant does not match and the next launch must be reviewed again. This is a local convenience grant, not a sandbox or publisher signature verification; preauthorized third-party tools and plugins still have their normal authority.

- `/trust status` checks the active app's launch trust; `/trust revoke` resets the active app; `/trust revoke all` resets this project's grants.
- `/disconnect` revokes the active managed app and returns to provider setup.
- `/launch antigravity` (or `/apps`, select Antigravity) launches the discovered foreground CLI after the same scoped review/remember choice; the renderer exits before handoff so the external CLI owns the terminal. Other supported standalone apps work the same way.
- Launch trust **never** grants a separate ACP tool permission. A fresh permission request is still reviewed one by one. No change to external account authentication, model subscriptions, or external OS permissions.

### Tool details

OpenCode tool rows show safe bounded agent-reported metadata, such as a tool's kind, location and status, when advertised. Click a completed tool row in an interactive terminal supporting SGR mouse reporting, or press Ctrl+O and choose a tool. The inspector does not execute the displayed operation, and clicks never approve a tool or send a prompt. If the terminal does not support mouse input, set `VELL_MOUSE=0` and use the keyboard. Raw ACP tool input/output and private reasoning are intentionally not displayed.
