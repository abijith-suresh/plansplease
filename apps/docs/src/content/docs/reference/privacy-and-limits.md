---
title: Privacy and limits
description: What plansplease stores, who can open it, and the size limits.
---
## Everything stays on your computer

plansplease has no account and no server, and the CLI sends no telemetry.
Snapshots, daemon state and `settings.json` live in the plansplease data
directory in your user profile. The daemon
listens only on `127.0.0.1`, so other devices cannot open your links. Each link
carries a random snapshot ID; a page opens for anyone on this computer who has
its link.

## Rendering

A published page runs in your browser like any other page, including its
JavaScript. A preview is not an offline archive of remote assets: if the page
loads a font, image, stylesheet or API from another site, that site receives a
request from your browser. Keep credentials out of page content.

## Limits

| What | Limit |
| --- | --- |
| HTML file or encoded folder | 10 MiB per snapshot, including a folder's manifest |
| Files in a folder | 512, with a root `index.html` |
| Snapshot name | 1 to 200 characters |
| Total storage | No cap by default; optional size cap |
| Snapshot age | No expiry by default; optional expiry of 1 to 3650 days |

The optional size cap counts the plain sum of stored snapshot sizes. Physical
disk use also includes SQLite, staging files and orphan files.

## Retention and deletion

Snapshots stay until you run `plansplease delete <id>` or delete them in the
manager. If you turn on expiry with `plansplease config set expiry-days <days>`
or in the manager's settings, snapshots not opened for that many days are
removed. That cleanup runs at daemon startup, every 24 hours, before publishing
when snapshots have expired, and when you run `plansplease clean`. See
[storage limits](../../guides/cli/#storage-limits).

## These docs

These docs are static and public. Search runs against a locally served Pagefind
index; there is no analytics service. Fonts are served with the docs.
