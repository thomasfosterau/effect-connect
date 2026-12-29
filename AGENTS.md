# AGENTS.md

Read [README.md](README.md) and [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md) first; this file adds only what is specific to agents. Each package's `AGENTS.md` states its boundary and invariants.

- Use Effect idioms and Effect v4's own modules; read `node_modules/effect` rather than guessing an API.
- You may open PRs in this repository (use the GitHub MCP tools or `gh`). Out-of-scope work you notice: file an issue and move on.
- **Node accepting something proves nothing about Workers** (Workers rejects `redirect: "error"`, for one). A change to how a provider builds or sends a request is done only when `tests/workerd` passes, and a new provider adds its send there.
- **The core carries no provider or application vocabulary.** A new channel is a model module plus a service module in the core; a provider is a package of its own.
- **Publish only through the Release workflow** (build and pack without `id-token`, then an approved job publishes the tarballs; `vp run release:pack` is the dry run). Release-path registry calls go through `vp pm`, never `npm` / `pnpm` directly.
- Say in the PR body which gates you couldn't run.

## Git hooks

- **`VP_GIT_HOOKS=0` is the recommended way to skip Git hooks.** Use it only when a hook fails for a reason unrelated to the changes being made or committed, such as a sandbox or tooling failure. If a hook fails because of those changes, fix the changes and rerun the hook instead of skipping it.

## Tests

Follow the shared [testing policy](https://github.com/thomasfosterau/create/blob/trunk/docs/testing.md): lints and type checks first; unit tests only for what they can't check, and never trivial; integration tests with mocked collaborators before end-to-end tests. Say in the PR which level a new test belongs to.

## Pull requests

- **Write the PR body with the `pr` skill** from Matt Pocock's skills (`mattpocock-skills:pr`), filling in the repository's pull request template where there is one.
- **Size PRs by judgment, not rules.** Fewer PRs are better: each one costs a CI run and can conflict with others, so don't slice a change into many small PRs. But don't hold back work that's ready to merge while a small remaining piece is finished: open it, and follow up. Keep each PR reviewable. An issue or a thread can take one PR or several, and one PR can cover several issues; do what makes sense.
- **Resolve merge conflicts before you hand a PR over.** Rebase onto `origin/trunk` and push; a PR that conflicts with `trunk` isn't finished.
- **Mark the PR ready for review before CI runs.** As soon as the initial implementation is pushed, undraft the PR — do not wait for CI to finish, for reviews, or for the owner to do it.
- **Watch the PR through to merge.** Monitor CI runs and review activity without being prompted. Fix CI failures, resolve merge conflicts, and address review findings yourself. The task is not done until the PR is merged or explicitly closed; do not stop at "opened a draft and waited."
- **Identify yourself as an agent.** End every PR body and issue you open with a footer line: `— Opened by <agent name> (AI agent)`.

## Fallow

The `fallow` agent skill is linked into `.claude/skills/` and `.agents/skills/` from the installed `fallow` package after `vp install`; repository-specific rules (the pre-commit audit, tracing before deleting) are in docs/CONTRIBUTING.md.
