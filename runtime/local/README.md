# The local Runtime

Runs an agent folder on one computer: the harness the server Runtime runs, unchanged, with the least
around it. `nylorun run` and `nylorun serve` are this package, bundled into the CLI
([guide](../../docs/run/local.md)).

| Part | What it is |
| --- | --- |
| `src/runtime.ts` | Hands turns to the harness, records each step before and after it runs, and holds a call for an answer |
| `src/log.ts`, `log/` | The record: one S2 stream per session. A session's state is a fold of it. `log/` is s2-lite as one small program (Rust), which `src/log-release.ts` pins by sha256 |
| `src/computer.ts` | The agent's computer: a microsandbox virtual machine per session, from its `environment.json` |
| `src/lent.ts` | A computer the caller lends over standard input and output (an evaluation's container) |
| `src/agent.ts`, `src/files.ts` | Reads and compiles the agent folder; the files sessions keep |
| `src/model.ts`, `src/mcp.ts` | Model and MCP calls with keys from `.env`, through the code every Runtime runs (`../shared`) |
| `src/http.ts`, `src/cli.ts` | The HTTP API and the two commands |

It has no accounts, no key storage and no database. Keep it that way: a feature an organization needs
belongs in a server Runtime.

```sh
(cd log && cargo build --release)
NYLORUN_LOG_PROGRAM=$PWD/log/target/release/nylorun-log npm test
```

Without `NYLORUN_LOG_PROGRAM` the tests that run sessions are skipped.
