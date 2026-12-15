# @abijith-suresh/plansplease

## 1.0.0

### Major Changes

- fe8dcf6: First stable release. plansplease publishes an HTML file, or a folder with `index.html`, as an immutable snapshot and prints a link that keeps working on this computer. Everything runs locally: there is no hosted service, account or upload.

### Minor Changes

- 3042d61: `plansplease list` shows your local snapshots and `plansplease delete <id>` deletes one.
- 761dc99: `plansplease ui` opens a local manager in your browser to sort, copy, delete and configure your snapshots. It works from the keyboard and on a phone.
- b92c693: Local storage has no size cap and snapshots never expire by default. Set limits with `plansplease config set storage-cap <size>` and `plansplease config set expiry-days <days>`, or in the manager's Settings view, and remove them with `plansplease config unset <key>`. `plansplease usage` shows the snapshot count, total size and limits.
- d512a1d: Add `plansplease skill install`, `plansplease skill remove` and `plansplease skill status` for the agent skills bundled with your CLI version, an interactive first-run offer to install them, and `plansplease update` to update a global npm installation (with `--check` and `--channel dev|stable`). `plansplease update` stops the daemon, verifies the new binary, and refreshes an installed skill.
- 1ab3584: Snapshots are named after their file or folder, so `typescript-v6-vs-v7-comparison.html` becomes "Typescript v6 vs v7 comparison". Use `plansplease publish --name "<name>"` to choose another name.

### Patch Changes

- e6e960c: Install the bundled agent skills with `plansplease skill install`. The skills also ship inside the npm package. The create-html skill includes a light and dark HTML document starter.
- e4586e5: `plansplease status` now reports the daemon as stopped while it is shutting down instead of failing with an unavailable-endpoint error.
- 002dc4a: If a daemon from a different plansplease version is running, the CLI asks you to run `plansplease stop` instead of reusing it.
- 0b574d0: If your local data was written by an incompatible earlier version, plansplease asks you to reset it instead of trying to convert it.
- 9b435fd: Fix `plansplease skill install` recording a skill as installed when the Skills CLI picker was cancelled after only re-sorting the lock entry's keys. Lock entries are now compared by content, independent of key order.
- 7f74c4b: Cancelling a manager confirmation dialog returns keyboard focus to the control that opened it.
- 1c9d86f: Upgrade the local manager UI to Solid 2.
- 6930081: `plansplease clean` removes expired snapshots and finishes interrupted storage work in one pass.
- 98ccf78: The plansplease skill shows agents where to find the installed skill and how to compare two snapshots of the same report.
- 7402ceb: The package is now `@abijith-suresh/plansplease` and the command is `plansplease`. Local data lives in a `plansplease` data directory instead of the old `planview` one, and is not copied over. If the old directory still exists, the CLI says so and you can delete it. The package metadata links to the source repository.
- 397da1f: plansplease needs Node.js 24.19.0 or later and npm 11 or later.
- a2172f6: Harden `plansplease skill install`: a cancelled Skills CLI picker no longer records a false install (the lock entry must actually change), non-interactive installs use a bounded agent list (universal, your recorded choices, and the host agent) instead of falling back to every agent, replays always include the universal target, and the first-run prompt also stays silent inside more coding-agent environments.
- 7e54b7f: Fix the skill and update tests so they pass under the dev-build version stamp (`<version>-dev.<date>.<run>`) used by the Publish workflow, restoring dev builds.

## 0.1.7

### Patch Changes

- ed186cf: Enforce the cloud account storage quota before uploads and retain capacity for pending cleanup.
- 476480e: Update the bundled plansplease skill for folder previews, cloud uploads, hosted MCP, and current access and retention limits.
- 024e5f6: Render cloud-uploaded HTML directly from storage in a sandboxed browser preview, including older files delivered as attachments.
- 4703968: Upgrade the CLI and local document runtime to the stable Effect 4.0 release.
- 485be24: Rename the CLI executable to `plansplease` and update scripts, help, version output, the manual, and agent examples. This release kept the previous npm package and environment variable names, along with the existing locations for profiles, documents, credentials, daemon state, and installed skills.
- 9ee4d81: Use the plansplease staging hostname for cloud login and migrate saved credentials from the previous staging hostname when uploading, replacing, or revoking them. Custom cloud origins remain unchanged.
- b28590c: Keep the CLI signed in with an upload-only cloud credential and revoke it on logout.

## 0.1.6

### Patch Changes

