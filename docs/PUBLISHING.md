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
- **[`alchemy.run.ts`](../alchemy.run.ts)**: deploy it for everything else (below).

`alchemy.run.ts` declares this repository's release and security settings:

- the `release` environment: deployments from `trunk` only, with the owner as a required reviewer and self-review allowed. Merging a PR is not enough on its own: any credential that can merge a PR could otherwise publish, so approving the publish job is the human step between `trunk` and npm;
- the default branch's ruleset (pull request and the `ci (node lts)` / `ci (node latest)` checks required, no force pushes or deletions, no bypass actors) and a tag ruleset over `@thomasfosterau/*` that blocks updates and deletions;
- immutable releases, so a published version's tag, notes and SBOM can't be changed afterwards;
- Dependabot alerts, private vulnerability reporting, and secret scanning with push protection.

The owner runs it, never CI or an agent:

```sh
vp run github:plan     # what differs from the live settings
vp run github:deploy   # applies it
```

Both need a `GITHUB_TOKEN` with admin access to this repository, and `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` for the state store, from the environment or an untracked `.env`. A later plan shows any setting changed by hand.

### First publish of a new package

Trusted publishing can only be set up on a package that already exists, so a package's first version is published by hand. Before merging a version PR that would release a never-published package, publish only the unpublished package versions manually, then configure their trusted publishers. Never publish anything else by hand: every later version goes through the workflow and OIDC. Do not push local git tags: the Release workflow creates the signed tags and GitHub releases.

1. Start from a clean checkout at the latest version-packages merge commit on `trunk`, or use a detached worktree at that commit so the versions match their changelogs. Ensure `git status --short` produces no output, then run:

   ```bash
   git fetch origin trunk
   PUBLISH_REF=$(git log origin/trunk --merges -1 --format=%H --grep='changeset-release/trunk')
   git worktree add --detach /tmp/effect-connect-manual-publish "$PUBLISH_REF"
   cd /tmp/effect-connect-manual-publish
   ```

   If the clean checkout is already at that commit, use it directly instead of creating the worktree. Install and build from the repository root:

   ```bash
   vp install --frozen-lockfile && vp run -r build
   ```

2. For each public package, compare its `package.json` name and version with npm (`npm view <name>@<version> version`; a 404 means that version is unpublished). Pack **only** the unpublished packages, from each package's own directory, with the pnpm version pinned by the root `package.json` `packageManager` field:

   ```bash
   cd packages/<package>
   pnpm pack --pack-destination /tmp/effect-connect-manual-publish
   ```

   Using the pinned pnpm is important: packing rewrites `workspace:` and `catalog:` specifiers and applies `publishConfig`. Inspect each tarball and its packed `package.json` before continuing; do not pack or publish packages whose versions are already on npm.

3. Log in to npm as `thomasfosterau`, publish each new tarball, and log out immediately afterwards so the login token does not remain on the machine:

   ```bash
   cd /tmp/effect-connect-manual-publish
   npm login
   npm publish <tarball> --access public
   npm logout
   ```

   Repeat the publish command for each unpublished package's tarball before logging out. A published version cannot be reused, even after unpublishing. **Do not push local git tags.**

4. On [npmjs.com](https://www.npmjs.com/), open each newly published package's **Package Settings → Trusted Publisher → GitHub Actions** and configure:

   - **Owner:** `thomasfosterau`
   - **Repository:** `effect-connect`
   - **Workflow filename:** `release.yml`
   - **Environment name:** `release`

   Under **Allowed actions**, enable **Allow `npm publish`** / **Direct publishing**. New Trusted Publishers default to staged publishing only; if direct publishing is not enabled, the Release workflow fails with `403 OIDC permission denied for this action`.

   Unused Trusted Publishers expire after **2 days**, so configure them immediately before merging the version PR or re-running the Release workflow. Then merge that PR (or re-run its failed Release jobs), approve the `release` environment's publish job, and wait for the workflow to finish.
