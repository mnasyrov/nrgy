# Release Workflow

## Purpose

This guide describes how Nrgy.js packages are versioned and published. Most
contributors and agents will not need to run these commands — releases are
typically driven by maintainers.

## Release-Relevant Files

- Root [CHANGELOG.md](../../CHANGELOG.md) records project-level changes.
- Per-package `CHANGELOG.md` files track package-level releases.
- Package names and install commands must come from current `package.json`
  files.
- Versioning rules live in [lerna.json](../../lerna.json).
- Release commands live in the root [package.json](../../package.json).

## Release Preparation

1. Make sure the working tree contains only the intended changes.
2. Run `npm run check`.
3. Run `npm run test`.
4. Run `npm run build`.
5. Verify that the relevant docs and changelog entries are up to date.

## Versioning

Run the preview in a separate clean clone. Even with `--dry-run`,
Lerna-Lite can rewrite manifests, the lockfile and changelogs. Check the
selected packages and versions against the release plan. For a stable
release, review all changes since the previous stable version. The entry
generated after the last RC can contain only a version bump.

```bash
npm run preview:new-version
```

Return to a clean checkout of the approved revision before versioning.
Use `--no-push` to review the commit and tag locally before pushing.
Use `--sync-workspace-lock` to update the workspace lockfile through npm.

```bash
npm run new-version -- --no-push --sync-workspace-lock
```

- `preview:new-version` runs `lerna version --dry-run`.
- `new-version` runs `lerna version` with conventional commits enabled.
- Before versioning, the `preversion` hook runs `npm run check`,
  `npm run build`, and `npm run test`, then stages all changes with
  `git add --all`.

## Package checks

Rebuild after versioning. Inspect tarballs in an empty directory. The
root `dist` directory can contain older releases. Check `version`,
`peerDependencies`, ESM and CommonJS entries, declarations and `LICENSE`
for all six packages. When preparing test tarballs with
`npm pack --workspaces`, copy the root license into each package in a
temporary checkout. Lerna-Lite adds it during publication.

## Publishing

After the packages are versioned and the release commit is ready, publish from
the already versioned packages:

```bash
npm run new-publish
```

- `new-publish` runs `lerna publish from-package`.
- Package releases are based on the versions already written into the package
  manifests.

The `new-publish` command repacks the working directories. Check the
selected packages and npm tag before confirming. For a prerelease, specify
a separate tag such as `--dist-tag next`. Reserve `latest` for stable releases.

## Release Notes and Validation

- Review the root `CHANGELOG.md` and the package `CHANGELOG.md` files after
  versioning.
- Confirm that generated docs and package READMEs still match the released API.
- If the website docs changed, run the site build from
  [website/package.json](../../website/package.json) before publishing.
