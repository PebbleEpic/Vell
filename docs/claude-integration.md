# Installed Claude Code bridge (restricted, Console authentication)

Vell can invoke a **separately installed, unmodified Claude Code executable** using its documented noninteractive print interface. This is an external-agent process, not Vell's own model API adapter, a reimplementation of Claude Code, or an Anthropic partnership. No Claude Code source, executable, account token or credentials are included in Vell.

## Authentication and usage

Anthropic's current [Claude Code legal and compliance guidance](https://code.claude.com/docs/en/legal-and-compliance) distinguishes official native Claude Code sign-in from third-party programmatic integrations. Vell's programmatic bridge accepts only the separately installed executable's verified **Claude Console API-key authentication**. Consumer subscription and OAuth credentials are not a supported billing route for this bridge. Use a Claude subscription directly in the official standalone Claude Code application instead.

1. Obtain the native executable via Anthropic's [official setup instructions](https://code.claude.com/docs/en/setup).
2. In your own terminal, run the official CLI's 'claude auth login --console' command and follow its sign-in flow. Verify with 'claude auth status'.
3. Select the absolute, trusted executable path in Vell's external-agent configuration. On Windows, select the actual native executable, not a .cmd/.bat/PowerShell wrapper.
4. Review the selected workspace and prompt before launching a run. Claude Console requests use your own account and may incur costs; Vell does not provide free inference or bypass subscription quotas.

Vell does not open an OAuth login flow, ask for a Claude.ai password, run a token-generation command, read the credential store, copy subscription tokens, pass bearer credentials to an API endpoint, or proxy authentication. It never signs in on your behalf. The executable handles its official authentication itself. API keys and OAuth tokens from unrelated parent environment variables are not inherited by the process. Cloud-provider/key-helper authentication is deliberately not enabled in this bridge because the minimal environment and restricted launch policy do not establish their compatibility.

The status probe runs --version and auth status in a temporary directory outside the active repository and does not send a model prompt. It checks the exit status and recognized API-key authentication method without displaying raw account details or diagnostic output. Before each run, Vell repeats the probe and checks the runtime initialization report to detect a changed credential source or unexpected permission/tool configuration. Unknown authentication methods fail closed. Model entitlements, rates and available account credits are not established by a successful probe.

## Fixed, read-only request profile

The executable is launched without a shell. Vell sends only the explicit prompt as UTF-8 to stdin (not a command-line argument), optionally chooses an explicit validated model name, and reads documented newline-delimited JSON events.

The fixed invocation requests these restrictions through the official CLI:

- Print mode, text stdin, streamed JSON output, verbose framing and partial-message events.
- Plan mode; unanswered permission prompts denied; restricted and safe modes.
- Empty built-in toolset, deny all tool names, strict empty MCP configuration; hook disabling and deny rules supplied inline.
- No skills/slash commands, Chrome integration, transcript persistence or more than one agentic turn.

Vell requires a CLI at least as new as 2.1.248 (the documented minimum for restricted mode); your CLI must also support every other flag in the invocation. Incompatible or rejected restrictions stop the run rather than causing an unrestricted retry. Initialization must confirm permitted API-key source, plan permissions, no tools, no loaded MCP servers, no plugins, and no reported skills. Unexpected tool, subagent or hook activity and settings-disabled notices stop processing. This bridge does **not** implement interactive Claude tool execution or always-allow behavior. Use Vell's own coding agent tools when you need approved edits or shell commands.

The client emits only explicit main-session text deltas and confirmed usage/session metadata. It does not output private reasoning blocks, signatures, user message replays, tool arguments, raw auth status, or stderr. A final result counts as successful only when the documented result event reports success with no error, the same initialized session and a nonempty answer, followed by successful process exit.

## Security boundary

The flags are defense in depth, **not an OS sandbox**. A separately selected executable can act with your operating-system permissions. Claude Code may have organization-managed settings or hooks that outrank inline user settings; startup hooks, configuration or other behavior may take effect before the host can inspect initialization events. Only select a trusted official executable and trusted workspace, and isolate execution separately when needed. The bridge is not appropriate for running arbitrary or malicious downloaded executables or untrusted repositories.

