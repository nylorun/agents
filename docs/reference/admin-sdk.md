# Admin SDK

The TypeScript client operators' tools use to call the Management API.

```sh
npm install @nylorun/admin
```

<!-- doc-test: typescript -->
```ts
import { createAdmin } from "@nylorun/admin";

const admin = createAdmin();

const status = await admin.tenant.status();
const { key } = await admin.keys.put("backend"); // an application key, shown once
```

`@nylorun/admin` calls the Management API with a management key. Operators'
tools use it: CI jobs, scripts, and internal consoles. Your app server does
not; it calls the Runtime API through the [Agents SDK](agents-sdk.md),
`@nylorun/agents`. It requires Node 24 or later. This page is for
`@nylorun/admin` 0.24.0-beta.

A request body's `requestId` is optional; the client makes one.

## The client

| Group | Methods | Endpoints |
| --- | --- | --- |
| `admin.tenant` | `status`, `seed`, `reset`, `audit`, `exportWorkspaceEvents` | [Tenant](management-api.md#tag-tenant), [Audit](management-api.md#read-the-tenants-audit), [Workspace events](management-api.md#export-every-workspaces-events-in-safe-transaction-order) |
| `admin.keys` | `list`, `put`, `delete` | [Application keys](management-api.md#create-or-rotate-an-application-key) |
| `admin.models` | `catalog`, `providers`, `get`, `put`, `select`, `setInputs`, `usage`, `exportCalls`, `budgets.get`, `budgets.put` | [Models](management-api.md#tag-models) |
| `admin.toolPolicy` | `get`, `put` | [Tool policy](management-api.md#get-the-tenants-tool-policy) |
| `admin.coverage(request)` | | [Credential coverage](management-api.md#check-an-agents-credentials-in-a-workspace) |
| `admin.mcp` | `preview` | [MCP servers](management-api.md#preview-an-mcp-servers-tools) |
| `admin.signingKeys` | `list`, `rotate`, `revoke` | [Signing keys](management-api.md#list-signing-keys) |
| `admin.settings.sandbox`, `admin.settings.artifacts`, `admin.settings.skills`, `admin.settings.limits` | `get`, `put` | [Settings](management-api.md#tag-settings) |

`createAdmin()` returns an `AdminClient`, a `ManagementClient` with `source`.
The hosted Tenants (`/v1/tenants`), a provider key's test and a provider's
removal have no method; call them over HTTP.

### Models

`admin.models.setInputs({ provider, model, inputs })` adds inputs to a catalog
model: only those in its `addableInputs`, and an empty list removes the
additions. A custom endpoint sets `settings.inputs` with `admin.models.put()`
instead. See [Models](../run/models.md).

<!-- doc-test: typescript -->
```ts
import { createAdmin } from "@nylorun/admin";

const admin = createAdmin();
await admin.models.setInputs({
  provider: "openai",
  model: "gpt-4.1",
  inputs: ["pdf"], // added to what its catalog reads
});
```

A custom endpoint behind a model gateway takes headers that are not
credentials: `settings.headers` go on every call, and `settings.callHeaders`
take their value per call: `{ from: "agent.label", key }` reads one metadata
entry of the session's workspace, `{ from: "agent.id" }` is the workspace's
id, and `{ from: "session.owner" }` the session's owner when it is a person.
Neither may set `authorization`, a hop-by-hop header, or `Nylorun-*`.
`auth: { type: "workload" }` sends the Runtime's
[workload token](../deploy/vm.md#the-workload-token) as the
endpoint's bearer instead of a stored key:

<!-- doc-test: typescript -->
```ts
import { createAdmin } from "@nylorun/admin";

const admin = createAdmin();
await admin.models.put({
  idempotencyKey: "model-gateway",
  provider: "custom",
  model: "claude",
  baseUrl: "https://litellm.internal/v1",
  auth: { type: "workload" }, // or { type: "api_key", key }
  settings: {
    callHeaders: { "x-nylorun-org": { from: "agent.label", key: "org" } },
  },
});
```

`admin.models.usage({ scope, id?, period })` totals the model usage ledger
for the Tenant (`scope: "tenant"`), the sessions of one agent
(`scope: "manifest"`, `id` its name), or one turn (`scope: "turn"`), over the
current UTC `day` or `month`, or the `total`. `budgets.put({ budgets })`
replaces every cap on the same scopes.

### Credentials and tools

A workspace's secrets are written on the Runtime API with an application key,
through [`client.workspaces.secrets`](runtime-api.md#write-a-workspaces-secret)
in `@nylorun/agents`. A management key checks them against an agent version,
and previews a server with them:

<!-- doc-test: typescript -->
```ts
import { createAdmin } from "@nylorun/admin";

const admin = createAdmin();

const coverage = await admin.coverage({ agent: "support", workspace: "users/alice/triage" });
// coverage.entries: each MCP server of support's latest version, covered or missing

const preview = await admin.mcp.preview({
  url: "https://mcp.linear.app/mcp",
  workspace: "users/alice/triage", // sends that workspace's credential for the URL
});
```

`coverage()` takes `agent` as `name` (its latest version) or `name@n`, and
reads no secret value. `mcp.preview()` lists the server's tools and never
calls one; without `workspace` it sends no credential.

<!-- doc-test: tool-policy -->
```ts
await admin.toolPolicy.put({
  rules: [
    { effect: "ask", server: "linear", tool: "create_issue" }, // an MCP tool, by its own name
    { effect: "deny", agent: "support", server: "orders", tool: "refund_*" },
  ],
});
```

A rule names an MCP tool by `server` and its own `tool` name, also through a
gateway whose credential has a `toolPrefix`; a `tool` that holds `__` is
refused with `400`. See [Tool policy](../run/tool-policy.md).

### Settings

The Tenant's [Runtime limits](../run/limits.md) are one document:

<!-- doc-test: typescript -->
```ts
import { createAdmin } from "@nylorun/admin";

const admin = createAdmin();
const { limits } = await admin.settings.limits.get(); // every limit in force

await admin.settings.limits.put({
  limits: { sessionQueuedMessages: 20, a2aWaitMs: 600_000 },
});
```

A `put` replaces every limit: one left out takes its default, so send the
limits you set before with the new one. `get()` answers every limit in force,
defaults included; putting it back whole pins today's defaults.

What an agent folder may hold is three of these limits: `folderFiles` (2,000),
`folderBytes` (50 MiB), and `folderTextFileBytes` (1 MiB). `nylorun` and
`packFolder()` hold a folder to those defaults whatever the Tenant sets.

`admin.settings.sandbox.put()` replaces the Tenant's sandbox settings:
`limits` (among them `idle`, when an idle sandbox pauses), `lifecycle`
(`stopGrace`, and `deleteAfter`, how long a workspace a session made for
itself is kept once unused) and `placement`. A setting left out takes its
default, so change one by putting `get()`'s `config` back with that change.

### The Tenant

<!-- doc-test: typescript -->
```ts
import { createAdmin } from "@nylorun/admin";

const admin = createAdmin();

await admin.tenant.reset({ scope: "workspaces", activeWork: "cancel" });

for await (const page of admin.tenant.exportWorkspaceEvents({ types: ["workspace.resumed", "workspace.suspended"] })) {
  for (const event of page.events) console.log(event.workspaceId, event.type);
}
```

`tenant.reset({ scope, activeWork })` deletes the Tenant's `sessions` (with
the workspaces sessions made for themselves), its `workspaces` (with every
session in them), or `all` of it, agents included, after it `drain`s or
`cancel`s the turns in progress. `exportWorkspaceEvents({ after?, types?,
limit? })` pages every workspace's events in commit order until `caughtUp`;
keep each page's `next` and pass it as `after` to resume.
`tenant.audit({ since?, until?, types?, cursor?, limit? })` reads the Tenant's
audit, newest first.

## Connect

<!-- doc-test: typescript -->
```ts
import { createAdmin } from "@nylorun/admin";

const admin = createAdmin(); // options, environment, then the local Tenant

const deployed = createAdmin({
  url: process.env.NYLORUN_RUNTIME_URL!,
  key: process.env.NYLORUN_MANAGEMENT_KEY!,
});
```

`createAdmin()` resolves the URL and the management key once, in this order:

1. Explicit `{ url, key }`, both or neither
2. `NYLORUN_RUNTIME_URL` and `NYLORUN_MANAGEMENT_KEY`
3. The local Tenant: its URL from the Host root's `host.json`, and a
   management key from the linked project's `.nylorun/credentials.json`, else
   the Host root's `project-credentials.json` or `cli-credentials.json`, which
   `nylorun start` writes

`NYLORUN_RUNTIME_URL` without `NYLORUN_MANAGEMENT_KEY` is an app's connection,
so it does not select step 2. `admin.source` says which step was used
(`options`, `environment`, or `local-host`).

When none resolves, `createAdmin()` throws `connection_missing` and lists what
it tried. A project link or `credentials.json` that does not validate is also
`connection_missing`, naming the file. The first request checks the Runtime's
`/health` and throws `incompatible_host` unless it serves protocol 19.

### Options

| Option | Type | Purpose |
| --- | --- | --- |
| `url` | `string` | The Tenant's URL |
| `key` | `string` | A management key |
| `tenant` | `string` | The local Tenant to read (`~/.nylorun/tenants/<tenant>/`), instead of the project link's |
| `home` | `string` | The Host root itself, over `NYLORUN_HOME` and `tenant` |
| `cwd` | `string` | Where to look for the project link: the nearest `.nylorun/` from here upward, never at or above the home directory. Default: the working directory |

### Management keys

Only the Tenant's machine issues management keys. No API call creates one.

| Where the Tenant runs | Command |
| --- | --- |
| Local Tenant | `npx nylorun@beta tenant keys put <id> --management` |
| Self-hosted Runtime container | `nylorun-operate keys put <id> --role management` |

A management key acts as itself, never for a person. It can issue
[application keys](management-api.md#create-or-rotate-an-application-key),
but never another management key.

## Errors

<!-- doc-test: typescript -->
```ts
import { AdminError, createAdmin } from "@nylorun/admin";

const admin = createAdmin();
try {
  await admin.keys.put("backend");
} catch (error) {
  if (error instanceof AdminError && error.code === "key_role_mismatch") {
    // an application key was sent to the Management API
  }
  throw error;
}
```

Every failure is an `AdminError`.

| Field | Type | Purpose |
| --- | --- | --- |
| `code` | `ErrorCode` | The cause: the Runtime's code, else derived from the status |
| `status` | `number \| undefined` | The HTTP status, when the Runtime answered |
| `details` | `unknown` | Extra data from the Runtime |

### Codes

| Code | Cause |
| --- | --- |
| `connection_missing` | No URL and management key resolved, or a project link or `credentials.json` does not validate |
| `incompatible_host` | The Runtime does not serve protocol 19 with the Management API |
| `credential_required` | No management key was sent (`401`) |
| `credential_invalid` | The Tenant does not know the key: rotated, deleted, or another Tenant's (`401`) |
| `key_role_mismatch` | An application key was sent to the Management API (`403`) |
| `subject_invalid` | A management key was sent with `Nylorun-Subject` or `Nylorun-Scopes` (`403`) |
| `origin_rejected` | A key was sent from a browser (`403`) |

Other codes come from the Runtime, such as `agent_not_found` or
`workspace_not_found` from `coverage()`.

When an answer has no Runtime error body, such as one from a proxy, `code`
follows the HTTP status:

| Status | `code` |
| --- | --- |
| `400` | `invalid_request` |
| `401` | `credential_invalid` |
| `404` | `not_found` |
| `415` | `unsupported_media_type` |
| `5xx` | `internal_error` |
| Any other | `request_rejected` |

## In a browser

A management key never leaves your server: the Runtime refuses any key sent
with an `Origin` header. A browser UI calls your own server, which adds the
key. `createManagementClient()` from `@nylorun/admin/client` is the same
client without Node modules, for that browser side:

<!-- doc-test: typescript -->
```ts
import { createManagementClient } from "@nylorun/admin/client";

const admin = createManagementClient({ url: "/api/nylorun-admin" });
```

## Studio helpers

| Function | Returns |
| --- | --- |
| `mintStudioLoginToken({ studioUrl, adminKey, subject? })` | A single-use Studio login token, for an app that embeds Studio |
| `deriveStudioToken(adminKey)` | Studio's key, derived from the admin key |

Both take the admin key, which only the Tenant's machine holds. See
[Studio](../run/studio.md) in Guides.
