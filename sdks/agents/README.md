# @nylorun/agents

Runtime API client package: definition authoring and a session client. The Tenant's
settings, models, credential coverage, signing keys and application keys are the Management
API's, through [`@nylorun/admin`](../admin/README.md). Depends only on `@nylorun/core` among Nylorun
packages. A developer application's production tree should contain only this
package and `@nylorun/core` from Nylorun.

## Application entry: publish your agents

```ts
// src/main.ts
import { createClient } from "@nylorun/agents";
import { agents } from "../agents/index.js";

const client = await createClient();
for (const agent of agents) await client.agents.publish({ agent, runtime: { kind: "pod" } });
// A workspace per person: its disk and its vault's credentials; sessions run in it.
await client.workspaces.put(`users/${user.id}/support`, { owner: user.id });
const session = await client.createSession({
  id: `support-${user.id}`, // ids are the app's: no session is special
  agent: "support", // its latest version, kept for the session's life; "support@3" pins one
  workspace: `users/${user.id}/support`,
  ownerUserId: user.id,
});
```

The Runtime runs each agent entirely from its published version (its **agent manifest**) and the
files published with it (skills), so a session needs nothing from your process. Your services
are reached as tools of remote MCP servers ([Tools from your services](#tools-from-your-services)).
`agents.publish({ agent, runtime })` makes the manifest's harness section from the built agent,
names it after the agent's id (or `name`) and puts the runtime section beside it
([Agents, workspaces and sessions](#agents-workspaces-and-sessions)).
It refuses, before sending anything, an agent with a tool that would run your code
(`tool({ run })`), a flow with a tool stage, or an HTTP tool: serve it from a remote MCP
server. `tool({ run })` still runs in the local engine (`@nylorun/harness/run`).

`createClient()` finds the Runtime through the two `NYLORUN_*` variables or the Project link
that `npx nylorun start` writes; with neither, it fails with `connection_missing` and names
those steps. Action endpoints (`createActionHandler`), and before them `connectAgents` and
executors, were removed; see [migration notes](../../docs/upgrading/migration.md#action-endpoints-are-removed).

## Tools from your services

The Runtime reaches your services through remote MCP servers: serve an operation as a tool of a
Streamable HTTP (or SSE) MCP server, and declare the server. No code of yours runs during the
session.

<!-- doc-test: typescript -->
```ts
import { Agent } from "@nylorun/agents";

export const support = Agent({ id: "support" })
  .instructions("Refund orders when the customer asks.")
  .mcp({
    billing: {
      type: "streamable-http",
      url: "https://billing.example.com/mcp",
    },
  });
```

The model knows each of the server's tools as `server__tool` (`billing__refund_order`); see the
`.mcp(...)` notes under [Connection resolution](#connection-resolution) for credentials,
previews and per-tool settings. A
skill may also call an API from the session's sandbox.

HTTP tools are no longer supported: `http()` is gone, and `agents.publish` (and the Runtime,
with `400 http_tools_removed`) refuses a manifest with a tool that has `http`, a flow's HTTP stage
or a Loop's HTTP verifier ([migration notes](../../docs/upgrading/migration.md#http-tools-removed)).
A manifest version saved with one still reads, and its sessions' calls of it fail with
`tool.unavailable`.

**How tool calls are delivered.** Each MCP tool call the model decides is sent at least once,
and every send carries the same key, `_meta["nylorun/idempotency-key"]` on the `tools/call`. A
crash, a restart or a lost connection to the gateway sends the call again with that key, up to 3
sends; after that the model gets `tool.interrupted` ("may have run") and decides. A tool that
honors the key runs once; one that ignores it may act twice, and `attempts` above 1 in
`tool.completed` and in `session.toolCalls()` marks where. Both also say where each call ran
(`kind`: `mcp`, `sandbox`, `runtime` for the Runtime's own tools, or `harness`; `http` for a
call made before HTTP tools were removed), its `server`, the `skill` it ran and the `plugin` that
brought its server or skill. A sandbox command (`bash`, `write` and the rest) is never run twice
by the Runtime: a crash fails it to the model as `tool.interrupted`. When the model decides the
same call again, in a later turn say, that is a new call with a new key: put a business key (an
order or charge id) in the tool's input schema to refuse it too.

Whether a call waits for a person is not the tool's to say: it is the Tenant's
[tool policy](#tool-policy).

## Tool policy

Which MCP tool calls run, wait for a person, or are refused is the
Tenant's tool policy, set by the operator on the Management API with a
management key (`PUT /v1/tenant/tool-policy`, `admin.toolPolicy.put()` in
`@nylorun/admin`). The Runtime applies it to every call of every harness as it
journals the call, before anything is sent, and its Tool Gate runs only a call
the journal holds running, so a harness cannot skip it.

<!-- doc-test: tool-policy -->
<!-- doc-test: typescript -->
```ts
import { createAdmin } from "@nylorun/admin";

await createAdmin().toolPolicy.put({
  rules: [
    { effect: "ask", server: "billing", tool: "refund_order", reason: "Refunds need a person" },
    { effect: "deny", server: "billing", tool: "refund_order", when: { amount: { gt: 10_000 } } },
    { effect: "ask", server: "github", tool: "delete_*" },
  ],
});
```

A rule matches a call when every selector it sets matches: `tool` (the tool's
own name: an MCP tool's name on its server, such as `delete_file`; `*` matches any
run of characters), `server` (an MCP server's name), `kind` (`mcp`, or `runtime`;
a rule of kind `http` still reads and matches no call), `agent` (the agent that calls it) and
`when` (fields of the call's input by dotted path, each tested with `equals`,
`in`, `gt`, `gte`, `lt`, `lte` or `matches`). The strictest matching rule
decides, and a call no rule matches runs. Name an MCP tool by `server` and
`tool`, never by the name the model calls it by (`github__delete_file`): a
harness chooses that name, and a `tool` with `__` in it is refused (`400`).

- `deny`: the call is never sent; the model gets `tool.denied` with the rule's
  `reason`.
- `ask`: the turn pauses (`turn.paused`, with the tool, its input and the
  reason). `session.approve(interactionId, true)` sends that exact call;
  `false` fails it to the model as `tool.denied`, unsent (pass
  `{ idempotencyKey }` as a third argument to retry an answer safely). Nothing holds a
  process while it waits, so an approval can wait a day, or a Runtime restart.
  Studio shows an approval card; AG-UI ends the run with a `tool_approval`
  interrupt.
- `allow`: it runs.

Sandbox tools never cross the gate: their network side is egress policy. A
manifest no longer sets `approval` (the Runtime and `agents.publish` refuse it); a
session pinned to a manifest saved with `approval: "always"` keeps it, as an
ask, until it ends.

## Connection resolution

`resolveConnection` / `createClient()`:

1. Explicit `{ url, key }`
2. Environment — if `NYLORUN_RUNTIME_URL` or `NYLORUN_SERVER_KEY` is set, both
   must be present
3. Project link — `.nylorun/link.json` + `credentials.json` (the application
   key), written by `npx nylorun start`, in the nearest directory with
   `.nylorun/` from `cwd` upwards (never the home directory or above it, whose
   `.nylorun/` is the Nylorun home). A link from an older nylorun
   (format 0 to 2), a link without credentials, or a file that does not
   validate fails with `connection_missing`: run `npx nylorun start` in the
   project again. The Project files are read by `@nylorun/core/project`, as
   `@nylorun/admin` and `nylorun` read them.

Sources never mix. Partial environment fails with `connection_missing`. A
Runtime serves one Tenant, so nothing names it: the `tenant` option is gone
(protocol 5), and `NYLORUN_TENANT`, which picks a local Tenant for `nylorun`,
is ignored.

```ts
import { Agent, createClient } from "@nylorun/agents";

const assistant = Agent({ id: "assistant", name: "Assistant" })
  .instructions("Use the available tools.")
  .mcp({ items: { type: "streamable-http", url: "https://items.example.com/mcp" } });

// Explicit Runtime API client (options or env / link via createClient()).
const client = createClient({
  url: process.env.NYLORUN_RUNTIME_URL,
  key: process.env.NYLORUN_SERVER_KEY,
});
await client.agents.publish({ agent: assistant });
const session = await client.createSession({
  agent: "assistant", // in a workspace of its own
  ownerUserId: authenticatedUser.id,
});
await session.input("Look up item 123", { idempotencyKey: requestId });
const history = await session.history();
```

Every request sets `Nylorun-Protocol` (19) and no `Nylorun-Tenant`: the Runtime
serves one Tenant. Before the first authenticated
request, `Transport` fetches `/health` once, checks protocol compatibility, and
throws `IncompatibleRuntimeError` / `incompatible_host` when the Host range or
required features do not match. Re-exports include `PROTOCOL_FEATURES`,
`ERROR_CODES` and `compareVersions`.

Load Agent Skills from a local catalog folder with `.skills(path)`:

```ts
import { Agent } from "@nylorun/agents";

const assistant = Agent({ id: "assistant", name: "Order assistant" })
  .instructions("Use lookup_order for orders.")
  .tools(lookupOrder)
  .skills("./assistant-skills");
```

Each subdirectory under the catalog must contain a `SKILL.md` with YAML frontmatter (`name`, `description`) per [Agent Skills](https://agentskills.io/home). Its `secrets` (`secrets: [GH_TOKEN]`, environment variable names) are the skill's `secrets` in the harness section: the `runtime.secrets` slots its scripts read, of type `environment_secret` or `environment_variable`; a skill whose `secrets` is not such a list is skipped with a warning. `secrets` is not an Agent Skills key, so it is deprecated in `SKILL.md` (still read, with a `DeprecationWarning`): an agent folder lists a skill's secrets in `AGENT.md`'s skills block (`skills: { <name>: { secrets: [GH_TOKEN] } }`). Every file of a skill's folder, binary included (not `.git/`, `node_modules/`, OS files like `.DS_Store`, or `.env` and `.env.*` files, which hold secrets), is part of the definition: the manifest names each one by path and SHA-256 (`skills.<name>.files`). A skill's files may hold together at most the Tenant's skill limit (`PUT /v1/tenant/skills`, default 2 GiB); no file and no count of files has a limit of its own, and a manifest's runtime section may set a lower limit for its sessions (`runtime.limits.skills.totalBytes`). Skills need a sandbox: the runtime section's kind is `pod`, which the Runtime checks when the agent is published. `agents.publish` uploads the files the Runtime does not hold (`client.files`, `PUT /v1/files/sha256:<hex>`) before it publishes the version, which the Runtime refuses while it names a file it lacks (`400 definition_files_missing`) or a skill past the Tenant's limit (`413 limit_exceeded`). `read_skill_resource` reads files of up to 10 MiB into the model's context; a larger one is used in the sandbox.

The Runtime serves the skills itself, with no call to your process. When our harness runs a turn, it adds the skill catalog to the instructions and two tools: `load_skill` returns a skill's `SKILL.md` body and the paths of its other files, and `read_skill_resource` returns a text file. A session with a sandbox also has each skill's files read-only under `/skills/<name>@<hash>/`, so the model can run a skill's scripts with `bash`.

Declare MCP servers with `.mcp(...)` (same map shape as agent-plugins `mcpServers`):

```ts
import { Agent } from "@nylorun/agents";

const assistant = Agent({ id: "assistant", name: "Assistant" })
  .instructions("Use the available tools.")
  .mcp({
    github: { type: "streamable-http", url: "https://mcp.example.com/github" },
  });
```

Each key names a server; its `name` defaults to the key and, when given, must equal it. Repeated `.mcp()` calls add servers to the manifest's `mcpServers`. Nylorun accepts remote servers only: `streamable-http` and `sse` ([Agent Plugins MCP servers](https://agent-plugins.org/plugin-authors/mcp-servers)); a `stdio` server is refused, so run it behind an HTTP transport and declare its URL. Attach an Agent Plugin package with `.plugin(path)`: its skills and remote MCP servers join the agent's `skills` and `mcpServers`, each labelled `plugin: { name, version }` from its `plugin.json`. The package is read as [Agent Plugins 1.0.0](https://agent-plugins.org) says, by the checks the agent folder compiler applies to `plugins/<name>/` (`checkAgentPluginManifest` and `checkAgentPluginMcp` of `@nylorun/core/define`). Only `plugin.json` throws (`PluginError`): it needs `"$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json"`, a valid `name` and fields of the right types. Everything else is a process warning (`NylorunPluginWarning`) and the rest loads: an `mcp.json` without the 1.0.0 `$schema` (`https://agent-plugins.org/schemas/1.0.0/mcp.schema.json`) leaves the plugin without servers; a server that is not valid, a `stdio` server and Claude Code's `"type": "http"` are skipped; an `sse` server loads with a deprecation warning; a skill that does not conform to Agent Skills is skipped. Servers are read from the root `mcp.json` only, and their URL and headers are sent as written, with no placeholder expanded. Tool names, skill names and server names are each unique within their kind; a tool, a skill and a server may share a name, since a server's tools are called `<server>__<tool>`.

Set a server's tools one by one with `tools`, keyed by the server's own tool names, `"*"` for the rest: `{ "*": { enabled: false }, search_issues: { enabled: true }, create_issue: { enabled: true } }` is an allowlist (whether a call waits for a person is the [tool policy](#tool-policy)). When an agent's MCP tools would fill more than a tenth of the model's context window, the Runtime defers them: the model finds them with `tool_search` and runs them with `tool_call`. `deferred: true` or `false`, on a tool or on the server, decides instead.

A manifest never carries a server's credential, and its `headers` hold no secret. A server may name the runtime section's secret slot it authenticates with (`credential`: a `bearer` or `headers` slot bound to its URL, checked when the agent is published), and you write the credential into each workspace's vault (a token or a header map, or a gateway's key with `via`, its tool prefix (`toolPrefix`) and an identity header for servers that need each person's sign-in, with `client.workspaces.secrets.put`); the sessions in that workspace use it: [Docker Compose reference](../../docs/self-hosting/docker-compose.md#mcp-servers), which also shows `nylorun tenant mcp inspect` for listing a server's tools first. `admin.coverage({ agent, workspace })` in `@nylorun/admin` says which credential each server of an agent version would get from a workspace's vault ([Checking an agent's credentials](../../docs/self-hosting/docker-compose.md#checking-an-agents-credentials)). The model knows each tool as `server__tool`, with characters outside `[A-Za-z0-9_-]` replaced by `_`; a failed call reaches it with a code (`credential_rejected` on a `401`, `mcp.unreachable`, …), and a result past 32 KiB, or an image, becomes an artifact of the session that it reads with `read_artifact`.

## Agents, workspaces and sessions

<a id="agent-manifests-and-agents"></a>An **agent** (protocol 19) is a named, versioned definition, its **agent manifest** (v8): one document with two sections, `harness`, what runs inside the agent loop (the harness's `id`, `instructions`, `tools`, `skills`, `mcpServers`, `plugins`, `outputSchema` and the harness's own `loop` settings; or a flow, `kind: "workflow"`), and `runtime`, what the Runtime provides around it (`kind`, `image`, `network`, `setup`, `files`, `limits`, `lifecycle` and its secret slots, `secrets`). The Runtime checks the two against each other when a version is published and refuses every gap at once (`422 manifest_inconsistent`, `details.gaps`): a custom harness off a pod, a `credential` or a skill's `secrets` that is no declared slot of the right type, skills on a runtime without a sandbox. A version without `runtime` runs with no sandbox (kind `none`).

A **workspace** is where sessions run: an id you choose (`users/alice/analyst`) or one the Runtime makes (`ws_…`), `metadata`, one vault, a sandbox with its `/workspace` disk, and `keep`. It names no agent. A **session** names the agent it runs, `"analyst"` (its latest version when the session opens) or `"analyst@3"`, and keeps that version for its life; it runs in the workspace it names, or in a workspace of its own (`keep: false`, deleted with its last session). No session is special: creating a workspace opens none, and the app picks session ids. Whether a workspace serves one person or a project is your app's choice:

```ts
// An agent, from a built agent and the runtime section to run it in.
const definition = {
  agent: analyst, // named after its id, "analyst"
  runtime: {
    kind: "pod" as const,
    image: "python:3.13-slim",
    network: { allowedHosts: ["pypi.org", "files.pythonhosted.org", "api.github.com"] },
    setup: [{ command: "pip install pandas" }],
    secrets: { GH_TOKEN: { type: "environment_secret" as const, allowedHosts: ["api.github.com"], required: true } },
  },
};
const plan = await client.agents.plan(definition); // from → to, changes, warnings, errors
await client.agents.publish(definition, { ifMatch: plan.from ?? 0 }); // 412 manifest_changed if it moved

// One workspace per person: get-or-create by id, write its secrets, open sessions in it.
await client.workspaces.put("users/alice/analyst", { owner: "alice", metadata: { team: "data" } });
await client.workspaces.secrets.put("users/alice/analyst", "GH_TOKEN", { value: process.env.ALICE_GITHUB_TOKEN! });
const session = await client.createSession({
  id: "alice-q3",
  agent: "analyst",
  workspace: "users/alice/analyst",
  ownerUserId: "alice",
  message: "Summarise the Q3 issues.", // optional: sent once the session exists, starting its first turn
});
```

`agents.publish(input, { ifMatch, requestId })` and `plan(input, { ifMatch })` (a dry run that publishes nothing) take a v8 document, what `composeManifest` read, or `{ agent, runtime?, harness?, loop?, name?, description?, metadata? }`: the SDK makes the harness section from the built agent or flow (`harnessSectionOf`, exported for code that builds a manifest itself, with its skills' `secrets`; `harness` is the harness's id) and names the agent after the built agent's id. It refuses before sending what the Runtime does not publish (`400 builtin_unavailable`): memory, `runtime.triggers` and `runtime.selfWake`. First it uploads every file the version names by hash that the Runtime does not hold: the agent's skills, a flow's agents' skills, and the runtime's files (`runtimeFiles(path, contents)` hashes a `files` entry; pass its `bytes` as `files`). `If-Match` is the version you read (`0` for a new agent). A publish that changes nothing answers the latest version, `unchanged`, and a publish moves no session. `get(name, version?)`, `list()`, `versions(name)` (with how many sessions pinned each, `agents`) and `delete(name)` (refused while a session pins a version: `409 agent_in_use`) read and remove them.

### Agent folders: `packFolder`, `checkFolder`, `publishFolder`

An agent is best written as a folder of Markdown and JSON: `AGENT.md` with `name`, `description` and the instructions, and beside it `mcp.json`, `runtime.json`, `skills/` and `files/` as it needs them. `agents/<id>.md` holds a subagent in `agent-folder/4` (each offered to the agent as a tool, drawing on the folder's tools, skills and servers), or `agents/<id>/` in older formats, `flow.json` makes the folder a flow whose stages name those agents by id, and `plugins/<name>/` vendors an Agent Plugin; [the CLI's README](../../cli/nylorun/README.md#agents-apply) shows each. `packFolder(dir)` (Node only) lists every file with its size and SHA-256, skipping `.git`, `node_modules` and what the folder's `.nyloignore` names (gitignore rules, `ignoreMatcher`), and resolves `"extends"` in `runtime.json` (the packed file is the merge, the folder's own keys winning); `checkFolder(folder)` compiles it offline with the Runtime's compiler (`@nylorun/core/folder`) and returns `{ manifest?, diagnostics, compiler }`, each diagnostic with its file, line and column (`diagnosticLine` formats one). `agents.publishFolder(folder, { ifMatch })` and `planFolder` compile it first, refuse one that does not compile (`FolderInvalidError`), upload the files the Runtime lacks and send the folder by hash; the Runtime keeps it as the version's source, which `source(name, version)` and `sourceFile(name, version, path)` read back, and `sourceDiff(name, from, to)` compares two versions' sources: the files added, removed and changed, by hash. `folderOfManifest(manifest)` goes the other way: the folder that compiles back to a published version (what `nylorun export --folder` writes).

<!-- doc-test: typescript -->
```ts
import { createClient, packFolder } from "@nylorun/agents";

const client = await createClient();
const plan = await client.agents.planFolder(await packFolder("agents/triage"));
console.log(plan.manifest, plan.diagnostics); // the compiled manifest, and e.g. the derived GITHUB_TOKEN slot
await client.agents.publishFolder(await packFolder("agents/triage"), { ifMatch: plan.from ?? 0 });
```

### Three files: `composeManifest` (deprecated)

The three-file form is deprecated in favour of agent folders: `composeManifest` and `nylorun apply` still read it, and warn, and `npx nylorun migrate folder <dir>` writes the agent folder of a three-file folder, with its skills, offline. A folder's `runtime.json` shares a runtime between agents with `"extends"`.

A manifest can be authored as three files, so a runtime is shared by many agents and skills stay folders. `composeManifest(dir)` (Node only) reads `<dir>/agent.manifest.json` and the files it names, each path relative to the file that names it, and returns `{ manifest, files, gaps, warnings }`; `agents.publish` takes it is and uploads `files`. `npx nylorun apply <dir>` does the same from the command line.

```jsonc
// agents/triage/agent.manifest.json
{ "manifestSchemaVersion": 8, "name": "triage", "harness": "./harness.manifest.json", "runtime": "../../shared/runtime.manifest.json" }

// agents/triage/harness.manifest.json
{
  "instructions": ["Triage each new issue."],
  "skills": "./skills",                      // each subfolder with a SKILL.md is a skill; its secrets, the frontmatter's
  "mcpServers": "./mcp.json",                // the Agent Plugins format
  "plugins": ["../../plugins/github"],       // folded in as .plugin() folds it
  "credentials": { "linear": "linear" },     // MCP server → runtime.secrets slot
  "requires": { "sandbox": "any", "secrets": ["GH_TOKEN"] } // checked here only
}

// shared/runtime.manifest.json
{
  "kind": "pod",
  "files": [{ "path": "/workspace/kit", "from": "./kit" }], // a folder, uploaded by hash
  "secrets": {
    "GH_TOKEN": { "type": "environment_secret", "allowedHosts": ["api.github.com"] },
    "linear": { "type": "bearer", "url": "https://mcp.linear.app/mcp" }
  }
}
```

```ts
import { composeManifest, createClient } from "@nylorun/agents";

const composed = await composeManifest("agents/triage");
if (composed.gaps.length > 0) throw new Error(composed.gaps.join("\n"));
await client.agents.publish(composed);
```

`gaps` names where the runtime misses the harness file's `requires` (`sandbox: "any"` and `"pod"` need kind `pod`; each of `secrets` a declared slot) and the gaps the Runtime would refuse it for (`sectionGaps`). `requires`, `credentials` and every `$schema` stay out of the document; a `credentials` name that is no MCP server, or a file that does not validate, throws `ComposeError`. JSON Schemas for editors: `@nylorun/core/schemas/agent-manifest.json`, `harness-manifest.json` and `runtime-manifest.json`.

### Workspaces

<a id="agents"></a>With a sandbox (kind `pod`), the model gets `bash`, `read`, `write`, `edit`, `grep` and `glob` on the workspace's persistent `/workspace`. These tools run in the Runtime, not in your process. Every sandbox is a pod on Kubernetes: it runs `image` with its own volume (`storage`) once the Tenant has sandbox pods (`nylorun local sandbox enable`). Kind `none` has a vault and no sandbox, for agents that use only remote MCP servers. Kind `virtual`, an emulated shell in the Runtime's harness, was removed: `agents.publish` refuses it, and the Runtime answers `virtual_sandbox_removed`.

A workspace's sandbox follows the version of the sessions that run in it. Sessions running at once in one workspace need the same sandbox settings (kind, image, resources, network, setup, files, harness): a session whose version differs while another's turn runs is `409 workspace_sandbox_mismatch`, with a `fix`. With no turn running, the workspace is pointed at the new version and keeps `/workspace`; a changed setup runs again on it. The Runtime checks the runtime section against the Tenant's limits (`GET`/`PUT /v1/tenant/sandbox`: a network ceiling, a resource maximum, the idle timeout; `/v1/tenant/artifacts` and `/v1/tenant/skills` for its `limits`). `lifecycle.idle` stops a pod after that long without a turn (at most the Tenant's). A workspace with `keep: false` is deleted, with its sessions, once unused for the Tenant's retention (`lifecycle.deleteAfter`, an operator setting); its view's `deleteAt` says when. Private networks, loopback, the host and cloud metadata endpoints are always blocked.

Secrets are write-only: `client.workspaces.secrets.put(id, name, secret)` creates or replaces one, and `list`, `get` and `delete` never return a value. For a slot the agents that run in the workspace declare (`runtime.secrets`), send only `{ value }` (or `{ headers }`): the type and binding come from the slot. A `bearer` or `headers` slot's value may carry this installation's routing (Host feature `secret-routing`): `via`, where its requests go (a gateway's endpoint, or the real URL of a tool the folder names by a fixed URL), which wins over the slot's `via`, and the gateway's `toolPrefix`, which needs a `via` and gives way to the slot's (a folder may name it in the slot, with or without a `via`). The slot's `url` still picks the credential, and `get` and `list` show the `via` and `toolPrefix` in force: `client.workspaces.secrets.put("bot", "WEB_KEY", { headers: { "x-litellm-api-key": key }, via: "http://localhost:4100/mcp/web" })`. Typed, an `environment_secret` (`{ value, allowedHosts, inject? }`) shows its name to commands as the sentinel `nylorun_managed`, and egress-gate sets its header on HTTPS requests to `allowedHosts` (pods only); an `environment_variable` (`{ value }`) is a plain variable; `bearer` (`{ url, value, via?, toolPrefix?, identity? }`) and `headers` (`{ url, headers, via?, toolPrefix?, identity? }`) are credentials for the MCP servers at `url`. A second secret for one host, or a second credential for one URL, is `409 credential_conflict` at the write ([Docker Compose reference](../../docs/self-hosting/docker-compose.md#credentials)).

Sessions in one workspace share its `/workspace` and run their turns at the same time (one turn per session); which sessions work on one disk, and when, is your app's call. Stop, reset, snapshot and restore wait until no turn runs (`409 workspace_busy`). With `owner` set, a session of another owner is `403 workspace_owner_mismatch` (a caller acting for a person gets the `404` of a missing workspace), checked when it opens and at every turn start. A workspace's view says what its sandbox runs (`kind`, `sandbox`, and `sandboxAgent`, the version it was last pointed at), its `keep` and `deleteAt`, its `state` (`working`, `sleeping`, `input_required`, `failing` or `paused`, `AGENT_STATES`) with the sessions behind it (`attention`) and its compute (`compute.state`). `client.workspaces.create({ metadata, keep, idempotencyKey })` makes one with a new `ws_…` id, `put(id, input)` gets or creates one by id, `patch(id, { metadata, keep, owner })` changes one, and `list({ metadata, keep, state })`, `page`, `get(id)`, `events(id, { types, since, until })` (its lifecycle, `workspace.*`, and `workspace.egress` for every connection its sandbox opens, naming the turns that were running), `stop(id)`, `reset(id)` and `delete(id)` (with every session in it and their history; `409 workspace_busy` while a turn runs) manage them. `npx nylorun workspaces` does the same from the command line. Acting for a person (`app.as(...)`), changing a workspace or its secrets needs `workspaces:write`, and publishing an agent `agents:publish`. A trusted issuer's token reaches the workspaces its issuer grants (the identity file's `workspaces` templates, exact ids or prefixes ending in `/*`) and those whose owner guard is its subject, checked at every turn start. The Tenant holds at most `limits.environments` of them (`PUT /v1/tenant/sandbox`, default 100).

Sessions are listed and deleted by agent, workspace, status and metadata: `client.listSessions({ agent, workspace, status, metadata })`, `client.sessions.page({ ... , limit, cursor })`, `session.delete()` (with its history, and its own workspace when it was the last session in it) and `client.deleteSessions({ metadata })`. A session's view (`session.inspect()`) carries `agent` (the name, version and hash it pinned), `workspace` and `metadata`.

A pod's disk can start prepared: the runtime's `files` are copied in (artifact versions, or files by hash), then `setup` runs its commands, once per new disk and before its first turn (a failed command fails the pod, and the next turn start runs the setup again). Between turns, `client.workspaces.snapshot(id)` keeps a version of the disk, `restore(id, version)` puts one back (a pod on a new volume seeded before its next turn), `put(newId, { from: { workspace: id, version: "latest" } })` starts a new workspace from it, and `versions(id)` and `deleteVersion(id, n)` manage them ([Docker Compose reference](../../docs/self-hosting/docker-compose.md#workspaces)):

```ts
const { version } = await client.workspaces.snapshot("projects/acme");
await client.workspaces.put("projects/acme-try", { from: { workspace: "projects/acme", version } });
```

## Subagents

Add an agent with `.subagents()` to let the model delegate to it:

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

The tool is named after the agent's `id` and takes `{ task: string }`; the agent's `description` (required) is what the parent's model reads to decide when to delegate. The child starts with a fresh context: it sees its own instructions and the task, nothing of the parent's conversation, and only its final text (or `outputSchema` result) comes back. It keeps its own tools, skills and MCP servers, saved with the parent, and shares the session's sandbox. Several delegation calls in one model response run in parallel. An empty answer, a failure (with the child's last text marked as evidence) or a cancelled child reaches the parent's model as a failed tool result, never as success. The Runtime emits `delegation.started` and `delegation.completed`; `session.history({ agent })` filters by `delegationId` (one child invocation) or by path such as `support/researcher` (every concurrent child that shares that path).

A [flow](#flow-agents) is a subagent too, and that is how a flow runs: `.subagents(researchFlow)` with a `description` like any other. Its manifest is inlined in the parent's, so it is saved with the parent. When the model calls it, the Runtime runs the flow itself in its own linked session (a fresh one per call, linked from the parent's with a `node.agent` event at `support/<flow id>`), its agents in theirs, and the flow's output comes back as the tool result; a failed flow is a failed tool result. Cancelling the parent cancels the flow. Flows run on the Runtime only, not in a local `run()`. An approval asked for inside the flow waits on the flow's own session.

Delegate when the parent should keep the answer. When a specialist should own the rest of the conversation, send the next message with a turn manifest that has the specialist's instructions instead. This version is one level deep and non-interactive: a delegated agent cannot use agents as tools, and cannot pause for input, an approval or a wait (keep those on the parent). In the local engine (`@nylorun/harness/run`), a delegated agent's `tool({ run })` tools start with empty `ctx.state`, can read `ctx.agent` (`{ id, path, delegationId }`), and fail with `delegation.interaction-unsupported` on `ctx.ask`, `ctx.approve`, `ctx.sleep` or `ctx.waitFor`. Delegation is not an approval boundary.

## Flow agents

An agent's body is a ReAct loop: the model decides. A flow is a tool such an agent calls,
whose manifest decides: built from stages, it is one of the agent's subagents
(`.subagents(flow)`, with a `description` the agent's model reads), saved with the agent, and
the Runtime runs it, in a session of its own linked to the call, when the model calls it with
`{ task }`. The flow's first stage gets the task, and the flow's output is the tool's result.
On the wire a flow is a workflow manifest v3 (`kind: "workflow"`, `workflowSchemaVersion: 3`)
that embeds the agents it runs, inlined in the agent's `harness.tools` entry, so one document
and one manifest hash cover the agent and its flow. A flow is never an agent's own definition:
`agents.publish` of a flow on its own is refused (`400 manifest_is_flow`, Host feature
`flows-as-tools`). A flow can also be written as an
[agent folder](#agent-folders-packfolder-checkfolder-publishfolder): the flow's folder is one of
the agent's subagents, `agents/<id>/`, whose `flow.json` holds the same node tree, naming the
agents of its own `agents/` by id, and the compiler embeds each agent where the manifest needs
it ([`examples/agents/repo-brief-folder/`](../../examples/agents/repo-brief-folder/) is the
Repo brief agent and its flow as a folder).

A flow passes data between its stages itself: the first stage gets the flow's input, and
every later stage gets the previous stage's output. So each agent returns, through its
`.output()` schema, what the next stage needs.

```ts
import { Agent, VerdictSchema } from "@nylorun/agents";
import { z } from "zod";

const planner = Agent({ id: "planner" })
  .instructions("Return { items: string[] }, one task each.")
  .output(z.object({ items: z.array(z.string()) }));

const coder = Agent({ id: "coder" })
  .instructions("Implement one task. Return { summary }.")
  .output(z.object({ summary: z.string() }));

const reviewer = Agent({ id: "reviewer" })
  .instructions("Pass the response when its summary says what changed.")
  .output(VerdictSchema);

const prWriter = Agent({ id: "pr-writer" })
  .instructions("Return the summaries you are given as { summaries }.")
  .output(z.object({ summaries: z.array(z.string()) }));

// Your CI's MCP server has the tool open_pr, which answers { url }.
const prOpener = Agent({ id: "pr-opener" })
  .instructions("Open a pull request with open_pr from the summaries you are given. Return { url }.")
  .mcp({ ci: { type: "streamable-http", url: "https://ci.example.com/mcp", credential: "github" } })
  .output(z.object({ url: z.string() }));

const implementFeature = Agent({
  id: "implement-feature",
  description: "Plans a feature, implements each task and opens the pull request. Give it the feature request as the task.",
})
  .pipe(planner)
  .map(Agent({ id: "code" }).loop(coder, { verify: reviewer, max: 2 }), { id: "implement" })
  .pipe(prWriter, prOpener);

// The agent the person talks to: it calls the flow.
export const shipFeature = Agent({ id: "ship-feature" })
  .instructions("Pass the feature the person asks for to implement-feature, then share the pull request's URL.")
  .subagents(implementFeature);

export const agents = [shipFeature];
```

The Tenant's [tool policy](#tool-policy) decides the tool calls of a flow's agents as it
decides any agent's: an `ask` rule on `open_pr` (server `ci`) pauses the turn of the agent that
calls it until a person approves the call, and the flow session's `pending()` lists the wait.

| Stage | Role |
| --- | --- |
| **`.pipe(a, b, …)`** | Run agents, tools or `flow()`s in order; each one's output is the next one's input |
| **`.switch({ ...cases, default? })`** | Run the case the previous output names: a string, or its `route` field |
| **`.parallel(branches)`** | Fixed named branches at once, same input; output is an object |
| **`.map(each)`** | Run `each` once per item of the previous output: an array, or its `items`; output is an array |
| **`.loop(body, { verify, max })`** | Run `body`, ask the verifier agent `verify`, run again with its feedback until it passes, at most `max` times |

Every stage takes `{ id }` to name it (`.loop` takes it beside `verify` and `max`).
`flow()` builds a sequence with no id for a case, branch, map item or loop body that
is more than one step. A verifier agent gets `{ task, response, iteration }` and returns
a verdict, `{ pass, feedback? }` (`VerdictSchema`), with feedback when it fails; the
verdict is recorded as a `loop.verified` event. An agent after the first stage also
sees the flow's input, as the original request, before its own input. Types flow from
each stage's `.output()` schema to the flow's output. `.step(x, { id })` is a
deprecated alias for `.pipe(x.withId(id))`.

A flow calls your services through its agents: a stage that needs a tool is an agent whose
remote MCP server has it, told what to call and to return the answer as its `.output()`. HTTP
stages and HTTP verifiers are no longer supported: `agents.publish` refuses a flow with a
tool stage that has `http` or a Loop whose `verify` is `{ http }` (`400 http_tools_removed`), and
a Loop is judged by a verifier agent, which may call your service through an MCP server.

Agents inside a flow keep their own sessions, linked from the flow's session and
named by the agent: its id (or `.withId("…")`), with `[i]` for each Map item and a
nested flow agent's id in front of its own agents'. Control stages add nothing, so
wrapping a step in `.loop()` or moving it between cases keeps its session. An agent
may appear once per flow; use it again under a new id with `writer.withId("final-writer")`
(`flow.duplicate-leaf`). A code tool stage (`.pipe(tool({ run }))`) runs only in the local
engine: the Runtime runs flows from their manifests alone, so `agents.publish` refuses a
flow with one. Use an agent stage whose MCP server has the tool instead.

A flow runs in its caller's workspace: the flow's session and every linked session in the flow
run in the workspace the calling session runs in, with its sandbox and vault; turns within one
flow do not block each other.
Other sessions in the same workspace share its sandbox. Call the sandbox
built-ins via `session.sandbox` (application).
Observe with `session.observe({ follow: true })` to merge linked agent streams;
a flow session's `pending()` lists waits across its tree. Studio renders the manifest tree and
live node status. Source examples, each an agent that calls its flow:
`examples/agents/{chain,switch,parallel,map,loop,ship-feature}/` (outside the
default release registry). Host contract:
[HOST_CONTRACT.md](../../harness/HOST_CONTRACT.md).

Use `session.observe({ cursor, signal })` for resumable canonical events (a connection that sends nothing, not even its 15-second keepalive, for `idleTimeoutMs`, default 45 s, is dropped and reopened from the last event's `Last-Event-ID`; `0` never times out. A stream whose connections end with no event and no keepalive `maxEmptyConnections` times in a row, default 5, throws `SSEStreamClosedError` with the cursor it was stuck at, rather than reconnecting from it forever; `0` never gives up), `session.inspect()` for waiting/uncertain state, and `approve`, `respond` or `cancel` to answer or stop a turn. `cancel` takes an idempotency key; `approve(interactionId, approved)` and `respond(interactionId, value)` make one of their own when given none, so give them a stable one (`{ idempotencyKey }`) when you may retry. Retry the same semantic command with the same key. `ownerUserId` must come from trusted server authentication. Application credentials are not browser credentials; browser applications need an authorized backend. Definition authoring is browser-bundleable.

Connection defaults follow `resolveConnection` (options → environment → Project
link). Agents do not hash the manifest; a session pins the agent version it names when it
opens, and the digest of the loop manifest made from it, and keeps them for its life. Model selection and model credentials belong to
the Tenant.

The Runtime sends a lost MCP tool call again with the same key, then fails it to the
model as `tool.interrupted` (see **How tool calls are delivered**).
In the local engine (`@nylorun/harness/run`), `tool({ run })` tools receive state, info,
identity, resume, signal, approval/response helpers and memoized `step`. Agent definitions
have no `.run()`; explicit
local execution is available through `@nylorun/harness/run`.

## AG-UI

The Runtime serves the Tenant's agents to any [AG-UI](https://docs.ag-ui.com)
client (`@ag-ui/client`'s `HttpAgent`, CopilotKit, a desktop renderer) at
`/v1/ag-ui/agents/{agent}` (optional feature `ag-ui-endpoint`), where `agent` is an agent's
name (`client.agents`), or `name@n` for a version. Each AG-UI thread is one session per person,
agent and thread, in a workspace of its own unless your server names one. There are two ways in:

- **From your own server**, with `@nylorun/agents/ag-ui` (below): your server
  signs people in and the handler forwards each request to the Runtime acting
  for that person. The browser never sees the Runtime.
- **From the page itself**, with `@ag-ui/client`'s `HttpAgent` and a `fetch`
  that sends your identity provider's token
  ([In the browser](#in-the-browser)). No chat traffic passes through your
  server.

Both reach the same threads: one started through the handler continues from
the page.

```ts
import { createServer } from "node:http";
import { createAgUiHandler, toNodeListener } from "@nylorun/agents/ag-ui";
import support from "./agents/support.js";

const agui = createAgUiHandler({
  basePath: "/api/agui",
  agents: ["support"], // agent names: nothing else is reachable
  subject: async (request) => (await getSignedInUser(request))?.id, // undefined → 401
  // Optional: run each person's threads in their own workspace, with its vault's credentials.
  session: (subject) => ({ workspace: `users/${subject}/support` }),
});

createServer(toNodeListener(agui)).listen(3000);
// Next.js, Hono, Bun, Deno, Workers: export or mount `agui.fetch` directly.
```

| Method and path under `basePath` | Operation |
| --- | --- |
| `POST /{agent}` | Run: an AG-UI `RunAgentInput` in, server-sent events out |
| `GET /{agent}/threads/{threadId}/messages` | History as a plain AG-UI `Message[]`, usable as `HttpAgent`'s `initialMessages` |
| `GET /{agent}/threads/{threadId}/events` | Reattach: the rest of a run after a dropped connection, from `Last-Event-ID` (or `?cursor=`); `204` when nothing is left |
| `POST /{agent}/threads/{threadId}/cancel` | Cancel the running turn |

`run`, `history`, `reattach` and `cancel` are also on the handler for your own
routing. The default `client` is `createClient()`; pass `client` to use another
one, and `session(subject, agent)` to add the session's `info`, `workspace` and `metadata`. They
apply when the thread's session is created, on its first run; later runs keep them. The session
runs the agent the path names, in the workspace `session` names (a workspace id, or a session id
meaning its workspace), else in one of its own: to give each person their own keys, name each
person's workspace (`users/<id>/support`), made and filled with `client.workspaces`. Whatever the
browser sends in `forwardedProps.nylorun` is replaced.

- Each AG-UI message id is the command's idempotency key: a retried run replays
  the same turn instead of starting a second one.
- An approval ends the run with an AG-UI interrupt (`reason: "tool_approval"`,
  `toolCallId` the model's call id). Resume with
  `runAgent({ resume: [{ interruptId, status: "resolved", payload: { approved: true } }] })`.
  Other interactions answer with `payload` as the response.
- Every event that ends a group carries the Runtime cursor as its SSE `id`.
  `HttpAgent` does not reconnect by itself; call the reattach route with the
  last id you received.
- Closing the connection stops reading; it never cancels the turn.
- A busy or paused thread ends the run with `RUN_ERROR` code `session_busy`.
- The handler calls the Runtime as each person (`client.as(subject, { scopes })`,
  below), so the Runtime itself keeps one person out of another's threads.
  `scopes` defaults to `["sessions:own"]`. A `subject` the Runtime cannot name (see below)
  answers `500` (`subject_invalid`).
- The handler needs a Runtime with the optional feature `ag-ui-endpoint` and
  answers `502` (`runtime_feature_missing`) without it. It loads no AG-UI
  package itself: the Runtime does the protocol work.

A complete web backend with a test is in
[examples/src/ag-ui](../../examples/README.md#an-agent-in-your-web-app-ag-ui).

Limitations: assistant text arrives once per model step (no token streaming);
no reasoning, state, activity or subagent events, and an agent used as a tool
shows only its result; frontend tools in `RunAgentInput.tools` are rejected
(`400`); one text part per user message; earlier messages cannot be edited or
regenerated. A browser reaches the Runtime only with a trusted issuer's token,
never with a key.

## A2A

`@nylorun/agents/a2a` serves the Tenant's agents to other agents over
[A2A](https://a2a-protocol.org) 1.0 (JSON-RPC) from your own server: the
gateway. Your server authenticates each partner and names the subject its tasks
belong to. The handler forwards each request to the Runtime, which speaks A2A,
so the handler loads no A2A package and parses no message.

```ts
import { createServer } from "node:http";
import { createA2aHandler, toNodeListener } from "@nylorun/agents/a2a";
const a2a = createA2aHandler({
  basePath: "/a2a",
  agents: ["support"], // agent names (or name@n): nothing else is reachable
  // undefined → 401; return { subject, agents } to give a partner fewer agents
  subject: (request) => partnerFor(request.headers.get("x-partner-key"))?.subject,
  publicUrl: "https://api.example.com/a2a", // for the card; default: the request's origin
  card: {
    provider: { organization: "Example Inc.", url: "https://example.com" },
    securitySchemes: {
      partnerKey: { apiKeySecurityScheme: { location: "header", name: "X-Partner-Key" } },
    },
    securityRequirements: [{ schemes: { partnerKey: { list: [] } } }],
  },
});

createServer(toNodeListener(a2a)).listen(3000);
```

| Method and path under `basePath` | Operation |
| --- | --- |
| `GET /{agent}/.well-known/agent-card.json` | The Agent Card: name, description and one skill from the agent's latest version (or the one `name@n` names), with this endpoint's URL and your provider and security schemes. Public; `subject` is not called |
| `POST /{agent}` | One A2A JSON-RPC request, answered by the Runtime |

What the Runtime answers (Host feature `a2a-endpoint`):

- `SendMessage` waits until the task completes, fails, is canceled or asks
  for input, for at most 5 minutes (then it returns `WORKING`); with
  `configuration.returnImmediately` it returns at once and the partner polls
  `GetTask`. `CancelTask` works on a running task.
- A `contextId` is one session per partner, agent and context, in a workspace of its own
  unless the context's first message names one in `metadata.workspace` (a workspace id, or a
  session id meaning its workspace); a task is one turn. A message without `taskId` starts a task (one at a time per context).
  A question from the agent pauses the task as `TASK_STATE_INPUT_REQUIRED`
  with the question as the status message; the partner answers with a message
  on the same `taskId`.
- The `messageId` is the idempotency key: a retried message returns the same
  task.
- Text parts, a single data part, or text and `raw` file parts in (at most
  20 MiB each, stored as artifacts of the context's session); the turn's
  output as the artifact `output` (text, or JSON as a data part). A file by
  `url` is `ContentTypeNotSupportedError`; a file of any type is accepted, and
  the agent's harness decides how its model sees it.
- Clients must send `A2A-Version: 1.0` (header or `?A2A-Version=`).
- Before Host feature `a2a-profile-v2`: no `ListTasks`, push notifications or
  approvals. An agent that pauses for an approval shows `INPUT_REQUIRED`,
  refuses a reply, and can be canceled, so on such a Runtime do not publish
  agents whose tools the Tenant's tool policy asks about. Never: streaming and
  `SubscribeToTask` (`UnsupportedOperationError`; the card says
  `streaming: false`) and the extended card.
- The handler calls the Runtime as the partner's subject with the scope
  `sessions:own` only, so one partner never reaches another's tasks. It sends
  no header the partner chose except `A2A-Version` and `A2A-Extensions`. Without
  `a2a-endpoint` on the Runtime it answers `502` (`runtime_feature_missing`).

### Calling an agent: the A2A client

`createA2aClient` calls one A2A agent's JSON-RPC endpoint: a Runtime's
`/v1/a2a/agents/{agent}`, a gateway's, or any A2A 1.0 agent. It sends
`A2A-Version: 1.0` and activates the
[Nylorun profile v2](../../docs/a2a/profile/v2.md) extensions with
`A2A-Extensions` (all five by default). It is plain `fetch` and loads no A2A
package; it is also exported from the package root.

<!-- doc-test: typescript -->
```ts
import { createA2aClient, readInteraction, readProgress } from "@nylorun/agents/a2a";

const a2a = createA2aClient({
  url: "https://agents.example.com/v1/a2a/agents/coding",
  key: process.env.NYLORUN_SERVER_KEY, // Authorization: Bearer
  subject: "u:org_1:user_1", // Nylorun-Subject, with Nylorun-Scopes: sessions:own
});

const task = await a2a.send({
  messageId: crypto.randomUUID(), // the idempotency key: a retry answers the same task
  parts: [{ text: "Build the portal from the wikis" }],
  returnImmediately: true,
  push: { url: "https://bot.example.com/a2a/push", token: "per-task-token" },
});

const latest = await a2a.get(task.id, { historyLength: 0 });
console.log(readProgress(latest)?.steps);
const open = readInteraction(latest); // an approval pauses the task as AUTH_REQUIRED
if (open?.kind === "approval")
  await a2a.answer({
    taskId: latest.id,
    contextId: latest.contextId,
    interactionId: open.interactionId,
    approved: true,
    messageId: crypto.randomUUID(),
  });
```

| Method | A2A operation |
| --- | --- |
| `send({ messageId, contextId?, taskId?, parts, metadata?, extensions?, delivery?, push?, returnImmediately?, historyLength?, traceparent? })` | `SendMessage`, answered with the task. A message to a busy context is queued; `delivery: "reject"` asks for `CONTEXT_BUSY` instead, and `delivery: "steer"` (Host feature `a2a-steer`) has the running turn take it before its next step: `readDelivery(task)` is then `"steered"`, or `"queued"` when it started a turn or waits as a queued message. `traceparent` joins the task to your trace |
| `get(taskId, { historyLength? })` | `GetTask` |
| `list({ contextId?, status?, statusTimestampAfter?, pageSize?, pageToken? })`, `listAll(...)` | `ListTasks`: one page, or every task page after page |
| `cancel(taskId)` | `CancelTask` |
| `answer({ taskId, contextId, interactionId, approved? \| value?, messageId })` | Answers an open interaction under `interactions/v1`: `approved` for an approval or a connection, `value` for a question |
| `card()` | The Agent Card: `{url}/card` on a Runtime, else `{url}/.well-known/agent-card.json` (`cardUrl` overrides) |
| `call(method, params)` | Any other JSON-RPC method |

An error the agent answers in JSON-RPC is thrown as `A2aError` with its
`code` (e.g. `-32001`), `message` and `reason` from `google.rpc.ErrorInfo`
(e.g. `TASK_NOT_FOUND`, `CONTEXT_BUSY`). An HTTP refusal (`401`, an unknown
agent's `404`, `429`) is a `RuntimeError` with its `status`.

**Pushes.** Each delivery is a `POST` of one A2A `StreamResponse`, signed with
[Standard Webhooks](https://www.standardwebhooks.com) and the installation's
`whsec_` webhook secret. Verify the raw body before you parse it:

<!-- doc-test: typescript -->
```ts
import { createServer } from "node:http";
import { A2aPushVerificationError, readFiles, readTelemetry, verifyA2aPush } from "@nylorun/agents/a2a";

createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  try {
    const update = await verifyA2aPush({
      secret: process.env.A2A_PUSH_SECRET!, // whsec_…
      headers: req.headers,
      body: Buffer.concat(chunks).toString("utf8"),
      token: "per-task-token", // optional: X-A2A-Notification-Token must match
    });
    // Order status updates by status.timestamp: a delivery may come twice or late.
    if ("statusUpdate" in update) console.log(update.statusUpdate.status.state, readTelemetry(update));
    if ("artifactUpdate" in update) console.log(readFiles(update));
    res.writeHead(204).end();
  } catch (error) {
    res.writeHead(error instanceof A2aPushVerificationError ? 401 : 500).end();
  }
}).listen(3000);
```

`verifyA2aPush` checks `webhook-id`, `webhook-timestamp` (at most
`toleranceSeconds`, default 300, from now, either way) and every `v1,`
signature in `webhook-signature` (several are allowed, as during a rotation),
in constant time with Web Crypto, and returns the parsed `StreamResponse`. A
failure is `A2aPushVerificationError` with its `reason`.

**Profile v2 readers.** Each takes a task, a `StreamResponse`, a status
update, a status, a message or an artifact, and returns `undefined` (`[]` for
files) when the data is missing, as from an agent outside Nylorun:

| Reader | Extension (`A2A_EXTENSIONS`) | Returns |
| --- | --- | --- |
| `readInteraction` | `interactions` | `{ interactionId, kind, prompt?, detail? }`: `approval`, `question` or `connection` |
| `readProgress` | `progress` | `{ steps: [{ label, state, note? }] }`, the whole plan |
| `readTelemetry` | `telemetry` | `{ totals?: { steps, tokens, costUsd }, traceId? }`, on the terminal update |
| `readEffects` | `effects` | `{ uncertain? }`: the effect whose outcome was lost |
| `readFiles` | `files` | `[{ artifact, file: { kind, path?, version?, size?, sha256? } }]` |
| `readExtension(source, uri)` | any | The raw data under `uri` |

`readDelivery(task)` reads the task's own `metadata.delivery`, not an extension: `"steered"` or
`"queued"` on the task `send` answered a `delivery: "steer"` with (Host feature `a2a-steer`),
else `undefined`.

**The change feed.** `listTurnChanges` reads a Runtime's `GET /v1/turns`
(Host feature `turns`): the turns that changed after a cursor, in the order
they changed. Poll it with the last `cursor` to find what a lost push would
have said:

<!-- doc-test: typescript -->
```ts
import { listTurnChanges } from "@nylorun/agents";

let cursor: string | undefined;
const page = await listTurnChanges({
  baseUrl: "https://agents.example.com",
  key: process.env.NYLORUN_SERVER_KEY!, // the whole Tenant; add `subject` for one subject's turns
  ...(cursor ? { changedAfter: cursor } : {}),
  limit: 200,
});
for (const turn of page.turns) console.log(turn.status, turn.a2a?.taskId, turn.totals?.costUsd);
cursor = page.cursor; // returned even when nothing changed
```

The A2A 1.0 types (`Task`, `Message`, `Part`, `Artifact`,
`TaskStatusUpdateEvent`, `TaskArtifactUpdateEvent`, `StreamResponse`,
`AgentCard`, `ListTasksResult`, `TaskState`) are exported from
`@nylorun/agents/a2a`, and from the root as the namespace `A2a` (`A2a.Task`).

## Files: artifacts and message parts

Files users upload or agents make are **artifacts** (protocol 6): an id, a name and
numbered versions, kept by the Runtime. `client.artifacts` uploads a file in one
streamed request, lists, downloads with Range, mints capability links and deletes;
a message names files in its `parts`, and the model reads an image as an image and
a text file as text:

```ts
const { artifact } = await client.artifacts.upload(file, { name: "room.png", sessionId });
await session.inputParts(
  [{ type: "text", text: "Redesign this room" }, { type: "file", artifactId: artifact.artifactId }],
  { idempotencyKey: crypto.randomUUID() },
);

const files = await client.artifacts.list({ sessionId }); // what the user and the agent saved
const shared = await client.artifacts.list({ workspace }); // every session's in one workspace
const part = await client.artifacts.download(files[0].artifactId, { range: { start: 0, end: 1023 } });
const { url } = await client.artifacts.link(files[0].artifactId); // no credential needed, 5 minutes
```

A session with a sandbox gives the agent `save_artifact`, which saves a file it
made as an artifact of the session; each new artifact or version appears in the
session's events as `artifact.created` or `artifact.version.created`. The Tenant's
limits (`PUT /v1/tenant/artifacts`: 100 MiB per file and 10 GiB in all by default),
and those a version's runtime section sets for its sessions' artifacts (`runtime.limits.artifacts`,
at most the Tenant's), refuse a larger upload with `413 limit_exceeded`, and nothing
is stored. Acting for
a person (`as()`, or a trusted issuer's token), a client reaches only the artifacts of that
person's sessions, and an upload names one of them.

Hosts advertising `artifact-reads` also support bounded metadata pages, newest
first. `artifacts.page()` defaults to 50 rows (1–200), checks feature discovery,
and returns `{ artifacts, nextCursor }`. Pass the same filters on every page:

```ts
const filters = { kind: "file" as const, labels: { team: "design" } };
let cursor: string | undefined;
do {
  const page = await client.artifacts.page({ ...filters, cursor });
  for (const artifact of page.artifacts) console.log(artifact.name, artifact.latestVersion);
  cursor = page.nextCursor ?? undefined;
} while (cursor);
```

Omit `sessionId` for all reachable artifacts, including Tenant-owned artifacts
when using an application key as itself. With `sessionId`, only that session's
artifacts are included; acting for a person also applies ownership and agent
grants on every page. Every label must match exactly. Pages omit version histories
and bytes: use `get()` and the existing version/download methods for those.
Cursors bind to the Tenant and filters. Pages are independent reads; refresh from
the beginning for newer artifacts. The existing unbounded `list()` keeps its
oldest-first behavior and does not require `artifact-reads`.

### Outputs: folder artifacts

At the end of each turn, our harness saves the files the agent wrote into
`/workspace/outputs` of its sandbox as a version of the session's **folder**
artifact `outputs` (kind `folder`): the first save creates it, and each later
turn whose outputs changed adds a version, announced by `artifact.created` or
`artifact.version.created` with `source: "engine"` (`"export"` before protocol 15). A file that did not change is
stored once. Read a folder as a tree, one file by path, a diff or a zip:

```ts
const outputs = (await client.artifacts.list({ sessionId })).find((a) => a.kind === "folder");
const { entries } = await client.artifacts.tree(outputs.artifactId); // [{ path, size, sha256, contentType }]
const page = await client.artifacts.file(outputs.artifactId, "app/index.html", { range: { start: 0 } });
const { added, removed, changed } = await client.artifacts.diff(outputs.artifactId, { from: 1 });
const zip = await client.artifacts.zip(outputs.artifactId); // a streamed Response
const { url } = await client.artifacts.link(outputs.artifactId, { file: "app/index.html" }); // or the zip without `file`
```

A save past a limit (the Runtime limit `folderEntries`, 10,000 files by default;
1 GiB, our harness's own bound; the per-file limit or the Tenant total) stores
nothing, and our harness records `artifact.export.skipped`; the turn still
completes.

## Acting for a person (app servers)

A server that signs people in and calls the Runtime for them (an "app server")
keeps its application key to itself and names the person on each call:

```ts
import { createClient } from "@nylorun/agents";

const app = await createClient(); // the application key, on the server only

// Per request, after your own sign-in:
const person = app.as(`app:${user.id}`, { scopes: ["sessions:own"] });
await person.createSession({ agent: "support", workspace: `users/${user.id}/support`, ownerUserId: `app:${user.id}` });
await person.listSessions(); // only this person's sessions
```

`as()` sends `Nylorun-Subject` and `Nylorun-Scopes` on every call, event
streams included, and the Runtime (optional feature `subject-headers`)
enforces both: another person's sessions answer the same `404` as missing
ones, and a route outside the scopes answers `403` (`scope_required`).
Nothing is minted, cached or refreshed, and the copy shares the client's
compatibility check, so calling `as()` per request is cheap.

| Scope | Allows |
| --- | --- |
| `sessions:own` | The person's own sessions: create, list, read, stream, message, approve, respond, cancel; and their artifacts |
| `agents:read` | Reading the Tenant's agents and their versions |
| `agents:publish` | Publishing and deleting agents |
| `workspaces:read` | Reading the Tenant's workspaces |
| `workspaces:write` | Creating, changing, stopping, resetting and deleting workspaces, and writing their secrets |

No scope reaches the sandbox tool routes; call them without `as()`. `tenant:settings` is retired (protocol 8): it grants
nothing, and no subject reaches the Management API (`/v1/tenant/*`).
`agents:write` and `agent-manifests:write` (protocol 18) are refused with a message naming
`workspaces:write` and `agents:publish`.
Credentials live in workspaces' vaults: the server writes a person's own keys into
their workspace (made with `owner` set to them) and opens their sessions in it
([Docker Compose reference](../../docs/self-hosting/docker-compose.md#credentials)). A subject is 1–200 visible ASCII
characters (spaces only inside) and `host` is reserved. Your server must drop
any `Nylorun-*` header its own clients send, and only an application key can act
for a subject.

The Tenant's signing keys sign capability links and run tokens.
`app.access.jwks()` reads the public keys (`GET /v1/access/jwks`, no key
needed). Listing, rotating
and revoking them is management: `admin.signingKeys.list()`, `.rotate()`
(`{ force: true }` for incidents) and `.revoke(kid)` in `@nylorun/admin`, or
`nylorun tenant signing-keys …` from the terminal.

## In the browser

A web page or an app calls the Runtime directly with the JWT your identity
provider gave the person: list the provider in the Runtime's identity file
([Trusted issuers](../../docs/self-hosting/docker-compose.md#trusted-issuers)), and the Runtime takes the
token's subject, scopes and agent and workspace grants from it. Nylorun mints no
token and ships no browser client: use your provider's SDK for sign-in and send
the token as `Authorization: Bearer <token>` with `Nylorun-Protocol`, through a
reverse proxy that answers CORS (the Runtime sends no CORS headers). An expired
token answers `401` with `code: "token_expired"`; `GET /v1/me` shows what a token
renders to. For a chat UI, give `@ag-ui/client`'s `HttpAgent` a `fetch` that adds
those headers.

The SDK depends only on core within the Nylorun packages; installing it does not install harness or any AG-UI or A2A package. Use `/define`, `/client`, `/ag-ui` or `/a2a` for focused imports, or the root for convenience. Studio uses `/client`. See [the adopted host contract](../../harness/HOST_CONTRACT.md).

## Embedding Studio (desktop apps)

`@nylorun/agents/studio-embed` is the contract between Studio and an app that
shows it in an iframe. It exports the message schema
(`StudioEmbedMessageSchema`, envelope `{ type: "nylorun.studio", protocol, kind }`),
the login-token and session schemas, `STUDIO_EMBED_PROTOCOLS` and
`parseFrameAncestors`.

```ts
import { StudioEmbedMessageSchema } from "@nylorun/agents/studio-embed";

window.addEventListener("message", (event) => {
  if (event.source !== frame.contentWindow || event.origin !== studioOrigin) return;
  const message = StudioEmbedMessageSchema.safeParse(event.data);
  if (!message.success) return;
  if (message.data.kind === "ready") frame.contentWindow!.postMessage(init, studioOrigin);
});
```

The embedder's backend mints the login token with the admin key
(`mintStudioLoginToken` in `@nylorun/admin`) and the page passes it to Studio in
`init`. No key reaches the page. Studio's origin allowlist is
`NYLORUN_STUDIO_FRAME_ANCESTORS`, empty by default: list your app's origins with
`nylorun start --studio-embed-origin <origin>`. The message `open.session`
(`{ sessionId }`) asks the embedding app to open that session in its own UI.

`studioRoute(tenant, place)` names the page to open, for `init.route` and `navigate`: a session
(`{ session }`, `/tenants/<tenant>/sessions/<id>`), an agent (`{ agent }`), a workspace
(`{ workspace }`), or a list (`{ page: "sessions" | "agents" | "workspaces" | "tenant" |
"artifacts" }`). Studio opens a workspace, and the `workspaces` list, as its sessions list
filtered on it (or on the kept workspaces). Studio reports each page it shows in
`route.changed`.
