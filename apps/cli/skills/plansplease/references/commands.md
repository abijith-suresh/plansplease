# plansplease command reference

Every command writes results to stdout and errors to stderr. With `--json`
a command writes exactly one JSON value (errors become
`{"error": {"code": ..., "message": ...}}` on stderr) and exits 1 on
failure, 0 on success — except where a result below says otherwise.

| Command | Flags | `--json` result |
| --- | --- | --- |
| `plansplease publish <file\|folder>` | `--open`, `--name <name>`, `--json` | `{"id", "name", "url"}`; prints the URL as text |
| `plansplease get <id\|url>` | none | writes the snapshot's exact bytes to stdout |
| `plansplease start` | `--json` | daemon status plus `"reused": true/false` |
| `plansplease status` | `--json` | `{"state": "stopped"}` or `{"state": "running", "pid", "host", "port", "startedAt", "packageVersion"?}`; never starts the daemon |
| `plansplease stop` | `--json` | `{"state": "stopped"}` |
| `plansplease restart` | `--json` | running daemon status |
| `plansplease clean` | `--json` | cleanup counts, `reclaimedBytes`, `retainedEntries`, `failures`; exits 1 when `failures` is non-empty |
| `plansplease list` | `--json`, `--limit <1..100>` (default 50), `--after <id>` | `{"snapshots": [...rows], "nextAfter"?}`; starts or reuses the daemon |
| `plansplease usage` | `--json` | `{"bytes", "documentCount", "capBytes", "expiryDays"}` (`null` = limit off) |
| `plansplease config [get\|set\|unset ...]` | `--json` | `{"capBytes", "expiryDays", "path"}`; no daemon needed |
| `plansplease delete <id>` | `--json` | `{"id", "status", "message"?, ...}`; `deleted`/`not_found` exit 0, `retained`/`stale`/`partial` exit 1 |
| `plansplease ui` | `--json`, `--open` | `{"url", "origin", "expiresAt"}`; the URL is a private one-use launch link |
| `plansplease skill [install\|remove\|status]` | `--json` | install/remove: `{"installed", "preference", "version"}`; status: see below |
| `plansplease update` | `--json`, `--check`, `--channel <dev\|stable>` | update: `{"ok", "channel", "from", "to", "updated", "skillRefreshed", "code"?}`; `--check`: `{"from", "to", "channel", "updateAvailable", "installMethod", "note"?}` |
| `plansplease build-info` | `--json` | `{"version"}` |
| `plansplease --version` / `-v` | | `plansplease <version>` |
| `plansplease help [command]` | | help text |

## Details that matter

- **publish**: the input is one `.html`/`.htm` file or a folder whose root
  contains `index.html`. Encoded snapshots are at most 10 MiB; folders hold
  at most 512 regular files and no symlinks. `--name` is 1–200 characters
  after whitespace collapsing. Published snapshots are immutable; publish
  again after editing.
- **list**: rows are ordered by ID, not by time — use `createdAt` to find
  the newest snapshot. Follow `nextAfter` until it is absent. Row fields:
  `id`, `name` (`null` for snapshots published before names existed),
  `size`, `createdAt`, `lastAccessedAt`, `expiresAt` (`null` when expiry is
  off). Listing never updates `lastAccessedAt`.
- **get**: accepts a snapshot ID or the exact preview URL on the daemon's
  current port. Output is byte-exact for a single file; for a folder it
  returns the stored entry bytes without following the browser redirect to
  `index.html`, so view folders in the browser instead.
- **delete**: `partial` results carry `recovery`: `"clean"` (run
  `plansplease clean`) or `"inspect"` (list again before retrying).
- **config**: keys are `storage-cap` (bytes or KiB/MiB/GiB/TiB, e.g.
  `500MiB`) and `expiry-days` (1–3650). Settings live in `settings.json` in
  the plansplease data directory and apply to the running daemon
  immediately. Publishing with a cap on first removes expired snapshots,
  then fails if the cap would still be exceeded.
- **clean**: removes expired snapshots, staged leftovers and inconsistent
  state in one pass. The daemon also runs it at startup and every 24 hours.
  Active reads keep their snapshots until the reads finish.
- **ui**: starts a separate loopback manager listener inside the daemon.
  The launch link expires after one minute; the browser session lasts up to
  8 hours in page memory only. Stopping the daemon stops the manager and all
  previews.
- **skill**: `install` writes the bundled `plansplease` and `create-html`
  skills with the pinned Vercel Skills CLI (never a GitHub `main` URL, so
  the skill always matches the CLI version) for the agents you pick: in a
  terminal the Skills CLI picker runs and the choice is remembered;
  without a terminal a bounded agent list is used instead: the canonical
  `universal` target, the recorded agents, and the host agent when inside
  one — never a bare `-y`. `remove` deletes them
  again and records a declined choice; no subcommand means `status`.
  `status --json` returns `{"installed", "installedVersion", "cliVersion",
  "upToDate", "agents", "canonicalSkillMatchesBundled", "preference"}`.
  `installed` means both copies in `~/.agents/skills` are present and
  byte-match the bundled skills; `preference` is the stored
  `{"choice": "installed"|"declined", "version", "at", "agents"?}` from
  `preferences.json`, or `null`. Ask the user before `skill remove`. Set
  `PLANSPLEASE_NO_SKILL_PROMPT=1` (also `true`/`yes`) to turn off the
  first-run offer.
- **update**: only works for a global npm installation — it detects local
  checkouts, `npx` runs and other package managers, prints the exact
  `npm install -g @abijith-suresh/plansplease@<version>` command, and exits
  1 with code `unsupported-install`. The default channel comes from the
  installed version (`-dev.` prereleases use the `dev` dist-tag, everything
  else `latest`). Ask the user before running it. `--check` is read-only
  (any install method, exit 0 unless the version lookup fails) and reports
  `{"from", "to", "channel", "updateAvailable", "installMethod", "note"?}`.
  A real update stops the daemon, installs the exact target version,
  verifies the new install's entry point, and refreshes the agent skill
  non-interactively when it was installed. Refusal codes:
  `no-stable-release` (placeholder), `downgrade` (older target without an
  explicit `--channel`), `unsupported-install`, `update-check-failed`
  (the `npm view` lookup), and `stop-failed` (the daemon could not be
  stopped). `--json` update output is a single object on stdout.
