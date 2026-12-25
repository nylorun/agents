# Subagents

Add an agent with .subagents() so the model can delegate a self-contained task.

Add an agent with `.subagents()` to let the model delegate to it. The child is
an agent used as a tool.

<!-- doc-test: typescript -->
```ts
import { Agent, createClient } from "@nylorun/agents";
import { z } from "zod";

const orders = { type: "streamable-http", url: "https://orders.example.com/mcp" } as const;

const researcher = Agent({
  id: "researcher",
  description: "Investigates an order's history. Returns a short summary with the ids it relied on.",
})
  .instructions("Investigate one question about one order. Be exhaustive, then be brief.")
  .mcp({ orders })
  .output(z.object({ summary: z.string(), evidence: z.array(z.string()) }));

const support = Agent({ id: "support", description: "Answers questions about orders." })
  .instructions(
    "For anything needing more than two lookups, delegate to researcher with a complete, self-contained task.",
  )
  .mcp({ orders })
  .subagents(researcher);

const client = await createClient();
await client.agents.publish({ agent: support });
```

The tool is named after the child's `id` and takes `{ task: string }`. The
child's `description` (required, `delegation.description-required`) is what the
parent's model reads. The child starts with a fresh context: it sees its own
instructions and the task, nothing of the parent's conversation, and only its
final text (or its `.output()` result) comes back.

The child is part of the parent's manifest, so one publish of the parent
publishes both. Children run on the session's [sandbox](../run/sandboxes.md),
with its disk and its vault's secrets, and keep their own tools, skills and
MCP servers. Several delegation calls in one model response run in parallel.

A child runs on the parent's model unless it names its own with
`.model("openai/gpt-5.5")` (or `model:` in its file). Its calls then use that
model while the Tenant has the provider connected and its catalog lists the
model; otherwise the child runs on the parent's, and `subagent.started` says
why in its `model` (`source: "inherit"`, `reason`, `requested`). A child with
its own model has `model: { provider, model, source: "subagent" }` there.

An empty answer, a failure (with the child's last text marked as evidence), or
a cancelled child reaches the parent's model as a **failed** tool result, never
as success. The Runtime emits `subagent.started` and `subagent.completed`.
`session.history({ agent })` filters by `delegationId` (one child invocation)
or by path such as `support/researcher` (every concurrent child that shares
that path).

Delegation is one level deep: a subagent cannot use agents as tools
(`delegation.nested`). Delegation is not an approval boundary. The Tenant's
[tool policy](../run/tool-policy.md) decides a child's MCP calls like the
parent's, with `agent` set to the child's id (a rule that names the parent
covers its children too): `deny` fails a call to the child's model, and `ask`
holds it and pauses the parent's turn until it is approved on the parent's
session.

## As a file

In an [agent's files](agent-manifests.md#subagents) under
`format: agent-folder/4`, each `agents/*.md` is a subagent, offered to the
agent as the tool its frontmatter `name` names, with input `{ task }`, as
`.subagents()` does. It is one file, as in Claude Code and Cursor, and the file
name doesn't have to match. A name takes letters, digits, `_` and `-`
(`name_invalid`); two files of one name are `tool_twice`.

```text
support/
  AGENT.md
  mcp.json
  agents/billing.md
```

<!-- doc-test: folder support AGENT.md -->
```markdown title="support/AGENT.md"
---
name: support
description: Answers questions about a customer's orders.
format: agent-folder/4
---
Answer questions about the customer's orders. Hand a question about an invoice or a refund to
billing, with the order id and what the customer asked.
```

<!-- doc-test: folder support mcp.json -->
```json title="support/mcp.json"
{
  "mcpServers": {
    "invoices": { "type": "streamable-http", "url": "https://invoices.example.com/mcp" }
  }
}
```

<!-- doc-test: folder support agents/billing.md -->
```markdown title="support/agents/billing.md"
---
name: billing
description: Answers one question about an invoice or a refund. Returns a short answer.
mcpServers: { invoices: {} }
---
Look the invoice up, then answer the billing question you are given in two sentences at most.
```

The root's `skills/`, `mcp.json`, `plugins/` and the Runtime's plugins it
declares are the manifest's library. A subagent file gets everything in it that
a subagent can use, and narrows it with `tools`, `disallowedTools`, `skills` and
`mcpServers`; `tools: []` gives it no Runtime plugin tools, and
`mcpServers: {}` no servers. A server with a credential, or a skill the root
gives secrets, stays the root's (`credential_unsupported` when a subagent names
it). Its `description` is what the parent's model reads. It runs in the
session's sandbox, one level deep. The rules, and how files written for
Claude Code or Cursor read, are on
[Agent manifests](agent-manifests.md#subagent-files).

In `agent-folder/3` and older, a subagent is a folder, `agents/<id>/`, with its
own `AGENT.md`, skills and servers.
`npx nylorun@beta migrate folder <dir> --to 4` turns each into a file.

### From a plugin

An [Agent Plugin](plugins.md) brings skills and MCP servers only, no
subagents. A plugin's `agents/*.md` files are package files: they are mounted
with the plugin and compile to no subagent. To use one as a subagent, copy its
file to the agent's own `agents/<name>.md` (`agent-folder/4`); it gets the
library, the plugin's skills and servers included.

## Next step

- [MCP servers](mcp.md): the tools a subagent calls.
