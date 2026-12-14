# plansplease

Coding agents write plans, reviews and prototypes as HTML. plansplease gives each
page a URL on your computer. Point it at an HTML file, or a folder with
`index.html`, and it keeps a snapshot and serves it from a small local daemon.
Edit the file and publish again for a new URL; the old one keeps showing what
you published first.

Everything stays on your computer. There is no account and nothing is uploaded.

## Install

You need Node.js 24.19.0 or later and npm 11 or later. There is no stable
release yet; prerelease builds are on npm under the `dev` tag:

```sh
npm install --global @abijith-suresh/plansplease@dev
plansplease --version
```

The [install guide](apps/docs/src/content/docs/guides/install-cli.mdx) also shows
how to build it from this repository.

## Use it

```sh
plansplease publish ./report.html     # prints a local URL
plansplease publish --open ./site/    # a folder with index.html, opened in your browser
plansplease list                      # your snapshots
plansplease ui                        # a link to browse them in the browser
plansplease delete <id>
```

Snapshots stay until you delete them. `plansplease config` can turn on a size cap
or expiry if you want one. Run `plansplease help <command>` or `man plansplease`
for every option.

To let your coding agent publish for you, install the bundled skills:

```sh
npx skills add https://github.com/abijith-suresh/plansplease/tree/main/apps/cli/skills
```

## More

- [CLI guide](apps/docs/src/content/docs/guides/cli.mdx)
- [Agent workflows](apps/docs/src/content/docs/guides/agents.md)
- [Troubleshooting](apps/docs/src/content/docs/reference/troubleshooting.mdx)
- [Contributing](CONTRIBUTING.md)
