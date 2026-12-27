# Contributing

Read [AGENTS.md](AGENTS.md) for branch and review rules. The
[README](README.md) shows how to use plansplease.

## Setup

Activate [mise](https://mise.jdx.dev) in your shell. From the repository root,
install the Node.js and npm versions in `mise.toml`, then the dependencies.

```sh
mise install
npm ci
npm run build
```

## Code layout

This is a TypeScript ESM repository with npm workspaces. Only `apps/cli` ships
to npm as `@abijith-suresh/plansplease`.

- `apps/cli/src/client` parses commands, prints results and connects to the daemon.
  Update help in `commands.ts` when you change a command.
- `apps/cli/src/daemon` reads source files, owns the SQLite database and serves
  previews and the manager. The client must never import daemon code.
- `apps/cli/src/protocol.ts` defines the operations, replies and errors the clients
  use. Put code needed by both processes in `apps/cli/src/shared`.
- `apps/cli/ui` contains the manager. `apps/cli/skills` contains the agent skills.
- `apps/docs` and `apps/site` build the docs and marketing site. They share
  fonts and design tokens with the manager through `packages/design`.

For manual CLI tests, set `PLANSPLEASE_HOME` to an absolute path in a temporary
folder. Keep it set until you stop the test daemon with `plansplease stop`.

## Checks

Add focused tests in the workspace's `test/` folder. Before opening a PR, run
`npm run verify` and `npm run pack:check`, and `npm run test:e2e:build` when the
manager changes. For individual checks, use the commands below.

| Command | Purpose |
| --- | --- |
| `npm run build` | Build the CLI, manager and both sites |
| `npm run typecheck` | Check types across workspaces |
| `npm run lint` | Find lint errors |
| `npm run format` | Apply formatting |
| `npm run format:check` | Check formatting without editing files |
| `npm run test` | Run automated tests |
| `npm run test:cli -- test/cli.test.mts` | Rerun CLI tests against the existing build under the local check lock |
| `npm run pack:check` | Check the CLI package that users install |
| `npm run test:platform` | Run what CI checks on Windows and macOS (`pack:check`) |
| `npm run skills:check` | Install the agent skills with the `skills` CLI |
| `npm run test:e2e:build` | Build the CLI and manager, then test the manager in Chromium |
| `npm run test:e2e` | Test the existing manager build in Chromium, as CI does after `npm run build` |

To rerun one case while editing tests, rebuild after any CLI or manager source
change, then pass Node's filters before the file path relative to `apps/cli`.
Check the output for the expected test name. A filter that matches nothing
can still exit successfully.

```sh
npm run build --workspace apps/cli
npm run test:cli -- --test-name-pattern="twenty cold commands" test/cli.test.mts
```

## Releases

Changes to files shipped from `apps/cli`, including skills, need a changeset.
See `changedFilePatterns` in [.changeset/config.json](.changeset/config.json)
for exclusions such as tests and READMEs. The docs and marketing site need none.

Run `npm run changeset`, select `@abijith-suresh/plansplease` and choose patch
for a fix, minor for a compatible feature or major for a breaking change.
Describe what changes for users. If a counted change ships nothing, use an
empty changeset.

Only CI publishes. After a merge to `main`, the publish workflow opens or
updates the Version Packages PR. Merging that PR releases to npm under
`latest` and creates the GitHub release. With pending changesets, CI also
builds a prerelease and publishes it under `dev` if `NPM_PUBLISH_DEV` is
`true`. Never bump versions or edit changelogs by hand.
