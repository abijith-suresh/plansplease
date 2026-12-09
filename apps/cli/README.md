# plansplease CLI

`@abijith-suresh/plansplease` installs the `plansplease` command. It publishes
immutable local snapshots and uploads HTML files or artifact folders to an
account workspace. The package is not published to npm yet.

## Install

The CLI requires Node.js 24.19.0 or later and npm 11 or later. Activate mise in
your shell to build the package from the repository.

```sh
git clone https://github.com/abijith-suresh/plansplease.git
cd plansplease
mise install
npm ci
npm pack --workspace @abijith-suresh/plansplease --pack-destination .
```

Replace `FILE.tgz` with the filename printed by `npm pack`:

```sh
npm install --global --ignore-scripts ./FILE.tgz
plansplease --version
```

Use `plansplease help` or `plansplease help <command>` for command options.
The package also includes a Unix manual page. Some npm versions register it
with `man plansplease`; others leave it in the installed package.

## Local snapshots

```sh
plansplease publish --open ./report.html
plansplease publish --open ./site/
plansplease get <id-or-exact-local-url> > recovered.html
```

`publish` accepts a regular `.html` or `.htm` file, or a folder with root
`index.html` and up to 512 files. The encoded snapshot, including a folder's
manifest, must fit within 10 MiB. Symlinks and changing folders are rejected.
Editing the source does not change a snapshot. Publish again for a new URL.

The detached daemon binds to `127.0.0.1:4777` or the next available port within
50 ports. Use the exact URL printed by `publish`. A folder's root URL redirects
to `index.html`; its assets are available below `/<id>/`.

`get` writes the stored HTML bytes to stdout. It accepts an ID or an exact local
URL for the local daemon's current port. It does not read cloud documents
or follow a folder-root redirect; open artifact folders in a browser.

```sh
plansplease start
plansplease status
plansplease stop
plansplease restart
plansplease clean
```

`status` does not start the daemon or create runtime state. `start` reuses an
authenticated daemon it owns and never terminates an unknown process on the port.
`clean` starts or reuses the daemon, reconciles incomplete storage operations
and, when expiry is on, removes snapshots not opened for that many days, in one
pass. Active reads keep their snapshots until the reads finish. Cleanup also
runs at startup and every 24 hours.

## Storage limits

```sh
plansplease config
plansplease config set storage-cap 2GiB
plansplease config set expiry-days 30
plansplease config unset storage-cap
plansplease usage
```

Local snapshots have no size cap and never expire by default; they stay until
you delete them. `storage-cap` limits the total size of local snapshots (bytes,
or KiB, MiB, GiB, TiB), and publishing fails with a clear message when a new
snapshot would go past it. `expiry-days` deletes snapshots not opened for that
many days (1 to 3650). With both on, publishing removes expired snapshots
before checking the cap. `unset` turns a limit off.

Settings live in `settings.json` in the data directory. `config` reads and
writes it without starting the daemon, and a running daemon applies changes on
its next publish or cleanup without a restart. `--json` prints `capBytes` and
`expiryDays`, `null` when off. An invalid hand-edited file stops publishing and
`usage` with a message naming the file; automatic cleanup deletes nothing until
it is fixed or removed. The manager's **Settings** view shows usage and turns
each limit on or off.


## Inventory and deletion

```sh
plansplease list --limit 50 --json
plansplease list --after <nextAfter> --limit 50 --json
plansplease usage --json
plansplease delete <id> --json
```

These commands start or reuse the local daemon, including startup
cleanup. After updating the installed CLI, restart the daemon
to load its new operations. Inventory reads at most 100 metadata rows per page, ordered by ID.
`nextAfter` is omitted on the final page. Pages reflect current metadata, so a
concurrent publication before the cursor appears on a fresh traversal. Listing
and usage never count as opening a snapshot. Each row includes `createdAt`, `lastAccessedAt`,
`size`, and `expiresAt` (`null` while expiry is off). Timestamps use epoch
milliseconds and size is in bytes. A successful document read can move expiry
later.

