# Agents

Publish an agent as a named, versioned definition, check a publish first, and pin the version a session runs.

> [!NOTE]
> Looking for Agent instances, with a sandbox, secrets and a `/workspace` disk? Those are
> [sessions](sessions.md), each on a [sandbox](sandboxes.md) of its own.

<!-- doc-test: folder triage AGENT.md -->
```markdown title="agents/triage/AGENT.md"
---
name: triage
description: Sorts new GitHub issues
---
Label and route new issues.
```

<!-- doc-test: folder triage mcp.json -->
```json title="agents/triage/mcp.json"
{
  "mcpServers": {
    "github": {
      "type": "streamable-http",
      "url": "https://api.githubcopilot.com/mcp/",
      "headers": { "Authorization": "Bearer ${GITHUB_TOKEN}" }
    }
  }
}
```

These files are one [agent folder](../build/agent-manifests.md). Check it offline, plan the
publish, publish it, and open a session on it:

```sh
npx nylorun check agents/triage
npx nylorun apply agents/triage --dry-run
npx nylorun apply agents/triage
npx nylorun sessions create --agent triage --message "Sort issue 117"
```

An agent is one named, versioned document, its agent manifest, with two sections: `harness`,
what runs inside the agent loop, and `runtime`, what the Runtime provides around it (the kind of
sandbox, network, setup, files, limits and secret slots). Each publish writes the agent's next
version. An agent is not a running thing: [sessions](sessions.md) run it, each on a
[sandbox](sandboxes.md) of its own.

The folder above compiles to this document, which `--dry-run` prints. The `${GITHUB_TOKEN}`
header becomes the server's `credential` and a `bearer` slot bound to its URL, and with no
`runtime.json` the runtime section is kind `none`:

```json
{
  "manifestSchemaVersion": 8,
  "name": "triage",
  "description": "Sorts new GitHub issues",
  "harness": {
    "instructions": ["Label and route new issues."],
    "mcpServers": {
      "github": {
        "type": "streamable-http",
        "name": "github",
        "url": "https://api.githubcopilot.com/mcp/",
        "credential": "GITHUB_TOKEN"
      }
    }
  },
  "runtime": {
    "kind": "none",
    "secrets": {
      "GITHUB_TOKEN": { "type": "bearer", "url": "https://api.githubcopilot.com/mcp/", "required": true }
    }
  }
}
```

The Runtime compiles a folder itself, with the compiler `check` runs, and keeps it byte for
byte as the version's [source](#source-and-diff). An agent can also be published from code, or
as one JSON document (agent manifest v8, or v9, an agent as an Agent Plugin). A JSON document may
start with a `$schema` URL for editors; clients drop it before they send.

## Publish

`nylorun apply` publishes each folder it is given, or each agent folder under it:

```sh
npx nylorun apply agents/          # every agent folder under agents/
npx nylorun apply --watch --save   # plan again on each change, and publish it
```

