# Contributing

This file is for people changing plansplease. [README.md](README.md) covers installing and using the CLI. [AGENTS.md](AGENTS.md) holds the project rules and terms that every change follows.

## Setup

Install [mise](https://mise.jdx.dev) and activate it in your shell. `mise.toml` pins Node and npm. From the repository root:

```sh
mise install
npm ci
```

## Checks

Run these before you open a PR:

```sh
npm run verify
npm run changeset:status
npm run pack:check
```

`verify` runs the format check, lint, typecheck, tests and builds for every workspace. Run `npm run format` to fix formatting with Biome.

### The check lock

`verify`, `check`, `test`, `pack:check` and `test:manager:browser` take a per-user lock shared by every worktree on the machine. A second run prints a waiting message and starts when the first one ends. Local Node tests also run at most four test files at a time. Together these stop several agents from running out of memory.

Set `PLANSPLEASE_NO_TEST_LOCK=1` to skip the lock. CI skips it and uses Node's default test concurrency.

## Testing

Add focused tests next to the code you change. Each workspace keeps its tests in `test/` and runs them with Node's test runner. To run one workspace:

```sh
npm test --workspace @abijith-suresh/plansplease
npm test --workspace @plansplease/docs
```

The installed manager browser test packs the CLI, installs it into a temporary prefix and drives the real UI in Chromium. Install the browser once, then run it:

```sh
npx playwright install chromium
npm run test:manager:browser
```

Set `PLANSPLEASE_BROWSER_ARTIFACT_DIR` to keep desktop and mobile screenshots. Don't run `scripts/cross-platform-smoke.mjs` at the same time as other tests, because it deletes build output to test a clean package build. `scripts/offline-retention-smoke.mjs` installs a packed CLI and checks restarts, the storage cap and expiry.

## Documentation

- `apps/cli/src/help.ts` is the command reference. The CLI build generates the man page from it, so change the help text, not the generated file.
- `apps/cli/skills` holds the guidance agents follow. Update it when commands or limits change.
- Keep the [project](README.md) and [npm](apps/cli/README.md) introductions focused on a request, installation and the expected preview. The [agent guide](apps/docs/src/content/docs/guides/agents.md) explains skill discovery. Verify a first publish and a second snapshot from the same source when changing that workflow.
- Tests check behavior and contracts, never documentation wording.

## Code boundaries

- `apps/` holds the CLI, the marketing site and the docs site. `packages/` holds code shared across workspaces.
- Declare a cross-workspace dependency by package name in the owning `package.json`. `scripts/workspace-boundary.mjs` lists the allowed edges and the check fails on any other.
- `@plansplease/core` is pure. Keep filesystem and network I/O in the adapters.
- In Effect code, turn thrown errors into typed errors where they enter orchestration. Use scopes for resources that must be released. Add a `Context.Service` only when a capability is shared or has a real lifecycle.

## CI

Every PR runs one required check, `gate`. It passes when every job picked by the changed paths passes and the skipped ones were skipped on purpose. CLI changes run quality checks on Linux, packed-install smoke tests on macOS and Windows, the browser test, and an install check on the minimum runtime (Node 24.19.0, npm 11). A separate check enforces Conventional Commit PR titles.

Dependabot checks npm and GitHub Actions weekly. Patch and minor npm updates auto-merge once CI passes; major npm updates, `@types/node` majors (excluded to match the Node 24 floor), and GitHub Actions updates stay manual.

## Releases

Changes to shipped files in `apps/cli` or the packages it bundles need a changeset. Run `npm run changeset`, select `@abijith-suresh/plansplease` and choose patch, minor or major. Write the summary for users. `changedFilePatterns` in `.changeset/config.json` decides which files count: tests, test tsconfigs, READMEs, `AGENTS.md`, the changelog and `dist/` don't. The site and the docs never need one, and neither do Dependabot PRs. If a change to a counted file ships nothing, run `npx changeset --empty`.

The `changeset` CI job runs the shared check from `abijith-suresh/workflows`. It reads its rules from the PR's base branch.

`.github/workflows/publish.yml` handles both release channels:

- **Dev builds.** Each push to `main` with pending changesets builds and smoke-tests `<next version>-dev.<YYYYMMDD>.<run>`. It publishes under the `dev` tag only when the `NPM_PUBLISH_DEV` repository variable is `true`.
- **Stable releases.** The same workflow opens or updates the Version Packages PR. Merging it publishes to `latest` with npm provenance and creates the git tag and GitHub release.

Dev builds coalesce: merges that land close together produce a single build of the newest commit, because a running dev build always finishes (`cancel-in-progress: false`) while a newer push replaces the one waiting in its `dev-build` concurrency group instead of queueing another build; the stable release job keeps its own queued `publish` group and still runs for every push. If the dev build fails, a final `failure-issue` job opens or updates the "Dev build is failing on main" issue (assigned to the owner), and the next successful dev build that actually publishes closes it; cancelled or replaced runs and no-op runs with nothing to publish neither open nor close it.
