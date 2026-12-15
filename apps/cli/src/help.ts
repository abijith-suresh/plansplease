export const COMMANDS = [
  "publish",
  "get",
  "start",
  "status",
  "stop",
  "restart",
  "clean",
  "list",
  "usage",
  "config",
  "delete",
  "ui",
  "skill",
  "update",
  "help",
  "build-info",
] as const;

export type Command = (typeof COMMANDS)[number];
export type HelpTopic = Command;

const ROOT_HELP = `Usage: plansplease [global-options] <command> [options]

Commands:
  publish <file|folder>  Publish a snapshot and print its URL
  get <id|url>           Write a stored snapshot to standard output
  start                  Start or reuse the local daemon
  status                 Show daemon status without starting it
  stop                   Gracefully stop the local daemon
  restart                Restart the local daemon
  list                   List local snapshots in bounded pages
  usage                  Show snapshot count, size and storage limits
  config [get|set|unset] Show or change the optional size cap and expiry
  delete <id>            Delete one local snapshot
  clean                  Remove expired snapshots and reconcile storage
  ui                     Start the local manager and print a one-use launch link
  skill [install|remove|status]
                         Install, remove or inspect the bundled agent skill
  update [--channel dev|stable] [--check]
                         Update plansplease from npm (global installs only)
  build-info             Print the installed CLI version as JSON
  help [command]         Show help for a command

Global options:
  -h, --help             Show this help message
  -v, --version          Show the version

Use plansplease <command> --help for command options.

With a global npm install, the matching skills ship under npm root -g:
  @abijith-suresh/plansplease/skills (plansplease and create-html)

Install the bundled skills for the agents you choose:
  plansplease skill install
Update plansplease:
  plansplease update
`;

