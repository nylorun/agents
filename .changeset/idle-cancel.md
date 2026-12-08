---
"@nylorun/runtime": patch
---

A cancel on a session with no turn running changes nothing: it answers `accepted` with no `turnId` or `cursor`, writes no `turn.cancelled` and leaves the session's status as it was. It used to write a `turn.cancelled` with no turn and mark a finished session cancelled.
