# Releasing

A tag push does two things: creates the GitHub Release and publishes to npm.
Both read the same version, so write the CHANGELOG first.

```bash
# 1. Bump the version
npm version patch --no-git-tag-version    # or edit package.json by hand

# 2. Add a `## <version>` section to CHANGELOG.md

# 3. Commit, tag, push
git add -A
git commit -m "chore: <version>"
git tag -a v<version> -m "v<version>"
git push && git push origin v<version>
```

## `release.yml` — GitHub Release

1. Checks `package.json` matches the tag, and fails loudly if not.
2. Extracts the `## <version>` block from `CHANGELOG.md` as the release notes.
   A missing section fails the job rather than publishing an empty release.
3. Runs `node --check` over the sources and parses the JSON files.
4. Creates the release, or updates it when it already exists.

## `npm.yml` — registry

1. Runs the same version and syntax checks, so a bad tag never reaches the
   registry.
2. Prints `npm pack --dry-run` so the shipped file list is in the log.
3. Refuses to continue when the version already exists — a published version
   cannot be replaced, and the registry's own error is less obvious.
4. Publishes with `--provenance`, authenticated by OIDC rather than a token.

Both can be re-run for an existing tag:

```bash
gh workflow run release.yml -f tag=v<version>
gh workflow run npm.yml -f tag=v<version>
```

## npm credentials

Publishing uses npm **trusted publishing (OIDC)** — no token is stored anywhere.
The runner asks npm for a short-lived credential bound to this exact workflow,
and npm grants it because the package page lists this repository and `npm.yml`
as a trusted publisher.

The configuration lives at **npmjs.com → dsh-remote-token → Settings → Trusted
publishing**:

| Field | Value |
|---|---|
| Organization or user | `chansanya` |
| Repository | `dsh-remote-token` |
| Workflow filename | `npm.yml` |
| Environment name | *(empty)* |
| Allowed actions | **`npm publish`** and `npm stage publish` |

Two things break it silently:

- **`npm publish` must be ticked.** Newer trusted publishers default to
  `npm stage publish` only, which uploads a version that waits for manual
  approval — the publish "succeeds" while `latest` never moves.
- **The filename is matched literally.** Renaming `npm.yml` without updating
  the package settings makes every publish fail with an authentication error.

npm expires a trusted publisher that is never used, so configure it and then
publish within the window npm shows on the package page.

### The first version

npm only grants trusted publishing for a package that already exists, so the
first version had to be published by hand. That is done — `1.4.2` is on the
registry — and no token is needed from here on.

## Version rules

- `package.json` is the source of truth; the tag must match it.
- The CHANGELOG heading must be exactly `## <version>` — no `v` prefix, no
  date on the heading line.
- A version already on npm cannot be republished. Bump and tag again.
