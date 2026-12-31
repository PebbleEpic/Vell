# Run an explicit model route

Vell's route engine provides project-specific, reviewed native model assignments.
A route identifies one exact provider, resolved endpoint and model ID, one workload
role, a reasoning setting, and bounded execution limits. It is not a new model,
a subscription bridge, a benchmark victory over other agents, or a background
automatic dispatcher.

## Setup

Set the credentials required by your chosen native adapters in your environment,
or start a local OpenAI-compatible server. The input file contains model metadata
only. **Do not include API keys, account tokens, credentials or private URLs.**
Replace example model IDs with exact IDs from the corresponding provider catalogue.

For example, save the following as `routes.json` within your project:

```json
{
  "version": 1,
  "profiles": [
    {
      "name": "plan-local",
      "role": "planner",
      "provider": "ollama",
      "model": "replace-with-your-exact-local-model"
    },
    {
      "name": "review-local",
      "role": "reviewer",
      "provider": "ollama",
      "model": "replace-with-your-exact-local-model",
      "budget": {
        "maxRequests": 6,
        "maxContextTokens": 16000,
        "maxOutputTokens": 2000
      }
    },
    {
      "name": "implement-local",
      "role": "coder",
      "provider": "ollama",
      "model": "replace-with-your-exact-local-model",
      "mode": "code"
    }
  ]
}
```

Then use these commands:

```sh
vell route import routes.json
vell route list
vell route show plan-local
vell route run plan-local "Plan the database migration"
vell route run review-local "Review the authentication test coverage"
vell route run implement-local "Implement the agreed migration"
vell route remove review-local
```

Import replaces the complete existing route set only after an explicit review.
It resolves each native provider configuration without contacting it. It may
require an existing environment credential even though it sends no network
request. Use `vell route run PROFILE OBJECTIVE` interactively; it never executes
a route implicitly on the basis of a prompt, configuration file, or available
credential.

A route is a fresh independent turn. The user must explicitly forward any
useful result to another route. No ordinary Vell session history is sent. A
normal resumable session is deliberately not created because opening one through
ordinary chat could drop the route-specific constraints.

## Roles and tools

| Role | Suggested use | Default mode |
| --- | --- | --- |
| planner | Concrete milestones and acceptance checks | read-only |
| coder | Reviewed implementation | read-only |
| reviewer | Correctness, security, regression review | read-only |
| researcher | Workspace research and grounded analysis | read-only |
| debugger | Failure diagnosis | read-only |
| tester | Test planning and reviewed test execution | read-only |
| documenter | Source-accurate documentation | read-only |
| general | Other focused work | read-only |

Coder, debugger, tester, documenter and general roles may explicitly use
`"mode":"code"`. Planner, reviewer and researcher stay read-only.

A safe read-only route offers local file/path inspection, text and symbol
search, dependency inspection, read-only Git operations and ephemeral plan
management. Individual filesystem inspections are reviewed. Code routes may
also create/edit text files, make a directory, and run explicitly approved
commands. Commands have the OS user's permissions and can affect resources
outside the project, so the native registry's full approval still matters.
Route mode excludes MCP/LSP, web calls, external agents, Git mutations and
recursive delegation even when the ordinary Vell mode supports them.

Researcher therefore does **not** imply internet access. Use the separately
reviewed Vell research workflow when public network research is required.

## Provider and model verification

The route stores the provider/model plus a hash of the normalized endpoint.
Changing a custom endpoint through `VELL_BASE_URL` makes a saved route invalid
until it is explicitly reimported. Official preset destinations cannot be
overridden by that environment variable. Native provider credentials come from
the corresponding existing configuration and are never saved in route state.

Before contacting the provider, Vell displays the full destination, model, role,
mode, effort, objective and limits. Approval permits a fresh catalogue GET and
then the constrained turn. A missing or ambiguous exact catalogue ID stops
before inference. A model response that omits or changes its exact requested ID
stops before any resulting tool execution. Some services return resolved
version IDs for aliases; those aliases will intentionally fail this stricter
response contract. Use the exact listed version ID where available.

