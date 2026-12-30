# Vell release versioning

The first release is **0.0.1**. The previous 0.10.0 number was an internal development preview, not a public release line.

| Meaningful source change | Increment | Example |
| --- | --- | --- |
| Under 2,500 changed lines | Patch (+0.0.1) | 0.0.1 → 0.0.2 |
| 2,500 changed lines or more | Minor (+0.1.0, reset patch to zero) | 0.0.2 → 0.1.0 |

Count additions plus deletions of maintained source and test code against the last release, not total repository size. Ignore whitespace-only changes, generated bundles, package lockfiles, docs, screenshots, artifacts, dependencies, vendored libraries, and formatting-only churn. Do not inflate diffs to achieve a larger version. Exactly 2,500 changed lines counts as the minor boundary. No automatic major version increase; 1.0 requires a separate product decision. A bug fix or security change still needs passing release gates.

For a verified count, print the recommended next version using:
```sh
python scripts/release-version.py 0.0.1 --lines 247
python scripts/release-version.py 0.0.1 --lines 2500
```

For a Git checkout, compare committed release and candidate trees (no renames, whitespace ignored). New/uncommitted files are outside this comparison until committed:
```sh
python scripts/release-version.py 0.0.1 --base v0.0.1 --head HEAD
```

The script is deliberately read-only. The release process applies the approved version consistently to package manifests, CLI version, terminal title, install instructions, and artifacts, then rebuilds, tests and regenerates provenance. Previous benchmark and audit evidence retains its original development-preview label; don't relabel historical measurements as a new run.
