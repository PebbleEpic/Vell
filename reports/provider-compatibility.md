# Provider compatibility audit

This is an offline protocol/security audit, not a provider certification. All named endpoints below are configured in the active engine. Tests exercise the actual adapter code via deterministic fetch stubs and local HTTP servers. No remote authenticated inference, paid provider calls, OAuth login, subscription entitlement probes, or locally installed model inference occurred.

| Preset | Configured base | Auth | Adapter / catalogue status |
|---|---|---|---|
| OpenAI | api.openai.com/v1 | Bearer | Standard Chat Completions; mocked catalogue, usage and reserve. No Responses API |
| Anthropic | api.anthropic.com/v1 | x-api-key | Messages blocks, streaming and cache usage; local HTTP compatible server + fetch fixtures |
| Groq | api.groq.com/openai/v1 | Bearer | OpenAI-compatible; documented standard shape and Groq usage parsing, fixture coverage |
| OpenRouter | openrouter.ai/api/v1 | Bearer | Standard compatible API, fixture catalogue/context metadata; upstream capability varies |
| NVIDIA | integrate.api.nvidia.com/v1 | Bearer | Compatible request and catalogue fetch fixture; model behavior untested |
| DeepSeek | api.deepseek.com | Bearer | Compatible request/catalogue fixture; direct preset explicitly requests documented non-thinking mode to avoid unsupported reasoning replay. Unexpected reasoning/tool response rejected; no thinking-agent replay |
| Z.AI | api.z.ai/api/paas/v4 | Bearer | Compatible request fixture; catalogue availability not established live |
| Z.AI Coding | api.z.ai/api/coding/paas/v4 | Bearer | Separate compatible route fixture; Coding Plan entitlement/cat availability unverified |
| Moonshot/Kimi | api.moonshot.ai/v1 | Bearer | Compatible request/catalogue fixture; reasoning-dependent multi-turn tool calls not supported |
| Mistral | api.mistral.ai/openai/v1 | Bearer | OpenAI-compatible preview route; compatible fixture, live catalogue unverified |
| Gemini | generativelanguage.googleapis.com/v1beta/openai | Bearer | Standard compatible fixture; thought signatures and model-specific tool replay not supported |
| Together | api.together.ai/v1 | Bearer | Chat and GET model list array fixture; actual account not verified |
| Fireworks | api.fireworks.ai/inference/v1 | Bearer | Chat fixture and same-origin management catalogue api.fireworks.ai/v1/accounts/fireworks/models; first page only |
| Cerebras | api.cerebras.ai/v1 | Bearer | Standard compatible chat and catalogue fixture |
| Hugging Face | router.huggingface.co/v1 | Bearer | Standard compatible chat and catalogue fixture; HF_TOKEN requires appropriate Inference Providers scope |
| DeepInfra | api.deepinfra.com/v1/openai | Bearer | Standard GET catalogue and chat (SSE/JSON) adapter fixtures; catalogue is not authentication proof |
| SambaNova | api.sambanova.ai/v1 | Bearer | Standard Cloud inference/cat fixtures; not the unrelated deployment control-plane endpoint |
| Novita | api.novita.ai/openai/v1 | Bearer | Standard catalogue and chat fixtures; documented protected catalogue |
| SiliconFlow | api.siliconflow.com/v1 | Bearer | International API; documented chat catalogue filter and authenticated model list |
| Perplexity | api.perplexity.ai/orchestrator/v1 | Bearer | Orchestrator catalogue and chat; gateway controls upstream routing; no Sonar/Agent API |
| Vercel AI Gateway | ai-gateway.vercel.sh/v1 | Bearer | Standard public catalogue and OpenAI-compatible chat; public list not credential proof |
| Ollama | 127.0.0.1:11434/v1 | No required key | Configured local compatible path; install/start/load model separately |
| LM Studio | 127.0.0.1:1234/v1 | Optional Bearer | Actual adapter fixture with/without key; no installed model tested |
| Custom | Explicit HTTPS or loopback URL | Required key on HTTPS | Local HTTP fixture; provider-specific extensions not supported |
| Anthropic custom | Explicit HTTPS or loopback URL | x-api-key when provided | Local HTTP fixture for streamed and nonstreamed Messages round-trip |

The preset represents an endpoint and protocol shape, not proof of account access, free inference, model capability or native provider feature parity. Exact model IDs must come from a catalogue or documented configuration; unknown context windows and token estimates remain labeled as such. No automatic provider fallback.

## Added reasoning and diagnostics

The ten additional documented presets above (Together, Fireworks, Cerebras, Hugging Face, DeepInfra, SambaNova, Novita, SiliconFlow, Perplexity, Vercel AI Gateway) share the existing OpenAI-compatible transport. Their adapter destination, authorization headers, response parsing and catalogue shape were tested with synthetic fetch fixtures. The selected model's specific tool compatibility is not established by any of those tests.

The direct OpenAI reasoning selector is restricted to exact documented GPT-5, GPT-5-mini, GPT-5-nano, GPT-5.1 and GPT-5.2 IDs with model-specific choices. OpenRouter manual choices are derived from bounded current credential-scoped catalogue metadata; unavailable choices are rejected before inference. Auto omits effort. Reasoning metadata requiring opaque replay fails closed if accompanying tool calls. No Anthropic or other native effort contract is implemented in this release.

