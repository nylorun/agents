# Agent builder

Define an agent in TypeScript with Agent({ id }), add only what it needs, and publish it with client.agents.publish.

<!-- doc-test: typescript -->
```ts title="agents/assistant/agent.ts"
import { Agent, createClient } from "@nylorun/agents";

export const assistant = Agent({ id: "assistant", name: "Order assistant" })
  .instructions("Help with orders. Look an order up with orders__lookup_order before you answer.")
  .mcp({
    orders: { type: "streamable-http", url: "https://orders.example.com/mcp" },
  })
  .build();

const client = await createClient();
await client.agents.publish({ agent: assistant, runtime: { kind: "none" } });
await client.createSession({ agent: "assistant", message: "Where is order A-1001?" });
```

* `Agent({ id, name?, description?, metadata? })` takes identity only. `id` is
  the agent's name once published, the one sessions name; `name` is the label
  Studio shows.
* `.instructions()` tells the model what to do. See [Instructions](instructions.md).
* `.mcp()` declares remote MCP servers, whose tools the model calls as
  `<server>__<tool>`. See [MCP](mcp.md) and [Tools](tools.md).
* `client.agents.publish({ agent, runtime })` publishes the agent's next
  version, with the runtime section it runs in. Sessions open on it from then
  on.

The `@nylorun/agents` builder is one way to write an agent; an
[agent folder](agent-manifests.md) of Markdown and JSON is the other, and both
publish the same agent manifest. The Runtime runs the agent from its manifest
and never calls your code during a session.

`.model("<provider>/<model>")` names the model the agent runs on, as `model:`
in `AGENT.md` does; on a subagent, the model its calls use. Left out, the
Tenant chooses it, and a subagent runs on its parent's. See
[Models](../run/models.md).

## The builder's methods

