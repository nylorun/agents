# The local Runtime

The Runtime of one person's computer: computers, tasks and runs
([guide](../../docs/run/tasks.md)). `nylorun serve` and the desktop app start it, and `nylorun run
<folder>` runs one folder without it. The harness is the one a server Runtime runs, unchanged. It is
bundled into the CLI.

| Part | What it is |
| --- | --- |
| `src/open.ts`, `src/http.ts`, `src/exec.ts` | All of it together, its HTTP API (`@nylorun/core/runtime-api`), and the socket that runs a command |
| `src/computers.ts`, `src/computer.ts`, `src/places.ts`, `src/images.ts` | Every computer; one microsandbox virtual machine, from an `environment.json`; how many run at once; the images they start from |
| `src/runs.ts`, `src/resources.ts` | Runs, by Nylorun's agent or another; the copies they work on, what changed there, and writing it back |
| `src/folders.ts`, `src/agent.ts` | Task and plugin folders; reading and compiling one |
| `src/runtime.ts` | Hands turns to the harness, records each step before and after it runs, and holds a call for an answer |
| `src/log.ts`, `log/` | The record: one S2 stream per run. A run's state is a fold of it. `log/` is s2-lite as one small program (Rust), which `src/log-release.ts` pins by sha256 |
| `src/files.ts`, `src/model.ts`, `src/providers.ts`, `src/mcp.ts` | Files runs keep; model and MCP calls with the person's keys, through the code every Runtime runs (`../shared`) |
| `src/host.ts`, `src/settings.ts` | This computer's space and limits; settings and keys |
| `src/lent.ts` | A computer the caller lends over standard input and output (an evaluation's container) |

A run's state is its events. Beside them, `~/.nylorun/runs/<n>/` has `work/` (its `/workspace`), `before/`
(how the copies began), `changes/` (the patches) and, once it has ended, `run.json`, so that a start
reads only the runs that are open.

It has no accounts, no key storage and no database. Keep it that way: a feature an organization needs
belongs in a server Runtime.

```sh
(cd log && cargo build --release)
NYLORUN_LOG_PROGRAM=$PWD/log/target/release/nylorun-log npm test
```

Without `NYLORUN_LOG_PROGRAM` the tests that run anything are skipped. The tests use folders in place of
virtual machines. `scripts/try-computers.mjs` tries the real ones, on a computer that has them.
