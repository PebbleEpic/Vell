# Provider transport reliability in Vell 0.2

Vell distinguishes a model's observed reply from its transport, accounting and
tool-execution state. A connection error, rate limit or incomplete stream is
not a successful coding turn. No provider's hidden reasoning is rendered as
text or replayed as an invented substitute for the original model.

This release changes the native HTTP adapters. External CLI and managed
providers continue to use their own transport and authentication. There is
no claim that Vell can see their internal retries, credentials, quota or
billing.

## Retry policy

| Operation | Automatic behavior |
| --- | --- |
| GET exact model catalogue | At most one bounded additional attempt |
| GET account/key check | No automatic retry |
| POST chat/messages inference | No automatic retry |
| Interrupted or malformed response body | No automatic retry |
| Invalid response identity, usage, protocol or tool shape | No automatic retry |
| Authentication, payment or permission failure | No automatic retry |
| Redirect | Never followed by the native HTTP adapter |

Only these known catalogue paths are eligible: `/models`,
`/models?sub_type=chat`, and `/accounts/fireworks/models`. This does not make
arbitrary GET URLs eligible.

For an eligible catalogue request, one repeat may occur after a fetch/connection
failure before successful headers, HTTP 408, 502, 503 or 504, or HTTP 429 with a
valid Retry-After delay. HTTP 429 without a valid delay is reported without a
repeat. A general HTTP 500 is not assumed transient. The default delay for
eligible temporary gateway/connection errors without a valid header is 120 ms.
Recognized Retry-After formats are nonnegative delay-seconds and strict
IMF-fixdate. Huge numeric delays saturate an explicit numeric diagnostic and
are never shortened into the retry window.

No repeat happens if the requested delay exceeds 1,500 ms, fewer than 50 ms
would remain after the delay, the cancellation signal is fired, or the first
retry has already been consumed. The same original wall-clock deadline covers
waiting, both attempts and the successful response body. In a route command,
the one logical catalogue preflight may therefore involve up to two eligible
fetch attempts. A route's inference requests are still never replayed.

A provider gateway, router, load balancer or underlying transport library may
have its own behavior outside Vell's process. Vell does not attest to upstream
provider execution, actual billing or their internal retry policies.

## Error and status contract

`ProviderError` retains its existing Error message and optional numeric HTTP
`status`. It additionally exposes a safe structured `failure` record:

| Field | Meaning |
| --- | --- |
| `kind` | Stable error classification |
| `phase` | before_request, headers, retry_wait, body or protocol |
| `method` | GET / POST when known |
| `attempts` | Number of fetch attempts started by this adapter operation |
| `elapsedMs` | Monotonic local elapsed time |
| `requestMayHaveBeenSent` | Conservative marker: a failed request may already have reached the provider |
| `retryAfterMs` | Observed numeric server delay where valid |
| `retryAfterSaturated` | Mark numeric overflow; the delay is too large for retry |
| `automaticRetry` | not_permitted, exhausted, delay_exceeds_limit or not_applicable |

Classification distinguishes authentication (401), access (403), billing
(402), rate limit/quota (429), unavailable service (408 and 5xx), other HTTP
rejection, connection errors, cancellation, deadline, response size,
interrupted body, invalid UTF-8, invalid JSON, protocol violations and identity
violations. Invalid local configuration or resource errors are reported before
network contact. None of these categories guesses that an account has credits
remaining, that a timed-out request had no effect, or that inference was free.

A failed POST explicitly says it is not replayed at the HTTP layer. Once the
request was started the marker remains possible-send even if there was no
successful response. User-facing text does not reproduce API error response
bodies, arbitrary thrown causes, URL parameters, credentials, prompts,
untrusted response headers or hidden chain-of-thought.

`makeProvider(config, observer?)` and `testConnection(config, signal?, observer?)`
accept an optional transport observer without changing their established call
signatures. It receives safe measured events:

- `attempt`: method, sequence and elapsed time.
- `headers`: actual returned status and elapsed time.
- `retry_wait`: real scheduled delay for the catalogue GET.
- `body_end`: downloaded byte count and body consumption outcome.