| Method                                   | Adds                                                                                                                                   | Page                                     |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `.instructions(...text)`                 | Instruction strings, in order.                                                                                                         | [Instructions](instructions.md)          |
| `.mcp({ name: server })`                 | Remote MCP servers (`streamable-http` or `sse`), by name.                                                                              | [MCP](mcp.md)                            |
| `.skills(directory)`                     | An Agent Skills catalog folder.                                                                                                        | [Skills](skills.md)                      |
| `.plugin(directory)`                     | An Agent Plugin package: its skills and MCP servers.                                                                                   | [Plugins](plugins.md)                    |
| `.subagents(...agents)`                  | Agents, and flows, the model may call as tools.                                                                                        | [Subagents](subagents.md)                |
| `.output(schema)`                        | A structured answer: Zod, Standard Schema, `defineSchema()` or JSON Schema.                                                            | [Details](#details)                      |
| `.requires({ sandbox?, secrets? })`      | What the agent needs of its runtime section.                                                                                           | [Requires](#requires)                    |
| `.pipe()`, `.switch()`, `.parallel()`, `.map()`, `.loop()`, `.input()` | Make the agent a flow, which another agent calls as a tool.                                              | [Flows](flows.md)                        |
| `.withId(id)`                            | A new stage id for an agent used in a flow.                                                                                            | [Flows](flows.md)                        |
| `.tools(...tools)`                       | Tools with code of your own (`tool({ run })`). They run only in the local engine: `client.agents.publish` refuses them. See [Tools](tools.md). |                          |
| `.build()`                               | The assembled agent. See [Details](#details).                                                                                          |                                          |

The builder's rules:

* **One method per thing.** Instructions, MCP servers, skills, plugins and
  subagents each have their own method.
* **List methods accumulate.** `.instructions()`, `.mcp()`, `.skills()`,
  `.plugin()` and `.subagents()` add to what is there, and each takes several
  items at once.
* **Single values are set once.** `.output()` and `.requires()` fail the build
  with `agent.single-value` when called twice.
* **Every call returns a new builder.** The original is unchanged, so a shared
  base agent can be extended in several ways.

`.skills()` and `.plugin()` read files, so they are on the `Agent` from
`@nylorun/agents`. `@nylorun/agents/define` exports the same builder without
them.

There is no `http()`: an HTTP tool is not supported. Serve the operation from
a remote MCP server and declare it with `.mcp()`. Memory and triggers are not
in this release; see [Agent memory](../run/memory.md) and
[Triggers](../run/triggers.md).

## Reuse

To give several agents the same servers and instructions, write a function
that adds them:

<!-- doc-test: typescript -->
```ts
import { Agent, type AgentBuilder } from "@nylorun/agents";

const BILLING = "Ask for an order number before you call billing__refund_order.";

const billing = (agent: AgentBuilder) =>
  agent
    .mcp({ billing: { type: "streamable-http", url: "https://billing.example.com/mcp" } })
    .instructions(BILLING);

export const support = billing(
  Agent({ id: "support", name: "Support" }).instructions("Answer order questions."),
);
```

The result is one agent: the function's servers and instructions sit beside
the agent's own. A bundle you share with other projects is an
[Agent Plugin](plugins.md), added with `.plugin()`.

## Skills, plugins, subagents

<!-- doc-test: typescript -->
```ts
import { Agent } from "@nylorun/agents";

const researcher = Agent({
  id: "researcher",
  description: "Investigates an order's history. Give it one question about one order.",
})
  .instructions("Investigate one question about one order with the orders tools.")
  .mcp({ orders: { type: "streamable-http", url: "https://orders.example.com/mcp" } });

export const assistant = Agent({ id: "assistant" })
  .instructions("Delegate research that needs more than two lookups to researcher.")
  .skills("./assistant-skills")
  .plugin("./plugins/github")
  .subagents(researcher);
```

A subagent needs a `description`: the model reads it to decide when to call
it. A flow is a subagent too: `Agent({ id, description }).pipe(a, b)` passed to
`.subagents()`, which the Runtime runs in a session of its own, linked to the
call. A flow is refused as the agent you publish (`400 manifest_is_flow`).
Limits and `subagent.*` events are on [Subagents](subagents.md); stages are
on [Flows](flows.md).

Skills need a sandbox: publish an agent with skills with `runtime: { kind:
"pod" }`. See [Skills](skills.md).

## Publish it

An agent runs once it is published with the runtime section it needs:

<!-- doc-test: typescript -->
```ts
import { Agent, createClient } from "@nylorun/agents";

const analyst = Agent({ id: "analyst", description: "Analyses the data you send." })
  .instructions("Analyse the files in /workspace with Python, and report what you find.");

const client = await createClient();
const { manifest, unchanged } = await client.agents.publish({
  agent: analyst,
  runtime: { kind: "pod", network: { allowedHosts: ["pypi.org", "files.pythonhosted.org"] } },
});
console.log(`analyst v${manifest.version}`, unchanged ? "(unchanged)" : "");

const session = await client.createSession({ agent: "analyst", message: "Summarize sales.csv." });
console.log(session.id);
```

`publish` takes the agent and, optionally:

| Option        | Default                    | Meaning                                                                                                          |
| ------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `runtime`     | None: kind `none`          | The [runtime section](agent-manifests.md#runtimejson): `kind` `pod` or `none`, `image`, `network`, `secrets`, `setup`, `files`, … |
| `name`        | The agent's `id`           | The name it is published under.                                                                                  |
| `description` | The agent's `description`  |                                                                                                                  |
| `metadata`    | The agent's `metadata`     |                                                                                                                  |
| `harness`     | `nylorun`                  | The harness that runs the loop (`harness.id`). See [Harness](harness.md).                                       |
| `loop`        | None                       | The harness's own settings (`harness.loop`), such as `compaction`. See [Loop settings](agent-manifests.md#loop-settings). |

A second argument takes `ifMatch`, the version you read (`0` for a new agent):
a publish over a newer one is `412 manifest_changed`.

A publish that changes nothing answers the latest version with
`unchanged: true`. Each other publish is a new version. A session keeps the
version it opened on, so a new version reaches new sessions only; name a
version with `name@n` to pin one. See [Agents](../run/agents.md).

`publish` refuses, before it sends anything:

* a tool that runs your code (`tool({ run })` in `.tools()`): "runs your code,
  but the Runtime runs agents from their manifests alone. Serve it from a
  remote MCP server";
* `approval` on a tool or server: approvals are the Tenant's
  [tool policy](../run/tool-policy.md);
* `kind: "virtual"` (`virtual_sandbox_removed`);
* memory and triggers (`builtin_unavailable`), not in this release;
* a runtime section that misses the agent's [requires](#requires)
  (`ManifestGapsError`).

The Runtime refuses an agent whose sections do not fit, such as skills on kind
`none`, with `422 manifest_inconsistent`.

`client.agents.publish` also takes an agent manifest document, v8 or v9, as
JSON; see [Agent manifest JSON](agent-manifests.md#agent-manifest-json).

## Check before you publish

A plan makes every check of a publish and publishes nothing:

<!-- doc-test: typescript -->
```ts
import { Agent, createClient } from "@nylorun/agents";

const assistant = Agent({ id: "assistant" }).instructions("Answer briefly.");

const client = await createClient();
const plan = await client.agents.plan({ agent: assistant, runtime: { kind: "none" } });
if (plan.errors.length > 0) throw new Error(plan.errors.join("\n"));
console.log(`v${plan.from ?? 0} -> v${plan.to}`, plan.unchanged, plan.changes, plan.warnings);
```

It answers the version a publish would move from and to (`from`, `to`,
`unchanged`), each change by section and path, `errors` (the gaps between the
sections and the SDK's own refusals included) and `warnings`. The skill files
are still uploaded, since the Runtime stores files by content. For an agent
folder, `nylorun apply <dir> --dry-run` does the same.

## Requires

`.requires({ sandbox, secrets })` states what the agent needs of the runtime
section it is published with: a sandbox (`"any"` or `"pod"`, both meaning
`kind: "pod"`), and the secret slots its skills' scripts read. It never
reaches the Runtime: the SDK checks it before a publish and sends nothing when
it does not fit (`ManifestGapsError`), naming each gap, such as
`requires.sandbox "pod" needs runtime.kind "pod"; the runtime is "none"`.

## Convert to a folder

```sh
npx nylorun export --folder assistant
```

`export --folder` writes a published agent out as an agent folder (its latest
version, or `assistant@3`) to `./assistant`, says whether the folder compiles
back to the same manifest, and notes what it writes differently: a skill's
files are not in a manifest, so copy them in. It writes over no file.
`folderOfManifest(manifest)` from `@nylorun/agents` is the same converter, and
returns `{ files, exact, notes }`. See
[Convert](agent-manifests.md#convert).

## Details

`.build()` returns the assembled agent. It is optional: `publish` and
`.subagents()` take the builder too. Invalid schemas or duplicate names raise
`AgentBuildError` with one diagnostic per problem.

* `description` is required when this agent is used as a subagent.
* `.output(schema)` validates the completed output and types it.
* `JSON.stringify(agent)` is the agent's loop manifest:
  `manifestSchemaVersion: 7` for a manifest driven by a model loop, or a
  workflow manifest (`workflowSchemaVersion: 3`) for one driven by a flow. A
  publish turns it into the manifest's `harness` section, and the harness runs
  it in that shape.
* `session.manifest()` returns `{ sessionId, definition: { name, version },
  manifestHash, manifest }` for a session, where `definition` is the agent
  version it pinned and `manifest` the loop manifest its harness runs.
* `Agent.from(json, implementations)` rebuilds an agent from a loop manifest.
  It checks the manifest with the Runtime's own schema and refuses unknown
  fields or invalid names with `agent.build-failed`, each message prefixed
  with its path (`tools.0.name: …`).
* `harnessSectionOf(loopManifest)` returns the harness section a publish makes
  of a built agent, and `sectionGaps({ harness, runtime })` lists, as
  messages, the gaps between two sections that a publish refuses. Both are
  exported from `@nylorun/agents`.

> [!NOTE]
> **Keep secrets out of the agent**
>
> The manifest is readable by anyone with `agents:read`. Do not put API keys
> or tokens in instructions, URLs or headers. A server's credential is a
> secret of the session, bound to the server's URL. See
> [MCP](mcp.md#credentials) and [Secrets and credentials](../run/credentials.md).

## Names

An MCP server's name, and a subagent's, match `^[A-Za-z0-9_-]{1,64}$`:
letters, digits, `_` and `-`, up to 64 characters, which every model provider
accepts. A publish is refused naming any other. An MCP server's own tool names
need no change; our harness shows them to the model as `server__tool`. See
[MCP](mcp.md).

* A subagent's name may not contain `__`, which names an MCP server's tools
  (`tool.invalid-name`).
* Names are unique within each kind, a plugin's included: subagents among
  subagents (`tool.duplicate-name`), skills among skills
  (`skill.duplicate-name`), and servers among servers
  (`mcp.duplicate-server`).

The build fails on each with that diagnostic, and the Runtime refuses such a
manifest.

The harness adds tools of its own to each session, and a turn fails with
`agent.build-failed`, naming the tool, when one of the agent's subagents
shares a name with one of them. For an agent built in TypeScript, our harness
adds:

| Tools                                                            | When                                                                          |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `bash`, `read`, `write`, `edit`, `grep`, `glob`                  | The runtime section has a sandbox (kind `pod`).                               |
| `share_file`, `read_result`                                      | Always ([Files](../run/files.md)).                                            |
| `read_input`                                                     | Without a sandbox (with one, inputs are at `/workspace/inputs`).              |
| `load_skill`, `read_skill_resource`                              | The agent has skills (`read_skill_resource` when a skill has other files).    |
| `tool_search`, `tool_call`                                       | The session's MCP tools are [deferred](mcp.md#deferred-tools).                |

An [agent folder](agent-manifests.md#the-runtimes-plugins) can instead name
the Runtime's plugins it uses, whose tools the model reads as `nylorun__<tool>`.

## Next step

- [MCP](mcp.md): Give the agent tools from a remote MCP server.
- [Sessions](../run/sessions.md): Open a session and send input.
