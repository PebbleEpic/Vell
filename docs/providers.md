# Provider configuration and compatibility

Vell connects directly to the chosen API; it does not require a Vell account, relay, or subscription. Vell uses the OpenAI-compatible chat-completions transport for the documented destination presets, not a different proprietary protocol for each preset. Anthropic remains on the existing Messages transport.

## Configure the provider

Run `vell chat --provider PROVIDER --model MODEL_ID`. Use an actual model ID from your provider's documentation or catalogue. On a source-edition Windows extraction, the equivalent is `.\vell.cmd chat --provider PROVIDER --model MODEL_ID`; register the provider credential as an environment variable before launching. In an interactive terminal, the setup wizard also offers masked API-key entry.

| Provider switch | Destination (base URL) | Credential environment variable |
|---|---|---|
| `openai` | `https://api.openai.com/v1` | `OPENAI_API_KEY` |
| `anthropic` | `https://api.anthropic.com/v1` | `ANTHROPIC_API_KEY` |
| `groq` | `https://api.groq.com/openai/v1` | `GROQ_API_KEY` |
| `openrouter` | `https://openrouter.ai/api/v1` | `OPENROUTER_API_KEY` |
| `nvidia` | `https://integrate.api.nvidia.com/v1` | `NVIDIA_API_KEY` |
| `deepseek` | `https://api.deepseek.com` | `DEEPSEEK_API_KEY` |
| `zai` | `https://api.z.ai/api/paas/v4` | `ZAI_API_KEY` |
| `zai-coding` | `https://api.z.ai/api/coding/paas/v4` | `ZAI_API_KEY` |
| `moonshot` | `https://api.moonshot.ai/v1` | `MOONSHOT_API_KEY` |
| `mistral` | `https://api.mistral.ai/openai/v1` | `MISTRAL_API_KEY` |
| `gemini` | `https://generativelanguage.googleapis.com/v1beta/openai` | `GEMINI_API_KEY` |
| `together` | `https://api.together.ai/v1` | `TOGETHER_API_KEY` |
| `fireworks` | `https://api.fireworks.ai/inference/v1` | `FIREWORKS_API_KEY` |
| `cerebras` | `https://api.cerebras.ai/v1` | `CEREBRAS_API_KEY` |
| `huggingface` | `https://router.huggingface.co/v1` | `HF_TOKEN` (Inference Providers permission) |
| `deepinfra` | `https://api.deepinfra.com/v1/openai` | `DEEPINFRA_API_KEY` |
| `sambanova` | `https://api.sambanova.ai/v1` | `SAMBANOVA_API_KEY` |
| `novita` | `https://api.novita.ai/openai/v1` | `NOVITA_API_KEY` |
| `siliconflow` | `https://api.siliconflow.com/v1` (international) | `SILICONFLOW_API_KEY` |
| `perplexity` | `https://api.perplexity.ai/orchestrator/v1` | `PERPLEXITY_API_KEY` |
| `vercel-gateway` | `https://ai-gateway.vercel.sh/v1` | `AI_GATEWAY_API_KEY` |
| `ollama` | `http://127.0.0.1:11434/v1` | No key |
| `lmstudio` | `http://127.0.0.1:1234/v1` | Optional `LM_API_TOKEN` |
| `custom` | Explicit `VELL_BASE_URL` | `VELL_API_KEY` for HTTPS |
| `anthropic-custom` | Explicit `VELL_BASE_URL` | `VELL_API_KEY` for HTTPS |

The Z.AI general API and Coding Plan have separate presets: select the coding route only for an account and plan authorized to use that endpoint. Mistral uses its specifically documented **OpenAI-compatible preview** route rather than assuming all fields of the native Mistral format match. LM Studio and Ollama must be running locally; the named preset does not launch or download a model. Use the custom endpoint configuration for a local server running on a different port.

Run `vell models --provider PROVIDER` to attempt discovery; it expects the provider's OpenAI-style `/models` catalogue for the OpenAI-compatible transport. Official documentation confirms that catalogue for NVIDIA, DeepSeek, Gemini, Kimi (Moonshot), and LM Studio. For Z.AI's two base routes and Mistral's compatibility-preview route, catalogue availability is **not verified**; provide the exact model ID directly if the route does not serve the catalogue. Together's catalogue accepts the legacy array or standard data array at its pinned base. Fireworks public models use its separate, same-origin documented management catalogue `GET https://api.fireworks.ai/v1/accounts/fireworks/models`, limited to the first returned page (management access can differ from inference access); use the exact `accounts/fireworks/models/…` identifier. Cerebras exposes a documented model catalogue. Hugging Face's router lists routed models; individual routes and token scope determine access. DeepInfra, SambaNova Cloud, Novita AI and Vercel AI Gateway use their documented OpenAI-compatible catalogue and chat route. SiliconFlow uses the international API and the documented `/models?sub_type=chat` filter. Perplexity uses the Orchestrator API, not the legacy Sonar or Agent API. Vercel AI Gateway and Perplexity are explicit gateway choices: upstream model deployment/routing and billing are controlled by the selected gateway. Vell does not request auto model selection or a fallback list. Gateway catalogues can contain non-chat models; select a documented chat model compatible with standard function tools. All catalogues are bounded to 1,000 returned entries. A model not listed is not proof that it is inaccessible; manually enter a documented model ID when necessary. Vell never invents model names or silently routes requests to a different provider.

