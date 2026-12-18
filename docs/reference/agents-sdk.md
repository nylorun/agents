# Agents SDK

The TypeScript client your app server uses to publish agents, open sessions, and call the Runtime API.

```sh
npm install @nylorun/agents
```

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();

const session = await client.createSession({
  agent: "support", // its latest version; "support@3" pins version 3
  ownerUserId: "u:acme:alice",
});
const sent = await session.input("Where is order demo-123?", {
  idempotencyKey: crypto.randomUUID(),
});
// sent.status: "accepted", or "queued" while another turn runs
```

`@nylorun/agents` calls the Runtime API with an application key. Run it on
your server, never in a browser: the Runtime refuses a key sent with an
`Origin` header. It requires Node 24 or later. This page is for
`@nylorun/agents` 0.47.0-beta, which speaks protocol 21.

## The client

| Call | Endpoints |
| --- | --- |
| `client.agents` (`publish`, `plan`, `publishFolder`, `planFolder`, `get`, `list`, `versions`, `delete`) | [Agents](runtime-api.md#publish-an-agent) |
| `client.agents.source()`, `sourceFile()`, `sourceDiff()` | [A version's folder](runtime-api.md#get-the-folder-a-version-was-compiled-from), [one of its files](runtime-api.md#download-one-file-of-a-versions-folder), [two versions compared](runtime-api.md#compare-two-versions-folders) |
| `client.definitionFiles` (`has`, `upload`, `uploadStream`, `ensure`) | [Definition files](runtime-api.md#upload-a-definition-file) |
| `client.createSession()`, `client.session(id)`, `client.patchSession()` | [Open a session](runtime-api.md#open-a-session), [change a session](runtime-api.md#change-a-session) |
| `client.sandboxes` (`get`, `patch`, `stop`, `reset`) | [A session's sandbox](runtime-api.md#get-a-sessions-sandbox) |
| `client.sandboxes.snapshot()`, `restore()`, `versions()`, `deleteVersion()` | [Disk versions](runtime-api.md#snapshot-a-sessions-disk) |
| `client.sandboxes.events()` | [A sandbox's events](runtime-api.md#read-a-sessions-sandbox-events) |
| `client.secrets` (`put`, `get`, `list`, `delete`) | [A session's secrets](runtime-api.md#write-a-sessions-secret) |
| `client.listSessions()`, `client.sessions.page()` | [List sessions](runtime-api.md#list-sessions) |
| `client.deleteSessions({ metadata })`, `session.delete()` | [Delete sessions by metadata](runtime-api.md#delete-sessions-by-metadata), [delete a session](runtime-api.md#delete-a-session) |
| `session.input()`, `inputParts()`, `approve()`, `respond()`, `cancel()`, `command()` | [Send a command](runtime-api.md#send-a-command-to-a-session) |
| `session.observe()`, `history()`, `inspect()`, `pending()` | [Events](runtime-api.md#follow-a-sessions-events), [history](runtime-api.md#read-a-sessions-history), [the session](runtime-api.md#get-a-session) |
| `session.model()`, `setModel()`, `clearModel()` | [A session's model](runtime-api.md#get-a-sessions-model) |
| `session.manifest()` | [The pinned version](runtime-api.md#read-the-sessions-pinned-manifest) |
| `session.usage()`, `modelCalls()`, `toolCalls()` | [Usage](runtime-api.md#read-a-sessions-recorded-model-usage), [model calls](runtime-api.md#page-a-sessions-model-calls), [tool calls](runtime-api.md#page-a-sessions-tool-calls) |
| `session.trace(turnId)` | [A turn's trace](runtime-api.md#read-a-turns-trace) |
| `session.sandbox.<tool>(args)` | [Run a sandbox tool](runtime-api.md#run-a-sandbox-tool-in-a-session) |
| `client.files` (`upload`, `uploadVersion`, `list`, `page`, `get`, `download`, `link`, `tree`, `file`, `diff`, `zip`, `delete`) | [Files](runtime-api.md#tag-files) |
| `client.hostFeatures()`, `client.access.jwks()` | [Runtime](runtime-api.md#check-the-runtime), [JWKS](runtime-api.md#get-the-public-keys-the-runtimes-tokens-are-signed-with) |
| `client.as(subject, { scopes })` | Any of the above, for one signed-in person |

The client is an `AgentsClient`; `client.agents` is an
`AgentDefinitionsClient`, `client.sandboxes` a `SandboxesClient`,
`client.secrets` a `SessionSecretsClient`, and a session a
`SessionClient`. Every method takes an optional `signal`.

### Agents

An agent is a named, versioned definition. `client.agents.publish()` sends
its next version, and answers the latest unchanged when nothing differs:

<!-- doc-test: typescript -->
```ts
import { Agent, createClient, runtimeFiles } from "@nylorun/agents";

