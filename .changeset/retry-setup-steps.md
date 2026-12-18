---
"@nylorun/runtime": patch
---

Sending a session's setup steps again (`POST /v1/sessions/{id}/sandbox/steps`) runs any of them that haven't run on the sandbox's disk, such as one that failed, at once on a running computer: a retry once its cause is fixed. Before, a step already added ran again only at the sandbox's next start.
