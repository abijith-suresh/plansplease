---
"@abijith-suresh/plansplease": minor
---

Local storage has no size cap and snapshots never expire by default. Set limits with `plansplease config set storage-cap <size>` and `plansplease config set expiry-days <days>`, or in the manager's Settings view, and remove them with `plansplease config unset <key>`. `plansplease usage` shows the snapshot count, total size and limits.
