---
"@abijith-suresh/plansplease": patch
---

Harden `plansplease skill install`: a cancelled Skills CLI picker no longer records a false install (the lock entry must actually change), non-interactive installs use a bounded agent list (universal, your recorded choices, and the host agent) instead of falling back to every agent, replays always include the universal target, and the first-run prompt also stays silent inside more coding-agent environments.
