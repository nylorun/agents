---
"@nylorun/core": patch
"@nylorun/runtime": patch
"@nylorun/harness": patch
---

The Runtime serves `update_plan`, `ask` and `request_connection` itself. For the root agent of an agent that declares the Runtime's plugins, the `nylorun` server lists them when the version's loop settings turn them on (`plan`, `ask`, `connections`), in a turn whose first segment started on this Runtime; a turn that started before keeps them in its harness. A harness calls one as a tool of the `nylorun` server or as the new `runtime` operation of the same name, and needs no code of its own: `update_plan` records `plan.updated` as core journals the call; `ask` and `request_connection` are answered `pending`, the turn pauses on a `response` interaction whose id is the call's effect id (metadata `kind: "question"` or `kind: "connection"`, as before, so A2A, AG-UI and the SDKs read it unchanged), and `respond` settles the call with the answer the model reads (`Answer: <value>`, `Connected: <app>` or `Not connected: <app>`). No tool policy decides a question or a connection.

The Harness API's `runtime` target takes the operations `update_plan`, `ask` and `request_connection`, an additive change within v5 (JSON Schema `harness-api/v5.10.json`). `@nylorun/core/engine` adds the plan's and the interactions' shared rules and wording (`planOf`, `planAnswerOf`, `questionOf`, `connectionOf`, `questionAnswerOf`, `connectionAnswerOf`, …), which our harness now uses too. Our harness calls these tools as `runtime` effects in a turn whose facts list them, and runs them itself, as before, otherwise.