## Reasoning effort and connection checks

- `vell effort` reports supported settings for the selected provider and model; `--effort LEVEL` or `VELL_REASONING_EFFORT` sets one explicitly. Default `auto` omits the effort field and lets the API choose. It isn't a claim about a provider's internal reasoning level.
- Explicit effort is sent only where the contract is known: native OpenAI exact GPT-5, GPT-5-mini, GPT-5-nano, GPT-5.1 and GPT-5.2 model IDs with documented model-specific levels; OpenRouter exact model IDs advertising `reasoning.supported_efforts` in their current catalogue. An effort request to OpenRouter may first load the catalogue. No guessed aliases, private model labels, or generic effort for unknown models. A provider that has no implemented selector offers only `auto`. Invalid or unsupported explicit requests fail before inference rather than silently ignoring the choice.
- OpenRouter uses the documented `reasoning` object and excludes reasoning text. Vell does not replay opaque reasoning metadata required by certain tool-using models; when such metadata is returned with tool calls, Vell fails closed. Use a documented standard tool-compatible model. This is not support for every model in that catalogue.
- `vell providers test` explicitly checks the selected endpoint using GET requests only. OpenRouter also uses its documented protected current-key route; this verifies authentication without revealing account data. The exact OpenAI, Anthropic, Novita, SiliconFlow and Perplexity Orchestrator catalogues document authenticated access; Vell reports credentials accepted after a successful GET with a non-empty key there. Remaining catalogues, including the public DeepInfra and SambaNova model lists, are not treated as authentication proof. Catalogue reachability, credential validation and actual inference entitlement are distinct. It does not submit a prompt, test paid generation, or verify quota.
- For HTTP 401 replace the named provider's API key in the current shell or enter it using masked interactive setup, then run the connection test. An app subscription login is not an API key. Session credential changes use an in-memory override scoped to provider and exact endpoint; they never edit the parent shell environment, account state, or files. Forget suppresses inherited credentials for this run; use the Environment action to restore them explicitly. Recognized environment keys are marked present, not validated. A connection test records recent acceptance or 401 rejection for that key/endpoint only (expires after five minutes); replacing a key clears its prior check. Permission, billing or network failures are not proof of a bad key. No raw credentials are written automatically by Vell. For 403 check account permission and model access; for 402 check billing. No automatic provider fallback or inference retry is attempted by the diagnostic. Error descriptions omit arbitrary server-provided text and never echo the configured key.


An API key does not guarantee free access, a valid subscription, adequate rate limits, or access to every model. Check the provider's actual terms and pricing before sending requests. No provider-side web tools, hosted agents, OAuth, paid account login, automatic purchase, or free quota bypass is implemented by these presets.

## Live streaming and cancellation

Vell requests streaming by default for its direct Chat Completions-compatible and Anthropic Messages adapters. Visible assistant text is rendered as received from the actual SSE stream, not broken up artificially after provider completion. `--no-stream` requests a normal complete response. If a provider returns normal JSON to a streaming request, Vell reports a buffered response and displays the complete answer only after parsing it.

- A connected stream means SSE headers were received; it does not mean the provider has generated text. A reasoning indicator is driven only by actual provider reasoning metadata or a thinking block, with no hidden reasoning text, signatures, or private reasoning content displayed.
- Tool-argument generation is a count of pending protocol slots only; raw fragments are not forwarded to the display, logged as proposed actions, or executed. Validated tool calls and their ordinary approval/execution lifecycle begin only after the provider's explicit terminal protocol conditions.
- The OpenRouter API intentionally repeats the final finish reason and native reason in a final content-free accounting chunk. Vell accepts exactly one matching measured-usage accounting frame on the documented pinned OpenRouter endpoint; a late text/tool/reasoning payload, different finish reason, repeated accounting frame or other protocol ambiguity fails closed. An actual `[DONE]` event is still required. Other OpenAI-compatible transports remain strict about late choices.
- Anthropic text and standard tool-input JSON deltas stream independently; finished content blocks and a final message stop are required. A reply containing opaque thinking metadata and function tools fails closed because replay of signed thinking is not implemented.
- Usage is reported from the completed response, once; missing/incomplete final usage is not recorded as a measured zero. An actual terminal frame must arrive. Cancel or timeout tears down the local body reader/socket; whether remote inference or billing stops depends on the provider. Vell cannot promise remote work is cancelled.
- Live streaming supports the standard documented JSON/SSE formats, not every model-specific reasoning replay mechanism, server-hosted tool, Responses-API protocol, or proprietary extension.