const client = await createClient();

const support = Agent({ id: "support", name: "Support" })
  .instructions("Answer questions about orders. Be brief.")
  .mcp({ orders: { type: "streamable-http", url: "https://orders.example.com/mcp" } })
  .build();

const config = await runtimeFiles("/workspace/config", {
  "settings.json": JSON.stringify({ region: "eu" }),
});

const plan = await client.agents.plan({ agent: support, runtime: { kind: "pod", files: [config.entry] } });
// plan.errors, plan.warnings, and each change by section

const published = await client.agents.publish(
  { agent: support, runtime: { kind: "pod", files: [config.entry] } },
  { files: config.bytes },
);
console.log(`support v${published.manifest.version}`, published.unchanged);
```

`publish()` and `plan()` take an agent manifest document (v8, or v9, an agent
as an Agent Plugin), what `composeManifest()` read, or a built agent or flow
with the runtime section it runs in (`{ agent, runtime?, name?, description?,
metadata?, harness?, loop? }`). Without `runtime`, the agent's sessions have
no sandbox (kind `none`). The files the manifest names by hash (skills,
runtime files) are uploaded first, each only when the Runtime does not hold
it. `{ ifMatch: n }` refuses a publish over a newer version with
`412 manifest_changed`.

Some definitions are refused before anything is sent: a manifest whose
sections do not fit, or that misses its `requires`, throws
`ManifestGapsError`; a tool that runs your code, an HTTP tool, an `approval`
or runtime kind `virtual` throws an `Error` naming the fix; memory, triggers
and `selfWake` are not in this release and throw the Runtime's
`builtin_unavailable` message.

An agent folder is sent by hash, and the Runtime compiles it and keeps it as
the version's source:

<!-- doc-test: typescript -->
```ts
import { createClient, packFolder } from "@nylorun/agents";

const client = await createClient();

const folder = await packFolder("agents/triage");
await client.agents.planFolder(folder);
const { manifest } = await client.agents.publishFolder(folder);

