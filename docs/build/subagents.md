# Subagents

Add an agent with .subagents() so the model can delegate a self-contained task.

Add an agent with `.subagents()` to let the model delegate to it.

```ts
import { Agent } from "@nylorun/agents";
import { z } from "zod";

const researcher = Agent({
  id: "researcher",
  description:
    "Investigates an order's history. Returns a short summary with the ids it relied on.",
})
  .instructions("Investigate one question about one order. Be exhaustive, then be brief.")
  .tools(searchOrders, readTicket)
  .output(z.object({ summary: z.string(), evidence: z.array(z.string()) }));

const support = Agent({ id: "support" })
  .instructions(
    "For anything needing more than two lookups, delegate to researcher with a complete, self-contained task.",
  )
  .tools(lookupOrder, refundOrder)
  .subagents(researcher);
```

The tool is named after the child's `id` and takes `{ task: string }`. The
child's `description` (required) is what the parent's model reads. The child
starts with a fresh context: it sees its own instructions and the task, nothing
of the parent's conversation, and only its final text (or its `.output()`
result) comes back.

The child is part of the parent's harness section, so one save of the parent
saves both. Children share the Agent the session runs on, its sandbox and its
secrets, and keep their own tools, skills, and MCP servers. With
[memory](../run/memory.md) on, a child may only view the Agent's memories.
Several delegation calls in one model response run in parallel.

An empty answer, a failure (with the child's last text marked as evidence), or
a cancelled child reaches the parent's model as a **failed** tool result, never
as success. Runtime emits `delegation.started` and `delegation.completed`.
`session.history({ agent })` filters by `delegationId` (one child invocation)
or by path such as `support/researcher` (every concurrent child that shares
that path).

This version is one level deep: a delegated agent cannot use agents as tools.
Delegation is not an approval boundary. The Tenant's
[tool policy](../run/tool-policy.md) decides a child's MCP and HTTP calls like
the parent's, with `agent` set to the child's id: `deny` fails a call to the
child's model, and `ask` holds it and pauses the parent's turn until it is
approved on the parent's session.

Delegate when the parent should keep the answer. When a specialist should own
the rest of the conversation, send the next message with a turn manifest that
has the specialist's instructions instead; see
[Instructions](instructions.md#instructions-for-one-turn).

## As a file

In an [agent manifest's files](agent-manifests.md#subagents) under
`format: agent-folder/4`, each `agents/*.md` is a subagent, offered to the
agent as the tool its frontmatter `name` names, with input `{ task }`, as
`.subagents()` does. It is one file, as in Claude Code and Cursor, and the file
name doesn't have to match:

```text
support/
  AGENT.md
  tools/lookup_invoice.json
  agents/billing.md
```

```markdown title="support/AGENT.md"
---
name: support
description: Answers questions about a customer's orders.
format: agent-folder/4
---
Answer questions about the customer's orders. Hand a question about an invoice or a refund to
billing, with the order id and what the customer asked.
```

```markdown title="support/agents/billing.md"
---
name: billing
description: Answers one question about an invoice or a refund. Returns a short answer.
tools: [lookup_invoice]
---
Answer the billing question you are given in two sentences at most.
```

The root's `tools/`, `skills/`, `mcp.json`, plugins and Runtime plugins are the
manifest's library. A subagent file gets everything in it that a subagent can
use, and narrows it with `tools`, `disallowedTools`, `skills` and `mcpServers`;
`tools: []` gives it none. Its `description` is what the parent's model reads.
It nests one level deep and runs on the Agent the session runs on. The rules,
and how files written for Claude Code or Cursor read, are on
[Agent manifests](agent-manifests.md#subagent-files).

In `agent-folder/3` and older, a subagent is a folder, `agents/<id>/`, with its
own `AGENT.md`, tools, skills and servers.
`npx nylorun migrate folder <dir> --to 4` turns each into a file.

### From a plugin

An [Agent Plugin](plugins.md) vendored under `plugins/<name>/` may
hold subagent files too, as Claude Code's plugins do. Under
`agent-folder/4`, each of its `agents/*.md` is a subagent of the agent, read by
the same rules as the agent's own: named by its `name`, given the library and
narrowed by its own keys, with problems reported at its file in the plugin. Its
tool carries the plugin's label, as the plugin's skills and servers do, and
`nylorun check` lists it under the plugin:

```json
{
  "name": "egm-design",
  "description": "Hostile Design Critic persona…",
  "inputSchema": { "type": "object", "properties": { "task": { "type": "string" } } },
  "agent": { "…": "the persona's manifest" },
  "plugin": { "name": "egm", "version": "0.1.1" }
}
```

A name the agent already uses, for a subagent or a tool, is
`plugin_duplicate`. A plugin's subagent gets what the agent's own get: one that
lists no tools inherits the library, its write tools included, and its author
narrows it with `tools` or `readonly: true`. Delegation stays one level deep:
no subagent inherits another. Under older formats, a plugin's `agents/` is a
note naming `nylorun migrate folder <dir> --to 4`.

## Subagents driven by a flow

A subagent can be driven by a [flow](flows.md) too, with a
`description` like any other:

```ts
const research = Agent({
  id: "research",
  description: "Researches a question and returns a short, sourced summary.",
})
  .pipe(searcher, summarizer);

const lead = Agent({ id: "lead" })
  .instructions("Delegate research questions to research.")
  .subagents(research);
```

The flow's manifest is inlined in its parent's, so it is saved with the parent. When
the model calls it, the flow runs on the Runtime in its own linked session, a
fresh one for each call, and its agents run in theirs. The parent's session
shows a `node.agent` event at `lead/research` that links to it. The flow's
output comes back as the tool result, and a failed flow is a failed tool
result. Cancelling the parent cancels the flow.

A flow subagent runs only on the Runtime, not in a local `run()`. A call the
tool policy holds inside the flow waits on the flow's own session, not on the
parent.

A subagent used as a tool receives its task as a string, `{ task }`. A
subagent driven by a flow may type its input with `.input(schema)` (or
`inputSchema` in its `AGENT.md`) only with a schema that accepts a string, such
as `z.string()`. One that can't, such as `z.object(…)`, fails the build with
`delegation.input`, a manifest's files with `delegation_input`, and a save
with `400`.

See [Compatibility](../compatibility.md) for the tested package set.

## Next step

- [Tools](tools.md): HTTP tools the Runtime calls.
- [Flows](flows.md): Compose subagents into a fixed path.
