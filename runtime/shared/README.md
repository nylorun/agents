# @nylorun/runtime

The code every Nylorun Runtime runs around the harness, so an agent behaves the same wherever it runs.
The Runtime on your computer (`nylorun run`, `nylorun serve`) and the one of Nylorun Managed Agents both
import it.

| Import | Holds |
| --- | --- |
| `@nylorun/runtime/shared/model/*` | Calling a model provider: requests, retries, effort, what a model can take |
| `@nylorun/runtime/shared/mcp/*` | Connecting to MCP servers, their tools and their failures |
| `@nylorun/runtime/shared/sandbox/*` | What the sandbox tools ask of a computer, and `AGENTS.md` files |
| `@nylorun/runtime/shared/rules` | Which tool calls run, wait for a person or are refused |
| `@nylorun/runtime/shared/outbound`, `tls-*` | Outbound requests and their TLS |
| `@nylorun/runtime/shared/credentials/*` | The shapes of credentials a Runtime hands these. It holds none |

It is a library for Runtimes, not for applications, and changes with them.
Requires Node 24+.
