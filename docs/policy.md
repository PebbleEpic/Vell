# Local project policy and evidence log

Vell's native project policy adds persistent **restrictions** to its existing permission model. It cannot grant access, elevate a mode, make a denied operation available, authorize a shell command, or replace a normal required approval. A policy decision called `baseline` means the usual checks are unchanged.

For example, a project where you only want reviewable file changes and never want the agent to use commands or external tools:

```sh
vell policy init
vell policy set edit_file review
vell policy set write_file review
vell policy set apply_patch review
vell policy set make_directory review
vell policy set run_command deny
vell policy set mcp_list deny
vell policy set mcp_call deny
vell policy set web_search deny
vell policy set web_fetch deny
vell policy show
```

Each proposed profile change displays the exact policy fields before and after, and requires an interactive approval. It fails closed if the previous profile changes while the approval is pending. `--no-save` prevents policy edits, **not** enforcement of a previously enabled security policy.

## Rules and precedence

- `deny` forbids an affected native tool invocation regardless of the selected mode or whether it would normally ask for review.
- `review` forces additional review unless an equivalent baseline review is already required. It does not override other denial conditions.
- `baseline` leaves all existing permission checks intact. It does not explicitly grant access.
- The default rule applies to all native tool names; it may be `baseline`, `review` or `deny`.
- Individual rules can only add review or denial; no rule can weaken a denied default or another matching rule. Deny wins over review. Rules cannot use wildcard tool names or unsupported conditions.

Apply a default policy and review the decision without actually invoking any tool:

```sh
vell policy default review
vell policy test run_command
vell policy test read_file src/main.ts
```

The test command only calculates the additional policy decision. It does not claim that the underlying mode permits the requested tool or that the tool/path itself is otherwise valid.

### Optional path scope

A scoped rule applies to explicitly registered path-bearing native tools:

```sh
vell policy set read_file deny src/internal
vell policy set search_text deny src/internal
vell policy set list_files deny src/internal
vell policy set search_repository deny src/internal
vell policy test read_file src/internal/private.ts
vell policy test read_file src/public/main.ts
vell policy test list_files src
```

A scoped rule matches the exact literal relative prefix or a child path, case-insensitively and with Unicode normalization as a conservative comparison. The index/list/search tools can inspect descendants, so a request to scan an ancestor of the restricted subtree also matches. Malformed paths fail closed when evaluating scoped rules. Git diff/history/show with unspecified paths are treated as broad requests.

This is **tool-call policy**, not a filesystem access-control mechanism. A command, dependency scan, language server, Git operation or MCP server may access additional files beyond its nominal argument using the OS user's privileges. Deny each relevant broad tool or also use the host OS sandbox/permissions if you require strong filesystem isolation. Rules can't constrain arbitrary child-process behavior, external agent CLI providers, network agents, direct shell access outside Vell, or other applications. A model cannot configure policy through a native tool; editing the private state by other OS-user processes is not prevented by this layer.

## Disable, remove and audit controls

```sh
vell policy unset read_file src/internal
vell policy disable
vell policy enable
vell policy remove
```

Disabling the profile restores baseline Vell restrictions, not unrestricted execution. Removing a policy profile leaves the existing audit log alone. All these changes require approval.

By default no policy-specific audit events are stored. To enable the optional bounded local decision evidence log:

```sh
vell policy audit-on
vell policy audit 30
vell policy audit-off
vell policy audit-clear
```

Each retained event records the known native tool identifier, policy revision, action, enumerated reason, observed invocation outcome and timestamp. It never includes arbitrary tool arguments, input prompt, result text, file contents, tool-target paths, credential strings or model output. The file contains a workspace binding for isolation and a metadata-only ring of up to 1,000 records or 512 KiB. Unknown tool labels in this audit are replaced with a generic identifier. Older rotated records are counted. The audit is local plaintext, not a tamper-proof regulatory log. It is best effort: failed writes are reported to the caller; a failure to record an event never changes the underlying decision. A missing event is not evidence that a tool was never invoked. Disabling the profile stops policy-specific audit logging, even if the profile's audit preference remains enabled.

## Storage and recovery

Policy state is stored independently of the project tree in `VELL_STATE_DIR/project-policy-v1/<workspace-key>/profile.json` (normally under the user's Vell state directory), with separate `audit.json`. No files are created on a read when project policy is absent. The profile has up to 256 validated rules, a 64 KiB size cap, a workspace path/directory identity binding, revision number, and canonical checksum envelope. Every evaluation reloads a bounded version from disk, and corruption, invalid permissions, linked files, foreign workspace identity or malformed schema blocks native tool invocation rather than falling back to an implicit grant.

State uses private POSIX directories/files, check-and-replace atomic writes, file sync, a cooperative exclusive writer lease, and content compare-and-swap for approval races. Windows ACLs are controlled by the OS user. The integrity digest detects accidental corruption and inconsistent state; it is not a cryptographic signature against someone who can rewrite the private directory. The policy decision is a snapshot taken at invocation; changes cannot undo a tool that has already executed or cancel an external process already started.

Inspect state and active lease tokens:

```sh
vell policy status
vell policy recover profile <stale-lease-token>
vell policy recover audit <stale-lease-token>
```

Recovery requires explicit review and rechecks the exact lease token and stopped PID. It will refuse a live PID or one whose status cannot be established. It never replays interrupted effects. Close all writers and inspect malformed leases or orphaned temporary files manually before cleanup. A profile that fails integrity or workspace identity validation must be repaired from a verified backup for that project; Vell will not silently reset corrupt policy to baseline. An uncertain commit (for example, a storage failure after atomic publication) should be inspected before retrying. Audit corruption does not relax the profile.

## Verification and integration contract

Use:

```sh
npm --prefix engine run build
node --test engine/tests/policy-*.test.mjs
```

The fixture tests exercise real persistent policy state, identity and checksum validation, symlink/hardlink and permissions checks, concurrent writes, stale approvals, denial precedence, broad path scope and invalid path handling, disabled/no-save behavior, bounded metadata-only audit retention, explicit recovery, and full CLI controls. A diagnostic benchmark reads and evaluates 256 real persisted rules in 100 iterations, reporting median and p95 on the test environment. No inference speed or external-agent enforcement claim follows.

`loadProjectPolicy(workspace, base?)` provides a local decision snapshot; state is absent, active, disabled or blocked. `decide(toolName, rawArguments?)` returns a restrictive supplementary action with a typed reason and profile revision. `recordDecision(toolName, decision, actualOutcome?)` writes the optional metadata event without accepting raw arguments or prompt/result strings. A consumer must retain the original mode restrictions, handle review for formerly unreviewed calls, never execute a denied invocation, and surface an enabled-audit logging failure rather than claim the event was stored.

Legacy session state located inside a project does not imply a policy exists. If the policy namespace is absent, baseline behavior remains; creating a policy there is prohibited, and an existing workspace-local policy namespace is rejected.

### 0.2 policy dispatch revalidation

The native registry checks the namespace before lazy-loading full policy parsing. No negative result is cached: a namespace created between calls is visible at the next dispatch. After explicit approval, the workspace and policy are checked again before execution, so a new deny rule defeats prior approval. Existing scoped approvals still apply. The optional audit records policy decisions (including rechecks), not a unique tool invocation count. Virtual discovery is also subject to restrictive policy decisions. This is not an OS sandbox or atomic guarantee against concurrent external state changes.
