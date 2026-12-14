---
"@abijith-suresh/plansplease": minor
---

Local storage has no size cap and snapshots never expire by default. Turn on a size cap or deletion after a number of days unopened with `plansplease config set storage-cap <size>` and `plansplease config set expiry-days <days>`, or from the Settings view in the local manager. `plansplease config unset <key>` turns one off again. Changes apply to a running daemon without a restart. `plansplease usage` shows the snapshot count, total size and both limits; with `--json` it reports `capBytes` and `expiryDays`, which are `null` when off.
