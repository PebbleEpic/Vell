# Engine admission and recovery

The native Vell tool loop validates the entire returned batch before it
requests approval or executes operations. Schema validation checks nested
values, unknown properties, duplicate JSON object keys, structural bounds,
and canonical operation duplicates. Supported MCP schemas are validated
against a deliberately restricted schema vocabulary; unsupported schemas
fail closed. Approval and workspace controls still apply separately to
each permitted operation.

Parent requests and read-only specialist requests share a per-turn request
limit, and child tools consume the same call limit as the parent. Parent
batch reservations count before specialist dispatch, so nested work cannot
consume slots reserved for later parent operations. One request remains for
parent synthesis. These limits are not a provider billing cap. No tools
are executed from a parent response arriving on the last permitted
request. Duplicate batch operations, repeated denied actions and known
identical-loop patterns are rejected before effects. This is **not** an
atomic filesystem transaction: cancellation or a later runtime error can
still leave earlier successful operations.

Completed intermediate results in interrupted native batches and clipped
results in saved sessions can be inspected locally without another model
request or reading the current working file:

```sh
vell sessions evidence SESSION
vell sessions evidence SESSION list 2
vell sessions evidence SESSION 1 1
vell --json sessions evidence SESSION 1 2
```

Use the saved session ID and entry index (or evidence ID). Evidence is
scoped to the session and its verified same-route ancestry. Pagination
is bounded. No automatic transfer to providers occurs. No-save mode does
not claim durable receipts. Existing session/retention limits apply.
A failed archive write prevents further tools; already completed effects
are not rolled back automatically.

Context measurement caches bounded, stable message contributions with
mutation checks. The cache admits repeated identities, not every one-shot
prompt. It is in-process planning data, not provider-reported tokens or a
persistent cache. Measured and estimated counts remain distinct. Unicode
surrogates are handled without conflating a malformed string and a literal
replacement character.

See [evaluation](../reports/engine-0.2.5.md) for scope and reproducibility.
