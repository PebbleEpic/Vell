# Production candidate packaging

This pipeline is independent of the historical user-supplied source archive. Earlier successful compilation does not establish redistribution rights. The owner selected MIT for Vell’s original code; third-party components retain their own terms. Review rights and contents before public distribution.

1. Complete independent source audit; remove old private imports and references to excluded files.
2. Generate a pending hash-pinned inventory:

       python3 scripts/production-release.py candidate --output release-review.pending.json

3. Review every entry. Set each origin to an explicit permitted class only for independently authored project code, verified public dependencies, project documentation, verified project tests or reviewed generated assets. Remove unwanted inactive optional files from the review. All active src/vell and engine/src files must resolve to reviewed material. Set truthful reviewer and review note, mark approved and save as release-review.json. This is inclusion review, not a legal grant of publication rights. If any input changes, repeat review.
4. Run the check and package commands:

       python3 scripts/production-release.py check
       python3 -m unittest discover -s scripts -p test_production_release.py
       python3 scripts/production-release.py release --output /path/to/new-release-dir

   Add --npm-cache /path/to/npm-cache --offline to use a populated authorized npm cache.

The builder copies reviewed files to an isolated temporary directory, installs exact registry locks with lifecycle scripts disabled, and never runs private original source. It validates the actual esbuild closure, reconstructs external public runtime dependencies from lock entries, checks versions, license metadata and full notices, rejects platform-specific/native npm binaries, runs tests, Linux deterministic acceptance, instrumented coverage and process startup gates, then verifies the runtime entry point and real Linux PTY composer. Build uses isolated HOME and allowlisted environment, excluding developer API keys. Registry dependencies use pinned integrity. The runtime carries only the locked public dependency closure and includes no compiler/build dependencies, private source/archive, private screenshots, secret-bearing state, benchmark transcripts or raw private reports. Optional Blood native binaries are omitted; source/build recipe retained. An upstream Yoga 3.2.1 npm tarball omits its license; the pinned [upstream MIT notice](https://github.com/facebook/yoga/blob/042f5013152eb81c1552dec945b88f7b95ca350f/LICENSE) is retained and digest-verified.

## Reproducibility and evidence

- Both archives have fixed ZIP timestamps/modes, sorted entries and stored uncompressed bytes; byte-identical inputs yield identical ZIPs. Exact compiler/runtime versions and platform must match to reproduce compiled bytes across builds.
- SBOM.cdx.json: CycloneDX 1.6 inventory with npm package URLs and licenses plus separately vendored tokenizer. Source includes lock records, runtime actual public dependency closure. Not a vulnerability scan.
- DEPENDENCY-LOCK.json identifies exact lockfile/registry integrity, licenses, closure membership and vendored file digests; BUILD-PROVENANCE.json reviewed source input digests and isolated build scope. Not an ownership certification or digital signature.
- SHA256SUMS.txt covers all other entries; node scripts/verify-package.mjs checks exact extracted files, refusing extras or symlinks. The builder reports whole archive SHA-256 separately.
- Secret scanning detects credential/private-key patterns, emits only paths/rule names and allows exact digest exceptions for reviewed synthetic test credentials. Defense-in-depth, not exhaustive data-loss prevention, malware analysis or origin proof.
- CI is local config only with read-only repository permissions and pinned action commits; Linux/macOS/Windows Node 22.18/24 matrix requires source review, lock check, unit tests, online npm audit high/critical, TypeScript check, build, coverage, and Linux deterministic acceptance/package smoke. Presence does not prove it has run. Online audit evidence is separate from the offline build.

Quality gate thresholds: 85% lines, 75% branches, 85% functions in instrumented loaded engine JS modules, not all code. Eight separate version process starts following one warm OS-cache trial: median <=500 ms as coarse regression guard, not model intelligence, provider latency or OpenCode comparison. Deterministic local fixture acceptance verifies actual files/exit outputs, not live reasoning. See platform and readiness reports for scope.

The source package retains only the four locked visual replay inputs necessary for `tests/production-scroll.py` (the replay package manifest/lock, terminal HTML and locator script). Chromium/playwright replay dependencies are **development-only**, not in runtime. On supported Linux, use `npm --prefix tests/visual-renderer ci --ignore-scripts --no-audit --no-fund` before running that separate test. The browser replay uses synthetic local terminal frames; historical captures and generated screenshots are excluded. Its additional lock is included in source dependency metadata.


## Distribution from the reviewed runtime

Use the exact Runtime ZIP built by the release gate. The packaging scripts do not publish or install to any live machine. The npm builder installs into an isolated temporary prefix with an empty offline cache, validates the installed command and uninstall, and deletes that temporary environment.

```sh
python scripts/npm-package.py /path/to/Vell-VERSION-Runtime.zip --output /path/to/distribution
python scripts/platform-installers.py --runtime /path/to/Vell-VERSION-Runtime.zip --sha256 EXPECTED_SHA256 --output /path/to/distribution --format setup --format deb
```

Use the exact trusted SHA-256 printed by the release builder for EXPECTED_SHA256. On an actual macOS host use `--format pkg` instead of `--format deb`. The package requires separately installed Node.js 22.18+. The user setup ZIP is common to Windows, Linux and macOS. No scripts are fetched from the internet or piped directly into shells. GitHub Actions builds and stores artifacts only when explicitly initiated; npm registry publication and release publication require a separately authorized account and reviewed release.
