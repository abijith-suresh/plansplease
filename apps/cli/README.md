# plansplease

Give each version of an HTML page its own preview link on this computer.
Each publish saves a snapshot that stays the same even if you edit or delete
the original. Nothing is uploaded. You don't need an account.

## Install

Use Node.js 24.19.0 or later and npm 11 or later on Linux, macOS or Windows.
Run the second command in your project to add the agent skills.

```sh
npm install --global @abijith-suresh/plansplease
npx skills add abijith-suresh/plansplease
```

## Ask your coding agent

> Turn our plan into an HTML page and publish it with plansplease. Give me
> the preview link. After my next edit, publish again and show me both links.

You can also open a report yourself with `plansplease publish report.html --open`.
For local images or scripts, publish the folder containing `index.html`.

**Publish pages you trust.** Previews share one browser origin and can read
each other's content, cookies and `localStorage`.

## Find a snapshot

Run `plansplease ui --open` for the manager. After a reboot, run
`plansplease list` to serve previews again and see current links.

Run `plansplease start` to see your plansplease home folder. One SQLite database
there holds snapshots and settings. Total storage and expiry limits are off by default.

[CLI guide](https://github.com/abijith-suresh/plansplease/blob/main/apps/docs/src/content/docs/guides/cli.mdx) ·
[Troubleshooting](https://github.com/abijith-suresh/plansplease/blob/main/apps/docs/src/content/docs/reference/troubleshooting.mdx) ·
[Contributing](https://github.com/abijith-suresh/plansplease/blob/main/CONTRIBUTING.md) · [MIT license](https://github.com/abijith-suresh/plansplease/blob/main/LICENSE)
