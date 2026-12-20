---
title: Set up your agent
description: Ask a coding agent to publish a page and compare versions.
---

Use an agent that can run terminal commands on the computer where you open
previews. [Install the CLI](../install-cli/) and run this in your project
if you skipped the skills.

```sh
npx skills add abijith-suresh/plansplease
```

The `create-html` skill helps your agent write a standalone page. The
`plansplease` skill explains how to save snapshots and return preview links.
For a single preview, you can also ask the agent to read `plansplease help publish`.

## Compare two versions

> Make an HTML report from the test results. Publish it with plansplease
> and give me the preview link.

Once you have the first link, ask for a change.

> Put the failures first. Publish the revised page and give me both links,
> labeled “Before” and “After”.

Each link opens its own snapshot, even if the agent reused the same file.
After a reboot, run `plansplease list` to start serving them again.

## Choose what to include

Publish pages you trust. Never include secrets. For a folder, have the agent
copy only the files the page needs into a separate folder before publishing.
All files in that folder count, including hidden files. See
[privacy and limits](../../reference/privacy-and-limits/).
