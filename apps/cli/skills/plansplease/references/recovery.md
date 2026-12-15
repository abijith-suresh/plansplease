# plansplease recovery

Work from the error message and the exit status. Errors go to stderr; with
`--json` the error is `{"error": {"code", "message", ...}}` there instead of
the result on stdout. Do not retry a refused operation unchanged.

## The daemon is from a different version

`status --json` shows a `packageVersion` different from
`plansplease --version`, or a command tells you to stop the daemon first.
The old daemon cannot serve the new CLI:

```sh
plansplease stop
```

Snapshots stay on disk. The next publish, list or `start` launches a daemon
from the installed version. `plansplease update` stops the daemon for you.

## Publishing fails on the size cap

With a cap on, publishing first removes expired snapshots and then fails if
the cap would still be exceeded. To make room, delete a snapshot the user
no longer needs (`plansplease list --json` shows sizes), run
`plansplease clean`, or — when the user agrees — raise or remove the limit:

```sh
plansplease config set storage-cap 2GiB
plansplease config unset storage-cap
```

## A validation error on publish

Follow the message instead of stripping assets to force publication:
unknown extension (only `.html`/`.htm`), a folder without a root
`index.html`, more than 512 files, a snapshot over 10 MiB, or a symlink
source. Fix the source and publish again; nothing was stored.

## Delete reports retained, stale or partial

- `retained`: a read is active. Wait and retry; the snapshot is kept until
  the read finishes.
- `partial` with `recovery: "clean"`: metadata changed but files remain.
  Run `plansplease clean` to reconcile.
- `partial` with `recovery: "inspect"`: state could not be established.
  Run `plansplease list --json` and retry from what it shows.
- `not_found` exits 0 and needs no action.

## settings.json is invalid

Publishing, usage and config stop with a message naming `settings.json`
when the file is malformed or contains unknown keys. Fix the JSON (valid
keys are `capBytes`, `expiryDays` and `skill`) or delete the file to turn
both storage limits off. Automatic cleanup deletes nothing until the file
is valid again.

## get says the port is wrong

Snippet URLs only work on the daemon's current port. Publish again or run
`plansplease list --json` after `plansplease start`, and use the exact URL
currently printed. Port 4777 is preferred but not guaranteed.

## update refuses or fails

Ask the user before running `plansplease update` at all.

- `unsupported-install`: this copy is a local checkout, an `npx` run, or
  another package manager's install. Run the exact
  `npm install -g @abijith-suresh/plansplease@<version>` command printed.
  Never use `sudo`.
- `no-stable-release`: npm reported a placeholder (`0.0.0` or `0.0.0-…`).
  Wait for a real release, or pick the other channel.
- `downgrade`: the channel's version is older than the installed one. For
  a deliberate downgrade pass `--channel dev` or `--channel stable`
  explicitly.
- `update-check-failed`: the `npm view` lookup itself failed (offline,
  registry, proxy). Nothing changed; restore access to the user's npm
  registry and retry. `update --check` still exits 0 for every other
  outcome and reports `installMethod` plus a `note` when a real update
  would be refused.
- `stop-failed`: the running daemon could not be stopped (for example a
  foreground instance). Stop it with Ctrl+C there, then run update again.
  Nothing was replaced.
- If installing or verifying the new binary fails after the daemon was
  stopped, update checks whether the previous binary still answers
  `--version` and restarts the daemon when it does. Either way it prints
  the exact `npm install -g @abijith-suresh/plansplease@<version>` command
  to finish the update. If the skill refresh fails after a successful
  update, the update still succeeded; run `plansplease skill install` to
  refresh the skill.

## skill install fails

`plansplease skill install` needs `npx` and npm registry access the first
time. In a terminal it shows the Skills CLI agent picker — the skill goes
to the agents you pick, and that choice is remembered for later
non-interactive installs and updates. When an install fails, nothing is
stored and the CLI keeps working; tell the user to run
`plansplease skill install` later once `npx` works. Use
`plansplease skill status --json` to confirm the recorded choice, the
agents, whether both copies in `~/.agents/skills` byte-match the bundled
skills, and the versions. Ask the user before `plansplease skill remove`;
it records a declined choice (clearing the recorded agents) and is never
prompted about again. The first-run offer is never shown inside a coding
agent, after a `stop` command, or after a failed command; EOF or 60
seconds without an answer stores nothing. Set
`PLANSPLEASE_NO_SKILL_PROMPT=1` (also `true`/`yes`) to turn it off.