OpenRouter is an intermediary: the user authorizes that destination, not its
undisclosed upstream physical host. Vell requests `allow_fallbacks:false` and
`require_parameters:true`, excludes known automatic model routers, and requires
the same response model ID. This is not an attestation of the weights or the
upstream service actually executing a model. Third-party or self-hosted services
can misreport identity and usage.

| Native adapter | Requested output parameter | Route reasoning effort |
| --- | --- | --- |
| OpenAI Chat Completions | `max_completion_tokens` | Supported exact models only |
| Anthropic Messages | `max_tokens` | Auto only under existing Vell adapter |
| Groq | `max_completion_tokens` | Auto only under existing Vell adapter |
| OpenRouter | `max_tokens` | Exact model catalogue capability required |
| Ollama | `max_tokens` | Auto under OpenAI-compatible adapter |
| LM Studio | `max_tokens` | Auto under OpenAI-compatible adapter |
| Custom OpenAI-compatible | `max_tokens` | Auto; service may not implement contract |

Other native adapters are still available in ordinary Vell mode, but route
execution refuses them until a compatible limit contract is implemented. The
fresh catalogue may itself be unavailable, incomplete, public or rate-limited.
A successful catalogue check is not an authentication, inference-entitlement,
quota, pricing, or model-intelligence guarantee.

Codex CLI, Claude Code, OpenCode and other installed agents retain their own
standalone authentication, permissions, memory and model selection. A route
does not read their tokens or try to use app subscriptions as API credentials.
Vell's existing managed-agent and team commands are separate entry points;
their explicit execution and transfer approvals are not silently enabled by
route configuration.

## Budget schema

Omitted values receive deterministic defaults based on the selected role.
Override only the desired keys. Values must be JSON integers, not strings,
negative values, or fractions.

| Field | Range | Behavior |
| --- | ---: | --- |
| `maxRequests` | 1–32 | Admitted inference requests, separate from one catalogue preflight |
| `maxToolCalls` | 1–128 | Entire tool batch must fit before execution |
| `maxWallMs` | 1,000–600,000 | Deadline including catalogue and native requests; user approval time before start excluded |
| `maxReportedTokens` | 1–1,000,000 | Cumulative usage ceiling with projected admission checks |
| `maxContextTokens` | 512–131,072 | Local tokenizer/estimate plus planned output must fit |
| `maxOutputTokens` | 64–32,768 | Requested provider ceiling; smaller than context and reported budgets |
| `maxEstimatedCostMicrousd` | 1–1,000,000,000 | Optional cost-estimate admission and observation threshold; requires user-declared prices |

A provider may impose stricter limits or use different token accounting.
The output cap is a request parameter, not an independently enforced generation
limit on the provider's machines. A server can ignore it. Vell rejects excessive
reported output before tools, or suspiciously excessive visible output. Input
context planning is either local tokenization or explicitly labelled estimation.
An available provider/verified local model context window can further reduce the
admission ceiling. If unknown, no actual window is invented.

An API response with incomplete usage is displayed as partial. A response with
missing usage cannot execute tools, and no follow-up inference can be admitted
without sufficient usage evidence. A text-only completion may still be shown,
with missing usage clearly marked. If the account bills a failed request that
omits usage, Vell has no measured way to infer that cost. A reported token
ceiling may be exceeded by one already-started server request; it stops later
activity, not the provider's bill.

Optional pricing:

```json
{
  "inputMicrousdPerMillion": 1000000,
  "outputMicrousdPerMillion": 3000000,
  "source": "https://example.invalid/replacement-pricing-reference"
}
```

Rates are **integer millionths of one USD per million tokens**. The sample
numbers mean $1/million input tokens and $3/million output tokens and are
illustrative, not current rates for any real provider. Replace the reference
with the public pricing page you consulted. The URL is not fetched or verified
by the route engine. Cost estimates use exact integer arithmetic and conservative
rounding, treating all input at the supplied rate. They omit billing details
such as cache discounts, cache writes, server tools, account-specific terms,
currency conversion and non-token fees. These are not actual charges or a hard
spending authorization/cap.

