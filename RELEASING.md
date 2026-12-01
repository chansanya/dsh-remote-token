# Releasing

A tag push publishes a GitHub Release. The workflow reads the notes from
`CHANGELOG.md`, so write that first.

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

The workflow then:

1. Checks `package.json` matches the tag, and fails loudly if not.
2. Extracts the `## <version>` block from `CHANGELOG.md` as the release notes.
   A missing section fails the job rather than publishing an empty release.
3. Runs `node --check` over the sources and parses the JSON files, so a release
   never ships a file that cannot load.
4. Creates the release, or updates it when it already exists — re-running a
   failed job is harmless.

If the tag exists but no release was made, re-run the workflow manually:

```bash
gh workflow run release.yml -f tag=v<version>
```

## Version rules

- `package.json` is the source of truth; the tag must match it.
- The CHANGELOG heading must be exactly `## <version>` — no `v` prefix, no
  date on the heading line.
