# Vell 0.8 token context measurement

Vell distinguishes a **local planning estimate** of the active request from the **provider-reported usage** of a completed request. They describe different things. A native model's current input may be larger or smaller than its last request after a new message, compaction, retrieved reference, or tool call. A managed external coding agent owns its own hidden context; Vell must not treat that agent's output totals as current window utilization.

## Local meter and budgets

- For recognized direct OpenAI API text model families, Vell lazily loads a pinned, offline JS BPE implementation. The selected encoding is `o200k_base` or `cl100k_base`, matching OpenAI's published model mappings. Message text and local tool/schema argument representation are tokenized. Vell **estimates** request framing and the provider's hidden serialization; a local BPE count is not claimed as exact charged tokens.
- For unknown tokenizers, Vell uses the explicitly labeled planning heuristic of about two UTF-8 bytes per token. Tokenizer failure, individual content beyond 128 KiB, lone surrogate input, or long continuous dense/whitespace runs use a conservative byte-count fallback with an estimate label. The JS implementation's pair-merge complexity makes bounding adversarial strings important.
- Breakdown categories are disjoint: system instructions; conversation text and approximate message framing; explicitly attached repository context and repository read/search outputs; other tool results and call arguments; tool schemas; archived summary excerpts. They sum to the local planning total. Cached tokens are **not** subtracted from the context because cached prompt still occupies logical input context.
- The output reserve defaults to 4,096 tokens (25,000 for selected documented direct OpenAI reasoning models), capped by known model max output and one-quarter of known context. For supported direct OpenAI and Groq endpoints with known context metadata it sets `max_completion_tokens`; OpenRouter's documented `max_tokens` is used when context metadata is known. Anthropic requires `max_tokens`, which matches the reserve. Other compatible services retain existing request behavior; **the reserve there is a planning allowance, not an enforced output limit**. No new unsupported request parameter is guessed.
- Utilization equals planned input divided by known/configured window. Available means window minus planned input and reserved output, clamped to zero. If limit is unknown, available and utilization are unknown (null), not invented percentages. Existing bounded local byte/message safety ceilings still apply regardless of large advertised context windows.

## Model metadata

| Provider | Metadata source |
|---|---|
| OpenAI | Small exact-ID table of documented model limits, distinct from account catalogue/entitlement. New aliases/snapshots need a documented exact entry. Recognized tokenizer families may have unknown limits; newer documented model limits can coexist with an estimated tokenizer. Model metadata does not imply Chat Completions tool support (e.g. some models require the Responses API). |
| OpenRouter | Model list `context_length`, conservatively also top provider's context limit when present, and `top_provider.max_completion_tokens`. Actual routing may differ. |
| Groq | Model list `context_window` and optional `max_completion_tokens`. |
| Anthropic | Model list `max_input_tokens` when returned, plus `max_tokens`. The documented input-only cap is used as a conservative combined planning allowance, not an invented total context window. |
| Generic compatible/local/external | Unknown unless explicitly configured for local/custom provider; no interpretation of arbitrary similarly named fields. |

Catalogue metadata is obtained through the existing authenticated `listModels` call when requested (no additional hidden inference requests). The cache holds at most 4,000 in-memory model entries for 30 minutes, keyed by exact provider name, SHA-256 of canonical endpoint, and exact model ID. Refresh replaces the endpoint's entries; duplicate IDs are considered ambiguous and ignored. No keys, configuration secrets, account details or raw prompt text are cached. Metadata is parsed only for the documented official destinations; a custom endpoint returning OpenAI-looking model IDs is never treated as OpenAI.

No background account calls are made just to show a percentage. If catalogue metadata is absent, stale or the configured API version doesn't return it, the meter honestly reports unknown. A catalog listing does not prove account access, inference success or actual token capacity. Runtime output cap and server-side enforcement remain subject to its API.

### Explicit local/custom budgets

PowerShell:

```powershell
$env:VELL_CONTEXT_WINDOW = "16000"
$env:VELL_CONTEXT_OUTPUT_RESERVE = "3000"
$env:VELL_CONTEXT_MODEL = "my-local-model"
.\vell.cmd setup
```

`VELL_CONTEXT_WINDOW` (2 to 100,000,000) is an explicitly user-configured local allowance, not authenticated model metadata. It applies to custom, anthropic-custom, LM Studio and Ollama providers only. The optional `VELL_CONTEXT_MODEL` restricts it to one exact selected model; use it when switching models with different windows. If omitted, the configured allowance applies to local/custom models during that process. The optional `VELL_CONTEXT_OUTPUT_RESERVE` must be a positive integer smaller than the window. Malformed settings are rejected rather than silently guessing. A configured allowance is not a guarantee of a local server's own max generation or context limits; configure the server as appropriate. Official native providers ignore the environment override.

