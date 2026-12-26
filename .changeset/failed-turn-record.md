---
"nylorun": patch
---

A session goes on after a turn that failed or was cancelled part way. Before, its next message could hang, and `nylorun serve` could then not start again while that session was kept. A session saved that way opens again.
