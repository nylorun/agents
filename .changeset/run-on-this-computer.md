---
"nylorun": minor
"@nylorun/core": minor
---

`nylorun run <agent folder> <instruction>` and `nylorun serve` run agents on this computer, with no Docker, installation or account: each session's commands run in a small virtual machine from the image `environment.json` names, keys come from `.env`, and sessions are kept in an event log on disk. An agent folder with an `environment.json` has the shell and file tools without listing `nylorun-sandbox`.