## Measured request telemetry

For OpenAI-compatible replies Vell recognizes `prompt_tokens`, `completion_tokens`, and optional `prompt_tokens_details.cached_tokens` / `cache_write_tokens` when provided. Direct OpenAI streaming explicitly requests usage. Groq may report usage in its documented extension. Other adapters can report usage unsolicited. An incomplete stream is not presented as final measured usage.

Anthropic separately reports uncached `input_tokens`, `cache_read_input_tokens` and `cache_creation_input_tokens`; Vell adds all three for total input context and records reads/writes separately. Streaming cumulative fields are joined with the initial event, not added twice. Missing or malformed required fields mean usage unavailable, not zero; legitimate zero remains zero. The last measured provider usage is kept distinct from the active local estimate. It does not replace that estimate or establish current utilization. Real account inference remains unverified; wire-contract tests use deterministic fixtures only.

## Provenance and source documentation

The MIT OpenAI/dqbd implementation is vendored narrowly with base64-js notice, exact npm tarball fingerprints and reproducible verification: [vendor README](../engine/vendor/tokenizer/README.md). No full upstream SDK, unreviewed install script, runtime network tokenizer download, node_modules or native executable is required. Original source archive reference: `src/services/tokenEstimation.ts` separates rough and provider counts; original private service integration was not executed or reused. Vell follows the documented model metadata and usage semantics below.

Primary references checked for this release:
- [OpenAI tiktoken model encoding mapping](https://github.com/openai/tiktoken/blob/main/tiktoken/model.py)
- [GPT-4o](https://developers.openai.com/api/docs/models/gpt-4o), [GPT-4.1](https://developers.openai.com/api/docs/models/gpt-4.1), [GPT-4.1 mini](https://developers.openai.com/api/docs/models/gpt-4.1-mini), [GPT-4.1 nano](https://developers.openai.com/api/docs/models/gpt-4.1-nano), [GPT-5](https://developers.openai.com/api/docs/models/gpt-5), [GPT-5.2](https://developers.openai.com/api/docs/models/gpt-5.2), [GPT-5.5](https://developers.openai.com/api/docs/models/gpt-5.5), [GPT-5 chat](https://developers.openai.com/api/docs/models/gpt-5-chat-latest), [GPT-4 Turbo](https://developers.openai.com/api/docs/models/gpt-4-turbo)
- [GPT-5 mini](https://developers.openai.com/api/docs/models/gpt-5-mini), [GPT-6.1 Terra](https://developers.openai.com/api/docs/models/gpt-6.1-terra), [GPT-6.2 Sol](https://developers.openai.com/api/docs/models/gpt-6.2-sol), [GPT-6.2 Astra](https://developers.openai.com/api/docs/models/gpt-6.2-astra), [GPT-6.3 Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra), [OpenAI reasoning/output reserve guidance](https://developers.openai.com/api/docs/guides/reasoning)
- [OpenAI Chat Completions creation](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create), [streaming usage](https://developers.openai.com/api/reference/resources/chat/subresources/completions/streaming-events), [prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching)
- [OpenRouter model metadata](https://openrouter.ai/docs/guides/overview/models), [request parameters](https://openrouter.ai/docs/api_reference/parameters)
- [Groq API model and chat reference](https://console.groq.com/docs/api-reference)
- [Anthropic Models API](https://platform.claude.com/docs/en/api/models/list), [Prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)

## Tests

```sh
cd engine
npm run build
node --test tests/token-context.test.mjs
```

Fixtures verify exact familiar English and multilingual text tokenization, special-looking strings as literal content, bounded fallback, unknown windows, exact provider/endpoint/model isolation, duplicate and malformed metadata, disjoint accounting, measured-vs-estimated fields, cache components, explicit configured local limits, mocked native provider catalogue and streaming behavior, output reserve, and unchanged custom-compatible requests. All fixtures use in-process HTTP substitutes and no live provider credentials.

### Local tokenizer performance

`node engine/tests/token-context-bench.mjs` exercises 81 fixture messages without inference. The original pinned constructor produced 12,978 planning tokens, 408 ms cold and 306 MiB RSS point sample; the encode-only adaptation produced the identical total, ~348 ms cold and ~108 MiB RSS point sample, with 30 warm samples and median ~0.332 ms. See `evidence/token-context-bench-upstream.json` and `evidence/token-context-bench.json`. These are single cold process samples on Linux, not model latency or peak/RSS guarantees. Tests also compare every forward rank of the two pinned encoders against the unchanged default constructor.
