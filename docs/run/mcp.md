# Agents as MCP servers

Every agent is also an MCP server, at `/v1/mcp/agents/{agentId}` (Streamable HTTP, stateless).
Add it to any MCP client, such as an IDE or a chat app, to hand work to the agent:

```json
{
  "mcpServers": {
    "support": {
      "type": "http",
      "url": "https://runtime.example.com/v1/mcp/agents/support",
      "headers": {
        "Authorization": "Bearer <application key>",
        "Nylorun-Subject": "u:example:ada",
        "Nylorun-Scopes": "sessions:own"
      }
    }
  }
}
```

The caller acts for a subject, as over [A2A](../a2a/README.md): each subject sees only its own
conversations. `Nylorun-Protocol` is not needed.

## Tools

| Tool | Arguments | Does |
| --- | --- | --- |
| `run_agent` | `message`, optional `conversation_id` | Sends a message and waits for the answer, up to 50 seconds (Host tuning `mcpServer.waitMs`) |
| `check_run` | `run_id` | Reads a run: its state, and its answer once it ended |
| `answer` | `run_id`, `interaction_id`, `approve` or `text` | Approves, denies or answers what a waiting run asks, then waits as `run_agent` does |
| `cancel_run` | `run_id` | Cancels a running or waiting run |

Each tool answers a run as JSON:

```json
{ "run_id": "…", "conversation_id": "…", "state": "completed", "answer": "…" }
```

`state` is `working` (call `check_run` later), `waiting` (with `waiting_for`: `interaction_id`,
`kind` and `prompt`; reply with `answer`), `completed` (with `answer`), `failed` (with `error`) or
`cancelled`. When the run wrote user-visible files or folders, `files` lists each one with its
download URL, media type, kind, version, size and hash. Pass `conversation_id` back to `run_agent` to continue the same session.

The endpoint is stateless and serves JSON over `POST` only; `GET` and `DELETE` answer `405` with
`Allow: POST`. A conversation is an A2A context and a run an A2A task, so limits, queues, approvals and owners
behave as they do on `/v1/a2a/agents/{agentId}`.
