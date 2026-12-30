# Repository setup and distribution

The source archive contains the independently maintained Vell project, reviewed source inventory, lockfiles, build/test scripts, CI definitions and third-party notices. It excludes compiled archives, installed dependencies, user data, keys and the old private source archive.

## Existing empty repository

If you own the destination repository and have authenticated Git, extract the Source ZIP into a dedicated directory, verify it, then initialize and publish. Do not initialize a second history over a repository that already contains commits.

```sh
node scripts/verify-package.mjs
git init -b main
git add -A
git status --short
git commit -m "Initial Vell source release"
git remote add origin https://github.com/PebbleEpic/Vell.git
git push -u origin main
```

Alternatively clone a supplied Git bundle before setting its remote:

```sh
git clone Vell-VERSION-Git.bundle Vell
cd Vell
git remote set-url origin https://github.com/PebbleEpic/Vell.git
git push -u origin main
```

Replace VERSION with the actual release number. Never force-push to resolve an existing remote history. If the remote's initial commit already exists, clone it and add the source files on a new branch instead.

## Release distribution

The normal verification workflow uses a read-only token and never publishes packages or uploads to a package registry. Release builds must be explicitly reviewed and triggered. The package name and any registry publication require an account that controls the name. Third-party notices must accompany all binary and npm distributions.
