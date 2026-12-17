# Publishing

Releases use [Changesets](https://github.com/changesets/changesets) and npm [trusted publishing](https://docs.npmjs.com/trusted-publishers) (OIDC); there is no `NPM_TOKEN`. The security rationale is in [SECURITY.md](SECURITY.md).

## Flow

1. Each change to a published package carries a changeset ([CONTRIBUTING.md](CONTRIBUTING.md#changesets)).
2. On a push to `trunk`, [release.yml](../.github/workflows/release.yml) opens or updates the "chore: version packages" PR (`vp run changeset:version`) and assigns it to the owner.
3. Merging that PR runs three jobs:
   - **Build and pack** (`contents: read`, no `id-token`) installs with `--ignore-scripts`, builds, and runs `vp run release:pack`: [scripts/release.ts](../scripts/release.ts) packs each public package whose version isn't on npm (pnpm rewrites `catalog:` and `workspace:` specifiers and applies `publishConfig`), writes a CycloneDX SBOM beside each tarball (`pnpm sbom --prod`, with the tarball's SHA-512 on the root component), and lists them, in dependency order, in `release/manifest.json`. The files are uploaded as the `release` artifact, and the SHA-256 of each leaves as a job output. When there is something to publish, the job fails unless the commit is the merge of the `chore: version packages` PR the workflow opened, so a PR that edits a `version` by hand publishes nothing.
   - **Publish to npm**, in the `release` environment, is the only job with `id-token: write`, and waits for the owner's approval. It downloads the artifact outside its working directory, checks every file against the build job's digests, refuses any file the manifest doesn't list and any tarball whose name or version isn't the manifest's, then publishes each with `vp pm publish <absolute path> -- --ignore-scripts`, with pnpmfiles off: no install, no build, no dependency cache. pnpm does the OIDC trusted-publishing exchange with provenance; a version already on npm is skipped, so a partial run can be re-run.
   - **Tag and release** (`contents: write`, `id-token: write`) checks the digests, installs [gitsign](https://github.com/sigstore/gitsign) (pinned by SHA-256), then runs `node scripts/release.ts tag`, which for each published package pushes a `<name>@<version>` tag signed keylessly with Sigstore and creates its GitHub release with that version's CHANGELOG section and its SBOM attached. The job has no environment, so its OIDC token can't publish to npm.

`vp run release:pack` is also the dry run: it builds and packs into `release/` what the workflow would publish, and publishes nothing.

Provenance is left to pnpm: under trusted publishing it attaches provenance to a public package from a public repository on its own. Don't force it with `--provenance`; from a private repository, pass `--no-provenance` instead.

## One-time setup

- **Settings → Actions → General**: allow GitHub Actions to create pull requests (for the version PR).
- **npm**: trusted publishing can only be set up on a package that already exists, so a package's first version is published by hand. Before merging a version PR that would release a never-published package, run `bash scripts/first-publish.sh` from the repository root. It finds the public packages npm doesn't have, builds them from the latest version-packages commit on `trunk` in a throwaway worktree, shows the tarballs, publishes only those with your npm login (`vp pm login` as `thomasfosterau`), then walks you through adding each package's trusted publisher (GitHub Actions, repository `thomasfosterau/effect-connect`, workflow `release.yml`, environment `release`) and merging the version PR. Never publish anything else by hand: every later version goes through the workflow and OIDC.
- **Settings → Environments → `release`**: deployments from `trunk` only, with the owner as a required reviewer and "Prevent self-review" off. Merging a PR is not enough on its own: any credential that can merge a PR could otherwise publish, so approving the publish job is the human step between `trunk` and npm.
- **Settings → Rules**: a branch ruleset on the default branch (pull request required, the `ci (node lts)` / `ci (node latest)` checks required, no force pushes or deletions, no bypass actors), and a tag ruleset over `@thomasfosterau/*` that blocks updates and deletions.
- **Settings → General → Releases**: immutable releases, so a published version's tag, notes and SBOM can't be changed afterwards.
- **Settings → Security**: private vulnerability reporting, and secret scanning with push protection.
