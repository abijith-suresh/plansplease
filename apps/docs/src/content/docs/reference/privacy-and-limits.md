---
title: Privacy and limits
description: Where snapshots live, who can read them and when they expire.
---

plansplease runs on this computer. It uploads nothing and sends no telemetry.
There is no hosted service or account. Anyone on this computer with a
preview link can open it while the daemon is running.

**Publish pages you trust.** All previews share one browser origin. Scripts
in different snapshots can read each other's content, cookies and
`localStorage`. Keep secrets out of every file you publish. Pages can still
contact other sites, for example to load a font or fetch data.

The manager uses a separate port. Keep the one-time link from
`plansplease ui` private. It gives access to all your snapshots and settings.

## Home folder

Run `plansplease status` to see the home folder in use. It contains one
SQLite database, `plansplease.db`, with all snapshots and settings.
The daemon keeps its state in `run/` and writes errors to `run/daemon.log`.

| System | Default home folder |
| --- | --- |
| Linux | `$XDG_DATA_HOME/plansplease` if the base path is absolute, otherwise `~/.local/share/plansplease` |
| macOS | `~/Library/Application Support/plansplease` |
| Windows | `%LOCALAPPDATA%\plansplease` or `%USERPROFILE%\AppData\Local\plansplease` |

Set `PLANSPLEASE_HOME` to an absolute path to use a separate home folder.
Use the same path in your terminal and your agent to see the same snapshots.

## Limits

| What | Limit |
| --- | --- |
| One snapshot | 10 MiB across all files |
| Folder | Up to 512 regular files, including a root `index.html`. No symlinks inside |
| Snapshot name | 1 to 200 characters |
| Total snapshot size | No cap by default |
| Expiry | Off by default. Optional after 1 to 3650 days unopened |

A [storage cap](../../guides/cli/#storage-limits) counts file bytes.
The database itself can use more disk space. Exceeding the cap blocks new
snapshots without deleting any to make room.

With expiry on, the daemon checks for expired snapshots at startup, every
minute and before saving a snapshot. It records the last time the main page
was opened at most once an hour. Without expiry, snapshots stay until you
delete them.
