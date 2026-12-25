---
"nylorun": minor
"@nylorun/runtime": minor
"@nylorun/agents": minor
"@nylorun/core": patch
"@nylorun/harness": patch
---

The server Runtime left this repository, and Nylorun here is what runs an agent on one computer. `nylorun` keeps `init`, `check`, `run`, `serve` and `migrate`; the commands that talked to a server, the Docker Compose stack, Studio, the Helm chart, `@nylorun/admin` and `@nylorun/create-agent` get no more releases. `@nylorun/runtime` holds the code every Runtime runs, as `@nylorun/runtime/shared/*`. `@nylorun/agents/studio-embed` is gone. See [Moving from earlier releases](https://github.com/nylorun/agents/blob/main/docs/upgrading/migration.md).