`usage --json` reports the plain sum of stored snapshot sizes (`bytes`),
`documentCount`, `capBytes` and `expiryDays` (`null` when a limit is off).
It does not measure physical disk use, SQLite allocation, staging, or orphan files.
With a cap on, a publication that would go past it fails with how much space is
in use and suggests `plansplease delete <id>` or a larger cap.

Deletion requires the snapshot ID. It never deletes cloud
copies. An active read retains both the metadata and file; retry after the read
finishes. Deletion can return `deleted`, `not_found`, `retained`, `stale`, or
`partial`. Only `deleted` and `not_found` exit with status 0. Removal flags describe
confirmed changes; `fileState` can be `unknown` after a storage failure.

A failure after metadata removal can leave an invisible orphan file. The result
reports `partial` and `recovery: "clean"`. Run `plansplease clean` to reconcile
the remaining files. Fresh orphan files stay until the recovery grace period
passes. Reconciliation also runs after daemon restart. A metadata commit
whose acknowledgement fails is partial unless a read proves the snapshot
is still retained; then retry deletion. `recovery: "inspect"`
means the metadata state could not be established; list again before choosing
any retry. No automatic retry or cloud deletion occurs. If a response is lost, list again and use cleanup
for residual storage.

## Local browser manager

```sh
plansplease ui
plansplease ui --open
```

`ui` explicitly starts a manager listener in the local
Node daemon and prints a private, one-use launch link. It does not open a browser
unless `--open` is given. Publishing, help, version and status do not start the
manager. The compiled Solid/Vite HTML, CSS and JavaScript ship with the CLI;
there is no frontend dev server or second persistent Node process.

The manager uses a separate `127.0.0.1` port from HTML previews. Its launch code
is in the URL fragment, never a query string, and expires after one minute.
The page removes the fragment before making requests and exchanges it for an
independent browser session. Treat the launch link as private. Sessions last up
to eight hours and stay only in page memory: no cookies, localStorage or
sessionStorage authority. Reloading requires a fresh `plansplease ui` link.
Signing out revokes only that browser session; previews continue running.
At most eight unused launch codes and eight browser sessions can exist per
daemon. Wait for code expiry, sign out of another session, or restart the daemon
if a limit is reached.

Use the Snapshots view to list snapshots, open them on their preview origin,
copy links and delete a local snapshot by ID. The Settings view, in the sidebar,
shows storage use and turns the optional size cap and expiry on or off. Publish
new snapshots with `plansplease publish` from your terminal.

Inventory does not count as opening a snapshot. Opening a preview resets its
expiry clock when expiry is on. The size cap counts the plain sum of stored
snapshot sizes; it is not a physical disk-usage measurement. Active readers may prevent deletion. Partial results
retain their existing cleanup/inspection guidance, including orphan recovery
grace.

The manager remains available after the CLI exits. **Stop daemon & previews**,
`plansplease stop`, or a daemon shutdown stops both listeners. Stored snapshots
remain on disk. Starting again requires a
fresh launch link. After replacing an installation, restart its owned daemon
to load the new code and assets.

The manager validates the exact Host and Origin and authenticates reads and
mutations. Published scripts cannot use its API. Browser session tokens cannot
control the native daemon API, and the daemon secret is never given to the
browser. There is no permissive CORS or ambient localhost-cookie authority.
The cloud app, hosted MCP, cloud uploads and cloud deletions remain separate.

## Cloud uploads

`upload PATH` is an explicit cloud-only operation. Publish never uploads or syncs.
Local and cloud deletion are independent. Local 10 MiB snapshots can exceed the
cloud 8 MiB limit; local 30-day/1 GiB policy does not promise permanent offline retention.


