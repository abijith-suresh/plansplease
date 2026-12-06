# Contributing

## Working agreements

- Branch, open one PR against `main`, and leave it for the owner. Never commit or push to `main`; never merge your own PR.
- Conventional Commits; squash merge.
- Run the checks below before handoff. Add focused tests for behavior changes.
- Keep cross-workspace dependencies consistent with the allow-list in `scripts/workspace-boundary.mjs`.

## Setup

Install mise and activate it in your shell. Run these commands from the repository root.

```sh
mise install
npm ci
```

## Effect v4 and module boundaries

- Keep shared local-document invariants and types in `@plansplease/core`; keep
  app-specific authorization, routing, and cloud policy in their owning
  workspace until a shared boundary is justified. The cloud bundle format and
  MIME/path policy are pure shared Core modules used by app validation and CLI
  prevalidation. App and CLI declare that Core dependency; neither imports the
  other application. Core uses `node:crypto` for document ID randomness and
  `node:os`/`node:path`, `process.platform`, `process.env`, and `homedir()` for
  app-data path resolution. Keep these defaults injectable for deterministic
  callers. Core performs no filesystem, network, or cloud I/O; adapters own
  that work.
- In workspaces that use Effect, translate thrown or rejected failures into
  explicit error types where they enter orchestration, and compose fallible
  async work as typed Effects.
- In Effect-using operations, use scopes and resource combinators when an
  operation owns resources that must be released on success, failure, or
  interruption. Keep pure data transformations as ordinary functions.
- Use `Context.Service` and `Layer` when a capability is shared across modules
  or its implementation has a meaningful dependency graph or lifecycle. Do not
  add a service for every helper: explicit constructor or function parameters
  are appropriate when they make a small dependency set easier to follow.

