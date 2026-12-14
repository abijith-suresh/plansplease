# plansplease

Give each version of an HTML report or prototype its own local preview link.

> Open this report in my browser and keep yesterday’s version available for comparison.

Your coding agent can save an HTML file or a folder with its images, scripts and
styles. Each link opens the version you saved, even after you edit the original.
You can browse and delete snapshots in the local manager. They stay on your
computer until you delete them or enable storage limits.

## Install

You need Node.js 24.19.0 or later and npm 11 or later. Install the
prerelease build from npm using the `dev` tag.

```sh
npm install --global @abijith-suresh/plansplease@dev
plansplease --version
```

The [install guide](apps/docs/src/content/docs/guides/install-cli.mdx) also shows
how to build it from this repository.

## Use it with your agent

Install the bundled skills in your project, then ask your agent to preview a
page. You can also run `plansplease publish ./report.html` yourself.

```sh
npx skills add https://github.com/abijith-suresh/plansplease/tree/main/apps/cli/skills
```

## More

- [CLI guide](apps/docs/src/content/docs/guides/cli.mdx)
- [Agent workflows](apps/docs/src/content/docs/guides/agents.md)
- [Troubleshooting](apps/docs/src/content/docs/reference/troubleshooting.mdx)
- [Contributing](CONTRIBUTING.md)