Hosted services are currently offline; see the
[features reference](../docs/src/content/docs/reference/planned-features.md).
For testing, start the [local workspace](../docs/src/content/docs/reference/development.mdx#full-local-workspace),
then run:

```sh
plansplease login --cloud-url http://127.0.0.1:3000
plansplease upload --open ./report.html
plansplease upload --json ./artifact/
plansplease logout
```

Login opens a browser for account sign-in and CLI authorization. The local
workspace uses a test account; the hosted configuration uses GitHub. Pass
`--cloud-url <origin>` to login or set `PLANSPLEASE_CLOUD_URL` to select another
app. Upload and logout use the destination saved at login.

The credential permits uploads only and stays valid until revoked. Logout
revokes it before removing the local file, so it requires a connection. Use MCP
or the workspace to list and read cloud documents.

Upload accepts one standalone `.html` file or an artifact folder with root
`index.html`. A bundle can contain up to 512 files and must fit within 8 MiB,
including its manifest. Supported assets include HTML, CSS, JavaScript, modules,
JSON, text, SVG, common images, fonts, and MP4/WebM. Paths use ASCII letters,
digits, dots, underscores, hyphens, and `/` folders. The complete encoded object
counts against the account quota.

The returned workspace URL requires the owning account to sign in. Relative
stylesheets, scripts, and module imports resolve within the artifact. Bundle
previews issue a five-minute read capability; reopen the workspace URL when it
expires. UploadThing object URLs are public during alpha. Use non-sensitive
content.

## Local storage

The CLI uses one data directory for snapshots, daemon runtime state, optional
storage settings and saved cloud credentials. Daemon state lives in the
`runtime` subdirectory. Storage limits live in `settings.json`. The saved cloud
sign-in lives in `cloud-credentials.json`.

| Platform | Default data directory |
| --- | --- |
| Linux | `$XDG_DATA_HOME/plansplease` or `~/.local/share/plansplease` |
| macOS | `~/Library/Application Support/plansplease` |
| Windows | `%LOCALAPPDATA%\plansplease` or `%USERPROFILE%\AppData\Local\plansplease` |

For isolated testing, set `PLANSPLEASE_APP_DATA_DIR` to an absolute temporary
directory. If you set `PLANSPLEASE_RUNTIME_DIR`, it must be inside that directory.

On POSIX, app-data and runtime directories are owned by the current UID and
restricted to `0700`. Credentials, descriptors, and lock files use `0600`.
Windows users must provide an account-owned app-data directory that other users
cannot write. Node does not provide portable APIs to enforce NTFS ACLs or
classify every reparse point. The daemon's loopback binding and authenticated
requests do not provide filesystem isolation against a hostile local user.

## Automation

Successful results go to stdout; errors go to stderr. Exit status `0` means
success and `1` means invalid input or an operation failure. `get` writes only
document bytes.

Global options precede the command. Command options can precede or follow
operands. `--` ends option parsing; unknown options fail before work starts.
Commands accepting `--json` emit one newline-terminated JSON value:

```sh
plansplease publish --json ./report.html
# {"id":"<id>","url":"http://localhost:4777/<id>"}
```

`status --json` returns `{"state":"stopped"}` or a running daemon's `packageVersion`,
`host`, `port`, `pid`, and `startedAt`. `start --json` adds `reused`.
`build-info [--json]` prints `{"version":"..."}` offline. If the running daemon
reports a different or missing `packageVersion`, run `plansplease stop` before
starting the new version.
`stop --json` returns the stopped state. `clean --json` includes cleanup counts
and failure messages without internal causes. `--open` opens the returned URL
and preserves the normal command output.

## Agent skills

The package includes `plansplease` and `create-html` skills. Install them into your
project with the [Vercel Skills CLI](https://github.com/vercel-labs/skills):

```sh
npx skills add https://github.com/abijith-suresh/plansplease/tree/main/apps/cli/skills
```

From a plansplease checkout, use `npx skills add ./apps/cli/skills`. Add `-g` for
user-wide installation, `-a codex` to select Codex, and `-y` to skip prompts.
Rerun the command to replace existing copies.

The build bundles the private local-runtime packages into `dist`. The installed
CLI and its declarations do not depend on private `@plansplease/*` packages.

