# Skillpacks

Vell's skillpack library is a workspace-scoped, reviewed collection of reusable
Markdown workflow references. It is separate from the existing `skills/`
project helper and does not automatically authorize programs, trust imported
instructions, or send them to a provider.

## Quick start

Create a directory inside a project, for example:

```text
skills/code-review/
  skillpack.json
  SKILL.md
  references/
    database.md
    frontend.md
  examples/
    migration.json
```

`skillpack.json` is an optional Vell-specific JSON manifest:

```json
{
  "schema": 1,
  "name": "code-review",
  "version": "1.0.0",
  "description": "Review application changes and verify regressions",
  "tags": ["review", "testing"]
}
```

`SKILL.md` might contain a checklist:

```markdown
# Code review

Inspect the diff and existing tests. Check whether public interfaces have
changed. Identify the smallest safe verification commands and request any
required approvals. Report the actual outcomes and unresolved risks.
```

Reference files contain specialized guidance. Skillpacks are **text only**:
scripts, hooks, binary assets, remote fetching, arbitrary files, hardlinks,
and symbolic links are intentionally unsupported. The explicit manifest
supports only its declared keys. As a convenience, a plain SKILL.md directory
with conventional single-line `name` and `description` frontmatter also
imports as version `0.0.0`. The compatibility reader is not a general-purpose
YAML parser and does not interpret host-specific directives such as
`allowed-tools`.

```sh
vell skillpack validate skills/code-review
vell skillpack import skills/code-review
vell skillpack list
vell skillpack search database review
vell skillpack show code-review@1.0.0
vell skillpack preview code-review database indexes
vell skillpack evaluate code-review
vell skillpack export code-review code-review-export.json
vell skillpack uninstall code-review@1.0.0
```

Import displays the complete bounded snapshot and warnings, asks to save, and
re-reads the source before committing. `show` and `preview` are local inspection
only. Search returns metadata and a lexical relevance score, not a model
judgment. Omitting the version selects the latest numeric stable version.
Revisions are immutable: the same name/version with different content requires
a new version; an identical snapshot is deduplicated without rewriting its
attribution. Uninstall names one exact version. Export creates one new JSON
bundle inside the project without overwriting an existing file. A bundle can
be imported again; its claimed attribution is preserved separately from the
local import origin. SHA-256 covers canonical normalized manifest and all file
contents, not external identity, authorship or license. Review provenance
and licensing before sharing or importing any third-party content.

In chat, explicitly attach a selected skill using the skillpack attachment
command. Review the exact bounded context before it goes to the configured
provider. It is passed as untrusted reference text, not system-level policy.

## Retrieval and evaluation

The context selector:

1. Includes the central workflow first.
2. Ranks reference filenames and text by normalized query term overlap.
3. Includes at most five relevant reference files within a strict framed
   UTF-8 byte budget (maximum 16 KiB).
4. Discloses excluded references and truncation instead of treating omitted
   content as loaded. If necessary it slices only the main Markdown at a
   Unicode code point boundary. Metadata discovery sends no content to a
   provider; local state reads are bounded.
5. Never includes evaluation fixtures in model context.

This is deterministic lexical retrieval, not semantic embedding search.
The budget measures UTF-8 bytes including JSON encoding and attribution;
it does not pretend to measure provider tokens. Inspect the exact context with
`preview` before attachment. Every attachment requires independent approval;
installing content does not authorize attaching it to a later turn.

Place deterministic examples inside `examples/`, e.g.:

```json
{
  "name": "database workflow",
  "query": "database migration indexes",
  "budgetBytes": 4096,
  "include": ["SKILL.md", "references/database.md"],
  "exclude": ["references/frontend.md"]
}
```

`evaluate` checks the actual selector against these inclusion/exclusion
assertions and reports exact serialized bytes. A failed or absent fixture
returns a nonzero command result. Even a fully passing evaluation indicates
retrieval behavior only, not improved coding ability or model-level success.

## Draft a reusable workflow

Write a reviewed reusable workflow into a local Markdown file:

```sh
vell skillpack draft regression-review "Review regression fixes" workflow.md
```

To capture a candidate checklist from a saved Vell session with a completed
agent-reported plan:

```sh
vell skillpack capture regression-review "Review regression fixes" SESSION_UUID
```

The capture is local, explicitly initiated, and limited to recorded plan
titles and aggregate journal outcomes. It does not copy raw messages, tool
arguments/results or model reasoning. Plan titles can still contain sensitive
details; inspect the exact preview before approving. Interrupted or unfinished
plans cannot be captured. A completed plan is not independent proof of success;
the output expressly labels itself a draft and requires validation. The
original saved session is unchanged. Use an edited Markdown file and a
versioned manifest to promote a revised draft after evaluation. There is no
background learning, silent skill creation, live-model evaluation, or
automatic approval escalation.

## State and limits

- Storage: `$VELL_SKILLPACK_DIR` or `$VELL_STATE_DIR/skillpacks`; defaults to
  `~/.vell/state/skillpacks`. Canonical project paths determine isolated
  namespaces. This is local state, not a shared catalog.
- At most 48 versions per project, 32 files, 16 directories, four relative
  path components, 24 KiB per text file, 64 KiB total content, and 128 KiB
  encoded bundle size. Explicit stable versions use numeric x.y.z.
- Strict UTF-8, portable file names, control character filtering, duplicate
  path rejection, bounded directory scans, SHA-256 revalidation and
  workspace path checks are applied even to reads from saved snapshots.
- Saving requires an interactive approval and is blocked by `--no-save`.
  Read-only inspection does not create skillpack state.
- A mutation lock serializes installs/removals; installation writes and
  fsyncs a private temporary file, then commits without replacing an existing
  path. If a crash leaves a lock or pending temporary file, it is not
  automatically replayed. Confirm no process is active before manually
  inspecting stale state; never remove an active lock.
- State path checks, fingerprint validation and no-follow reads mitigate
  ordinary path attacks. They are not a kernel-enforced sandbox, an
  authentication system, or complete protection from another process
  modifying files with the same user's permissions.
- Heuristic review signals flag instruction-override wording, possible
  credentials, executable commands and links. They are not a static security
  scanner or guarantee against prompt injection. Imported content remains
  untrusted, including content without warnings and older versions. Attachment
  can expose the selected text to a provider, so approval should be deliberate.

## Design references and scope

Vell's design was informed by official public documentation, not by copying
competitor implementations:

- [Hermes Agent: skills](https://github.com/NousResearch/hermes-agent/blob/main/apps/docs/content/en/user-guide/features/skills.md)
  describes an on-demand skill catalog; its
  [project README](https://github.com/NousResearch/hermes-agent) describes
  creating reusable skills from prior work. Vell chooses reviewed deterministic
  drafting instead of automatic background learning.
- [Claude Code: skills](https://code.claude.com/docs/en/skills) explains
  Markdown metadata, on-demand workflow instructions and optional execution
  features. Vell accepts a deliberately smaller text-only subset without
  tool grants or hooks.
- [OpenAI: Skills](https://developers.openai.com/plugins/concepts/skills)
  describes metadata-first discovery and workflow knowledge.
  [OpenAI API: skills](https://developers.openai.com/api/docs/guides/tools-skills)
  discusses reviewing capabilities and approvals for consequential actions.

These are product-design references, not claims of compatibility with every
plugin format or superiority on live tasks. This implementation uses original
TypeScript, Node's filesystem and cryptographic primitives, and Vell's
existing bounded workspace API. No new package dependency or external
service is required.
