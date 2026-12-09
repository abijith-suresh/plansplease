# plansplease — agent brief

plansplease is a TypeScript ESM monorepo for turning HTML files and artifact folders into durable previews: the `plansplease` CLI serves immutable snapshots from a local daemon and can upload the same artifacts to an account-based alpha cloud workspace. It carries the CLI, the authenticated cloud app and MCP endpoint, a marketing site, a docs site, and the shared packages behind them.

## The Project
Core promise: one command turns an HTML file or folder into a durable, immutable URL, and the same artifact can be shared through the cloud workspace.
Non-goals: a production cloud domain, public npm publishing before the owner enables it, and any filesystem, network, or cloud I/O in Core. `@plansplease/core` resolves paths and holds shared document policy; adapters (`local`, `daemon`, `storage`, `app`) own all I/O.
The daemon owns local snapshot inventory and usage. Usage is the sum of stored snapshot sizes. The local application and CLI can list bounded metadata pages and delete a snapshot by ID through the existing storage locks and recovery operations. Listing does not refresh retention. By default there is no size cap and nothing expires; snapshots stay until deleted with `plansplease delete <id>` or the manager. A size cap and an expiry after N days unopened are optional user settings in one `settings.json` per installation, changed with `plansplease config` or the manager's Settings view and read by the running daemon without a restart. With both on, publication removes expired snapshots before enforcing the cap. Local management never uploads or deletes cloud documents.
One plansplease installation uses the platform data directory for snapshots, runtime state, and cloud credentials. The optional local manager serves bundled static assets on a separate loopback origin in the same daemon process. Browser sessions are independent of the native daemon secret. Manager start and browser opening are explicit; stopping the daemon stops both listeners.
Status: live, alpha.

## Sources of Truth
| Fact | Where |
|---|---|
| Product intent | § The Project (this file) |
| Runtime behavior | code + tests |
| Commands & deps | package.json |
| How to work here | `CONTRIBUTING.md` |
| Release policy | `CONTRIBUTING.md` and `scripts/changeset-presence.mjs` |
| Package intent | `apps/cli/AGENTS.md` |

Code and tests are the authority; this file never overrides executable truth.
