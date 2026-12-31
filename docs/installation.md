# Install, update, and remove Vell

Vell requires Node.js 22.18.0 or newer. Use the **Runtime** archive for a ready-to-run CLI, or the separate **Source** archive to inspect and build it. Neither requires administrator rights or automatic install hooks.

## npm installation (all platforms)

Download the release's npm tarball (the file ending in `.tgz`) and verify its SHA-256 against the release checksum. Install from the folder containing the archive:

```sh
npm install --global ./vell-cli-0.2.0.tgz --ignore-scripts --no-audit --no-fund
vell version
vell
```

Windows PowerShell can block npm's unsigned script shims. Use `npm.cmd` and `vell.cmd` instead if needed. For the bare `vell` command without npm's PowerShell shim, prefer the standalone Windows setup. Do not weaken your execution policy.

For Linux/macOS, if your npm global prefix is not writable, use a user-owned prefix (`npm install --global --prefix "$HOME/.local" ...`) and add `$HOME/.local/bin` to the shell's PATH as needed. Do not run npm with administrator privileges just to install Vell.

To remove the npm installation, use `npm uninstall -g @vell/cli` (with the same prefix if specified). This does not delete saved Vell history. This package can be installed directly from a tarball as documented in [npm's installation guide](https://docs.npmjs.com/cli/install/); it has not been published to the registry.

## One-download standalone setup

Extract `Vell-0.2.0-User-Setup.zip` into a temporary directory. Verify the archive SHA-256 using the published checksum first. It contains the complete compiled Vell runtime, all locked runtime dependencies, its manifest, and the following installers:

- Windows: double-click `Install-Vell.cmd`, or run `.\Install-Vell.cmd` from PowerShell. No admin or execution-policy change.
- Linux/macOS: from the extracted folder, run `sh install-vell.sh`. The installer registers `~/.local/bin/vell`. If that directory is not in PATH, run `"$HOME/.local/bin/vell"` or add the directory to PATH yourself.
- Uninstall on any platform: `node install-vell.mjs --uninstall` from the unpacked setup archive.

The setup installer verifies every file and stages the runtime in an owned, versioned release directory, then registers a launcher. You do not need to keep the downloaded setup folder after a successful installation. Existing histories and releases are preserved on uninstall. Node 22.18+ must already be installed (the Node executable is not bundled).

### Debian/Ubuntu

An optional actual Debian system package, `vell_0.2.0_all.deb`, is built from the same runtime. It requires a distro-packaged Node.js >=22.18; users with nvm/standalone Node may prefer the user setup instead.

```sh
sudo apt install ./vell_0.2.0_all.deb
vell version
sudo apt remove vell
```

This package manager route installs system files and requires administrative authorization. It has no maintainer scripts; removal does not delete project or user history. The Linux package has been built and its extracted payload verified; other distributions should use the user setup or npm.

### macOS native package

The source includes a native macOS `.pkg` builder using Apple's `pkgbuild` on the macOS CI runner. This package installs to `/usr/local/lib/vell` and `/usr/local/bin/vell` and may require system installer authorization; no installation scripts. The package is unsigned unless the owner arranges signing/notarization. A native package has not been built or tested on this Linux host. Prefer the user setup ZIP or npm for now.

## Windows runtime

Download Node from its [official distribution](https://nodejs.org/). Extract the verified runtime archive into a new user-controlled directory (do not merge it over an older release):

```powershell
node --version
node .\scripts\verify-package.mjs
.\install.cmd
```

Run this from the extracted folder. Keep that folder in place: the stable per-user launcher points to the compiled application there. Open a fresh terminal:

```powershell
vell version
vell doctor
vell setup
vell
```

Command Prompt uses the same commands. The installer creates only a managed `vell.cmd` under `%LOCALAPPDATA%\Vell\bin`, prepends that exact directory to the **user** PATH, and preserves the registry value kind and other entries, including older extracted folders. The launcher points to the Node executable used to run the installer. No administrator rights, service, dependency install hook or PowerShell execution-policy changes are involved. The installer refuses unrelated launcher files, redirected directories or unsafe source paths. The stable CMD wrapper currently requires ASCII Node and Vell installation paths; portable mode works without it.

The wrapper location is intentionally stable: installing a newer compiled Vell directory updates the same owned launcher, rather than adding another PATH directory. Do not move or remove the selected extracted directory while using its launcher.

### Windows troubleshooting

If PowerShell says `vell` is not recognized, use the portable launcher directly from the extraction:

```powershell
.\vell.cmd version
.\vell.cmd setup
```

PowerShell does not search the current directory by default, and older Vell archives shipped an unsigned `vell.ps1` that can shadow `vell.cmd`. This edition no longer ships that script. Do not change execution policy to run Vell.

Check command resolution:

```powershell
Get-Command vell -All
Get-Command vell.cmd -All
where.exe vell
```

If needed, explicitly run the managed CMD launcher:

```powershell
& "$env:LOCALAPPDATA\Vell\bin\vell.cmd" version
```

For the current PowerShell session, refresh PATH without modifying unrelated entries:

```powershell
$env:Path = "$env:LOCALAPPDATA\Vell\bin;$env:Path"
vell.cmd version
```

An older alias, function, system-level PATH entry or unsigned script may still take precedence for bare `vell`; inspect the commands above and remove or correct the conflicting entry yourself if desired. Vell does not delete old files or unrelated PATH entries. If new terminals do not see the user PATH yet, restart your terminal app or sign out and back in. If Node's PowerShell wrapper is blocked, use `node.exe` and `npm.cmd` explicitly. The installer uses only a fixed inline Windows registry command and does not require executing downloaded PowerShell scripts.

## Linux/macOS runtime

Extract into a new directory and run:

```sh
node scripts/verify-package.mjs
./vell doctor
./vell setup
./vell
```

If archive extraction did not preserve executable bits, use `node launch.mjs`. No PATH or system files are changed by the portable launcher.

## Verify the archive

Compare the release archive's SHA256 with the trusted publisher's separately supplied digest (`Get-FileHash -Algorithm SHA256` on Windows, `shasum -a 256` on macOS, `sha256sum` on Linux). After extraction, `node scripts/verify-package.mjs` checks the included manifest. The manifest establishes consistency, not publisher identity. Runtime includes locked public terminal dependencies, platform-independent Yoga WebAssembly and a reviewed tokenizer, not compiler dependencies or the legacy private archive.

## Build from source

Verify the extracted source package before installing dependencies:

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm --prefix engine ci --ignore-scripts --no-audit --no-fund
npm --prefix engine run check
npm --prefix engine run build
npm run build
npm test
node scripts/production-quality.mjs
node launch.mjs version
```

On Windows use `npm.cmd` when execution policy blocks npm's PowerShell wrapper, and then run `.\install.cmd` to register the compiled launcher. Python 3.12+ is needed only for packaging and Python tests. See [production packaging](production-release.md).

## Update and uninstall

Close Vell and verify the new archive in a different directory. Windows installs update the existing managed launcher when you run `.\install.cmd` from the new compiled folder. To unregister the launcher, use `.\install.cmd --uninstall` or `node scripts/install.mjs --uninstall` from a Vell folder. This removes only the recognized launcher and its exact user PATH entry. It leaves the extracted releases, project files and histories untouched. Portable installations are removed simply by deleting their dedicated extracted directory.

Saved state is separate (default `~/.vell` or `VELL_STATE_DIR`); do not delete conversations or checkpoints unless you deliberately want them removed. See [migration](MIGRATION-0.10.md).

Windows and macOS remain compatibility targets until actual native test evidence is collected. The Windows installer logic is exercised with deterministic fixtures; successful Linux tests do not prove native Windows command resolution or live provider authentication.

### Updating 0.2.0 and later

The interactive terminal checks the official stable GitHub release on startup
unless disabled via `--no-update-check`, `VELL_UPDATE_CHECK=0` or `--no-save`.
Use `vell update check` or `/update` to check manually. `vell update install`
or `/update install` requires approval and verifies the exact release asset
digest; managed user-setup installs retain the previous release. Downloads from
npm or system package managers use their original update method. See
[updater.md](updater.md).

### Long managed turns

The default deadline for managed OpenCode, Codex and Claude Code turns is 15 minutes. The host-process environment variable `VELL_MANAGED_TIMEOUT_MS` accepts integers from 1000 through 3600000 (milliseconds), for example `$env:VELL_MANAGED_TIMEOUT_MS = "1800000"` in PowerShell for 30 minutes. OpenCode handshake/setup also has an independent 30-second limit. An incomplete OpenCode turn requires an explicit fresh conversation or verified recovery, rather than automatic resubmission. Live output depends on what your provider actually reports.