Explicit `vell providers test` checks catalogue reachability using GET only. OpenRouter's protected current-key GET verifies authentication. The documented authenticated model lists on exact OpenAI, Anthropic, Novita, SiliconFlow and Perplexity Orchestrator routes verify credentials after a successful GET with a non-empty credential; other catalogue-only results leave authentication unverified. Model listing does not establish actual inference entitlement or quota. HTTP 401 identifies the configured credential variable and explains API keys versus subscription logins, 403 identifies access/permission problems and 402 directs users to billing; arbitrary server bodies are never exposed.

## Fixed wire failures

1. SSE parses LF, CRLF (including split chunks) and CR; EOF without an actual blank delimiter discards the unfinished event rather than synthesizing completion. A truncated [DONE] sentinel cannot authorize a tool.
2. OpenAI-compatible stream rejects multiple choices, nonzero choice index, tool fragments with invalid field types, and payload choices after a final finish. Final tool identity validation rejects duplicate or malformed identifiers. Completion requires explicit DONE and final reason.
3. Anthropic Messages validates unique block identities, start/delta/stop lifecycle, complete tool JSON and stop reason. Initial tool input is preserved rather than replaced by an invented empty object. A message that finalizes before block stop is refused.
4. DeepSeek direct preset uses documented thinking disable mode explicitly; invalid unexpected reasoning metadata with tools is rejected. No provider reasoning content is exposed or synthesized.
5. Model catalogue presentation strips unsafe controls from labels; cache remains keyed to provider, endpoint and credential identity.

## Primary contracts consulted

- WHATWG SSE event parsing: https://html.spec.whatwg.org/multipage/server-sent-events.html
- OpenAI Chat Completions streaming events: https://developers.openai.com/api/reference/resources/chat/subresources/completions/streaming-events
- Anthropic streaming and block lifecycle: https://platform.claude.com/docs/en/build-with-claude/streaming
- Anthropic fine-grained tool streaming: https://platform.claude.com/docs/en/agents-and-tools/tool-use/fine-grained-tool-streaming
- DeepSeek thinking and tool replay: https://api-docs.deepseek.com/guides/thinking_mode/
- Gemini OpenAI compatibility: https://ai.google.dev/gemini-api/docs/openai

See docs/providers.md for the existing provider-specific official reference links and configurable protocol restrictions. In particular, Mistral preview and Z.AI catalogue availability remain unverified. Cross-provider transport equivalence, signature-bearing tool replay, native web/search tools and all authenticated login paths remain outside verified capability.

## Verification scope

Focused regression tests: provider-effort.test.mjs, connection-cli.test.mjs, provider-framing.test.mjs, wire.test.mjs, token-context.test.mjs, provider-config.test.mjs, discovery-catalog.test.mjs, model-preferences.test.mjs. Actual local HTTP and fetch mocks demonstrate parsing, request route, authentication header shape, context reserve, usage accounting, rejection of invalid URL and credentials, HTTP redirects, malformed streams, and state/cache isolation. Offline deterministic evidence is distinct from native Windows or live model testing.

The additional provider/config/framing/CLI diagnostic focused run passed 31/31 tests on cloud Linux after TypeScript build, including 12 new provider-effort tests. The connection CLI regression uses an actual local HTTP fixture. Neither remote authenticated calls nor paid inference were performed.

Additional connection expansion regression: 37/37 focused tests passed on cloud Linux after the integrated TypeScript build. Six new cases cover the three new provider routes, SSE and nonstream chat, truthful protected versus public catalogue auth, rejected malformed keys and explicit 401/403/402 no-retry diagnostics. This is offline fixture evidence only; no authenticated live calls, real credential persistence, or paid inference were performed.

Session credentials use nonserialized, private process-memory overrides keyed to provider and exact endpoint. Explicit forget masks the inherited shell key without mutating the environment; restore-environment reverses the local mask. Status is key/endpoint-scoped and distinguishes present/unverified, accepted, rejected and missing. Auth observations expire after five minutes. No durable raw credential persistence, key import from other applications, or secure-erasure claim.

Connection expansion and session credential suite: 44/44 focused tests on cloud Linux after TypeScript build. Seven new cases cover exact route/auth/stream/nonstream fixtures, secret-free status and serialization, environment immutability, provider/endpoint isolation, explicit Forget and restoration, stale-key test isolation and invalid key handling. No remote authenticated requests or paid inference.

## Live streaming regression (0.0.9)

All standard direct providers use the existing Chat Completions or Messages adapters. The new safe stream status conveys actual headers, metadata presence, counts of tool argument slots, buffering or final-frame waiting, not private reasoning or partially authorized action. OpenRouter's documented repeated final accounting reason is now accepted only on its exact pinned API with matching finish fields and a content-free delta. Invalid late content and incomplete terminal frames remain rejected. Anthropic signed thinking/tool combinations fail closed rather than dropping required replay state. Actual delayed loopback HTTP proves early text/tool-count events, no emulated streaming for JSON, socket closure on user cancellation/timeout, and final provider usage consistency; cancellation does not establish remote billing termination.

The focused build and provider/framing/wire run passed 63/63 tests, including ten new streaming cases. Reference: docs/providers.md. No authenticated live-provider requests or paid inference.
