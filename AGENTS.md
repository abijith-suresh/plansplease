# plansplease agent brief

Read this first. [CONTRIBUTING.md](CONTRIBUTING.md) says how to set up, check and release. [README.md](README.md) is the user's first page.

## The project

The `plansplease` CLI saves an HTML file or a folder with root `index.html` as a snapshot and prints a local preview link. The product will always run locally. No hosted service, accounts or uploads. Total storage and expiry limits are off by default. Users can set them with `plansplease config`.

This TypeScript ESM repository uses npm workspaces. Only `apps/cli` ships to npm as `@abijith-suresh/plansplease`. The daemon owns storage. The client talks to it only through the operations in `apps/cli/src/protocol.ts`. Never import daemon code in the client.

## Non-negotiables

- Branch from `main` and open one PR. Never push to `main`.
- Once the required checks pass and the PR has been reviewed, an agent merges it, unless it carries `owner-review` or the owner says to wait. An `owner-review` PR merges after the owner approves.
- Use Conventional Commits for commits and PR titles. PRs are squash-merged.
- A PR that changes releasable CLI code carries a changeset. [CONTRIBUTING.md](CONTRIBUTING.md#releases) lists which changes count.
- Releases happen only through CI. Never run `npm publish`, bump a version or edit a changelog by hand.
- No AI attribution in commits or PRs. No `Co-Authored-By` lines for agents and no "Generated with" footers.
- `npm run verify` and `npm run pack:check` pass before handoff. Behavior changes come with focused tests.
- Ask the owner before removing a mechanism, check or workflow you don't fully understand.

## Terms

- **Snapshot** is an immutable copy of a page and its included files, identified by ID. Each snapshot holds up to 512 files and 10 MiB total.
- **Preview link** opens a snapshot on this computer. All previews share one browser origin. Publish pages you trust.
- **Daemon** is the single background process per home folder. It starts on demand and serves previews on `127.0.0.1`. After a reboot, run `plansplease list` to serve them again.
- **Manager** is the browser UI served by the daemon on a separate port. `plansplease ui` prints a private one-time link.
- **Home folder** holds `plansplease.db` for snapshots and settings, plus daemon state and logs in `run/`. Set `PLANSPLEASE_HOME` to an absolute path for a separate home folder.
- **Dev build**: a prerelease built on every merge to `main` with pending changesets and published under the npm `dev` tag when `NPM_PUBLISH_DEV` is `true`.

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
| Workspace scripts and dependencies | `package.json` files |
| How to work here | `CONTRIBUTING.md` |
| Release policy | `CONTRIBUTING.md`, `.changeset/config.json`, `.github/workflows/publish.yml` |
| Command reference | `apps/cli/src/client/commands.ts` and `apps/cli/src/client/cli.ts` |
| Operations and errors | `apps/cli/src/protocol.ts` |
| Agent operating guidance | `apps/cli/skills` |
| User documentation | `apps/docs/src/content/docs`, `README.md`, `apps/cli/README.md` |

Code and tests win over this file.