## State and failure handling

The profile store is keyed by the canonical workspace and lives under the
private Vell state root, not inside the project. The record contains only
validated route metadata. Replacement uses an exclusive writer lock, prior
revision check, flushed private temporary file and atomic replacement. It rejects
symbolic links, multi-link files, oversized state and foreign POSIX ownership or
unsafe permission bits. Windows POSIX permissions cannot establish ACL safety.
These checks are not a race-proof sandbox against malicious local OS users or
filesystem actors.

A crashed writer may leave a lock. Vell fails closed rather than deleting
an uncertain lock or overwriting configuration; verify that the named writer
has exited before recovering local state. Existing profile files are never
automatically replaced after a corrupt read.

A failed provider request, quota error, invalid response, identity mismatch,
expired deadline or denied approval stops the route. Vell does not retry inference POSTs,
fall back, re-execute an approved effect, or roll back earlier approved changes. A catalogue GET may retry once before a response body on eligible transient errors under its bounded deadline; route counters track logical catalogue checks rather than transport attempts.
Never infer that an interrupted write or command had no effect; review the
workspace and the observed tool results.

## Design research / source provenance

The implementation is original Vell TypeScript built on Vell's active native
`core/config.ts`, `core/model-preferences.ts`, `core/agent.ts`,
`core/token-context.ts`, `providers/*`, and `tools/registry.ts` primitives. It
does not import another agent's implementation or copy its prompts.

Reference behaviors consulted:

- [Hermes Agent model assignments](https://github.com/NousResearch/hermes-agent/blob/main/apps/docs/content/en/user-guide/configuring-models.md)
  and [auxiliary fallback design](https://github.com/NousResearch/hermes-agent/blob/main/apps/docs/content/en/user-guide/features/fallback-providers.md):
  task-specific model assignment and explicit fallback policy. Vell route mode
  intentionally does not implement fallback, even within configured providers.
- [Codex configuration reference](https://developers.openai.com/codex/config-reference/)
  and [Claude Code custom subagents](https://code.claude.com/docs/en/sub-agents):
  model/provider configuration, context isolation and controlled tool access.
  Vell applies these principles to a distinct reviewed task command.
- [OpenAI Chat Completions](https://platform.openai.com/docs/api-reference/chat/create),
  [Anthropic Messages](https://docs.anthropic.com/en/api/messages),
  [Groq API reference](https://console.groq.com/docs/api-reference),
  [OpenRouter parameter semantics](https://openrouter.ai/docs/api_reference/parameters),
  [Ollama compatibility](https://docs.ollama.com/api/openai-chat-completions),
  [LM Studio compatibility](https://lmstudio.ai/docs/developer/openai-compat):
  native adapter parameter contracts. These are implementation references,
  not certification that every model honors every parameter.

The route changes are opt-in adapter extensions; the ordinary native code
path retains existing alias acceptance and request behavior.

## Verification

From the repository root:

```sh
cd engine
npm run build
node --test tests/route-*.test.mjs
```

Tests use actual temporary workspace files, deterministic fake local HTTP
endpoints, and mocked official adapter responses. They exercise identity,
credentials, approvals, writes, failed post-effect requests, partial usage,
budgets, SSE frames, schema rejection, concurrency, and malformed state. They
do not spend API credits or benchmark the intelligence of real models.

### Local overhead result

Reproduce with `node tests/route-benchmark.mjs` in `engine/`. The benchmark
alternates base configuration resolution with a route's exact selection
from 32 profiles plus identity validation. It excludes catalogue traffic,
agent execution, disk I/O, and UI. On Linux x64 with Node v24.24.0, the first
run retained 20 samples of 10,000 lookups each after two warmup samples:

| Operation | Median | p95 of sample means |
| --- | ---: | ---: |
| Native configuration resolution | 0.797 µs | 0.887 µs |
| Route selection + resolution + identity validation | 2.939 µs | 3.169 µs |

This measures roughly 2.14 µs extra control-plane work per operation, rather
than a speedup. It says nothing about actual model accuracy, token generation
latency, or end-to-end user task performance.
