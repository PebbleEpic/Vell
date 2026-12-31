# Engine reliability and accounting evaluation

## Architectural reference and implementation

The supplied reference archive was inspected read-only for high-level
tool, permission, context, service, query and session architecture. Its
1,902 source files (1,332 TypeScript, 552 TSX, 18 JavaScript; approximately
30.4 MB uncompressed) inform architectural priorities, not copied
implementation. The archive was not executed, extracted into the
runtime, or included in distribution. No license or full behavioral
audit is claimed. Vell's independently authored implementations apply
the following lessons: schema-first tool admission, bounded cancellation
and execution budgets, reusable context measurements, and session-bound
evidence separated from the active model payload.

## Measured local context overhead

The checked-in benchmark compares the released 0.2.4 meter and the new
meter on a reproducible synthetic 243-message, 96-tool-call coding session.
All 56 full snapshot comparisons matched the baseline. 96 paired timed
batches ran under Node 24.24.0 on Linux x64.

| Scenario | Baseline median | Candidate median |
| --- | ---: | ---: |
| Warm known tokenizer | 0.8513 ms | 0.0182 ms |
| Changing retained tail | 0.7213 ms | 0.0168 ms |
| Unknown-tokenizer estimate | 0.0472 ms | 0.0076 ms |
| Rebuilt message identities | 0.7385 ms | 0.7934 ms |

The warm measurement improves 46.73x in this fixture, while rebuilding
every message object costs approximately 7.4% more. This is a local
planning-computation benchmark, not LLM inference speed, network latency,
overall coding-agent performance or model intelligence. Reproduction
instructions, source fingerprints and raw timings are in
[the benchmark](../benchmarks/context-message-meter-0.2.5.json).

## Correctness scope

Regression fixtures exercise malformed later calls without earlier
side effects, repeated denied and canonical duplicate operations,
request and call sharing across specialists, final-request admission,
interrupted batch receipts, and scoped immutable evidence pagination.
The validator covers native schemas, nested MCP values, ambiguous JSON,
document size/depth/node limits and generated JSON round trips.
The context suite checks mutation, cache limits, Unicode and model switches.
No live provider inference or native Windows execution is implied here.