const source = await client.agents.source("triage", manifest.version); // its files: path, size, sha256
if (manifest.version > 1) {
  const diff = await client.agents.sourceDiff("triage", manifest.version - 1, manifest.version);
  // diff.added, diff.removed, diff.changed by path and SHA-256
}
```

A folder that does not compile throws `FolderInvalidError` with its
diagnostics; nothing is sent. A version published as JSON has no source:
`source()`, `sourceFile()` and `sourceDiff()` answer `404` for it.

| Method | What it does |
| --- | --- |
| `get(name, version?)` | The latest version of an agent, or version `version`. |
| `list()` | Each agent's latest version. |
| `versions(name)` | Every version, newest first. |
| `delete(name)` | Deletes every version. Refused while a session pins one (`409 agent_in_use`). |

A session pins the version it opens on for its life: a publish reaches new
sessions only. Open one on a version with `agent: "name@n"`. See
[Publishing agents](../run/agents.md).

| Export | Role |
| --- | --- |
| `agentManifest(input)` | The agent manifest v8 an input stands for, checked against the schema the Runtime enforces: `manifestSchemaVersion` filled in, `$schema` dropped, a v9 document lowered as the Runtime runs it. |
| `runtimeFiles(path, contents)` | Hashes files for a runtime section's `files` entry. Returns `entry` for the manifest and `bytes` for `publish(input, { files })`. At most 2 GiB per file. |
| `packFolder(dir)`, `isAgentFolder(dir)` | Lists an agent folder's files with their sizes and SHA-256, for `planFolder()` and `publishFolder()`: skips `.git`, `node_modules`, and what the folder's `.nyloignore` names. Whether a folder is an agent folder. |
| `checkFolder(folder)`, `diagnosticLine(diagnostic)` | Compiles a packed folder offline with the Runtime's compiler: `{ manifest?, diagnostics, compiler }`; a diagnostic as `file:line:column severity: message`. |
| `folderOfManifest(manifest, { files? })` | The files that compile back to a manifest: `{ files, exact, notes }`, what `nylorun export --folder` writes. |
| `previewTurn(options)` | What the model of a turn would read and may call, offline, with our engine's own code. |
| `ignoreMatcher(text)`, `FOLDER_IGNORE_FILE` | A matcher for gitignore-syntax text, as `packFolder()` reads `.nyloignore`; the file's name. |
| `AGENT_FOLDER_MEDIA_TYPE` | `application/vnd.nylorun.folder+json`, the content type of a folder sent to `PUT /v1/agents/{name}`. |
| `harnessSectionOf(manifest)`, `sectionGaps(manifest)` | The harness section `publish()` makes from a built agent's or flow's manifest; the gaps the Runtime refuses between a manifest's two sections. |
| `composeManifest(dir)`, `manifestFolders(dir)` | The deprecated three-file format: reads a folder's `agent.manifest.json` with the files it names into a manifest to publish, and warns; lists the folders `nylorun apply` would read. `nylorun migrate folder <dir>` converts it. |
| `requirementGaps(requires, runtime)` | Where a runtime section misses what a harness's `requires` asks. |
| `parseAgentRef(ref)` | Reads `name` or `name@n`. |
| `SANDBOX_EVENT_TYPES`, `AGENT_STATES`, `COMPUTE_STATES` | The event types `sandboxes.events(sessionId, { types })` filters on, a sandbox's states, and its compute states. |
| `RUNTIME_LIMIT_DEFAULTS` | The default of each [Runtime limit](../run/limits.md). |

The types of what these calls answer are exported too, among them
`AgentManifestView`, `AgentManifestPlan`, `AgentManifestSource`,
`AgentManifestSourceDiff`, `SandboxView`, `SessionView`,
`SessionUsageTotals`, `ModelCall`, and `CostSplit` (a session's or a model
call's cost by token kind: `input`, `cacheRead`, `cacheWrite`, `output`).

### Sandboxes and secrets

Each session owns a sandbox: its computer, its `/workspace` disk, the disk's
versions and a vault of secrets. Subagents and flow steps run on their root
session's sandbox. Group sessions by `metadata` (a user, a project), and start
a new session's disk from another's with `from`.

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();

const session = await client.createSession({
  agent: "triage",
  metadata: { user: "alice", project: "triage" },
  ownerUserId: "u:acme:alice",
  keep: true, // past the Tenant's retention
});
await client.secrets.put(session.id, "GITHUB_TOKEN", { value: process.env.GITHUB_TOKEN! });
await session.input("Triage the open issues.", { idempotencyKey: crypto.randomUUID() });

// Later: a new session that starts from the first one's latest disk version.
const next = await client.createSession({
  agent: "triage",
  metadata: { user: "alice", project: "triage" },
  ownerUserId: "u:acme:alice",
  from: { session: session.id, version: "latest" },
});
```

| Method | What it does |
| --- | --- |
Every method takes the session's id:

| Method | What it does |
| --- | --- |
| `sandboxes.get(id)` | The session's sandbox (`sbx_…`): its computer settings, state, the sessions running on it and its disk versions. |
| `sandboxes.patch(id, { computer })` | The session's own computer settings, from the computer's next start; `computer: null` makes every setting the agent version's again. |
| `sandboxes.addSteps(id, steps)` | Setup steps after the sandbox's own (Host feature `session-setup-steps`): each runs once on each disk by its `id`, now on a running computer, else at its next start. |
| `sandboxes.stop(id)`, `sandboxes.reset(id)` | Stops the sandbox (the volume is kept), or gives it a new pod on a new, empty volume. Refused during a turn (`409 sandbox_busy`). |
| `sandboxes.snapshot(id)`, `restore(id, version)`, `versions(id)`, `deleteVersion(id, version)` | Its disk versions, between turns (Host feature `environment-disk-versions`). |
| `sandboxes.events(id, { from?, types?, since?, until? })` | Its `sandbox.*` events, `sandbox.egress` among them. |
| `secrets.put(id, name, secret)`, `secrets.get(id, name)`, `secrets.list(id)`, `secrets.delete(id, name)` | Its vault. A typed secret, or only `{ value }` (`{ headers }`) for a slot its agent version declares. Values are write-only. |

A session and its sandbox are deleted together, by `session.delete()` or by
the Tenant's retention unless the session has `keep: true`. See
[Sandboxes](../run/sandboxes.md) and [Credentials](../run/credentials.md).

### Sessions

`createSession(options)` opens a session (`PUT /v1/sessions/{id}`) and answers
its `SessionClient`:

| Option | Meaning |
| --- | --- |
| `agent` | The agent: `name`, its latest version now, or `name@n`. The session keeps that version for its life. |
| `keep` | `true` keeps the session and its sandbox past the Tenant's retention. Default `false`. |
| `from` | `{ session, version }`: start the sandbox's disk from another session's disk version (`version` a number or `"latest"`). |
| `computer` | The session's own computer settings, in place of its agent version's. |
| `id` | The session's id. Default: a new UUID. |
| `metadata` | String metadata to filter and delete sessions by. |
| `ownerUserId` | Whose session it is. Required of a client acting for a person; an application key's default is `application`. |
| `info` | Your own data, kept with the session. |
| `role` | A model role the version declares (Host feature `model-roles`). |
| `message` | A first message, sent once the session exists. |

