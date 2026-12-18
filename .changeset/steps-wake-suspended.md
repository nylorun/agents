---
"@nylorun/runtime": patch
---

Setup steps added to a session whose computer is suspended (`POST /v1/sessions/{id}/sandbox/steps`) now run at once, waking the computer. Before, they waited for the computer's next fresh open, which a resume for the next turn doesn't do, so a step added to an idle sandbox could wait indefinitely.