The following primary specifications inform the wire lifecycle: [OpenAI Chat streaming](https://developers.openai.com/api/reference/resources/chat/subresources/completions/streaming-events/), [Anthropic Messages streaming](https://platform.claude.com/docs/en/build-with-claude/streaming), [Anthropic tool argument streaming](https://platform.claude.com/docs/en/agents-and-tools/tool-use/fine-grained-tool-streaming), and [OpenRouter final usage and cancellation](https://www.openrouter.ai/docs/api_reference/streaming).

Ten additional regressions in `engine/tests/provider-live-stream.test.mjs` exercise actual delayed loopback HTTP text and tool-slot events before completion, split UTF-8 and CRLF, buffered JSON fallback and explicitly nonstreamed replies, abort and after-headers timeout/socket close, exact OpenRouter accounting frames, and refusal of unsupported signed-reasoning tool replay. The server withholds its final response until the early event has been independently asserted. These are protocol fixtures, not authenticated live-provider latency, token quality or Windows terminal benchmarks.

## Security boundary

- Named providers use compiled HTTPS destinations. `VELL_BASE_URL` cannot override these preset destinations; a wrong environment variable cannot send the named provider's key to a custom host.
- Remote custom endpoints require HTTPS, a deliberately supplied base URL, and a separate `VELL_API_KEY`. HTTP is accepted only for loopback hosts (`localhost`, `127.0.0.1`, or `[::1]`).
- URL credentials, query strings, fragments, unescaped whitespace, backslashes, and ASCII control characters are rejected. Credential headers reject control characters.
- Local endpoint credentials are optional by default. If LM Studio authentication is enabled, supply the API token via `LM_API_TOKEN`; the HTTP transport then sends it as a Bearer credential.
- The existing transport rejects HTTP redirects rather than following them with credentials, bounds responses, times out requests, and reports sanitized provider errors. Local loopback servers are still trusted recipients of submitted prompts. Project data is sent to the selected provider when using its inference service.
- No credentials or live provider requests were used for testing these presets.

## Model compatibility limits

Selecting a provider means its documented endpoint and credential can be configured; it does **not** imply that every model or every API feature is compatible with the current chat-completions loop.

- Only standard chat-completions text, SSE chunks, function calls, and ordinary tool-result messages are supported by this transport. No provider-specific Responses API, thought signatures, hidden reasoning metadata, or multimodal/native tools are implemented.
- DeepSeek's current default thinking mode requires previous assistant `reasoning_content` to be replayed on function-tool turns. The direct DeepSeek preset explicitly requests the documented non-thinking mode and rejects unexpected reasoning metadata accompanying tool calls. This request contract is fixture-tested, not live-verified. Kimi K3 models require preserved complete assistant metadata through their multi-turn API. Vell does not yet replay provider-specific reasoning content; reasoning-heavy multi-turn agent loops are **not supported/verified**.
- Gemini's newer thinking models may also require thought-signature metadata during multi-turn function calling; this is not implemented and no broad Gemini tool-compatibility claim is made.
- Z.AI, NVIDIA, Mistral and LM Studio may expose models with nonstandard thought/reasoning fields, tool IDs, tool calling capabilities, or streaming behavior. Select only models whose documented protocol matches the standard text-plus-function schema; do not assume every catalogue entry has tool support. Mistral's explicit OpenAI route is in public preview.
- Displayed thinking indicators reflect elapsed provider activity, not actual reasoning text. The adapter does not display, synthesize, or expose a chain of thought.

## Official primary documentation consulted (December 30, 2026)

- NVIDIA [LLM API reference](https://docs.api.nvidia.com/nim/reference/llm-apis) and [hosted base URL/catalogue](https://docs.nvidia.com/nim-operator/3.1.3/guardrail.html).
- DeepSeek [API quickstart](https://api-docs.deepseek.com/), [model catalogue](https://api-docs.deepseek.com/api/list-models/), and [thinking-mode contract](https://api-docs.deepseek.com/guides/thinking_mode/).
- Z.AI [quickstart](https://docs.z.ai/guides/overview/quick-start) and [Coding Plan route](https://docs.z.ai/scenario-example/develop-tools/cline).
- Moonshot / Kimi [API quickstart](https://platform.kimi.ai/docs/get-your-api-key), [chat completions and preserved thinking](https://platform.kimi.ai/docs/api/chat), [models](https://platform.kimi.ai/docs/api/list-models), and [K3.2 Flash guide](https://platform.kimi.ai/docs/guide/kimi-k3-2-flash-quickstart).
- Mistral [OpenAI compatibility](https://docs.mistral.ai/inference/conversations/chat-completion), specifically the compatibility section.
- Gemini [OpenAI-compatible API](https://ai.google.dev/gemini-api/docs/openai).
- Together [API key configuration](https://docs.together.ai/docs/administration/api-keys) and [SDK integrations](https://docs.together.ai/docs/inference/sdk-integrations).
- Fireworks [OpenAI compatibility](https://docs.fireworks.ai/tools-sdks/openai-compatibility) and [model listing](https://docs.fireworks.ai/api-reference/list-models).
- Cerebras [model listing](https://inference-docs.cerebras.ai/api-reference/models/list-models).
- Hugging Face [Inference Providers](https://huggingface.co/docs/inference-providers/index) and [model discovery](https://huggingface.co/docs/inference-providers/hub-api).
- DeepInfra [Chat Completions](https://docs.deepinfra.com/chat/overview) and [documented catalogue route](https://docs.deepinfra.com/integrations/openshell).
- SambaNova [Cloud model listing and chat](https://sambanova-systems.mintlify.dev/docs/en/integrations/make) and [model-list schema](https://docs-prod.sambanova.ai/docs/api-reference/endpoints/model-list).
- Novita [API base URL and required authorization](https://docs.novita.ai/api-reference/api-reference-overview), [model list](https://docs.novita.ai/pt-BR/api-reference/model-apis-llm-list-models) and [chat completions](https://docs.novita.ai/ja/api-reference/model-apis-llm-create-chat-completion).
- SiliconFlow [international OpenAI quickstart](https://docs.siliconflow.com/en/userguide/quickstart), [authenticated model catalogue and chat filter](https://docs.siliconflow.com/en/api-reference/models/get-model-list).
- Perplexity [Orchestrator base URLs](https://docs.perplexity.ai/docs/getting-started/overview), [Orchestrator catalogue](https://docs.perplexity.ai/api-reference/gateway-models-get).
- Vercel AI Gateway [Chat Completions and key](https://vercel.com/docs/ai-gateway/getting-started), [public model catalogue](https://vercel.com/docs/ai-gateway/models-and-providers).
- OpenAI [authenticated models list](https://developers.openai.com/api/reference/resources/models/methods/list), [Chat Completions API](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create), [GPT-5.1](https://developers.openai.com/api/docs/models/gpt-5.1) and [GPT-5.2](https://developers.openai.com/api/docs/models/gpt-5.2).
- Anthropic [model listing](https://platform.claude.com/docs/en/api/models/list).
- OpenRouter [reasoning contract](https://www.openrouter.ai/docs/guides/best-practices/reasoning-tokens) and [current API key endpoint](https://www.openrouter.ai/docs/api/api-reference/api-keys/get-current-api-key).
- LM Studio [OpenAI-compatible routes](https://lmstudio.ai/docs/developer/openai-compat), [models](https://lmstudio.ai/docs/developer/openai-compat/models), and [authentication](https://lmstudio.ai/docs/developer/core/authentication).

## Verification

Offline regression tests in `engine/tests/provider-config.test.mjs` assert exact destinations, credential selection, required credentials for every remote preset, model and stream argument precedence, local no-key operation, optional local token, malicious custom URL rejection, and preservation of existing providers. The focused configuration, reasoning, connection and framing suite completed **44/44 passing tests** on the cloud Linux Node 24 environment after compiling TypeScript. `provider-effort.test.mjs` verifies the four new adapter routes, explicit and unsupported effort, credential-scoped dynamic catalogue, GET-only connection tests and redaction; `provider-expansion.test.mjs` verifies the new DeepInfra, SambaNova and Novita adapters (catalogue, SSE and ordinary JSON chat), protected catalogue status and 401/402/403 no-retry/redaction behavior; `provider-session-credentials.test.mjs` covers exact provider and endpoint scoping, explicit forget/restore, redacted status, stale-key isolation and the three additional gateway/international adapters; `connection-cli.test.mjs` exercises the actual CLI against a loopback fixture. The suite also intercepts the real provider adapter's fetch calls to verify request destinations, HTTP authorization headers, catalogue and chat paths, decoded response, and stream argument for each new preset, using deterministic fixture responses and no network. These are configuration/security and offline wire-shape tests, not a remote provider integration benchmark. Perform live authenticated endpoint and model-specific tests separately before claiming interoperability.

The expanded live-streaming provider/framing/wire regression run passed **63/63 tests** after TypeScript compilation on cloud Linux, including 10 new tests described above. No live remote credentials or paid inference were used.
