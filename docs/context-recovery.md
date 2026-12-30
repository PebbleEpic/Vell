# Context and recovery (0.7)

## What happens during a native conversation

Vell measures **UTF-8 JSON bytes of its message array**, not a model's tokenizer or actual network packet size. The default local ceiling is 512 KiB and 4,096 messages. At the start of a saved turn, if the new request would bring the conversation over 384 KiB or 3,000 messages, Vell looks for the longest recent suffix fitting 256 KiB and 2,000 messages. It cuts only immediately before a new user-message group. Consecutive user attachments, the new prompt, assistant tool-call batches and their results remain together. If the newest group alone exceeds the soft target, Vell retains it and enforces the hard limits; it does not silently trim an indivisible user request.

When older history must be omitted, Vell first writes a separate context archive containing the prior validated conversation, plan, journal and previous archive reference. The active record retains its ID, records omitted-message count and latest archive ID, and includes an explicit omission notice in the provider system message. No summary is fabricated or sent to a different provider. There is no additional model call. If the archive or active save fails, the new turn does not request the model. A failed active save can leave an independently readable archive. Local archive records use the same private session store; retention is manual and records are unencrypted. No-save mode never automatically discards context.

`/compact [n]` explicitly keeps recent user turns (default four), preserving consecutive attachment groups and complete batches. It saves a context archive first if persistence is enabled. In no-save mode this explicitly discards older history in memory. A no-op creates no archive. Use `/status` for context size and archive ID, and `/sessions` or `vell resume ID` to inspect a saved archive. Archived sessions retain provider/workspace/endpoint affinity. This is not filesystem restoration or command replay. Historical display previews can be shortened; session export retains the currently stored text.

## Tool response budget

Each proposed assistant message is serialized, including tool argument JSON and escaped text, before approving or executing any tools. A batch must fit with a minimal response for every call, plus 8 KiB reserved for a later assistant response. Large output is shortened only if its real serialized message would exceed the remaining local allowance, with an explicit truncation marker. The actual bounded tool outcome is still emitted to the UI, and status is retained in the journal. The reserved 8 KiB is not a guarantee that a particular model's next response will fit. An oversized current turn can still stop and require a new turn, explicit compaction or a fresh session.

If interrupted in the middle of several tools, recovery preserves the calls that have actual paired results and discards unpaired calls (including one with unknown outcome). A matching tool name and ID are required for each saved result. The journal and interrupted flag indicate ambiguity; verify the workspace before continuing. Nothing is replayed or automatically rolled back.

## Revision guard

Save/rename creates atomic local replacements and checks record identity. A loaded/saved object also receives a private in-memory revision fingerprint of the exact bytes it came from; stale copies are refused rather than replacing a newer record. Revision metadata is not exported or sent to a provider. Within a process, competing updates are rejected. Cross-process final validation and rename still have a narrow race; this is not a filesystem compare-and-swap, interprocess lock, distributed transaction, encryption or security sandbox. If a conflict occurs, reopen the current saved session; already-approved filesystem effects are not automatically undone.

## Evidence

The controlled context comparison uses the compiled 0.6 and 0.7 engines with identical deterministic in-process fixture replies and real private temporary session files. It uses 15 alternating trials per engine and workload. See raw `benchmarks/raw-results/v0.7-context/results.json`.

- For the ~451 KB retained-history workload, median serialized provider message-array size fell from 451,488 to 251,347 bytes (44.3% lower); both versions completed 15/15 turns. 0.7 archived all 15 prior conversations.
- For the ~552 KB history workload, 0.6 stopped before requesting the provider in 15/15 attempts; 0.7 completed and preserved the archive in all 15 attempts, with median 251,348 bytes sent.
- Local median turn time in the first workload was 5.67 ms (0.6) versus 9.97 ms (0.7) including saving an archive and revision checks. This adds real disk and validation work; do not claim faster inference or lower token charges. The second workload compares a failed 0.6 operation with a successful 0.7 operation, not equivalent speed.

Actual terminal test `python3 tests/context-tui.py` opens a persisted long session through the real launcher, sends one prompt to a local fixture, verifies the approved attachment and current prompt survive, checks the original archive and exercises /status and /sessions. The raw ANSI captures are retained in screenshots/context-frames.json. Other native and managed PTY tests are rerun. No live provider, Windows execution, or external account is implied.
