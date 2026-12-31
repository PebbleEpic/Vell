# Installed OpenAI Codex integration

Vell can act as a local harness for an explicitly selected, already-installed **official Codex CLI executable**. It does not implement or impersonate Codex authentication, read Codex credential files, copy OAuth access/refresh tokens, send authentication headers to unofficial endpoints, or obtain API keys from a ChatGPT subscription. The executable remains responsible for its own authentication, account selection, model and plan eligibility, usage, policies and network requests.

## Prerequisites and sign-in

1. Install the current official Codex CLI according to [OpenAI's installation documentation](https://developers.openai.com/codex/cli). Verify its origin and use its actual absolute installed executable path, outside the workspace; Windows requires the native `codex.exe` rather than a script that secretly invokes a shell.
2. In your own terminal, run the official executable's `codex --version`, then `codex login`. Complete the browser sign-in yourself. If available and appropriate, `codex login --device-auth` uses the official device authorization flow. Do not paste OAuth tokens or sign-in codes into Vell.
3. Use `codex login status` to inspect the official credential status. Vell's explicit status probe invokes `--version` and `login status`; the latter's raw output is discarded and only its process exit status interpreted. Exit zero establishes that Codex reports credentials, not that a model is available, a subscription is valid, or your usage is unlimited.
4. Register the executable with Vell's managed external-agent configuration. Preview the exact requested prompt and execution disclosure before approving a run.

This adapter uses a minimal inherited process environment (including the OS home path and PATH) and the official CLI's own ordinary authentication storage. It does not forward unrelated environment API credentials, set `CODEX_HOME`, or read the CLI's authentication database; nondefault login directories/keychain setups can fail. If you deliberately sign into the official CLI with an API key instead of ChatGPT, usage is billed through that API account. Vell does not claim free or unlimited use, consume another user's allowance, or automatically sign in or renew sessions.

OpenAI also offers a distinct [Sign in with ChatGPT integration](https://developers.openai.com/cookbook/articles/sign-in-with-chatgpt) for eligible open-source/local personal and selected private apps. That program has separate authorization, registered client identity, device binding, account/workspace selection and user consent to plan usage; eligible users can use their included allowance or credits. Vell does **not** implement that direct SDK program or claim its approval. It only delegates to the user's installed official CLI. For a future first-party app integration, follow the actual eligibility and registration requirements, rather than reusing the OAuth client identity of any other application.

## Actual command and output boundary

A standard managed request uses the fixed argv below, with a validated optional model ID. No arbitrary additional arguments or shell interpolation are accepted. The prompt travels through stdin, not the process argument list.

```text
codex exec --sandbox read-only --ephemeral --json --ignore-user-config --disable multi_agent --disable multi_agent_v2 --disable hooks --disable apps --disable plugins -c web_search='"disabled"' -c approval_policy='"never"' --skip-git-repo-check [--model MODEL_ID] -
```

- `--sandbox read-only` requests the official CLI's own read-only sandbox. It is not an independently implemented OS sandbox or proof of enforcement. `approval_policy="never"` avoids unattended approval escalations; Vell never passes a danger/full-access/approval-bypass flag or automatically trusts a repository. `--ignore-user-config` asks Codex not to load its ordinary user config file, while still using its own auth. Vell does not skip rules. Explicit disabled feature flags request no web search, hooks, apps, plugins or subagents. These flags require a current compatible CLI; an older version may reject them, and Vell will report failure without retrying with weaker settings.
- Managed/system policy may override some feature settings. An installed agent remains code with OS permissions; managed configurations, other subsystems, hidden work before events, and child programs cannot be independently certified by this wrapper. The user must trust the executable and workspace. Codex may read workspace files and transmit relevant content to its configured service when a prompt is submitted. There is no promise that the read-only request prevents all effects, credential access, or all possible external traffic.
- `--ephemeral` requests no persisted Codex session rollout files. Vell may retain its own managed transcript according to its settings. A thread ID from an ephemeral run is informational and cannot be imported or resumed by Vell. Opt-in native conversations are the separate path below.
- JSONL parsing is based on the public OpenAI source. Supported events are thread/turn lifecycle, completed assistant messages, reported usage and known item activity. Vell shows observed public text deltas or completed messages (not fabricated token streaming), generic observed tool/plan/reasoning activity and numeric usage. Command data, tool outputs, raw stderr, raw reasoning and raw server error text are not surfaced; they may contain private content or credentials. Unknown JSON event/item types fail the run, not silently masquerade as supported capabilities.
- Observed file-change, MCP, web-search, hook, collaboration, or subagent activity is outside this limited mode and causes failure. Detection is **after** the agent emits an event: a reported operation may already have happened. This is not a pre-execution safety guarantee. A terminal error, bad process exit, missing completed turn, missing final text, malformed/oversized line or unknown item similarly does not produce a successful run.
- Limits: non-empty 16 KiB managed prompt (64 KiB adapter ceiling), maximum 64 KiB displayed final item, 256 KiB JSONL line, 2 MiB combined stdout/stderr, 1,024 events, 15-minute default deadline (100–3,600,000 ms explicitly configurable by adapter caller). The process launches with explicit argv, no shell, and bounded streaming. Cancellation or timeout issues best-effort process/group termination and stops reading. Already-completed effects and detached descendants may survive; no automatic retry or resume is attempted.

A managed Codex call consumes actual Codex usage and runs an external agent rather than pretending that an ordinary OpenAI-compatible endpoint can use ChatGPT account credentials. Vell's own direct API-key providers remain separate.

## Continuing a conversation

Use `/codex-session on` in a saved Vell chat and review the disclosure. The first approved prompt creates a **provider-owned Codex thread**. Codex may write the conversation beneath its normal user account storage. Each later prompt in that chat is sent on stdin to a fresh Codex process for the **exact UUID reported during the first verified turn**. The first command omits `--ephemeral` and supplies `-C WORKSPACE`; the continuation command takes this shape:

```text
codex exec --sandbox read-only -C WORKSPACE resume [same fixed restrictions] OBSERVED_THREAD_UUID -
```

Vell does not use `--last`, scan provider directories, import an arbitrary UUID, or infer a thread from its title. Both Codex's native persistence and Vell's run journals can retain prompts: choose one-shot mode and Vell's no-save option if that is not what you want. Removing the association with `/codex-session off` is **not deletion** of provider-owned history.

- A conversation belongs to one reviewed executable identity, canonical workspace and selected model. It is never carried across Vell restarts and is not an account-isolation guarantee if you change accounts in Codex itself. Reset native conversation mode before switching the signed-in Codex account.
- Only one native turn can run at a time, up to 64 verified turns in one association. Cancellation, malformed or mismatched thread identity, unsuccessful execution or invalidated launch review blocks further continuation until explicitly reset. There is no automatic replay, fallback to a random thread, or authenticated-inference guarantee.
- The native CLI still starts a new process per submitted Codex turn. OpenCode's persistent ACP subprocess is a separate feature. Do not interpret Codex thread reuse as avoiding process launch or as a speed benchmark.
- Vell screens visible managed text for known configured environment credentials across adjacent deltas, including output from Claude or OpenCode. On interrupted output it discards an unresolved credential prefix. This protects Vell's displayed text and journal, not files written directly by a trusted provider, secrets unknown to Vell, or text transmitted to a provider.

## Verification and limitations

```sh
cd engine
npm run build
node --test tests/external-codex.test.mjs tests/codex-conversation.test.mjs
# Optional: parse generated argv with an actual trusted executable, without sending prompts:
VELL_TEST_CODEX_BINARY=/absolute/path/to/codex node --test tests/codex-cli-compat.test.mjs
```

The Linux subprocess suite checks exact arguments across fresh and reused turns, prior-prompt continuity in a local fixture, refusal to mix models/workspaces/threads, cancellation and overlapping requests, failure blocking, and redaction across chunk boundaries. A separate real CLI check accepted the three generated argument lists with `codex-cli 0.172.0-alpha.2`. Our attempt to exercise that official binary against a synthetic loopback model stopped in the CLI's filesystem sandbox setup before any model request, so it did **not** verify real inference or end-to-end compatibility with that binary. No paid inference, account login, credential inspection or native Windows execution was used for these checks.

## Official sources consulted

- [Codex CLI command reference](https://developers.openai.com/codex/cli/reference): authentication status and `exec` flags, stdin prompts.
- [Non-interactive mode](https://developers.openai.com/codex/noninteractive): JSONL event stream, permissions, project trust, user-config behavior.
- [Authentication](https://developers.openai.com/codex/auth): official browser sign-in, key sign-in and plan-versus-API usage.
- [Configuration basics](https://developers.openai.com/codex/config-basic/) and [configuration reference](https://developers.openai.com/codex/config-reference/): feature settings, approval policy and managed restrictions.
- Official source: [exec CLI argument definitions](https://github.com/openai/codex/blob/main/codex-rs/exec/src/cli.rs), [exec launch flags](https://github.com/openai/codex/blob/main/codex-rs/exec/src/launch_flags.rs) and [JSONL event schema](https://github.com/openai/codex/blob/main/codex-rs/exec/src/exec_events.rs); protocol reviewed on December 30, 2026, not a vendored binary or pinned dependency.
- [Sign in with ChatGPT cookbook](https://developers.openai.com/cookbook/articles/sign-in-with-chatgpt): direct app integration is a distinct, eligibility-bound program, not implemented by this adapter.

### 0.0.9 live public response delivery

The JSONL adapter now exposes public assistant-message snapshots as they arrive.
When an installed CLI emits cumulative `item.updated` snapshots, only the new
suffix is forwarded. Completed-only versions show the public message as soon as
the CLI reports it; Vell cannot create a token stream that the CLI does not
provide. Commentary that the CLI explicitly identifies as an assistant message
is public text, separate from private reasoning records, which remain hidden.
Read-only sandbox, official login and trust review are unchanged. The delayed
subprocess test withholds completion until public deltas are observed, so final
answer-only buffering cannot pass.

The richer [official app-server protocol](https://developers.openai.com/codex/app-server/)
supports separate text-delta notifications; Vell does not claim that its
restricted `exec --json` adapter is an app-server implementation.
