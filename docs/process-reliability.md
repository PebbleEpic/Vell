# Bounded command supervision

Vell executes explicit argument vectors with no shell invocation by the command driver.
Existing command review, workspace restrictions, supported callers and minimal inherited
environment remain in force. This work does not grant a model permission to run more commands,
install packages, or perform automatic retries.

## Process lifecycle

On POSIX, Vell forks a small first-party Node supervisor in a new detached process group/session.
The supervisor launches the reviewed command without its own shell or private IPC channel.
It forwards the command's stdout, stderr, and optional stdin with ordinary stream backpressure.
The supervisor sends lifecycle metadata across a private control channel; the requested
command's output is never parsed as a control message.

The supervisor anchors the group while the command is running **and** while descendants
retain its inherited output pipes. This matters if the initial command exits before its children.
The supervisor stays alive until the command's close event and the parent's release message.
A timeout, cancellation or output-limit violation can therefore target a still-owned group
rather than try to kill a PID that belonged to a reaped command.

A forced POSIX stop makes a single SIGKILL request to the active supervisor's group.
Vell waits for close and makes bounded, read-only observations of whether that group is absent
or contains live members. On Linux, /proc observations distinguish still-running members from
defunct/zombie entries. The observer never sends signals to discovered PIDs, never scans process
names for targets, and never performs a second speculative kill against a potentially reused PID.
Parent IPC loss also requests termination of the supervisor's **own** group while it is alive.

The group observation is not a proof of arbitrary process-tree cleanup. A command may deliberately
escape its process group, use an already-running service, persist effects elsewhere or create
work that this subprocess supervisor cannot observe. Ordinary successful completion does not
silently terminate background processes that have released the command's output pipes. It records
that descendants were **not checked**. Child-process supervision is not filesystem rollback, a
sandbox, network isolation or an undo system.

If the supervisor or pipe release fails, cleanup is bounded. Unconfirmed cleanup is clearly
marked, whether because the group signal/close could not be observed, because the process census
was incomplete, or because live members were still observed. Do not automatically retry work with
an uncertain outcome.

### Windows

Node's standard process APIs do not provide this POSIX group anchor or a native Windows Job Object.
Forced Windows stops now target only the exact live direct child through its process handle.
Vell intentionally does **not** run a separate taskkill-by-PID helper which could race PID reuse.
Descendant cleanup is marked **unconfirmed** on a forced Windows stop, including nested npm/script
processes. Inspect any surviving children before retrying. A Windows Job Object implementation and
native Windows verification remain future work; Linux test results are not Windows test results.

## Output and resource limits

The caller retains its existing timeout, output and optional stdin limits.

- One raw byte budget covers stdout and stderr together.
- One retained UTF-8 byte budget also covers both streams together. Invalid UTF-8 uses replacement
  characters, but their encoded size cannot expand beyond the retained cap.
- A streaming decoder preserves valid split Unicode characters when they fit the budget.
- Bounded chunks are flattened into blocks, rather than retaining every incoming slab or a
  separate permanent object for every tiny write.
- The live output callback sees the same complete retained per-stream prefix; callback failures
  do not interrupt process supervision.
- The raw counts describe bytes actually delivered to Vell before termination, not output a child
  might have produced after its pipes were closed or after being signaled.
- Reaching exactly a limit is allowed if the command stops there. Sending extra bytes, or decoded
  output expanding beyond the limit, reports truncation and the output-limit stop.
- A timed-out, truncated or unavailable process cannot count as a passing verification check.

The timeout covers supervisor startup, command execution and output closure. Forced cleanup
can extend the observed wall time by its bounded cleanup/probe allowance. Completed effects
are not rolled back. A nonzero exit or other signal remains evidence of the actual command exit;
it is not converted into a successful result.

## Structured termination evidence