- Absolute paths only; no shell invocation and no arbitrary caller-supplied extra flags.
- Minimal child environment excludes ambient provider/API/OAuth credentials but retains ordinary HOME/PATH/platform variables for official authentication.
- Account metadata, raw stderr and arbitrary diagnostic output are not forwarded. Generated answer text is still untrusted; do not execute instructions contained in it automatically.
- Limits: 64 KiB input prompt, 1 MiB JSON line, 4 MiB stdout, 8,192 lines, 128 KiB stderr and 128 KiB answer. Timeout defaults to 120 seconds and is bounded to 300 seconds; abort/timeouts terminate the detached process group on POSIX and the direct child on Windows. Descendants outside the process group or Windows descendants are not guaranteed terminated.
- Disabling transcript persistence is a request to Claude Code: official docs note some other session files can still be saved. Claude Code may also maintain settings, caches and diagnostic logs. Vell does not inspect or delete these files.

## Verification

~~~sh
cd engine
npm run build
node --test tests/external-claude.test.mjs
~~~

The deterministic tests launch real fixture subprocesses on POSIX, not a real Claude subscription or API session. They verify exact fixed argv, trusted path requirements, neutral-directory status probes, prompt stdin, credential environment filtering, consumer/OAuth/unknown auth rejection before prompt launch, runtime authentication fallback rejection, restricted initialization checks, hidden auth/think/replay payloads, fragmented UTF-8 JSONL decoding, delta/final result handling, provider errors, explicit usage, malformed/oversized stream limits, timeout and cancellation.

The fixture is not Claude Code. No paid inference, live Claude Console sign-in, or production Claude Code executable was tested on this build host; compatibility with a specific installed version, flag combination, account, OS, permission policy or model remains to be verified. The POSIX executable-script fixture is skipped on Windows rather than claiming native Windows verification.

## Official references

- [CLI commands and flags](https://code.claude.com/docs/en/cli-reference)
- [Noninteractive Claude Code and stream-json](https://code.claude.com/docs/en/headless)
- [Agent SDK message schema and API-key source](https://code.claude.com/docs/en/agent-sdk/typescript)
- [Claude Code managed hook precedence](https://code.claude.com/docs/en/hooks)
- [Authentication and third-party integration policy](https://code.claude.com/docs/en/legal-and-compliance)

### 0.0.9 live public response delivery

The existing `--include-partial-messages` stream-json integration forwards
observed public text deltas; if the CLI supplies only a completed assistant
snapshot, that snapshot becomes visible immediately, before the result record.
The result suffix is emitted only when it extends already displayed text.
Reasoning records produce only a generic activity label; private content and
tool inputs are not relayed. API-key-only restricted mode and tool prevention
are unchanged. Delayed subprocess tests verify pre-completion text delivery,
exact final text, and suppressed private content. See the official
[Claude Code CLI reference](https://code.claude.com/docs/en/cli-reference).

### Failure categories without leaking provider output

When the installed CLI emits a typed assistant failure, Vell reports sign-in, billing, rate limiting, an invalid request or a provider server error, as applicable. A run that reaches its own spending or turn limit is labeled separately: neither means the account has run out of credit. Vell suppresses the raw assistant error body and unknown error names and does not replay the failed prompt automatically. Plain exit codes or unstructured stderr are not evidence for a specific billing, network or account diagnosis. This integration does not add subscription support.

The typed fields come from Anthropic's [Agent SDK message definitions](https://github.com/anthropics/claude-agent-sdk-python/blob/main/src/claude_agent_sdk/types.py) and [parser](https://github.com/anthropics/claude-agent-sdk-python/blob/main/src/claude_agent_sdk/_internal/message_parser.py). The Linux tests exercise eight synthetic failure cases using local executable fixtures, not a live Claude account.