`listSessions({ agent?, status?, metadata? })` answers the
sessions this client reaches; `sessions.page()` takes the same filters with
`ownerUserId`, `limit` and `cursor`. `patchSession(id, { metadata?, keep? })`
replaces a session's metadata or sets `keep`. `deleteSessions({ metadata })` deletes
every session with all of `metadata`, skipping one whose turn runs.

`session.input(value, options)` sends a message: a string as text, any other
JSON value as data. `inputParts(parts, options)` sends text and file parts
(a file part names an artifact). Their options:

| Option | Meaning |
| --- | --- |
| `idempotencyKey` | Required. A retry with the same key answers once. |
| `delivery` | What a message to a busy session does: `queue` (the default) waits for the running turn, `reject` is refused with `409 session_busy`, `steer` (Host feature `steer`) joins the running turn before its next step. |
| `removeTools` | Tools the message's turn may not use (Host feature `remove-tools`). |
| `context` | Facts for this turn only (Host feature `message-context`). |
| `skill` | A skill a person starts with this message (Host feature `person-started-skills`). |

`approve(interactionId, approved)` and `respond(interactionId, value)` answer
what a turn waits for; `cancel({ idempotencyKey, reason? })` cancels it.
`observe({ cursor?, follow? })` yields the session's events, reconnecting
when the connection drops; `follow` merges the sessions of agents it uses as
tools. See [Sessions](../run/sessions.md) and
[Pauses and control](../run/control.md).

### AG-UI and A2A

The AG-UI and A2A endpoints are for those protocols' clients.
`createAgUiHandler()` from `@nylorun/agents/ag-ui` and `createA2aHandler()`
from `@nylorun/agents/a2a` serve them from your own server. Their `agents`
option lists agent names (or `name@n`): each thread or context opens a session
on one, with a sandbox of its own; the AG-UI `session` callback sets its
`metadata`, `keep` and `info`. `createA2aClient()` calls an agent over A2A, and
`verifyA2aPush()` checks its push deliveries; see
[A2A client](../a2a/client.md).

## Connect

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient(); // environment, then the project link

const deployed = createClient({
  url: process.env.NYLORUN_RUNTIME_URL!,
  key: process.env.NYLORUN_SERVER_KEY!,
});
```

With a destination, `createClient()` returns the client at once. Without one,
it returns a promise and resolves the connection in this order:

1. `NYLORUN_RUNTIME_URL` and `NYLORUN_SERVER_KEY`, both set
2. The project link that `nylorun start` wrote, in the nearest `.nylorun/`
   from the working directory upward, never at or above the home directory

There is no `tenant` option: a Runtime serves one Tenant. When nothing
resolves, or the link or `credentials.json` does not validate,
`createClient()` throws `ConnectionError` (`connection_missing`) naming what it
tried.

### Destination

| Name | Type | Required | Description |
| ---- | ---- | -------- | ----------- |
| `url` | `string \| undefined` | No | Runtime URL. |
| `key` | `string \| undefined` | No | Application key. |
| `fetch` | `typeof fetch \| undefined` | No | Custom fetch implementation. |
| `token` | `TokenSource \| undefined` | No | A trusted issuer's tokens, instead of `key`. |

Pass `key` or `token`, not both. The client sends `Nylorun-Protocol: 21`. The
first request checks the Runtime's `/health` and throws
`IncompatibleRuntimeError` when the Runtime does not serve protocol 21 with
the features the client needs, such as a Runtime of an earlier release that
serves protocol 19 or 20. A client with a `token` skips the check.

### Act for a person

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
const forUser = client.as("u:acme:alice", { scopes: ["sessions:own"] });
const sessions = await forUser.sessions.page();
```

`client.as(subject)` sends `Nylorun-Subject` and `Nylorun-Scopes` on every
call. The Runtime limits it to those scopes and to that person's own sessions.
Your server signs the person in; nothing is minted or cached.

| Scope | Lets the subject |
| --- | --- |
| `sessions:own` | Open and use its own sessions. The default. |
| `agents:read` | Read agents and their versions. |
| `agents:publish` | Publish and delete agents. A trusted issuer's token never carries it. |

