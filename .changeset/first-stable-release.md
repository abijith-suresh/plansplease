---
"@abijith-suresh/plansplease": major
---

Give an HTML file or a folder with `index.html` its own preview link on this computer.
Each publish saves a separate snapshot so you can compare versions. Nothing is
uploaded. Browse snapshots with `plansplease ui` or set optional storage and
expiry limits with `plansplease config`.

**Upgrading from `@dev`?** Run `plansplease stop` with the old build before
upgrading. Snapshots and settings do not carry over. The old
files stay in the same home folder until you delete them. The `skill`, `update`,
`restart`, `build-info`, `clean` and `usage` commands are gone. Use
`plansplease status` for storage totals.
