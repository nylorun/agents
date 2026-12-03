---
"@nylorun/runtime": minor
"@nylorun/harness": minor
"@nylorun/core": minor
"@nylorun/studio": patch
---

The Runtime no longer runs HTTP tools. No protocol changes: the schemas still parse an HTTP target, so a session pinned to a manifest version saved with one reads and runs, and only its HTTP calls fail.

- A tool call whose target is `{ kind: "http", tool }` is answered by the record as a failed call, `tool.unavailable`, with `HTTP tools are no longer supported: serve tool '<name>' from a remote MCP server (see MIGRATION.md)`; nothing is sent. The Tool Gate's `POST /nylorun/v1/http-calls` answers `200 {ok: true, result: {kind: "failed", code: "tool.unavailable", message}}` and makes no request. A flow's HTTP stage fails as `tool.unavailable` and a Loop's HTTP verifier as `loop.verify-failed`, before anything is sent.
- The tool policy decides MCP tool calls and the Runtime's own operations: a stored rule of `kind: "http"` still reads and matches no call.
- Credential coverage lists MCP servers only (entries keep `kind: "mcp" | "http"` in the schema), and the `http.client.request.duration` metric is gone.
- `@nylorun/core/define` drops `withHttpTarget`, `httpToolOf`, `httpToolRequest`, `HTTP_TOOL_DEFAULT_TIMEOUT_MS`, `flowHttpTarget` and their types; `withStoredHttpTarget` and `storedHttpTargetOf` keep a rebuilt tool's stored HTTP target so its definition hashes as pinned.
- `@nylorun/harness`: our harness names an HTTP tool of a pinned manifest by its `http` target and lets the record refuse it; only MCP results take the inline cap.
- Studio shows an HTTP tool of a version saved before as no longer supported, notes no tool policy rule on it, and its Traffic view drops the HTTP client metric.

To move a tool to a remote MCP server, see the migration notes.
