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
4. Publishes with `--provenance`, falling back once without it.

Both can be re-run for an existing tag:

```bash
gh workflow run release.yml -f tag=v<version>
gh workflow run npm.yml -f tag=v<version>
```

## npm credentials

The npm jobs read a granular access token from the `NPM_TOKEN` secret. To set it
up, once:

1. Sign in at npmjs.com → **Access Tokens** → **Generate New Token** →
   **Granular**.
2. Scope it to this package, give it **Read and write**, and set an expiry.
3. Copy the token into the repository's
   **Settings → Secrets and variables → Actions → NPM_TOKEN**.

npm removed legacy tokens in November 2025, and `npm login` now issues a session
that expires in two hours, so neither is usable from CI.

Trusted publishing (OIDC) would remove the secret, but npm only lets you grant it
for a package that already exists — the trust relationship is configured against
the package page. After the first version is on the registry, it becomes an
option: configure the trusted publisher, delete `NPM_TOKEN`, and drop the
`NODE_AUTH_TOKEN` line from the workflow.

## Version rules

- `package.json` is the source of truth; the tag must match it.
- The CHANGELOG heading must be exactly `## <version>` — no `v` prefix, no
  date on the heading line.
- A version already on npm cannot be republished. Bump and tag again.
