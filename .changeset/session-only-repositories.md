---
"@nylorun/core": minor
"nylorun": minor
---

Remove `repositories` from `environment.json` (`environment.2.json`) and local agent loading; Git repositories are now attached per session via `POST /v1/sessions` (`repositories`) only.
