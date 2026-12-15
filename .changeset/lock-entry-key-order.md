---
"@abijith-suresh/plansplease": patch
---

Fix `plansplease skill install` recording a skill as installed when the Skills CLI picker was cancelled after only re-sorting the lock entry's keys. Lock entries are now compared by content, independent of key order.