The existing runProcess result fields remain available: status, signal, stdout, stderr, timedOut,
truncated and optional cleanupUnconfirmed. A forced stop has no invented command exit code.
The top-level signal is the **observed requested command signal**, or null when it was not observed.
The supervisor's own exit signal is stored separately.

Each returned result includes a bounded termination object:

| Field | Meaning |
|---|---|
| reason | completed (lifecycle ended, not necessarily success), timeout, output-limit, cancelled, spawn-error or supervisor-error |
| durationMs | Measured process supervision duration |
| commandSpawnObserved / commandExitObserved / commandCloseObserved | Actually received lifecycle events |
| observedStatus | The requested command's real reported exit/status, if available |
| output | Raw delivered/accepted and retained UTF-8 byte counts by stream |
| cleanup | Strategy, signal request and acceptance, supervisor close and exit signal, optional same-group observations, descendant disposition |

Cancelled and failed-launch calls still reject with a ProcessError. Its optional result contains
the same evidence when available, including captured output. Callers should redact and bound
any output before sending it to a model. The error message preserves cancellation and failed-launch
semantics for older callers.

Verification reports retain the structured termination facts, the cleanupUnconfirmed boolean and
redacted command output. Historical reports without these new fields still load. A decoder rejects
invalid counts, inconsistent status and unsupported cleanup values. Automation records persist the
structured facts and output digests, not raw process output. Current automation decisions prefer
structured cleanup flags; old reports using either historical prose warning are recognized as a
conservative compatibility fallback. An unconfirmed stop pauses future automation occurrences
and records an interrupted outcome, rather than treating the run as a confirmed stop or retrying it.

## Validation

From the engine directory:

```sh
npm run build
node --test tests/process*.test.mjs tests/verification.test.mjs tests/automation-runner.test.mjs
```

The targeted suite performs real subprocess and npm verification executions. It covers:

- Successful, nonzero and signal exits.
- Spawn failure, cancellation before launch and abort during observed output.
- Real stdin with backpressure and child-side early stdin closure.
- UTF-8 split code points, invalid-byte expansion, combined stream limits and fragmented writes.
- Timeout and cancellation with actual late-effect descendants.
- A command leader exiting before an inherited-pipe descendant, with the anchor kept alive.
- Parent IPC loss during a live command, unrelated process survival and successful background
  behavior not forcibly terminated.
- Actual cancellation evidence in verification and automated runs, persisted evidence reload,
  and deterministic classification of unconfirmed/legacy cleanup warnings.

Linux GNU x64 Node v24.24.0 passed all 41 targeted checks in one combined run.
Windows-specific descendant handling was not natively tested here.

## Measured cost versus the previous process runner

An additional JavaScript process has a real cost. Retaining the anchor is a deliberate safety
tradeoff; there is no speculative fast path for arbitrary executable/argument pairs.

The local benchmark interleaved the previous Vell 0.1 process runner and the revised 0.2 runner,
using the same Node executable, fixed argv, identical output requirements and three warmups per
version. Each recorded trial verified actual returned content and status.

| Workload | Trials each | Previous median | Revised median |
|---|---:|---:|---:|
| Immediate Node command | 30 | 27.11 ms | 62.80 ms |
| Fixed 200 ms workload | 12 | 222.73 ms | 254.41 ms |
| 1 MiB stdout | 12 | 23.10 ms | 49.62 ms |

Five /proc RSS samples per version during a command's 350 ms wait measured median summed
group RSS of 26.38 MiB (one process) versus 56.12 MiB (two processes).
RSS includes shared pages and can double-count them across processes, so this is not a
unique physical-memory allocation estimate. These measurements are local process-driver
overhead only, not provider speed, token throughput or whole-application benchmark results.
Other machines and system load will differ.

Reproduce from the current project root with a trusted, locally built previous release:

```sh
node engine/tests/process-benchmark.mjs /path/to/previous/engine/dist/tools/process.js
```

The benchmark does not download a baseline and should only use the explicitly selected,
trusted local prior version.
