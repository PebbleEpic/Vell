# Source provenance and redistribution status

## Scope

This is a source-integrity and provenance audit, not legal advice, a malware-free certification, or verification of copyright ownership. File hashes prove identity, not authorization. All source inspection was read-only; third-party repository source was not executed and no repository was pushed.

### Privately supplied source

The historical private archive comprises **1,902 original files** (513,237 physical lines, 30,382,832 uncompressed bytes), whose byte identity was independently verified in the earlier private audit. The user stated the archive was theirs. That statement is recorded as a **user assertion**, not an independently established chain of title or a public redistribution license. No root license covering the supplied archive was established. The prior build selected 104 original modules, but successful compilation and tests did not establish redistribution rights. The production candidate must contain **zero original archive paths or byte-identical original files**. A replacement renderer and independent helpers are subject to ordinary project and dependency review; neither the archive nor private metadata identifying its individual modules is distributed with this public-facing report. The original material remains preserved in the private working history; it was not erased or published. Private audit metadata is segregated from the public candidate. As a conservative additional check, all 1,902 original file hashes were reverified against the retained private source, then compared with 7,696 distinct candidate engine/UI normalized source windows of 10 substantive lines and at least 250 non-whitespace characters. **Zero exact normalized window matches** were observed. This metadata-only heuristic does not detect modified, reordered, short or semantically equivalent code and is not proof of independent authorship. No private source fragments are included in this report.

### Project-created code

Vell engine modules, CLI interfaces, tests, launcher, replacement terminal components, docs and assets were developed for the user. The project owner explicitly selected MIT for Vell’s first-party code on December 30, 2026. The root LICENSE and package metadata record that choice. The separate third-party notices remain in place and the older private archive is excluded; this license does not grant rights in that archive. Originality and permissions cannot be inferred from checksums or successful builds.

### Identified third-party implementation components

| Component | Evidence | Applicable obligation and limits |
|---|---|---|
| js-tiktoken 1.0.21 and base64-js 1.5.1 | `engine/vendor/tokenizer/README.md`, adjacent licenses and offline verifier. js-tiktoken pinned source commit `4c8b748e07992c00386f3180af5c574b27b65139`; npm tarball integrity documented. | MIT. Keep both copyright and permission notices. Vell's small adaptation uses an encode-only constructor and local dependency path; exact assets and origin are documented. |
| T3 Code diagnostic-only sanitizer adaptation | `engine/src/external/t3-interop.ts` header identifies MIT source `packages/provider-acp/src/server/stderr.ts` at commit `2962e95827b90a9ea7e0ecdd7ef1b43f7ccedd38`; `engine/notices/T3CODE-LICENSE.txt`. | MIT notice retained; adapter is not a T3 Code fork or authorization to use third-party subscriber accounts. |
| Optional Blood helper | `engine/native/search/` project source, `engine/native/build.sh` requires Blood 0.0.28 and documents compiler tests/lint/release build; binary digest `2624d39a9f9da01f63327c289d66de82e259855f61a8889d07f819fc7b616a96` in `engine/native/bin/SHA256`. Current helper was hash-matched and executed in a Linux fixture; it was **not rebuilt** for this production audit. | Blood upstream MIT plus Unicode and third-party notices bundled in `engine/notices/`. Binary hash is verified separately; pin, toolchain, target Linux x64 and complete linked-library provenance require build-specific verification. The unrebuilt executable is omitted from the distributable portable archives; source/build recipe and notices remain available in the source package. The verified TypeScript fallback is used by the distributable runtime. The optional helper is not a guarantee of native Windows support. |
| Public Ink 6.6.0 terminal renderer | Exact root lockfile pin and MIT declaration; npm artifact integrity `sha512-QDt6FgJxgmSxAelcOvOHUvFxbIUjVpCH5bx+Slvc5m7IEcpGt3dYwbz/L+oRnqEGeRvwy1tineKK4ect3nW1vQ==`. Observed installed package license SHA-256 `de84e62e27d9a970b50446d0af1f713c1439a4180faa098adfa5da94f5158a55`. | MIT, preserve Vadym Demedes and Sindre Sorhus attribution. The release builder’s pinned-public dependency notices are generated in `notices/npm/ink@6.6.0/` from the exact installed npm package. Runtime UI now uses independently created local components and the unmodified public npm renderer; the esbuild metafile lists only local UI modules and external package imports. The static Ink lock declaration closure contains 48 package records (no missing required lock edges; four optional peer records absent); platform/dev variants and optional features are not all exercised. |
| npm runtime/build/test dependencies | Exact package manifests and lockfiles plus source graph and per-package notices generated under `notices/npm/<name>@<version>/` (slashes normalized) and scope-specific `SBOM.cdx.json` by the reviewed release builder. Yoga 3.2.1 is accompanied by the verified upstream MIT fallback at `notices/public/yoga-layout-3.2.1-LICENSE.txt`, because its npm tarball lacks the notice. | Lockfile integrity and license metadata must be reviewed against actual resolved packages and production bundle. Registry availability does not imply ownership or safety. Development-only renderer tools are separate from runtime. |
| Public design and architecture references | Earlier research covered official OpenCode, T3 Code, Codex, Blood, Zed and Aider commits. | Architectural ideas reviewed as design references; not blanket permission to copy source, branding or use private APIs. GPL/Apache/MIT obligations depend upon the actual material included. No claim of full product parity or vendor affiliation. |

The provenance report is intentionally conservative. No retained package should be treated as publication-cleared simply because its source is present. Source rights, third-party licenses, security review, native platform testing and owner publication authorization are distinct checks.

### 0.0.8 follow-up

The update starts from the exact reviewed 0.0.7 public source snapshot. The new
credential manager, updater, native Windows launcher, Markdown renderer and
persistent ACP changes are project-written code; T3 Code documentation served
as interaction/protocol reference. The earlier private archive and its private
inventory are not inputs to these updates. The original archive-window comparison
above describes the earlier audit, not a new full archive comparison.

### 0.0.9 follow-up

The release starts from the reviewed 0.0.8 source and the exact subsequent
public installer-smoke corrections. New live-event parsing, UI, deadlines and
tests are independent project work using the linked official protocol references.
No private archive modules or third-party implementations were imported.

### 0.1.0 follow-up

The release starts from the reviewed 0.0.9 source tree. Project intelligence, memory, skillpacks, worktrees, model routing, automation, evaluation, policies and coordinated changes are independently written code and tests; upstream documentation is a reference only. The prior private archive is not an input or a new audit target.

### 0.2.0 follow-up

Starts from the exact reviewed and published 0.1.0 source and workflow tree. Adaptive schema selection, cache and policy dispatch changes, bounded metadata/index improvements, provider transport, supervised execution and staged change recovery are original first-party engineering. New benchmark fixtures are original and use a local loopback provider. Existing distribution notices and source provenance remain in place; the private archive was not used as a new release input.
