---
title: Architecture
description: How one background process saves snapshots and serves preview links.
---

The CLI runs for one command. A background process called the daemon keeps
serving your snapshots after the command exits. Each home folder has one
daemon.

```text
Terminal command ── local socket or pipe ─┐
Browser preview ── preview port ──────────┼── daemon ── plansplease.db
Browser manager ── separate port ─────────┘
```

## From a file to a preview link

1. The CLI starts the daemon if needed and sends it the full path to the
   file or folder. It uses a Unix socket on Linux and macOS or a named pipe
   on Windows.
2. The daemon reads the files and saves a new snapshot in SQLite. The
   database holds the file contents, snapshot details and settings.
3. The CLI prints a preview link with the snapshot ID. When you open it,
   the daemon serves the saved files. Edits to the originals leave the snapshot unchanged.

The daemon listens on `127.0.0.1`. It tries port 4777 first, then the next
free port through 4826. It remembers the first port it used and tries it
first on later starts. If that port is busy, `plansplease list` shows the
current links.

## The manager

`plansplease ui` asks the same daemon to serve the manager on a separate
port. The manager exchanges a one-time link for a session in that browser
tab. It asks the daemon to make changes. Only the daemon opens the database.

## After a reboot

`plansplease stop` or a reboot stops both previews and the manager.
Nothing starts at login. Run `plansplease list` or any command that needs
the daemon to serve saved snapshots again. Use a fresh link for the manager.
