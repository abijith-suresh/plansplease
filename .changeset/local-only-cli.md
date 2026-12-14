---
"@abijith-suresh/plansplease": major
---

plansplease is now local-only. The `upload`, `login` and `logout` commands and the `--cloud-url` option are gone, along with the hosted workspace and MCP server; running a removed command fails as an unknown command and does nothing. Local publishing, snapshots, the manager and storage settings are unchanged. If an earlier version saved a cloud sign-in, you can delete `cloud-credentials.json` from the plansplease data directory. The man page is now generated from the CLI's help text.
