# Updates

Vell checks the official [PebbleEpic/Vell GitHub releases](https://github.com/PebbleEpic/Vell/releases). Stable releases only: preview tags, malformed versions, and older releases cannot be installed automatically.

```sh
vell update check
vell update install
```

An interactive background check can show an available version. It only requests public release metadata, does not send conversations, project information, API credentials or GitHub tokens, and does not install anything. `--no-save` disables automatic checking. Use `--no-update-check` for a single launch or `VELL_UPDATE_CHECK=0` for your shell environment to turn off background checks. Version/help do not check the network. Explicit `vell update check` remains available.

Automatic installation always requires an explicit interactive confirmation for the exact version, setup filename, size and SHA256. Headless installation and installation with `--no-save` are rejected. There is no hidden restart or background execution.

## Supported installations

The installer can update Vell only when its current runtime and managed command are recognized as the versioned user setup:

- Windows: `%LOCALAPPDATA%\Vell\releases\<version>` and the owned user launcher.
- Linux/macOS: `~/.local/share/vell/releases/<version>` and the owned `~/.local/bin/vell` launcher.

If you launched an older extracted release while the launcher points to a newer one, the updater refuses to switch it. Installations using npm, a system package (.deb/.pkg), an extracted portable ZIP, or a development checkout need to be updated with their own original installation method. Do not install a second conflicting command through this updater.

For the versioned user setup, an approved update downloads the verified setup ZIP, stages the new runtime in a separate versioned directory, and switches the managed launcher. Older release directories and Vell history/project data are preserved. Restart Vell after installation to use the new version.

## Integrity and boundaries

- Fixed public GitHub REST API release endpoint, no custom update-server setting.
- Exact `Vell-<version>-User-Setup.zip` name and HTTPS path for the official repo/tag; a SHA256 digest from the release asset API is mandatory. Missing or malformed metadata fails closed.
- Manual redirects are limited to GitHub's HTTPS release-asset storage host/path allowlist. No authentication header or arbitrary URL is accepted.
- Bounded metadata and download sizes, timeouts, stable version comparison, strict archive structure and path validation, per-member CRC and inner runtime manifest verification.
- The approved downloaded setup script runs locally with a minimal environment, without provider credentials, package hooks, elevation or PowerShell policy changes. It has the normal authority of the user's process: this is not an OS sandbox.
- The switch is guarded by a per-user-release update lock and a repeat check of the current owned launcher. Interrupted downloads/extraction clean their temporary files. If a setup process is interrupted during its own stage/launcher transaction, inspect the launcher and retained release folders before retrying; Vell never replays updates automatically.
- A GitHub asset digest protects the bytes obtained from that trusted release endpoint, not the publisher against repository compromise. This is not a separate code signature or Windows Authenticode verification. If independent trust is required, inspect the source and verify the published checksums through your usual authenticated release channel.

The protocol is based on GitHub's [latest release API](https://docs.github.com/en/rest/releases/releases) and [release asset digest](https://docs.github.com/en/rest/releases/assets). Tests use controlled fixtures; a successful check does not prove native Windows/macOS update execution. For unavailable, private, rate-limited, or unpublished releases, Vell reports that it could not verify a release and does not execute anything.
