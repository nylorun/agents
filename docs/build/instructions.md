# Instructions

Instruction strings on the agent, the notes our harness adds, and facts or instructions for one turn.

Instructions are what the model reads before it answers. Add them with
`.instructions()`:

<!-- doc-test: typescript -->
```ts
import { Agent } from "@nylorun/agents";

export const assistant = Agent({ id: "assistant", name: "Order assistant" })
  .instructions("Help with orders. Look an order up with orders__lookup_order before you answer.")
  .mcp({ orders: { type: "streamable-http", url: "https://orders.example.com/mcp" } })
  .build();
```

`.instructions()` takes one or more strings and accumulates: each call adds to
the ordered list, the `instructions` of the agent manifest's harness section. A
function that adds servers and instructions to several agents adds to the same
list; see [Reuse](agent.md#reuse).

In an [agent folder](agent-manifests.md#agentmd), the instructions are the
body of `AGENT.md`, then each file of `instructions/*.md` in natural order, one
instruction per file.

Name tools as the model sees them: an MCP server's tool as
`<server>__<tool>` (`orders__lookup_order`), and, in an `agent-folder/3` or
later folder, a Runtime plugin's tool as `nylorun__<tool>`
(`nylorun__update_plan`). See [MCP](mcp.md#tool-names).

## What the harness adds

The model reads the agent's instructions first, then the notes the harness
writes for the session. Nothing is added to the agent manifest: the harness
writes them at each turn from what the agent declares and the session's
sandbox. Our harness writes, in this order:

* the skills' usage and catalog, when the agent has skills;
* a note on the sandbox and its `/workspace`, when the runtime section has a
  sandbox (kind `pod`), naming the hosts it may reach, and a note on where
  each skill's files are in it;
* the notes on sharing files and reading inputs and stored results;
* the notes for `update_plan`, `ask` and `request_connection`, when the agent
  declares them;
* a note on deferred MCP tools and `tool_search`, when its MCP tools are
  deferred.

Each note is a named, versioned text block, and an `agent-folder/2` or later
folder gets only the blocks of the features it declares. In an
`agent-folder/3` or later folder, the Runtime's plugins' notes come under one
heading, a section per plugin with a tool on. `nylorun check <dir> --explain`
lists the blocks an agent gets, and `previewTurn()` returns the whole text
offline. See [Engine features](agent-manifests.md#engine-features).

A [custom harness](harness.md) writes its own.

## AGENTS.md in the workspace

When the session has a sandbox, our harness gives the model the `AGENTS.md`
files of the folders it works in, as coding agents read a repository's
instructions. There is nothing to turn on.

* **When.** After each `bash`, `read`, `write`, `edit`, `grep` or `glob` call,
  the Runtime looks for `AGENTS.md` in `/workspace`, in the folder the call
  names and in each folder between them. A `bash` call names the folders of
  the command's words that are paths, such as `cd shop && make` or
  `cat shop/api/main.go`. Nothing is read before the model works in a folder,
  and no folder is scanned downwards.
* **Where.** Each file comes as a message right after that tool result:
  `Project instructions from /workspace/shop/AGENTS.md`, then its text. The
  agent's instructions and the person's messages come first, and a file in a
  deeper folder wins over a broader one. The system prompt doesn't change, so
  the prompt cache keeps its prefix.
* **Once.** The model gets each file once in a conversation. A file that
  changed comes again, replacing the earlier copy, and one that was deleted
  gets a line saying it no longer applies. A compaction keeps the files the
  summary would lose, and a subagent, with a conversation of its own, gets
  them when it works in those folders.
* **What.** Only files named `AGENTS.md`, without HTML comments. A file under
  `/workspace/inputs` (the person's uploads), a link that leads out of
  `/workspace`, and a file that isn't text are skipped.
* **Limits.** The operator sets how much of a file, and of one call, the model
  reads, and how many folders a call is looked up for
  (`harness.agentsMdFileBytes`, `harness.agentsMdCallBytes`,
  `harness.agentsMdFolders` and the compaction's `agentsMdBytes` in
  [Host tuning](../self-hosting/docker-compose.md#host-tuning)). A file cut
  short says so, and the model reads the rest itself.

Each file the model gets is recorded as a `context.injected` event of kind
`agents_md`, with the file's path, size and whether it is `new`, `updated` or
`removed`. A [custom harness](harness.md) reads its own.

## For one turn

Instructions are part of the published version, so no code of yours runs to
change them during a session, and a session keeps the version it opened on.
For one turn:

* **Facts.** A message's `context` holds up to 16 items `{ type?, value }`
  that the model reads after the history on every model call of that turn
  only, such as the person's plan or the current page:
  `session.input(text, { idempotencyKey, context })` (Host feature
  `message-context`).
* **Fewer tools.** A message's `removeTools` names the tools its turn may not
  use: `session.input(text, { idempotencyKey, removeTools })` (Host feature
  `remove-tools`).
* **Other instructions.** A `message` command with `manifest`, a turn
  manifest, sent through `session.command()`, runs that turn on a variant of
  the version: other instructions, and fewer tools. It cannot add tools or
  change the agent's skills.

Request shapes are on the [Runtime API](../reference/runtime-api.md) and
[Sessions](../run/sessions.md).

Do not put secrets in instructions, manifests or message context. They become
history.

## Next step

- [MCP](mcp.md): Give the model tools from a remote MCP server.
- [Sessions](../run/sessions.md): Open a session and send input.
