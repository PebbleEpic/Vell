# Platform compatibility

| Target | Evidence and limitations |
|---|---|
| Linux x64 / Node 24.24.0 | 391/391 candidate tests passed, public Ink composer and local deterministic fixtures; final isolated package test required. No live provider account sign-in or desktop integration test. |
| Linux x64 / Node 22.18.0 | 391/391 candidate tests passed with Node 22.18.0. Linux only. |
| Windows x64 | Portable Node runtime with CMD/PowerShell wrappers and planned native CI; native terminal, ACL, provider login unverified here. |
| macOS Intel/Apple Silicon | Portable Node architecture, planned native CI; native execution unverified here. |
| Linux optional Blood search | Existing helper digest may be checked separately; compiler unavailable here, rebuild unverified. Portable runtime uses bounded JS fallback; source/build recipe and notices available in source release. |

Node 22.18+ required. Python 3.12+ only for build/package tests. Runtime lock closure excludes platform-bound native npm modules; this alone is not proof of OS compatibility.

0.0.1 Windows user-provided actual log: dependency installation, TypeScript compile and terminal bundle passed. Test suite: 368 passed, 2 failed (EBUSY cleanup), 21 platform-specific skips, 391 total. The 0.0.2 patch targets Windows descendant cleanup and adds real nested-process regression tests. The new Windows tests must be rerun on an actual Windows host before claiming native verification.

### 0.0.4 launcher update

The Windows CMD-only user launcher avoids unsigned .ps1 precedence. Installation and uninstallation operate on a specifically managed launcher and preserve unrelated user PATH entries. Local deterministic tests covered PATH changes and rollback. Native Windows execution remains unverified; an end-to-end Windows CI check is configured. On Linux, an actual spawned local ACP fixture exercises OpenCode's client protocol, not a live account.

### 0.0.5 distribution

- npm tarball installer: Node 22.18+ and npm; actual offline Linux global install and uninstall. On Windows use npm.cmd and vell.cmd under strict PowerShell policy.
- User setup ZIP: one bundled cross-platform runtime, user-owned versioned release directories and launchers. Linux tested, Windows/macOS native testing still required.
- Debian: actual architecture-independent .deb, no maintainer scripts; system Node dependency, extracted payload verified.
- macOS: native pkgbuild recipe runs on a Mac; this Linux build cannot produce or verify an actual native signed/notarized package.

### 0.0.8 transport and launcher update

The 0.0.7 release was actually built and smoked on GitHub-hosted Windows and macOS.
The 0.0.8 candidate has a new native Windows process wrapper and installer
ownership checks; the portable regression tests ran on Linux. Windows build,
installation, process identity, and update smoke must pass on native CI before
the corresponding EXE is published. Live accounts and GPU-independent terminal
performance are not tested by deterministic local ACP/HTTP fixtures.

### 0.0.9 live delivery

The 0.0.8 Windows EXE was genuinely built and smoked on Windows (native
process and Node parent PID, argv, exit status, install/uninstall), and its
macOS package/user setup smoke passed. This update adds no native binary code.
477 automated tests passed on Linux Node 24.24.0; delayed local subprocess and
HTTP fixtures verify early public text and actual activity. The new version's
cross-platform artifact publication still requires its own native CI.

### 0.1.0 follow-up

The owner confirmed the 0.0.9 Windows managed updater installed successfully. The 0.1.0 additions are exercised in local Linux test fixtures; Windows/macOS release workflow checks and real provider accounts are separate verification scopes.

### 0.2.0 follow-up

0.1.0 GitHub Actions common, Windows, macOS and publication jobs all completed successfully; published runtime/source/setup digests matched the locally tested artifacts. The 0.2.0 process-supervision changes are verified on Linux. Windows direct-child cleanup is explicitly weaker than POSIX owned-group containment; native installer smoke is not proof of all Windows process behaviors or live provider access.
