# plansplease

`plansplease` publishes an HTML file or artifact folder as an immutable local
preview. It can also upload the same inputs to an account workspace when a
compatible app and backend are available. The repository includes the CLI,
local daemon and storage packages, cloud app, marketing site, and documentation.

## Develop

With mise active in your shell, install the pinned development toolchain.

```sh
mise install
npm ci
npm run local
```

Open `http://127.0.0.1:3000` to create a local test account. The local workspace
runs the app, Convex backend, filesystem storage, marketing site, and docs without
cloud provider accounts. Data persists across restarts. See the [development
guide](apps/docs/src/content/docs/reference/development.mdx#full-local-workspace)
for CLI, MCP, and reset instructions.

Run the repository checks with:

```sh
npm run verify
```

The [CLI guide](apps/cli/README.md) covers local snapshots and cloud uploads.
The [docs workspace guide](apps/docs/README.md) covers documentation development.

## CI and releases

CI runs the quality checks with the development toolchain on Linux for pull requests
and pushes to `main`. It smoke-tests packed CLI installs on Linux with Node 24.19.0
and npm 11, and on macOS and Windows with the development toolchain. A push to `main`
validates the repository, then Changesets creates or updates the
`changeset-release/main` version PR. Merging that PR runs the release command.
The package is not published to npm unless maintainers enable publishing.

See [CONTRIBUTING.md](CONTRIBUTING.md) for verification, Changeset, and release
requirements. Hosted service availability and proposals are tracked in the
[features reference](apps/docs/src/content/docs/reference/planned-features.md).


Pin a selected immutable generation for offline use with `plansplease pin ID
--generation GENERATION` from `plansplease list --json`. Pinned copies survive
automatic cleanup within the finite 1 GiB quota. Unpin restores the original
access-based expiry, so an already-expired copy may be cleaned promptly. Pins
are not backups; manual local deletion and cloud deletion remain independent.


Discover local profiles offline with `plansplease profiles list --json`.
`profiles select NAME` prepares a launch command; `--profile NAME ui --open`
starts that profile and explicitly opens its manager. Selection changes no global
default and never stops older profiles or their previews. `profiles create NAME`
creates directories only. The manager provides the same deliberate copyable
launch flow, with independent authority at every profile origin.
