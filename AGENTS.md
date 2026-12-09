# plansplease agent brief

Read this first. [CONTRIBUTING.md](CONTRIBUTING.md) says how to set up, check and release. [README.md](README.md) is the user's first page.

## The project

plansplease turns an HTML file or a folder with `index.html` into an immutable preview URL. The `plansplease` CLI is the main way in. It serves snapshots from a local daemon on `127.0.0.1` and can upload the same input to an account-based cloud workspace, which is in alpha.

The repository is a TypeScript ESM monorepo with npm workspaces. `@abijith-suresh/plansplease` in `apps/cli` is the only published package. It bundles the private `@plansplease/*` packages it uses, so they are never published.

Local storage has no size cap and no expiry by default. Both are optional settings changed with `plansplease config`. Local management never uploads or deletes cloud documents, and cloud uploads never touch local snapshots.

Non-goals: a production cloud domain, publishing to npm before the owner enables it, and any filesystem, network or cloud I/O in `@plansplease/core`. Core resolves paths and holds shared document policy. The adapters (`local`, `daemon`, `storage`, `cloud`) do the I/O.

## Non-negotiables

- Branch from `main` and open one PR. Never push to `main`.
- Once the required checks pass and the PR has been reviewed, an agent merges it, unless it carries `owner-review` or the owner says to wait. An `owner-review` PR merges after the owner approves.
- Use Conventional Commits for commits and PR titles. PRs are squash-merged.
- A PR that changes releasable CLI code carries a changeset. [CONTRIBUTING.md](CONTRIBUTING.md#releases) lists which changes count.
- Releases happen only through CI. Never run `npm publish`, bump a version or edit a changelog by hand.
- No AI attribution in commits or PRs. No `Co-Authored-By` lines for agents and no "Generated with" footers.
- `npm run verify` passes before handoff. Behavior changes come with focused tests.
- Ask the owner before removing a mechanism, check or workflow you don't fully understand.

## Terms

- **Snapshot**: an immutable local copy of one HTML file or artifact folder, addressed by ID.
- **Daemon**: the detached local process that owns snapshot storage and serves previews.
- **Manager**: the optional browser UI for snapshots, started with `plansplease ui`. It runs inside the daemon on its own loopback port.
- **Data directory**: the per-user folder for snapshots, daemon state, `settings.json` and the saved cloud sign-in.
- **Artifact folder** or **bundle**: a folder with root `index.html` and up to 512 files.
- **Cloud service**: `apps/cloud`, a Hono service on Postgres. It serves the workspace, CLI login and upload, and the hosted MCP endpoint.
- **Dev build**: a prerelease built on every merge to `main` and published under the npm `dev` tag once the owner turns that on.

## Issues

- Work comes from GitHub issues. A spec is a parent issue and its slices are sub-issues.
- `ready-for-agent` means an agent can take it. `ready-for-human` means only the owner can do it. `owner-review` means the owner checks the result or its wording before merge. `backburner` means not now.
- Close an issue from its PR body with `Closes #<number>`. Respect "blocked by" links.
- File a new issue for unrelated problems you find instead of widening the PR.

## Sources of truth

| Fact | Where |
|---|---|
| Product intent | The project section above |
| Runtime behavior | Code and tests |
| Commands and dependencies | `package.json` files |
| How to work here | `CONTRIBUTING.md` |
| Release policy | `CONTRIBUTING.md`, `scripts/changeset-presence.mjs`, `.github/workflows/publish.yml` |
| User documentation | `apps/docs` |

Code and tests win over this file.
