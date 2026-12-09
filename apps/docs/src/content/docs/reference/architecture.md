---
title: Architecture
description: The boundaries between applications, local packages, authentication, and cloud storage.
---
## Applications

| Workspace | Responsibility |
| --- | --- |
| `apps/cli` | The `plansplease` command and bundled local runtime |
| `apps/cloud` | Hono service on Postgres: account workspace, CLI login and upload, previews, hosted MCP |
| `apps/site` | Static Astro marketing pages |
| `apps/docs` | Static Astro + Starlight guides and search |

Site, docs and cloud have independent builds and deployments. Site and docs link
to the cloud service's public origin. The cloud service owns its sessions and
server implementation.

## Local packages

The CLI calls `@plansplease/local`, which coordinates publication and daemon
lifecycle through typed Effect operations.

| Package | Owns |
| --- | --- |
| `@plansplease/core` | Document IDs, paths, validation, bundle format, fixed local policy |
| `@plansplease/local` | Local application API and preparing file/folder snapshots |
| `@plansplease/daemon` | Detached loopback process, authenticated lifecycle management, HTTP delivery |
| `@plansplease/storage` | SQLite metadata, immutable files, publication staging/finalization |
| `@plansplease/design` | Shared design tokens and fonts for the web interfaces |

Storage does not own URLs or HTTP behavior. Core performs no filesystem or cloud
I/O; its narrow defaults read platform paths and generate IDs. The public CLI
bundles private packages so installation does not require publishing them.

## Cloud data and auth

Better Auth runs inside the cloud service on Postgres. It handles GitHub
sign-in, browser sessions, CLI authorization and MCP OAuth. Postgres holds
accounts, document metadata and document bytes. The service applies numbered
SQL migrations when it starts.

Browser sessions, CLI credentials, and MCP OAuth tokens are different
credentials. MCP validates its resource audience and `cloud:documents` scope and
binds every operation to the authorized account.

## Upload lifecycle

1. Check the request size against the 8 MiB limit before reading the body.
2. Validate the HTML or bundle and its title.
3. In one transaction, check the account quota and store the document and its files.

A failed upload stores nothing. There are no background cleanup jobs. Previews
are served by the service from Postgres with a sandbox CSP, `no-store` and
`noindex`.

## Local snapshot management

Local snapshot inventory and usage pass through `LocalApplication` to the
existing authenticated daemon. The daemon alone opens snapshot metadata.
Deletion by ID checks current metadata, target identity, and active-read
leases, with the same mutation gate as publication and cleanup. If metadata
removal succeeds but file removal fails, the snapshot becomes invisible and
cleanup reconciles the remaining file. The cloud service and hosted MCP
remain independent of these local operations.

The optional local browser manager is a compiled Solid client served on a second
loopback port in the same daemon process. Its HTTP adapter calls the same daemon
application operations as the native API. It owns no SQLite connection, cloud
client or additional persistent process. Browser sessions and native daemon
credentials are separate. Only packaged trusted assets run on the manager
origin; arbitrary HTML snapshots remain on the preview origin. Both listeners
share a lifecycle and stop together.
