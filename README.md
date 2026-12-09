# plansplease

plansplease gives an HTML page a URL with one command. Point it at an HTML file or a folder with `index.html`, and it stores an immutable snapshot and serves it from a small daemon on your computer. Edit the source and publish again to get a new URL; the old one keeps showing the old version.

The same files can go to a cloud workspace tied to your account, so agents can read them over MCP. The cloud workspace is in alpha.

## Install

You need Node.js 24.19.0 or later and npm 11 or later. The package is not on npm yet, so build it from this repository. The build uses [mise](https://mise.jdx.dev) for its toolchain; activate it in your shell first.

```sh
git clone https://github.com/abijith-suresh/plansplease.git
cd plansplease
mise install
npm ci
npm pack --workspace @abijith-suresh/plansplease --pack-destination .
npm install --global --ignore-scripts ./abijith-suresh-plansplease-*.tgz
plansplease --version
```

## First commands

```sh
plansplease publish ./report.html
plansplease publish --open ./site/
plansplease list
plansplease ui
plansplease help
```

`publish` prints the snapshot's local URL. Add `--open` to also open it in your browser. `list` shows stored snapshots and `ui` prints a one-use link to a browser manager for them. Snapshots stay until you delete them; `plansplease config` can turn on an optional size cap or expiry.

The [CLI guide](apps/docs/src/content/docs/guides/cli.mdx) covers every command, cloud uploads and storage settings. [Connect MCP](apps/docs/src/content/docs/guides/mcp.mdx) covers agents.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, checks and releases, and [AGENTS.md](AGENTS.md) for the project rules.