It plans each agent first, prints the plan, and publishes under [`If-Match`](#publish-under-if-match)
set to the version it planned against. Errors publish nothing and exit 1. The HTTP call is
`PUT /v1/agents/{name}` with the document, or with the folder by hash; see
[Publish an agent](../reference/runtime-api.md#publish-an-agent).

From code, `client.agents.publish` takes a built agent and the runtime section to run it in.
The [starter](#in-the-starter) does this:

<!-- doc-test: typescript -->
```ts
import { Agent, createClient } from "@nylorun/agents";

const client = await createClient();

const triage = Agent({ id: "triage" })
  .instructions("Label and route new issues.")
  .build();

const { manifest, unchanged, warnings } = await client.agents.publish({
  agent: triage,
  runtime: { kind: "pod", network: { allowedHosts: [] } },
});
console.log(manifest.version, unchanged, warnings);
```

| Field                     | Meaning                                                                            |
| ------------------------- | ---------------------------------------------------------------------------------- |
| `agent`                   | A built agent. Its manifest becomes the `harness` section.                         |
| `runtime`                 | The runtime section. Without it, the agent's sessions have no sandbox (kind `none`). |
| `name`                    | The agent's name. Default: the agent's id.                                         |
| `description`, `metadata` | Default: the agent's.                                                              |
| `harness`                 | The harness that runs the loop (`harness.id`). Default `nylorun`.                  |
| `loop`                    | The harness's own settings (`harness.loop`).                                       |

`publish` also takes the document itself, such as a parsed JSON file, or what
`composeManifest(dir)` read from a [three-file folder](../build/agent-manifests.md#three-files).
An agent folder is published with `client.agents.publishFolder(await packFolder(dir))`.
`agentManifest(input)` checks any of them locally, against the schema the Runtime enforces, and
answers the document with `manifestSchemaVersion` filled in.

The SDK refuses before it sends anything:

* a tool that runs your code (`tool({ run })`) or an HTTP tool: the Runtime runs agents from
  their manifests alone, and tools come from MCP servers, skills and agents used as tools;
* a tool's `approval`: the Tenant's [tool policy](tool-policy.md) decides which calls wait;
* a runtime section of kind `virtual`;
* memory or triggers, which are [not in this release](memory.md);
* a [`requires`](#requires) the runtime section misses (`ManifestGapsError`).

It then uploads the skill and runtime files the Runtime does not hold, and publishes.

`publish` answers the version published, or the latest with `unchanged: true` when nothing
differs, and the publish's `warnings`. Each version records its `hash`, when it was published
(`createdAt`), who published it (`savedBy`), and how many sessions run it (`agents`). Sessions
open on the new version from now on; a session already open keeps its own (see
[Versions](#versions)).

## Plan a publish

`plan()` publishes nothing and answers what a publish would do. `planFolder()` does the same
for a packed folder, and adds the compiled `manifest` and the compiler's `diagnostics`.
`nylorun apply --dry-run` and `PUT /v1/agents/{name}?dryRun=true` do the same.

<!-- doc-test: typescript -->
```ts
import { readFile } from "node:fs/promises";
import { createClient } from "@nylorun/agents";

const client = await createClient();
const document = JSON.parse(await readFile("agents/triage.json", "utf8"));
const plan = await client.agents.plan(document);

if (plan.errors.length > 0) throw new Error(plan.errors.join("\n"));
console.log(`v${plan.from} -> v${plan.to}`, plan.changes, plan.warnings);
```

| Field        | Meaning                                                                                                                      |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `from`, `to` | The latest version (`null` for a new agent) and the version a publish would write.                                           |
| `unchanged`  | `true` when nothing differs from the latest.                                                                                 |
| `changes`    | Each changed field: `{ section, path, op, from, to }`, `section` being `manifest`, `harness`, or `runtime`.                 |
| `errors`     | Every reason the publish would be refused: a flow as the agent's body, the gaps between the sections, the Tenant's limits, missing files. |
| `warnings`   | `{ code, message }`, never a refusal. See below.                                                                             |

| Warning                          | Says                                                                                                                           |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `lifecycle_delete_after_ignored` | `runtime.lifecycle.deleteAfter` is ignored: retention is the operator's (see [Sandboxes](sandboxes.md#retention-and-idle)). |
| `image_tag`                      | `runtime.image` is a tag, not a digest.                                                                                        |
| `pods_unavailable`               | Kind `pod`, and the Tenant has no sandbox pods yet (`npx nylorun local sandbox enable`).                                       |

A plan uploads the files the agent names, since files are stored by their content.

## Publish under If-Match

Pass the version you read as `ifMatch`, `0` for an agent that does not exist yet. When someone
published since, the publish is refused with `412 manifest_changed`: read the agent again and
retry.

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
const latest = await client.agents.get("triage");

await client.agents.publish(
  { ...latest.manifest, description: "Sorts new GitHub issues" },
  { ifMatch: latest.version },
);
```

The HTTP header is `If-Match: <version>`, and the CLI flag `--if-match <n>` (one folder).

## What a publish refuses

| Status | `code`                     | When                                                                                                                                                                                     |
| ------ | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `400`  | `builtin_unavailable`      | It uses memory or triggers: `harness.memory` (the `nylorun-memory` plugin), `harness.engine.triggers` (the `nylorun-triggers` plugin), `runtime.triggers`, or `runtime.selfWake: true`. `details.fields` names them. See [Agent memory](memory.md) and [Triggers and wakes](triggers.md). |
| `400`  | `http_tools_removed`       | It has an HTTP tool. Call the service through a remote MCP server instead; see [Tools](../build/tools.md).                                                                              |
| `400`  | `virtual_sandbox_removed`  | Its runtime section is kind `virtual`. Use `pod` (a sandbox on the Tenant's cluster) or `none`.                                                                                         |
| `400`  | `manifest_is_flow`         | Its harness section is a flow (`kind: "workflow"`). A flow runs only as a tool an agent calls: make it a subagent of an agent and publish that. See [Flows](../build/flows.md).         |
| `400`  | `definition_files_missing` | It names files by hash the Runtime does not hold. The SDK and the CLI upload them first.                                                                                               |
| `400`  | none                       | It breaks the Tenant's limits, or has a tool that runs code.                                                                                                                             |
| `412`  | `manifest_changed`         | `If-Match` named a version that is no longer the latest.                                                                                                                                 |
| `413`  | `limit_exceeded`           | A skill's files hold more than the skill limit together.                                                                                                                                 |
| `422`  | `manifest_inconsistent`    | The two sections do not fit. See [Sections that fit](#sections-that-fit).                                                                                                                |
| `422`  | `folder_invalid`           | An agent folder does not compile (`details.diagnostics`, each with its file, line and column).                                                                                          |

A dry run lists each of these among its `errors` instead.

## Sections that fit

The Runtime checks the two sections against each other when an agent is published, and
refuses every gap at once with `422 manifest_inconsistent`, each in `details.gaps`:

* A custom harness (`harness.id` other than `nylorun`) needs `runtime.kind: "pod"` with an
  `image`.
* An MCP server's `credential` names a `bearer` or `headers` slot of `runtime.secrets` bound to
  its exact URL.
* A skill's `secrets` name `environment_secret` or `environment_variable` slots.
* Skills need a sandbox: kind `pod`.

A gap reads like
`harness.mcpServers.github.credential "GITHUB_TOKEN" is not a secret slot in runtime.secrets`.
A server that names no `credential` still matches a secret by its URL.

### Requires

`requires` is a contract a harness carries for any runtime it is combined with. It never
reaches the Runtime: `.requires({ sandbox, secrets })` on the [Agent builder](../build/agent.md)
and a harness file's `requires` are checked by the SDK, which throws `ManifestGapsError` and
sends nothing, and by `nylorun apply`, which publishes nothing and exits 1:

| `requires`                 | The runtime section needs        |
| -------------------------- | -------------------------------- |
| `sandbox: "any"` or `"pod"` | `kind` `pod`.                    |
| `secrets: [...]`           | Each name declared in `secrets`. |

## Versions

A session names its agent when it opens, and keeps that version for its life:

| `agent`      | The session                                     |
| ------------ | ----------------------------------------------- |
| `"triage"`   | Runs the latest version when it opens, and keeps it. |
| `"triage@3"` | Runs version 3.                                 |

No publish moves a session. A new version reaches the sessions opened after it; to move a
conversation to it, open a new session. An unknown agent is `404 agent_not_found`, and an
unknown version `404 agent_version_not_found`. Each session reports the version it pinned in
`agent` (`{ name, version, hash }`); see [Sessions](sessions.md#pinned-version).

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
const { versions } = await client.agents.versions("triage");
for (const version of versions) console.log(version.version, version.createdAt, version.agents);

const session = await client.createSession({ agent: "triage@3", message: "Sort issue 117" });
```

| Call                                                 | Does                                                                                     |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `client.agents.get(name)`                            | The latest version. `get(name, 3)` reads version 3.                                      |
| `client.agents.list()`                               | Each agent's latest version.                                                             |
| `client.agents.versions(name)`                       | Every version, newest first, with who published it and how many sessions run it.         |
| `client.agents.source(name, version)`                | The folder a version was published from. A version published as JSON has none (`404`).  |
| `client.agents.sourceFile(name, version, path)`      | One file of that folder, as it was published.                                            |
| `client.agents.sourceDiff(name, from, to)`           | The files added, removed and changed between two versions' folders.                      |
| `client.agents.delete(name)`                         | Delete every version. See [Delete an agent](#delete-an-agent).                           |

From a terminal:

```sh
npx nylorun agents list                # each agent's latest version: kind, harness, sessions
npx nylorun agents get triage@3        # version 3, as JSON
npx nylorun agents versions triage     # its versions, with the sessions on each
npx nylorun agents diff triage 2 3     # what changed between two versions' sources
npx nylorun agents rm triage
```

## Source and diff

A version published from a [folder](../build/agent-manifests.md#the-source) has a `source`:
its `compiler`, `files` and `bytes`. Its files can be read back one by one, compared with
another version's (`sourceDiff`, `nylorun agents diff`; see
[Compare versions](../build/agent-manifests.md#compare-versions)), or written back to disk:

```sh
npx nylorun pull triage@3 --out agents/triage
```

`nylorun pull <name>[@<n>]` writes the folder a version was published from, byte for byte.
For a version published as JSON or from TypeScript, `nylorun export --folder <name>[@<n>]`
writes it out as files.

## Delete an agent

`client.agents.delete(name)` (`DELETE /v1/agents/{name}`, `nylorun agents rm`) deletes every
version. While a session runs one of its versions it is refused with `409 agent_in_use`, with
how many sessions in `details.sessions`: delete those sessions first
(`GET /v1/sessions?agent=<name>`, then [delete them](sessions.md#delete-sessions)), or keep the
agent.

## Access

An application key reads and publishes every agent. Acting for a person with
[`client.as()`](../build/README.md#serve-your-users), reading an agent takes `agents:read` or
`agents:publish`, and publishing or deleting one takes `agents:publish`. A trusted issuer's
token reaches no agent definition; its identity file's `agents` names the agents it may open
sessions on.

## Setup and input files

A pod's disk can start prepared. `files` copies files in, then `setup` runs its commands in
order:

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
const requirements = await client.artifacts.upload("pandas==2.2.3\n", { name: "requirements.txt" });

await client.agents.publish({
  name: "analyst",
  harness: { instructions: ["Analyse the data you are given with pandas."] },
  runtime: {
    kind: "pod",
    image: "python:3.13-slim",
    network: { allowedHosts: ["pypi.org", "files.pythonhosted.org"] },
    files: [
      {
        artifactId: requirements.artifact.artifactId,
        version: requirements.version.version,
        path: "/workspace/requirements.txt",
      },
    ],
    setup: [{ command: "python -m venv .venv && .venv/bin/pip install -r requirements.txt", timeout: "15m" }],
  },
});
```

| Field     | Meaning                                                                                                                                                                                                                             |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `files[]` | `{ artifactId, version, path }`: a version of a Tenant-wide artifact. A file artifact is written at `path`; a folder artifact is unpacked under it. Or `{ path, files }`: [files by hash](#files-by-hash). `path` is `/workspace` or below. |
| `setup[]` | `{ command, cwd?, timeout? }`, run with `/bin/sh -c`. `cwd` defaults to `/workspace`; `timeout` defaults to `10m`, at most `30m` by default.                                                                                        |

At most 16 of each by default; the Runtime limits `environmentSetupCommands`,
`environmentFiles` and `setupCommandMs` set these bounds (see [Runtime limits](limits.md)).
They run on a sandbox's new disk (created or reset) before its first turn, with the
sandbox's variables, secrets and egress, and again when its session
[moves to a version](sessions.md#move-to-another-version) with other setup: keep them
idempotent. A failed command fails the pod and the turn waiting for it, with a
`sandbox.failed` event that carries its exit code and the end of its output; the next turn
runs the setup again.

### Files by hash

A `files` entry can name files by content hash instead of an artifact version, so the agent
moves to another installation with its files. `runtimeFiles(path, contents)` hashes them, and
`publish` uploads those the Runtime lacks:

<!-- doc-test: typescript -->
```ts
import { createClient, runtimeFiles } from "@nylorun/agents";

const client = await createClient();
const kit = await runtimeFiles("/workspace/kit", { "bin/run.sh": "#!/bin/sh\necho ready\n" });

await client.agents.publish(
  {
    name: "analyst",
    harness: { instructions: ["Analyse the data you are given."] },
    runtime: { kind: "pod", files: [kit.entry], setup: [{ command: "sh kit/bin/run.sh" }] },
  },
  { files: kit.bytes },
);
```

Each file is copied under `path` at its relative path, before `setup` runs. A file holds at
most the Tenant's skill limit (2 GiB by default), and an entry names at most 1000 files by
default (`environmentFilesPerEntry`). A file the Tenant does not hold is refused at publish
(`definition_files_missing`). In an agent folder, `files/` holds them; see
[Agent manifests](../build/agent-manifests.md#files).

## In the starter

`npm create @nylorun/agent@beta` writes `runtime/scratch.runtime.json`, a sandbox with no
network, and `src/main.ts`, which publishes each agent in `agents/index.ts` with that runtime
section and opens one session on the first, each time `npm run dev` or `npm start` runs it:

```ts title="src/main.ts"
import { readFile } from "node:fs/promises";
import { createClient } from "@nylorun/agents";
import { agents } from "../agents/index.js";

const client = await createClient();
const { $schema: _, ...runtime } = JSON.parse(
  await readFile(new URL("../runtime/scratch.runtime.json", import.meta.url), "utf8"),
);
for (const agent of agents) {
  const { manifest } = await client.agents.publish({ agent, runtime });
  console.log(`Published agent ${agent.id} v${manifest.version}`);
}
const session = await client.createSession({ agent: agents[0]!.id, message: "Say hello." });
```

A new session takes the latest version, so each run's session runs your edit. See
[Your project](../project.md).

## Studio

The sidebar's **Agents** page lists each agent: its name and description, its latest version,
the kind of sandbox it runs in, and when it was published. An agent opens on its latest version, with a
version picker and three views: **Spec**, the version's harness and runtime sections as a
readable spec; **Source**, the folder it was published from, each file marked when it was added
or changed since the version before; and **Sessions**, the sessions on it. **New session on vN…**
opens a session pinned to the version shown.

Studio does not edit an agent: edit its folder in its repository and publish it with
`nylorun apply`, or with **Upload folder**, which picks a folder in the browser, shows the plan
with the compiler's diagnostics, and publishes it. See [Studio](studio.md).

## Next step

- [Sessions](sessions.md): Open a session on an agent and send it messages.
- [Sandboxes](sandboxes.md): Each session's computer, disk and secrets.
- [Agent manifests](../build/agent-manifests.md): The folder format, field by field.
