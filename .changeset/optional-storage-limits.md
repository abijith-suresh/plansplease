---
"@abijith-suresh/plansplease": minor
---

Local storage has no size cap and snapshots never expire by default. Turn on a size cap or deletion after a number of days unopened with `plansplease config set storage-cap <size>` and `plansplease config set expiry-days <days>`, or from the new Settings view in the local manager; `unset` turns a limit off. Changes apply to a running daemon without a restart. `plansplease usage` shows snapshot count, total size and both limits; its JSON now reports `capBytes` and `expiryDays` (`null` when off) instead of `quotaBytes` and `retentionMilliseconds`, and `list` reports `expiresAt: null` while expiry is off. The storage meter and expiry note are gone from the manager's main view.