See Effect's [service](https://effect.website/docs/v4/requirements-management/services),
[layer](https://effect.website/docs/v4/requirements-management/layers), and
[resource management](https://effect.website/docs/v4/resource-management/introduction)
guides for the v4 APIs and their intended roles.

## Releases

Changes to releasable code in the CLI or its bundled packages need a changeset.
Run `npm run changeset`, select `@abijith-suresh/plansplease`, and choose the
semver bump. Site-only and docs-only changes are exempt.

**Dev builds.** A push to `main` or a manual Publish run on `main` builds and
smoke-tests `<pending version>-dev.<YYYYMMDD UTC>.<run_number>` when CLI
changesets are pending. When `NPM_PUBLISH_DEV` is `true`, the workflow publishes
under the `dev` tag. Install with `npm i -g @abijith-suresh/plansplease@dev`.

**Stable releases.** Changesets opens or updates the Version Packages PR on
`changeset-release/main`. Merging it publishes to `latest` with npm provenance
and creates the git tag and GitHub Release.

**One-time owner setup.** Follow [issue #167](https://github.com/abijith-suresh/plansplease/issues/167)
for the first npm publish, the trusted publisher for `publish.yml`, and
`RELEASE_TOKEN`. Enable `NPM_PUBLISH_DEV` after configuring the trusted publisher.

## Manual dev/alpha preparation

The separate `prepare-prerelease` workflow is manual, trusted-main-only and
artifact-only. It prepares `0.0.0-{dev|alpha}.YYYYMMDD.RUN.ATTEMPT` from the exact
source commit in an owned temporary snapshot. It never changes the bound source
version/lock/Changesets or creates a version PR. `publish=true` always refuses;
no publication, credentials, OIDC write permission, Release or tag movement is
implemented. The existing stable release policy remains separate.

See [candidate preparation and transfer](docs/prerelease-artifacts.md) for pinned
Node/npm, offline cache, hashes, installation and explicit daemon lifecycle.
The only public package is `@abijith-suresh/plansplease`; private workspaces stay
bundled in its CLI/daemon. Effect remains an exact external dependency. These
artifacts require a prepared npm cache and are not self-contained installers.
Build identity is available offline through `plansplease build-info`. Candidate
start/reuse requires a matching owned daemon; `stop` is explicit and does not
change another profile. Final corporate-laptop policy, actual interactive/live
cloud checks and any publication/channel authorization remain owner work later.

## Workspace boundaries

`apps/` contains deployable applications and the public CLI. `packages/` contains
reusable implementation with explicit package boundaries. The static docs workspace
owns its Starlight content and server; it links to app/site origins without importing
another application's implementation. Keep code with its
application until another workspace needs it or a distinct build, test, or API
boundary justifies a package. Declare cross-workspace dependencies by package
name in the owning `package.json`; npm links configured workspaces during install.

For composite TypeScript libraries, record dependency edges in `references` and
add the project to the root solution `tsconfig.json`. Keep shared compiler
settings in the root TypeScript base configs, and keep source includes and output
paths in leaf configs.

The boundary check reads workspace manifests and literal imports, exports, and
module calls. It uses TypeScript for path aliases and Astro for component syntax.
Review computed imports and custom module loaders when adding them.

## Verification

Before opening a change, run:

```sh
npm ci
npm run verify
npm run changeset:status
npm run pack:check
```

Local `verify`, `check`, `test`, `pack:check`, `test:manager:browser`, and
`test:upload:installed` share a per-user lock across worktrees. A second check
prints a waiting message and starts when the first finishes. Local Node tests run
at most four files at a time. Set `PLANSPLEASE_NO_TEST_LOCK=1` to bypass the lock.
CI skips the lock and keeps Node's default concurrency.

## CI

`gate` is the required CI check. It combines results from the jobs selected
by the changed paths. The separate `pr-title / Validate title` check enforces
Conventional Commit titles.

## Installed manager browser checks

The local manager is built with the CLI's `build:manager` step. It uses stable
Solid and Vite to produce static assets under `apps/cli/dist/manager`; no dev
server is part of the installed runtime. UI TypeScript is checked separately
with `apps/cli/ui/tsconfig.json`.

Install the test browser once, then run the installed-package browser exercise:

```sh
npx playwright install chromium
npm run test:manager:browser
```

The script packs and installs into an isolated prefix with lifecycle scripts
disabled, uses an unrelated cwd, and tests the actual compiled UI in Chromium.
It covers independent sessions, Host/Origin isolation from a hostile preview,
exact-byte import, open/copy/delete, logout/reconnection and shutdown of both
listeners. Set `PLANSPLEASE_BROWSER_ARTIFACT_DIR` to save desktop/mobile screenshots;
with that option it also checks mobile horizontal overflow. CI passes its already
built `TARBALL` to the same script to reuse packaging verification. The existing
Windows/macOS packed smoke covers assets, native session exchange, import/delete,
process reuse and two-listener shutdown. Actual corporate-laptop browser policies
remain a separate manual check.

Do not run `cross-platform-smoke.mjs` concurrently with source tests: it clears
build outputs to verify a clean package build. Browser checks use no cloud token,
external document endpoint or hosted service.


The installed offline-retention exercise runs with `node scripts/offline-retention-smoke.mjs`
after building the CLI. `TARBALL` reuses an already verified package. It seeds an
isolated profile through storage APIs while the daemon is stopped, closes that
fixture owner, then exercises only the installed CLI/HTTP operations. The fixture
fills the real 1 GiB logical quota with matching sparse files and expired pins,
checks quota refusal for publication/import, restart, unpin expiry, explicit
delete, concurrent mutations and exact bundle bytes. The same exercise runs in
native Windows/macOS packed smoke and Linux packaging CI. It changes no runtime
quota, retention clock or shared settings.


Installed profile checks run with `node scripts/profile-controls-smoke.mjs`
after a CLI build; `TARBALL` can reuse a verified package. The same helper runs
inside native Windows/macOS packed smoke. It checks offline discovery/creation,
malformed and stale current-profile descriptors, same-ID byte/pin/receipt isolation,
independent ports and sessions, native-secret rejection, bounded profile counts
and symlinks/junctions. It measures daemon PID counts across planning, explicit
launch and independent shutdown. Its browser-launch observer intercepts the
installed CLI's platform launcher, so only `--open` records a launch and CI never
opens an unsolicited system browser. Windows profile ACL metadata checks use
short hidden PowerShell processes, with a five-second deadline and no persistent
helper. It uses explicit standard streams, bounded ASCII/base64 path transport
and direct .NET owner ACL reads, without cmdlet autoload or console encoding
setters. Batches support at most 100 paths and 64 KiB of encoded input. The helper
also omits inherited `PSModulePath` only from its copied child environment. The
caller environment and current-user/token-owner SID policy are unchanged. The
Chromium workflow exercises the actual two-profile manager flow,
including lazy discovery and copyable command selection with no authority transfer.
