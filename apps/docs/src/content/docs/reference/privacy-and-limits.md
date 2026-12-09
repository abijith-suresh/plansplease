---
title: Privacy and limits
description: What account access protects during the alpha, and the current size limits.
---
## Cloud alpha

The cloud workspace is in alpha and has no public address yet; see
[cloud status](../planned-features/). Run the
[cloud service locally](../development/#full-local-workspace) for testing.

The service stores document bytes in its own Postgres database. It checks who
owns a document before listing, opening, reading, or deleting it. MCP tools are
scoped to the account that authorized the client.

Opening a document gives your browser a signed preview link that works for one
hour. Anyone with that link can load the preview until it expires, without your
session. Use non-sensitive content while the workspace is in alpha.

Unlisted sharing is not available; see the
[features reference](../planned-features/) for its proposal status.

## Rendering

Uploaded HTML runs in an opaque-origin sandbox without access to the workspace's
cookies or browser storage. Generated JavaScript can still execute and fetch
permitted external resources. Keep credentials out of document content.

A preview is not an offline archive of remote assets. If it references a hosted
font, image, stylesheet, or API, that provider can receive a request from the
viewer's browser.

## Limits

| Workflow | Limit |
| --- | --- |
| Local HTML or encoded artifact folder | 10 MiB per snapshot |
| Files in a local artifact folder | 512, with root `index.html` |
| Cloud HTML or artifact bundle | 8 MiB of encoded bytes |
| MCP document read | 32,768 characters per call |
| MCP document list | 50 records per page maximum |
| Local committed snapshots | No cap by default; optional size cap (plain sum of stored snapshot sizes) |
| Cloud account quota | 500,000,000 bytes (500 MB) |

The optional local size cap counts stored snapshot sizes. Physical disk use also
includes SQLite, staging files, and orphan files. The cloud quota counts the bytes
of every stored document. An upload is checked against it in the same transaction
that stores it. The per-upload limit uses binary MiB; the account quota uses
decimal MB.

Paid plans and unlimited storage are not available or promised. A cloud bundle's
complete encoded object, including its manifest, counts against the same quota.

## Local retention and deletion

Local snapshots never expire by default; they stay until you run
`plansplease delete <id>` or delete them in the manager. If you turn on expiry
with `plansplease config set expiry-days <days>` or the manager's Settings view,
snapshots not opened for that many days are removed. That cleanup runs at
startup, every 24 hours, before publication when snapshots have expired, and
when you run `plansplease clean`. See [storage limits](../../guides/cli/#storage-limits).
Local state is private to the user profile and the daemon binds to loopback.

Cloud deletion removes the document and its bytes from the database at once.
Previously downloaded copies can remain elsewhere. Cloud documents do not
expire.

## Documentation itself

These docs are static and public. Search runs against a locally served Pagefind
index; there is no configured analytics service. Fonts are served with the docs.
Signing in happens on the separate app origin, not on this documentation service.
