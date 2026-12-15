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
```

On first run, it offers to install the agent skill (or run `plansplease skill install`). Update with `plansplease update`.

## Give your agent a task

If your agent can run terminal commands on this computer, try this request.

> Read `plansplease help publish`. Preview report.html and give me the local
> link. After my next edit, publish a second snapshot and keep both links.

Open the links side by side to compare versions. Both links work only on
this computer.

For repeat use, the [agent guide](https://github.com/abijith-suresh/plansplease/blob/main/apps/docs/src/content/docs/guides/agents.md)
explains how to load the skills that came with your CLI.

See the [CLI guide](https://github.com/abijith-suresh/plansplease/blob/main/apps/docs/src/content/docs/guides/cli.mdx)
and [troubleshooting](https://github.com/abijith-suresh/plansplease/blob/main/apps/docs/src/content/docs/reference/troubleshooting.mdx)
for more.

[Contributing](https://github.com/abijith-suresh/plansplease/blob/main/CONTRIBUTING.md)