An observer can cancel explicitly, but a thrown observer exception is
non-authoritative and does not trigger a repeated request. The events contain
no prompt, model ID, URL, keys, authorization headers, or response text.
The normal Agent/TUI emits real provider stream activity independently; this
diagnostic interface is not synthetic progress or a promise that every host
renders every event.

`lastCompletedTransport(provider)` returns a copy of the last settled
transport report, including body bytes, headers latency, retry wait elapsed
time, body consumption timing, status and attempts. An explicitly terminal
stream that the consumer stops reading is labelled `consumer_stopped` rather
than bad network interruption or full body completion. It does not report
inference performance beyond the local observed transport. Use a fresh adapter
to attribute one operation independently; parallel operations can finish in
either order. A header failure has no successful response object, so use its
structured error rather than a prior timing report.

`testConnection` returns this safe report when catalogue retrieval succeeded
and `failure` on structured errors. A recovered catalogue check says it
recovered after a bounded retry. A successful public catalogue fetch is not
proof of authenticated inference, model entitlement or quota.

## Provider destination and response identity

Each native adapter clones its configured URL, provider/model, key and route
policy upon construction. Mutation of the caller's original Config cannot
redirect subsequent adapter operations or change their model/credential.
Named provider configurations additionally check the resolved destination and
protocol against the existing official preset. Fireworks' explicit alternate
catalogue resource is narrowly permitted only through its catalogue GET.
Custom compatible providers retain the user's explicit endpoint and protocol.

Endpoint validation rejects credentials in URLs, query/fragment on base URLs,
malformed path references, non-HTTPS remote bases and scope mismatches.
Redirects are disabled; a redirect does not transfer the API key or prompt to
the redirect target. These guarantees concern this native adapter, not a
malicious local OS user who can alter the application or the underlying system
trust store.

For ordinary adapters, declared response ID/model values can be absent and a
provider may resolve a requested alias to a version. Once declared within a
single response they must remain identical. An invalid/control-character ID
or a changed response model fails before tool dispatch. Explicit routes retain
their stronger exact-model-required contract and catalogue preflight. Neither
an API-supplied name nor consistency proves actual model weights.

## Real streaming and executable call integrity

The HTTP parser accepts UTF-8 bytes across fragments, including split code
points, CR, LF, and split CRLF. A complete SSE event needs a concluding empty
line. EOF is not a signal to execute calls. Server SSE `retry` or Last-Event-ID
instructions cannot initiate a reconnect or replay.

The configured response byte limit (2 MiB) applies to actual decoded transport
bytes as they are consumed, even without a Content-Length header. A declared
oversized response is also refused. Individual SSE event data is capped at
512 KiB, field count at 4,096, event count at 32,768 and event-type bytes at
128. Fatal malformed UTF-8 and invalid JSON are distinct failures.

OpenAI-compatible streams retain legitimate split tool IDs, names and JSON
arguments while rejecting duplicate field identity fragments, duplicate tool
indices within a frame, multiple ambiguous choices, late deltas after finish,
wrong argument types, oversize fragments and malformed complete argument
objects. Tool IDs and names are bounded and validated. Duplicate complete
accounting frames and decreasing cumulative reports cannot replace earlier
evidence with smaller usage. OpenRouter's documented content-free final
accounting-frame exception remains narrowly supported.

Anthropic Messages requires a unique start, properly opened/closed ordered
content blocks, typed deltas and final message stop. Contradictory initial
content, repeated blocks, malformed arguments, unsupported block kinds, tool
arguments oversized while streaming and decreasing cumulative usage fail
closed. Private thinking/signature contents are not exposed. Standard
text-delta events remain visible in real time.

A provider response needs a valid finish condition and complete tool-call
arguments. Incomplete or fractured replies may display their **partial text**
but return **no executable tool calls**, including for low-level adapter
callers outside the ordinary Agent. Missing usage is not relabelled as zero.
The native Agent or route still validates the allowed tool schema and requests
user approval before the actual effect. An already-approved earlier effect is
never silently undone or replayed after a failure.