const COMMAND_HELP: Record<HelpTopic, string> = {
  "build-info": `Usage: plansplease build-info [--json]

Print this CLI's version as JSON without starting a daemon.
`,
  publish: `Usage: plansplease publish [options] <file|folder>

Publish one immutable HTML snapshot and print its localhost URL.
The input may be an HTML file or a page folder containing index.html.
The snapshot is named after its file (typescript-v6-vs-v7-comparison.html
becomes "Typescript v6 vs v7 comparison"), or after the folder for a page
folder. Local storage has no size cap and snapshots never expire unless you
turn those limits on with plansplease config. With a cap on, publishing first
removes expired snapshots, then fails if the cap would still be exceeded.

Options:
  -h, --help             Show this help message
  --open                 Open the published URL in the default browser
  --name <name>          Name the snapshot instead of using the file or folder name
  --json                 Print the snapshot id, name and URL as one JSON object
`,
  get: `Usage: plansplease get [options] <id|url>

Write the stored snapshot's exact bytes to standard output.
The reference may be a document id or an exact local preview URL.
The URL must use the local daemon's current port.

Options:
  -h, --help             Show this help message
`,
  start: `Usage: plansplease start [options]

Start or reuse the authenticated local daemon.
If the preferred port is occupied, plansplease uses the next available port.

Options:
  -h, --help             Show this help message
  --json                 Print the daemon status as one JSON object
`,
  status: `Usage: plansplease status [options]

Show daemon status without starting a daemon.

Options:
  -h, --help             Show this help message
  --json                 Print the daemon status as one JSON object
`,
  stop: `Usage: plansplease stop [options]

Gracefully stop the local daemon.

Options:
  -h, --help             Show this help message
  --json                 Print the stopped state as one JSON object
`,
  restart: `Usage: plansplease restart [options]

Restart the local daemon.

Options:
  -h, --help             Show this help message
  --json                 Print the daemon status as one JSON object
`,
  clean: `Usage: plansplease clean [options]

Remove expired snapshots and reconcile incomplete storage operations in one pass.
Nothing expires unless expiry is on (plansplease config set expiry-days <days>).
Active reads keep their snapshots until the reads finish.

Options:
  -h, --help             Show this help message
  --json                 Print the cleanup result as one JSON object
`,
  list: `Usage: plansplease list [options]

List local snapshots in id order without refreshing retention.
Each row shows its name; snapshots published before names existed have none.
Starts or reuses the local daemon, including startup cleanup.

Options:
  -h, --help             Show this help message
  --json                 Print snapshots and optional nextAfter as one JSON object
  --limit <1..100>        Maximum snapshots in the page (default: 50)
  --after <id>           Continue after the last id of the previous page
`,
  usage: `Usage: plansplease usage [options]

Show how many snapshots are stored, their total size, and whether the size cap
and expiry are on. Starts or reuses the local daemon, including startup cleanup.

Options:
  -h, --help             Show this help message
  --json                 Print usage as one JSON object
`,
  config: `Usage: plansplease config [options] [get [key] | set <key> <value> | unset <key>]

Show or change the optional local storage limits. Both are off by default, so
snapshots stay until you delete them. Changes apply right away, even to a
running daemon.

Keys:
  storage-cap            Largest total size for local snapshots, such as 500MiB
                         or 2GiB. Publishing fails when it would go past the cap.
  expiry-days            Delete snapshots not opened for this many days (1..3650).

Examples:
  plansplease config
  plansplease config set storage-cap 2GiB
  plansplease config set expiry-days 30
  plansplease config unset storage-cap

Options:
  -h, --help             Show this help message
  --json                 Print capBytes and expiryDays (null when off) as one JSON object
`,
  delete: `Usage: plansplease delete [options] <id>

Delete one local snapshot by id.
Active reads retain the snapshot until the read finishes.
Partial file removal reports recovery=clean; run plansplease clean for reconciliation.
Exit 1 means retained, stale, or partial. A missing snapshot returns exit 0.

Options:
  -h, --help             Show this help message
  --json                 Print status, removal flags, file state and recovery
`,
  ui: `Usage: plansplease ui [options]

Start a separate loopback manager listener in the local preview
daemon. Print a short-lived one-use launch link with a fragment code.
The browser receives an independent session, never the native daemon secret.
Keep the link private. The launch code expires after one minute.
The browser session lasts up to 8 hours and stays only in page memory.
Stopping the daemon stops both management and all local previews.
Use plansplease stop, or the manager's Stop daemon & previews control.

Options:
  -h, --help             Show this help message
  --open                 Explicitly open the manager in the default browser
  --json                 Print url, origin and expiresAt as one JSON object
`,
  skill: `Usage: plansplease skill [options] [install|remove|status]

Install, remove or inspect the agent skills bundled with this exact CLI
version (plansplease and create-html). In a terminal, skill install runs
the Vercel Skills CLI picker so you choose which agents receive the skill;
without a terminal, the agents recorded from your last picker choice are
used. With no subcommand, skill shows status. The choice is remembered in
preferences.json, and plansplease update refreshes an installed skill.
Set PLANSPLEASE_NO_SKILL_PROMPT=1 (or true/yes) to turn off the offer.

Options:
  -h, --help             Show this help message
  --json                 Print the skill state as one JSON object
`,
  update: `Usage: plansplease update [options]

Update a global npm installation of plansplease from npm. The channel
defaults to the installed version's channel (a -dev. prerelease uses dev,
anything else uses stable/latest); --channel switches channel, including
an explicit downgrade to that channel's version. The running daemon is
stopped first, the new binary is verified, and an installed agent skill
is refreshed non-interactively. Local checkouts, npx runs and other
package managers are refused with the npm command to run instead.

Options:
  -h, --help             Show this help message
  --channel <dev|stable> Update from the dev or stable channel
  --check                Only report versions and install method; exits 0
                         unless the version lookup itself fails
  --json                 Print one JSON object. Update prints ok, channel,
                         from, to, updated and skillRefreshed (plus code on
                         failure); --check prints from, to, channel,
                         updateAvailable and installMethod (plus note)
`,
  help: `Usage: plansplease help [command]

Show help for the whole CLI or for one command.
`,
};

export const formatHelp = (topic?: HelpTopic) =>
  topic === undefined ? ROOT_HELP : COMMAND_HELP[topic];