`sessions:own` covers a session's sandbox and secrets too. An application key
acting as itself reaches every agent and session. A trusted issuer's token
reaches only the agents its issuer's grants allow, and only its subject's own
sessions.

### resolveConnection

<!-- doc-test: typescript -->
```ts
import { resolveConnection } from "@nylorun/agents";

const { url, key, source } = await resolveConnection();
// source: "options" | "environment" | "project-link"
```

The same resolution as `createClient()`, without building a client. It takes
`{ url?, key?, cwd? }`; `cwd` is where to look for the project link.

## Errors

<!-- doc-test: typescript -->
```ts
import { createClient, RuntimeError } from "@nylorun/agents";

const client = await createClient();
const session = client.session("ticket-4821");
try {
  await session.input("Any news?", { idempotencyKey: "ticket-4821:2", delivery: "reject" });
} catch (error) {
  if (error instanceof RuntimeError && error.status === 409) {
    // the same idempotencyKey with different content,
    // or session_busy when sent with delivery: "reject"
  }
  throw error;
}
```

### Client errors

| Class | Thrown when | Fields |
| --- | --- | --- |
| `RuntimeError` | The Runtime answers with an error status | `status`, `body` |
| `IncompatibleRuntimeError` | The Runtime's protocol is outside the client's range, or lacks a feature the call needs | `compatibility`, `remedy`, `host` |
| `ConnectionError` | `createClient()` finds no connection | `code` |
| `SSEStreamClosedError` | `observe()` gives up: `maxEmptyConnections` connections in a row (default 5) ended with no event and no keepalive | |

`IncompatibleRuntimeError.remedy` says what to upgrade: for an older Runtime,
the Runtime itself (on a local Tenant, restart it with the current `nylorun`:
`npx nylorun@beta start`); for an older client, `@nylorun/agents`.

`RuntimeError.body` is the Runtime's JSON error, with the code in `body.code`
and often a `fix`. A refused key or token is `status` 401:
`credential_required` when none was sent, `credential_invalid` when the Tenant
does not know the key or the token fails a check. Codes you will meet with
this SDK include `agent_not_found`, `agent_version_not_found`,
`agent_in_use`, `builtin_unavailable`, `sandbox_busy`, `sandbox_lost`,
`sandbox_mismatch`, `sandbox_unavailable` and `session_busy`;
[Troubleshooting](../troubleshooting.md) explains the common ones.

### Definition errors

| Class | Thrown when | Fields |
| --- | --- | --- |
| `AgentBuildError` | An agent is invalid | `diagnostics` |
| `WorkflowBuildError` | A flow is invalid | `diagnostics` |
| `McpError` | An MCP server is invalid, such as a `stdio` server | `code` |
| `SkillsError` | A skills folder cannot be loaded | `code`, `diagnostics` |
| `PluginError` | A plugin package cannot be loaded | `code`, `diagnostics` |
| `ManifestGapsError` | An agent manifest's sections do not fit, or it misses its `requires`; nothing was sent | `manifest`, `gaps` |
| `ComposeError` | `composeManifest()` cannot read or check a manifest file | `path` |
| `FolderError` | `packFolder()` cannot read a folder, or it is over an agent folder's limits | `dir` |
| `FolderInvalidError` | An agent folder does not compile; `planFolder()` and `publishFolder()` sent nothing | `dir`, `diagnostics` |

## Entry points

| Import | Contents |
| --- | --- |
| `@nylorun/agents` | The client, the agent builder, the skill and plugin loaders, `agentManifest()`, `runtimeFiles()`, `composeManifest()`, `packFolder()`, `checkFolder()`, `folderOfManifest()`, `previewTurn()`, the A2A client, and errors |
| `@nylorun/agents/client` | `createClient`, the client classes, `agentManifest()`, and `runtimeFiles()`, without the modules that read files |
| `@nylorun/agents/define` | The agent builder, without the file-reading `.skills()` and `.plugin()` |
| `@nylorun/agents/ag-ui` | `createAgUiHandler()` and `toNodeListener()` |
| `@nylorun/agents/a2a` | `createA2aHandler()`, `toNodeListener()`, `createA2aClient()`, `verifyA2aPush()`, `listTurnChanges()`, the readers (`readInteraction()`, `readProgress()`, `readTelemetry()`, `readEffects()`, `readFiles()`, `readDelivery()`, `readExtension()`), `A2A_EXTENSIONS`, `A2aError`, and the A2A 1.0 types |
| `@nylorun/agents/studio-embed` | The contract between Studio and an app that embeds it, such as `studioRoute()` |

Defining agents and flows is covered in [Build](../build/README.md).
