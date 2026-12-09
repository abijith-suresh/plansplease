---
title: Cloud status and proposals
description: What the cloud workspace does today, where it runs, and what is only proposed.
---
<span id="current-staging-workflows"></span>

## Cloud status

The cloud workspace is in alpha. It is moving to a new service on Railway and
has no public address yet. Until it does, run the
[cloud service locally](../development/#full-local-workspace) to try it. The
local CLI, previews and manager don't depend on the cloud.

<span id="merged-changes"></span>

## What the cloud service does

The service in `apps/cloud` is one Node service with a Postgres database. It
provides:

- GitHub sign-in, and email sign-in for local development.
- CLI login and uploads of HTML files and artifact folders.
- Private, sandboxed previews served by the service itself.
- Listing and deleting documents in the browser workspace.
- A hosted MCP endpoint that lists, reads, uploads and deletes documents.
- A 500 MB quota per account and an 8 MiB limit per upload.

Uploads come from the CLI or MCP. The browser workspace does not upload.

<span id="open-implementations"></span>
<span id="proposals-only"></span>

## Proposals

None of these exist today:

- Unlisted sharing: optional links that work without signing in, with rotation and revocation.
- Revisions: a stable document identity with versioned URLs.
- Self-hosting: a supported install with backups and upgrades.

There is no anonymous share link, paid storage tier, or automatic revision behavior.
