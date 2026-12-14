---
title: Architecture
description: How the CLI, daemon, storage and manager fit together.
---
## Workspaces

| Workspace | Responsibility |
| --- | --- |
| `apps/cli` | The `plansplease` command, bundled daemon, manager UI and skills |
| `apps/site` | Static Astro marketing pages |
| `apps/docs` | Static Astro + Starlight guides and search |

Only `apps/cli` is published. It bundles the private packages below, so they are
never published themselves. The site and docs build and deploy independently.

## Local packages

The CLI calls `@plansplease/local`, which coordinates publication and daemon
lifecycle through typed Effect operations.

| Package | Owns |
| --- | --- |
| `@plansplease/core` | Document IDs, paths, validation, bundle format, storage settings, fixed policy |
| `@plansplease/local` | Local application API and preparing file and folder snapshots |
| `@plansplease/daemon` | Detached loopback process, authenticated lifecycle, HTTP delivery, manager |
| `@plansplease/storage` | SQLite metadata, immutable files, publication staging and finalization |
| `@plansplease/design` | Shared design tokens and fonts for the web interfaces |

Storage does not own URLs or HTTP behavior. Core performs no filesystem or
network I/O; its narrow defaults read platform paths and generate IDs.

## Snapshot management

Inventory, usage and deletion pass through `LocalApplication` to the
authenticated daemon. The daemon alone opens snapshot metadata. Deletion by ID
checks current metadata, target identity and active-read leases, with the same
mutation gate as publication and cleanup. If metadata removal succeeds but file
removal fails, the snapshot becomes invisible and cleanup reconciles the
remaining file.

## Manager

The browser manager is a compiled Solid client served on a second loopback port
in the same daemon process. Its HTTP adapter calls the same daemon operations as
the native API. It owns no SQLite connection and starts no other process.
Browser sessions and native daemon credentials are separate. Only packaged
trusted assets run on the manager origin; published HTML stays on the preview
origin. Both listeners share a lifecycle and stop together.
