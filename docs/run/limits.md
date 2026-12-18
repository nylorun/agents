# Runtime limits

Set the sizes, counts, and deadlines the Runtime holds a Tenant to, and its sandbox settings.

<!-- doc-test: typescript -->

```ts
import { createAdmin } from "@nylorun/admin";

const admin = createAdmin();

const { limits } = await admin.settings.limits.get();
console.log(limits.modelRequestMs); // 600000

await admin.settings.limits.put({
  limits: { modelRequestMs: 1_200_000, sessionQueuedMessages: 20 },
});
```

From a terminal:

```sh
npx nylorun tenant settings limits get
npx nylorun tenant settings limits put limits.json
```

A Tenant's limits are Tenant settings, set with a management key the same way on a local or a
remote Tenant. Each setting is a document with a `get` and a `put`:

| Setting                                                 | What it holds                                                                    | Set with                                                                                   |
| ------------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| [Runtime limits](#set-limits)                           | Sizes, counts, and deadlines of what crosses the Runtime.                        | `admin.settings.limits`, `nylorun tenant settings limits`, `/v1/tenant/limits`             |
| [Sandbox settings](#sandbox-settings)                   | What every sandbox must fit, idle stop, and retention of unkept sessions.         | `admin.settings.sandbox`, `nylorun tenant settings sandbox`, `/v1/tenant/sandbox`          |
| [Skill and artifact limits](#skill-and-artifact-limits) | The bytes skills and artifacts may hold.                                         | `admin.settings.skills` and `.artifacts`, `nylorun tenant settings skills` and `artifacts` |
| [Model budgets](models.md#usage-and-budgets)            | Hard caps on model spend.                                                        | `admin.models.budgets`, `nylorun tenant budgets`, `/v1/tenant/budgets`                     |

In [Studio](studio.md#the-tenant), the Tenant page's **Limits** tab lists the Runtime limits by
area beside their defaults and edits one at a time.

## Set limits

**A `put` replaces them all.** A limit left out takes its default. `get` returns every limit in
force (`{ limits }`), with the default filled in for each the Tenant has not set, so putting back
what `get` printed fixes today's defaults as the Tenant's own values. Keep the limits you change
in one place, such as a `limits.json` in your repository holding only those, and put the whole set
each time.

- A limit above its ceiling, or under its floor, is `400`, naming the bound and why, and nothing
  changes.
- Each limit is read where it is checked, so a new value holds for the next request, write, call,
  or turn.
- An agent's setup commands and input files are checked when it is published, metadata whenever
  it is set, and a secret's value and hosts when it is written.
- A sandbox that started before a limit was lowered keeps running, within the lower
  limit where one applies at run time, such as a setup command's timeout or a disk version.

A name ending in `Bytes` counts bytes, `Ms` milliseconds, and `Chars` characters. Every value is a
whole number, at least 1, except `modelProviderRetries`, which may be 0 (as may the unused
`triggerJitterPercent` and `triggerJitterMaxMs`).

## What crossing one looks like

| Limit                                | Past it                                                                                                                                                                                       |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `requestBodyBytes`                   | `413 limit_exceeded`.                                                                                                                                                                         |
| `recordEntryBytes`                   | A write into the session's record is `413 limit_exceeded` (`details.limit: "recordEntryBytes"`) to an API client, and `limit_exceeded` to a harness. A turn whose harness reports more fails. |
| `pageItems`, `exportPageItems`       | A page asked for with a larger `limit` holds this many, with a cursor to the rest.                                                                                                            |
| `toolAnswerBytes`                    | The tool call fails to the model with `mcp.too-large`.                                                                                                                                        |
| `toolAttempts`                       | The tool call fails to the model with `tool.interrupted`.                                                                                                                                     |
| `sessionQueuedMessages`              | One more message is `429 queue_full`.                                                                                                                                                         |
| `flowMapItems`, `flowLoopIterations` | The flow fails with `map.too-many-items` or `loop.too-many-iterations`.                                                                                                                       |
| `folderFiles`, `folderBytes`         | Publishing an agent is `413 limit_exceeded`, naming the limit in `details.limit`.                                                                                                             |
| `folderTextFileBytes`                | Publishing an agent is `422 folder_invalid`.                                                                                                                                                  |

Elsewhere, the error message names the limit, its value, and where it is set
(`PUT /v1/tenant/limits`).

## Limits a harness gets

A harness learns these in `turn.start.limits` and must respect them. A
[custom harness](../build/harness.md) reads them there rather than assuming the defaults.

| Limit               | What it holds                                                                                                                 | Default | Ceiling                                                        |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------- | -------------------------------------------------------------- |
| `recordEntryBytes`  | One event's payload, or one effect outcome, in a session's record. A transcript edit fills events up to it.                   | 960 KiB | 960 KiB: a 1 MiB record entry, less the event's envelope       |
| `modelCallBytes`    | A model call's body at the Model Gate.                                                                                        | 32 MiB  | About 512 MiB: one string                                      |
| `modelFileBytes`    | One file the Model Gate sends a model.                                                                                        | 8 MiB   | About 384 MiB: its base64 in one string                        |
| `toolAnswerBytes`   | An MCP tool's answer the Tool Gate keeps, and the tool call bodies it reads.                                                  | 8 MiB   | 32 MiB: half a Harness API frame                               |
| `harnessStateBytes` | A custom harness's state per session, as JSON.                                                                                | 256 KiB | 32 MiB: half a Harness API frame                               |
| `chunkBytes`        | One chunked Harness API answer or upload chunk, such as a range of a skill file or an artifact, and one range of a disk copy. | 16 MiB  | 48 MiB less 64 KiB: its base64 in one Harness API frame        |
| `folderEntries`     | The files of one folder version a harness writes, such as a sandbox's disk version.                                           | 10,000  | About 4.6 million: entries of a folder's listing in one string |

## Limits only the Runtime checks

The names that start with `environment` apply to sandboxes and to an agent's runtime section.

### Requests

| Limit                   | What it holds                                                                                                         | Default | Ceiling                                 |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------- | ------- | --------------------------------------- |
| `requestBodyBytes`      | A Runtime or Management API request's JSON body.                                                                      | 1 MiB   | About 512 MiB: one string               |
| `messageParts`          | Parts, text and files, of one user message.                                                                           | 32      | One request body                        |
| `pageItems`             | Items one page of a listing holds. A page with no `limit` holds the route's default (50), or this when lower.         | 200     | About 179 million: one response body    |
| `exportPageItems`       | Calls one page of the model call export holds (`admin.models.exportCalls()`, `nylorun tenant calls`).                 | 1,000   | One response body                       |
| `environmentEventItems` | Events one read of a sandbox's events returns. `from` reads on.                                                       | 1,000   | One response body                       |
| `inlineFileBytes`       | One file a message carries inline (AG-UI, A2A). Such an endpoint reads one file's base64 and `requestBodyBytes` more. | 20 MiB  | About 384 MiB: its base64 in one string |
| `a2aWaitMs`             | How long a blocking A2A `SendMessage` waits before it answers `WORKING`.                                              | 5 min   | A timer                                 |
| `errorExcerptChars`     | How much of a failed MCP server's answer an error quotes.                                                             | 2,000   | One record entry, escaped               |
| `traceContentBytes`     | One content attribute of an exported span.                                                                            | 8 KiB   | 960 KiB: one record entry               |

### Labels

Metadata entries count as labels.

| Limit               | What it holds                                                                | Default | Ceiling          |
| ------------------- | ---------------------------------------------------------------------------- | ------- | ---------------- |
| `environmentLabels` | Metadata entries on one session, checked whenever they are set.              | 32      | One request body |
| `artifactLabels`    | Labels on one artifact, checked when it is uploaded.                         | 32      | One request body |
| `labelKeyChars`     | The longest metadata or label key.                                           | 63      | One request body |
| `labelValueChars`   | The longest metadata or label value.                                         | 256     | One request body |

### An agent's runtime section

Checked when the agent is published.

| Limit                      | What it holds                                                                         | Default | Ceiling                                                            |
| -------------------------- | ------------------------------------------------------------------------------------- | ------- | ------------------------------------------------------------------ |
| `environmentSetupCommands` | Setup commands in one runtime section.                                                | 16      | One request body                                                   |
| `environmentFiles`         | Input file entries in one runtime section.                                            | 16      | One request body                                                   |
| `environmentFilesPerEntry` | Files one input file entry by hash names.                                             | 1,000   | One request body                                                   |
| `environmentSecretSlots`   | Secret slots one runtime section declares.                                            | 64      | One request body                                                   |
| `manifestDescriptionChars` | An agent's `description`.                                                             | 1,024   | One request body                                                   |
| `secretDescriptionChars`   | A secret slot's `description`.                                                        | 500     | One request body                                                   |
| `setupCommandChars`        | One setup command.                                                                    | 4,096   | 43,690: one argument of `/bin/sh -c`, at 3 UTF-8 bytes a character |
| `sessionSetupSteps`        | Setup steps of its own one session's sandbox holds (`steps`).                        | 50      | One request body                                                   |
| `setupCommandMs`           | The longest `timeout` a setup command may ask for. A command's default is 10 minutes. | 30 min  | A timer                                                            |
| `setupOutputChars`         | The end of a failed setup command's output its event keeps.                           | 4,096   | One record entry, escaped                                          |
| `setupReasonChars`         | The end of that output a failed pod's reason quotes.                                  | 500     | One record entry, escaped                                          |
| `setupCommandExcerptChars` | The start of the command the reason quotes.                                           | 80      | One record entry, escaped                                          |

### Secrets

Checked when a secret is written to a session's vault, and an agent's slots when it is
published.

| Limit              | What it holds                                                   | Default | Ceiling          |
| ------------------ | --------------------------------------------------------------- | ------- | ---------------- |
| `secretValueChars` | The value of an `environment_secret` or `environment_variable`. | 8,192   | One request body |
| `secretHosts`      | Hosts one `environment_secret` may be sent to (`allowedHosts`). | 32      | One request body |

### Disk versions

| Limit                | What it holds                                                                         | Default | Ceiling                                                    |
| -------------------- | ------------------------------------------------------------------------------------- | ------- | ---------------------------------------------------------- |
| `diskVersionEntries` | Entries (files, links, empty directories) in one version of a sandbox's disk.         | 200,000 | About 1.9 million: one disk listing in a Harness API frame |
| `diskVersionBytes`   | Bytes of files in one disk version.                                                   | 10 GiB  | A number                                                   |
| `diskLeaseMs`        | How long a disk copy's lease lasts unrenewed. The copy renews it every quarter of it. | 2 min   | A timer                                                    |
| `diskPodWaitMs`      | How long a disk copy waits for a pod's engine to connect.                             | 60 s    | A number                                                   |

### Model calls

See [Timeouts and retries](models.md#timeouts-and-retries).

| Limit                  | What it holds                                                                                         | Default | Ceiling          |
| ---------------------- | ----------------------------------------------------------------------------------------------------- | ------- | ---------------- |
| `modelRequestMs`       | The longest one provider request may take.                                                            | 600 s   | A timer          |
| `modelIdleMs`          | How long a provider's stream may go without an event before the attempt is abandoned and tried again. | 300 s   | A timer          |
| `modelAttempts`        | Attempts per model call, the first included.                                                          | 3       | A number         |
| `modelRetryDelayMs`    | The delay before the second attempt. It doubles each time, with jitter.                               | 2 s     | A timer          |
| `modelProviderRetries` | Retries the provider's SDK makes within one attempt.                                                  | 2       | A number         |
| `modelRetryDelayMaxMs` | The longest delay the provider's SDK waits before one.                                                | 60 s    | A timer          |
| `modelBudgets`         | [Model budgets](models.md#usage-and-budgets) the Tenant sets.                                         | 100     | One request body |

### Tools

| Limit                | What it holds                                                                                                                              | Default | Ceiling                                  |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------- | ---------------------------------------- |
| `toolAttempts`       | Sends of an MCP tool call, across crashes and lost hops, before it fails as `tool.interrupted`.                                            | 3       | A number                                 |
| `mcpSnapshotBytes`   | What a session pins of its MCP servers' tools and instructions, which every turn carries. A server past it is left out, with a diagnostic. | 4 MiB   | 16 MiB: a quarter of a Harness API frame |
| `mcpPreviewMs`       | How long an [MCP server preview](credentials.md#preview-an-mcp-server) may take.                                                           | 15 s    | A timer                                  |
| `mcpMetadataBytes`   | The protected-resource metadata document a preview reads.                                                                                  | 64 KiB  | About 512 MiB: one string                |
| `toolRules`          | Rules in the Tenant's [tool policy](tool-policy.md).                                                                                       | 200     | One request body                         |
| `toolRuleFieldChars` | A rule's `tool`, `server`, or `agent` selector, and a `when` path.                                                                         | 200     | One request body                         |
| `toolRuleTextChars`  | A rule's `reason`, and a `matches` expression.                                                                                             | 500     | One request body                         |

### Sessions

| Limit                   | What it holds                                                                                                                 | Default | Ceiling  |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------- | -------- |
| `sessionQueuedMessages` | Messages one session's queue holds while its turn runs or waits.                                                              | 100     | A number |
| `queuedStartMs`         | How long queued messages wait for their sandbox once it refused their turn's start; after it they fail with `queue.failed`. | 15 min  | A timer  |

### Flows

| Limit                | What it holds                                                                 | Default | Ceiling  |
| -------------------- | ----------------------------------------------------------------------------- | ------- | -------- |
| `flowConcurrency`    | Effects one [flow](../build/flows.md) runs at once. The rest wait their turn. | 8       | A number |
| `flowMapItems`       | Items one map stage fans out to.                                              | 1,000   | A number |
| `flowLoopIterations` | Iterations one loop stage runs.                                               | 100     | A number |

### Agent manifests

What one published [agent](agents.md) may hold, as a folder or an
[agent manifest](../build/agent-manifests.md), checked when it is published.

| Limit                 | What it holds                                                    | Default | Ceiling                   |
| --------------------- | ---------------------------------------------------------------- | ------- | ------------------------- |
| `folderFiles`         | Files in one agent.                                              | 2,000   | One request body          |
| `folderBytes`         | Bytes of an agent's files together.                              | 50 MiB  | A number                  |
| `folderTextFileBytes` | One Markdown or JSON file of an agent, which the compiler reads. | 1 MiB   | About 512 MiB: one string |

`npx nylorun check`, `npx nylorun apply`, and `packFolder()` hold a folder to these defaults
whatever the Tenant sets, so raising them helps only a client that uploads a folder itself, such
as Studio's **Upload folder…**.

### Limits of features not in this release

`get` also returns `httpToolTimeoutMs`, the `trigger*` and `wake*` limits, `webhookBodyBytes`, and
the `memory*` limits. They are accepted and returned, and nothing reads them: HTTP tools are
removed, and memory, triggers, schedules, and wakes are not in this release.

## Ceilings

A ceiling is what the Runtime depends on, not configuration:

| Ceiling                             | Value                                                                                                                                                                |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One string                          | 536,870,888 characters (about 512 MiB), the longest string the JavaScript engine makes. A body the Runtime reads whole, or a file it sends in base64, is one string. |
| One request body, one response body | As many items as fit in one string, each at its smallest JSON.                                                                                                       |
| One record entry                    | 960 KiB. A quoted text there is at most 163,840 characters ("escaped"), since JSON may escape a character to 6 bytes.                                                |
| A Harness API frame                 | 64 MiB, the largest message between the Runtime and a harness.                                                                                                       |
| A timer                             | 2,147,483,647 ms, about 24.8 days, the longest delay a JavaScript timer takes.                                                                                       |
| A number                            | 9,007,199,254,740,991, the largest whole number a JavaScript number holds exactly.                                                                                   |

## Sandbox settings

What every sandbox runs must fit the Tenant's sandbox settings. They also say when an
idle sandbox stops and how long a session that is not kept stays. Set them with a
management key; a `put` replaces all of them, and a setting left out takes its default:

<!-- doc-test: typescript -->

```ts
import { createAdmin } from "@nylorun/admin";

const admin = createAdmin();

await admin.settings.sandbox.put({
  limits: {
    environments: 200,
    idle: "30m",
    network: ["registry.npmjs.org", "github.com", "*.githubusercontent.com"],
    resources: { cpus: 8, memory: "16GiB" },
    defaultResources: { cpus: 2, memory: "2GiB" },
  },
  lifecycle: { stopGrace: "10s", deleteAfter: "30d" },
});
```

| Setting                   | Meaning                                                                                               | Default                           |
| ------------------------- | ----------------------------------------------------------------------------------------------------- | --------------------------------- |
| `limits.environments`     | The most sandboxes the Tenant holds. One more is `409 limit_exceeded`.                                | 100                               |
| `limits.idle`             | A sandbox stops after this long without a turn, and the next turn starts it again on the same volume. | `15m`                             |
| `limits.network`          | Hosts an agent's runtime section may allow.                                                           | Package registries and code hosts |
| `limits.resources`        | The most one sandbox may ask for.                                                                     | 4 CPUs, `8192MiB`                 |
| `limits.defaultResources` | What a sandbox gets when its agent asks for none.                                                     | 2 CPUs, `1024MiB`                 |
| `lifecycle.stopGrace`     | A pod's grace period to stop.                                                                         | `10s`                             |
| `lifecycle.deleteAfter`   | Retention of sessions with `keep: false`. See [Retention](#retention).                                | Unset: never                      |
| `placement`               | Where each harness may run. See [Harness placement](../deploy/kubernetes.md#harness-placement).       | Anywhere                          |

A duration is a whole number with `ms`, `s`, `m`, `h`, or `d`, such as `90s` or `30d`. A size is
a whole number with `B`, `KiB`, `MiB`, `GiB`, or `TiB`. A sandbox gets at least
`pods.memoryFloorMiB` of memory (128 MiB by default, [Host tuning](../deploy/vm.md#host-tuning));
a smaller `memory` rounds up.

An agent version's `runtime.lifecycle.idle` sets its own idle stop, at most the Tenant's
`limits.idle`; a short one such as `60s` suits Agent Substrate, whose computers wake in about a
second.

`admin.settings.sandbox.get()` reads the settings twice. `config` is the settings as the Tenant
set them, with no defaults, in the shape `put` takes, so you can put it back changed. `effective`
is the settings in force, with every default filled in and sizes in MiB
(`limits.resources.memoryMiB`). The answer also names the sandbox backend (`backend`, `local` once
the Tenant's sandboxes service is ready) and the Tenant's `cluster`.

<!-- doc-test: typescript -->

```ts
import { createAdmin } from "@nylorun/admin";

const admin = createAdmin();

const { config, effective } = await admin.settings.sandbox.get();
console.log(effective.limits.resources); // { cpus: 4, memoryMiB: 8192 }
await admin.settings.sandbox.put({ ...config, limits: { ...config.limits, idle: "5m" } });
```

From a terminal, `nylorun tenant settings sandbox get` prints the answer, and
`nylorun tenant settings sandbox put <file>` (or `-` for standard input) takes `config` back.

### Retention

A sandbox is deleted with its session. Once `lifecycle.deleteAfter` is set, the Tenant's sweep
also deletes every session with `keep: false` whose sandbox has gone that long unused (no turn,
change, secret write, stop, or reset), with its history, its subagents' and flows' sessions, its
vault and its disk. The sandbox's view says when, in `deleteAt`. A session with `keep: true` is
never deleted by it; `PATCH /v1/sessions/{id}` with `keep` changes it. Leave `deleteAfter` out to
turn retention off.

Retention is the operator's: an agent version's `runtime.lifecycle.deleteAfter` is ignored, and
publishing one answers the warning `lifecycle_delete_after_ignored`. See
[Sandboxes](sandboxes.md#retention-and-idle).

## Lower limits for one agent

An agent's runtime section may set lower limits for the sandboxes its sessions run on:

<!-- doc-test: folder analyst AGENT.md -->

```markdown title="AGENT.md"
---
name: analyst
description: Analyses data and explains what it finds.
---

Analyse the data you are given and show your numbers.
```

<!-- doc-test: folder analyst runtime.json -->

```json title="runtime.json"
{
  "$schema": "https://docs.nylorun.com/schemas/agent-folder/v1/runtime.3.json",
  "kind": "pod",
  "limits": {
    "artifacts": { "fileBytes": 26214400 },
    "disk": { "versionEntries": 50000, "versionBytes": 2147483648 }
  }
}
```

| Field                         | Within                                                                                                            |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `limits.artifacts.fileBytes`  | The Tenant's artifact `fileBytes`. The largest file one artifact upload, save, or export may store.               |
| `limits.artifacts.totalBytes` | The Tenant's artifact `totalBytes`. What its sessions' artifacts and the sandbox's disk versions hold together.   |
| `limits.skills.totalBytes`    | The Tenant's skill limit. What one skill's files hold together.                                                   |
| `limits.disk.versionEntries`  | The Runtime limit `diskVersionEntries`.                                                                           |
| `limits.disk.versionBytes`    | The Runtime limit `diskVersionBytes`.                                                                             |

In an agent folder this is `runtime.json`; in an agent manifest, its `runtime` section. A value
above the Tenant's is refused when the agent is published, naming the limit. A limit left out is
the Tenant's, as it is when the limit is checked. A sandbox's view (`client.sandboxes.get(sessionId)`)
shows the `limits` in force for it now. See [Agents](agents.md).

## Skill and artifact limits

Two other Tenant settings hold sizes, each a document with the same `get` and `put`:

| Setting   | Limits                                                                                                                                                                                 | Default         | Set with                                                        |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- | --------------------------------------------------------------- |
| Skills    | `totalBytes`: the most bytes one skill's files hold together. No per-file or file-count limit. A skill past it is `413 limit_exceeded` (`details.skills`) when the agent is published. | 2 GiB           | `admin.settings.skills`, `nylorun tenant settings skills`       |
| Artifacts | `fileBytes`: the largest file one upload may store. `totalBytes`: what every artifact version holds together. The view adds `usedBytes`.                                               | 100 MiB, 10 GiB | `admin.settings.artifacts`, `nylorun tenant settings artifacts` |

<!-- doc-test: typescript -->

```ts
import { createAdmin } from "@nylorun/admin";

const admin = createAdmin();

await admin.settings.skills.put({ limits: { totalBytes: 4 * 1024 ** 3 } });
```

## Fixed values

Some sizes stay fixed because a dependency or a standard fixes them: a 1 MiB record entry, the
64 MiB Harness API frame, and the longest JavaScript string and timer; a token's size, since a
bearer token or a capability link arrives in a request's headers, and a page cursor's, which
arrives in a URL; an artifact name's 255 characters and a folder path's 1,024; a link target's
4,096; W3C `tracestate`'s 512 characters; a model-facing tool name's 64 characters, which every
provider takes; and a `Content-Type`'s 255. Identifier lengths are part of the protocol: a
subject 200, an agent's name and a credential's name 64, a harness id 63, an
application key's id and an issuer's name 32, an idempotency key 256.

## Reference

| Call                                        | Endpoint                                                                                                                                                                                                                                  |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `admin.settings.limits.get()`               | [Get the Tenant's Runtime limits](../reference/management-api.md#get-the-tenants-runtime-limits)                                                                                                                                          |
| `admin.settings.limits.put({ limits })`     | [Set the Tenant's Runtime limits](../reference/management-api.md#set-the-tenants-runtime-limits)                                                                                                                                          |
| `admin.settings.sandbox.get()` / `.put()`   | [Get the Tenant's sandbox backend](../reference/management-api.md#get-the-tenants-sandbox-backend-and-agent-compute-settings), [Set the Tenant's sandbox settings](../reference/management-api.md#set-the-tenants-agent-compute-settings) |
| `admin.settings.skills.get()` / `.put()`    | [Get the Tenant's skill limit](../reference/management-api.md#get-the-tenants-skill-limit), [Set the Tenant's skill limit](../reference/management-api.md#set-the-tenants-skill-limit)                                                    |
| `admin.settings.artifacts.get()` / `.put()` | [Get the Tenant's artifact limits](../reference/management-api.md#get-the-tenants-artifact-limits), [Set the Tenant's artifact limits](../reference/management-api.md#set-the-tenants-artifact-limits)                                    |

## Next step

- [Models](models.md): Timeouts, retries, and budgets for model calls.
- [Sandboxes](sandboxes.md): Where sessions run, and what their sandbox keeps.
- [CLI](cli.md): Every command, and the CLI's own waits.