- 89b514d: Consolidate TypeScript project settings used to build the CLI.
- f7bb15b: Separate document file contracts from the filesystem implementation.
- ec82c7f: Reuse sorted physical document IDs across pages in one file scan.
- 89ba306: Separate CLI argument parsing from command execution.
- 8a05b04: Resume bounded cleanup in physical file reconciliation when metadata reconciliation finishes exactly at the item budget.
- a3fe7f4: Separate daemon configuration and path resolution from lifecycle operations.
- b618780: Move daemon request concurrency gates into focused, directly tested modules.
- 421b078: Move daemon HTTP route handling into an internal module.
- dcead40: Use a patched esbuild version for CLI bundling.
- 0e40442: Isolate the daemon HTTP transport lifecycle behind an internal boundary.
- 80df858: Separate publication contracts from the coordinator implementation.
- e542ae8: Move CLI command errors and output formatting helpers behind an internal module.
- 390e54a: Move local CLI command handlers into an internal module.
- 9974b3d: Add browser based cloud login and standalone HTML uploads to the CLI.
- d5ddcf9: Move metadata store contracts behind a focused storage boundary.
- c2bd0a7: Bound cloud uploads to five minutes, including the response body.
- 1977cea: Extract staged document file finalization lock recovery into a private storage module.
- 79e6797: Update the Effect v4 runtime to rc.117 across the workspace packages.
- 0ad309b: Remove unused storage coordinator aliases from the internal package API.
- 0eb8903: Bound cloud upload reads and cover the local sign-in and upload protocol.
- 149c5c2: Separate SQLite schema validation and migrations from metadata operations.
- 91e4499: Tie daemon storage resources to an Effect scope.
- ef5dbc5: Refactor the published document reader while preserving the CLI behavior.
- 67f9bc6: Keep the SQLite metadata implementation behind the existing storage package entry point.
- 549822c: Share macOS system path alias handling between the CLI and storage layers.

## 0.1.5

### Patch Changes

- da01ecf: Expose named local profiles through the CLI and keep document URLs tied to the selected profile.
- b9a6bbf: Use the next available loopback port when the preferred plansplease daemon port is occupied.
- c9b18f1: Give named local profiles isolated plansplease state and daemon identity.

## 0.1.4

### Patch Changes

- 0dc132c: Add command-specific help, strict option parsing, and JSON output for CLI metadata commands.
- a2928c0: Keep CLI command composition in Effect and clean prepared sources after failed publications.
- af7ce8c: Route CLI operations through the reusable local Effect API.
- ba8743b: Document CLI usage and package a Unix man page.
- 51466a4: Improve publish guidance and the missing-input message.
- 1bc8657: Expose daemon lifecycle and document operations as typed Effect programs.
- 1bc8657: Upgrade the CLI runtime to the current Effect v4 release candidate.
- 4437bb4: Expose publication and cleanup coordination as typed Effect programs.
- 7519d6d: Align Effect v4 boundaries with typed errors and propagate cancellation through daemon operations.

## 0.1.3

### Patch Changes

- dc770c3: Support publishing a page folder as one immutable bundle and serving its root page and assets.
- 83ea311: Typecheck CLI tests with Node TypeScript.
- 2c3b84c: Typecheck core package tests with Node TypeScript.
- adc3486: Keep local publishing and bundled skill installation working with native macOS and Windows paths.
- 3ed3dbf: Typecheck daemon package tests with Node TypeScript.
- b9e2f70: Add a `preview` command that publishes a file or page folder and opens its URL in the default browser.
- dc6d2b5: Harden detached daemon environment handling, request cancellation, and source-file staging.
- 26501b7: Reject daemon descriptor and lifecycle-lock reads when the opened file is not the file that was observed.
- 09ab8ea: Typecheck storage package tests with Node TypeScript.
- 2bc3a86: Discover repository tests from their workspace globs.

## 0.1.2

### Patch Changes

- 79c59a3: Add the `get` command for streaming immutable snapshots by document id or exact local URL.
- 8d11eee: Add a fixed v1 storage quota that rejects publications safely when retained snapshots would exceed the logical 1 GiB limit.
- 3942f49: Add authenticated 30-day snapshot cleanup, startup reconciliation, and automatic daemon retention maintenance.
- cbdcc02: Harden detached daemon startup and cleanup recovery, keep private workspace details out of the public declaration, and clarify local snapshot retention behavior.
- 8c42285: Bundle the publication and `create-html` Agent Skills and add the original `skills install` command.
- 42fc383: Bound daemon shutdown across in-flight publication and cleanup operations, cancel request pipelines safely, and retain atomic publication recovery and descriptor cleanup.
- 5ed1708: Batch snapshot cleanup with indexed, resumable retention candidates and bounded reconciliation work.
- 79ba794: Allow stalled snapshot downloads to be aborted and bounded without blocking unrelated publish and cleanup operations; retain read protection through post-transfer access tracking.

## 0.1.1

### Patch Changes

- a3adeea: Integrate the pinned Effect 4 beta runtime at the CLI execution boundary while preserving existing help, version, and argument-error behavior.
- a3adeea: Add the initial installable CLI bootstrap with deterministic help and version output.
- 073e81b: Add `start`, `status`, `stop`, and `restart` commands for the private localhost daemon lifecycle.
- b29efcc: Add `publish <file>` to store immutable HTML snapshots and serve them from authenticated daemon-managed localhost URLs.