## Evidence

Use the existing TypeScript build and tests:

```sh
cd engine
npm run build
node --test tests/provider-*.test.mjs tests/route-*.test.mjs tests/token-context.test.mjs
node tests/provider-reliability-benchmark.mjs
```

The reliability tests exercise actual localhost HTTP connections and deterministic
mocked official responses. They verify every retry boundary, before-request,
header, retry-wait and body cancellation, real body bytes, redirect refusal,
scope drift, malformed and duplicate responses, honest timing fields, secret
redaction, old provider behavior and no POST replay. No live paid provider
inference or model-intelligence benchmark was performed.

### Loopback timing sample

Linux x64, Node v24.24.0, warm process. The benchmark discarded two warmups per
scenario and retained the reported sample counts. A local HTTP server supplied
small deterministic JSON replies and counted actual received requests.

| Scenario | Runs | Server requests | Median | p95 |
| --- | ---: | ---: | ---: | ---: |
| Normal catalogue GET | 32 | 32 | 0.560 ms | 1.431 ms |
| Normal inference-shaped POST fixture | 32 | 32 | 0.526 ms | 0.774 ms |
| 503 + zero-second Retry-After catalogue recovery | 32 | 64 | 1.864 ms | 2.100 ms |
| 503 + default 120 ms bounded catalogue recovery | 7 | 14 | 121.556 ms | 121.891 ms |
| 503 + two-minute Retry-After, reject immediately | 32 | 32 | 0.316 ms | 0.613 ms |
| 429 inference-shaped POST, no replay | 32 | 32 | 0.420 ms | 1.713 ms |

The rejection measurements show the intentionally bounded local control-plane
behavior, not that any external provider will respond this quickly. The 120 ms
case intentionally waits rather than creating a tight retry loop. No benchmark
here demonstrates a reduction in real API model latency or establishes
superiority over Codex, Claude Code or Hermes Agent.

## Design references

- [RFC 9110: HTTP Semantics](https://www.rfc-editor.org/rfc/rfc9110.html), HTTP
  safety/idempotence and Retry-After semantics.
- [WHATWG Server-Sent Events](https://html.spec.whatwg.org/multipage/server-sent-events.html),
  UTF-8 stream framing, line endings and event dispatch. Vell intentionally
  does not implement browser EventSource reconnection semantics for inference.
- [Anthropic streaming Messages](https://docs.anthropic.com/en/api/messages-streaming)
  and [OpenAI Chat Completions streaming](https://platform.openai.com/docs/api-reference/chat-streaming),
  provider message framing and usage contracts.

The source changes are original engineering in Vell's native adapters,
not imported competitor code. The strict route behavior is separate from
ordinary alias compatibility.

### Credential echo hardening

Even an authenticated service might reflect the configured credential in its
public response. Both native text adapters apply a per-completion exact-key
stream filter. Its prefix matcher retains only the possible suffix that could
start the key; ordinary unmatched text still arrives immediately. A complete
match is replaced with a safe marker. Only a successfully finalized response
can release a remaining ordinary partial prefix; an interrupted or invalid
response discards it. Returned text uses the same filtered material as events.

Executable tool arguments are different: changing their contents changes the
meaning of the action. A pre-dispatch check rejects the entire complete tool
batch if the configured key appears in a call ID, tool name, raw argument JSON,
or recursively decoded argument values or property names. It does not rewrite
or partially execute the batch. This includes escaped representations that
would evade a literal substring check on the serialized argument stream.

These are exact-current-key protections, not a general secret-detection model
or protection against arbitrary transformations, other credentials, malicious
local applications or prompt data that the user explicitly sends. Tests cover
fragmented credentials, overlapping prefix patterns, unusual short keys,
Unicode, incomplete-stream handling, buffered replies, and escaped nested
arguments in both protocols. No provider call in this privacy regression suite
uses live credentials or paid inference.
