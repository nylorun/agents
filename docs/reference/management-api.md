# Management API endpoints

Every operation of the Management API, by tag. The contract is [`runtime/server/openapi/management-openapi.json`](../../runtime/server/openapi/management-openapi.json); the [Admin SDK](admin-sdk.md) wraps it.

Generated from the snapshot; regenerate it when the snapshot changes. Each operation has its summary and the start of its description: request and response shapes, and the full description, are in the contract.

| Tag | Operations |
| --- | --- |
| [Tenant](#tag-tenant) | 5 |
| [Application keys](#tag-application-keys) | 3 |
| [Tenants](#tag-tenants) | 6 |
| [Models](#tag-models) | 14 |
| [Tool policy](#tag-tool-policy) | 2 |
| [Credential coverage](#tag-credential-coverage) | 1 |
| [MCP servers](#tag-mcp-servers) | 1 |
| [Signing keys](#tag-signing-keys) | 3 |
| [Audit](#tag-audit) | 2 |
| [Settings](#tag-settings) | 8 |

<a id="tag-tenant"></a>

## Tenant

The Tenant's status, and seeding or resetting it. `admin.tenant` in `@nylorun/admin`.

| Operation | Method and path |
| --- | --- |
| [Get the Tenant's status](#get-the-tenants-status) | `GET /v1/tenant` |
| [Seed the Tenant's configuration](#seed-the-tenants-configuration) | `PUT /v1/tenant/config/seed` |
| [Reset the Tenant](#reset-the-tenant) | `POST /v1/tenant/reset` |
| [Get who the caller is](#get-who-the-caller-is) | `GET /v1/me` |
| [Get the Management API's document](#get-the-management-apis-document) | `GET /openapi/management.json` |

<a id="get-the-tenants-status"></a>

### Get the Tenant's status

```http
GET /v1/tenant
```

<a id="seed-the-tenants-configuration"></a>

### Seed the Tenant's configuration

```http
PUT /v1/tenant/config/seed
```

Sets each setting the Tenant does not have yet; keeps the ones it has.

<a id="reset-the-tenant"></a>

### Reset the Tenant

```http
POST /v1/tenant/reset
```

Deletes its sessions (with the workspaces they made for themselves, `keep: false`), its workspaces with every session in them, or all of it, agents included, after draining or cancelling the turns in progress.

<a id="get-who-the-caller-is"></a>

### Get who the caller is

```http
GET /v1/me
```

The subject, scopes and grants of the credential that sends it: the agents it may open sessions on (`agents`: `*` or names) and the workspaces it reaches (`workspaces`: `*`, ids or `p/*` prefixes; a token caller also reaches every workspace whose owner guard is its subject).

<a id="get-the-management-apis-document"></a>

### Get the Management API's document

```http
GET /openapi/management.json
```

<a id="tag-application-keys"></a>

## Application keys

The keys app servers call the Runtime API with: create, rotate, list and delete them. Management keys come only from the Tenant's machine. `admin.keys`.

| Operation | Method and path |
| --- | --- |
| [List the Tenant's keys](#list-the-tenants-keys) | `GET /v1/tenant/keys` |
| [Create or rotate an application key](#create-or-rotate-an-application-key) | `PUT /v1/tenant/keys/{keyId}` |
| [Delete an application key](#delete-an-application-key) | `DELETE /v1/tenant/keys/{keyId}` |

<a id="list-the-tenants-keys"></a>

### List the Tenant's keys

```http
GET /v1/tenant/keys
```

Every key of the Tenant by name, with its role (`application`, `management` or `studio`) and when it was issued.

<a id="create-or-rotate-an-application-key"></a>

### Create or rotate an application key

```http
PUT /v1/tenant/keys/{keyId}
```

Issues a new application key named `keyId` and returns it this once. An application key of that name is replaced: the old one stops authenticating at once.

<a id="delete-an-application-key"></a>

### Delete an application key

```http
DELETE /v1/tenant/keys/{keyId}
```

The key stops authenticating at once. A management key, `studio` and `bootstrap` are refused.

<a id="tag-tenants"></a>

## Tenants

Hosted Tenants: other Tenants in the Host's database, which the Host's own management key creates, lists and deletes when the Host allows it (`NYLORUN_TENANT_CREATION=on`). A request reaches one by naming it in `Nylorun-Tenant`, with one of its own keys.

| Operation | Method and path |
| --- | --- |
| [List the hosted Tenants](#list-the-hosted-tenants) | `GET /v1/tenants` |
| [Create a hosted Tenant](#create-a-hosted-tenant) | `POST /v1/tenants` |
| [Get a hosted Tenant](#get-a-hosted-tenant) | `GET /v1/tenants/{tenantId}` |
| [Refuse or allow a hosted Tenant's new turns](#refuse-or-allow-a-hosted-tenants-new-turns) | `PATCH /v1/tenants/{tenantId}` |
| [Delete a hosted Tenant](#delete-a-hosted-tenant) | `DELETE /v1/tenants/{tenantId}` |
| [Export every Tenant's turn ends, in safe transaction order](#export-every-tenants-turn-ends-in-safe-transaction-order) | `GET /v1/tenants/turn-ends` |

<a id="list-the-hosted-tenants"></a>

### List the hosted Tenants

```http
GET /v1/tenants
```

The other Tenants of the Host's database, by id. Only the Host's own Tenant's management key, when the Host allows Tenants to be created.

<a id="create-a-hosted-tenant"></a>

### Create a hosted Tenant

```http
POST /v1/tenants
```

Creates a Tenant in the Host's database and opens it. Its management key and application key are returned this once.

<a id="get-a-hosted-tenant"></a>

### Get a hosted Tenant

```http
GET /v1/tenants/{tenantId}
```

<a id="refuse-or-allow-a-hosted-tenants-new-turns"></a>

### Refuse or allow a hosted Tenant's new turns

```http
PATCH /v1/tenants/{tenantId}
```

With `turnsRefused`, the Tenant starts no new turn: a message, a queued message or a trigger that would start one is refused with `402 turns_refused` and the reason, until the Host sets it back to `null`. A turn that runs ends as it would.

<a id="delete-a-hosted-tenant"></a>

### Delete a hosted Tenant

```http
DELETE /v1/tenants/{tenantId}
```

Cancels the Tenant's work, closes it and deletes every row it has. The Host's own Tenant is never deleted.

<a id="export-every-tenants-turn-ends-in-safe-transaction-order"></a>

### Export every Tenant's turn ends, in safe transaction order

```http
GET /v1/tenants/turn-ends
```

`GET /v1/tenant/turn-ends` across every Tenant of the Host's database, the Host's own among them, with one cursor: each event names its `tenantId`.

<a id="tag-models"></a>

## Models

Model providers, their credentials, the model the Tenant uses, what each model reads, what it spent, every model call for export, and the budgets that cap it. `admin.models`.

| Operation | Method and path |
| --- | --- |
| [List model providers and models](#list-model-providers-and-models) | `GET /v1/tenant/models` |
| [Set what a catalog model reads](#set-what-a-catalog-model-reads) | `PUT /v1/tenant/models/inputs` |
| [List the model providers the Tenant has credentials for](#list-the-model-providers-the-tenant-has-credentials-for) | `GET /v1/tenant/providers` |
| [Test a model provider's key](#test-a-model-providers-key) | `POST /v1/tenant/providers/{provider}/test` |
| [Remove a model provider's credentials](#remove-a-model-providers-credentials) | `DELETE /v1/tenant/providers/{provider}` |
| [Get the Tenant's model](#get-the-tenants-model) | `GET /v1/tenant/model` |
| [Set a model provider's credentials](#set-a-model-providers-credentials) | `PUT /v1/tenant/model` |
| [Choose the provider and model](#choose-the-provider-and-model) | `PUT /v1/tenant/model/selection` |
| [Get what the Tenant's model calls used](#get-what-the-tenants-model-calls-used) | `GET /v1/tenant/usage` |
| [Export committed model calls in safe transaction order](#export-committed-model-calls-in-safe-transaction-order) | `GET /v1/tenant/calls/model` |
| [Export every workspace's events in safe transaction order](#export-every-workspaces-events-in-safe-transaction-order) | `GET /v1/tenant/workspace-events` |
| [Export the events that ended a turn, in safe transaction order](#export-the-events-that-ended-a-turn-in-safe-transaction-order) | `GET /v1/tenant/turn-ends` |
| [Get the Tenant's model budgets](#get-the-tenants-model-budgets) | `GET /v1/tenant/budgets` |
| [Set the Tenant's model budgets](#set-the-tenants-model-budgets) | `PUT /v1/tenant/budgets` |

<a id="list-model-providers-and-models"></a>

### List model providers and models

```http
GET /v1/tenant/models
```

Each model says what it reads (`inputs`: its catalog's inputs and those the operator added) and what may be added (`addableInputs`).

<a id="set-what-a-catalog-model-reads"></a>

### Set what a catalog model reads

```http
PUT /v1/tenant/models/inputs
```

Replaces the inputs the operator added to one catalog model (Tenant setting `model.inputs`): only those in its `addableInputs`, which its provider API carries.

<a id="list-the-model-providers-the-tenant-has-credentials-for"></a>

### List the model providers the Tenant has credentials for

```http
GET /v1/tenant/providers
```

<a id="test-a-model-providers-key"></a>

### Test a model provider's key

```http
POST /v1/tenant/providers/{provider}/test
```

Makes one short call to the provider's model with its stored credential, once and without retries, and answers whether it worked: `ok`, else `code` (`auth` for a rejected key) and `message`.

<a id="remove-a-model-providers-credentials"></a>

### Remove a model provider's credentials

```http
DELETE /v1/tenant/providers/{provider}
```

Removes the provider and its key. When it was the model in force, the Tenant falls back to another connected provider, or has none.

<a id="get-the-tenants-model"></a>

### Get the Tenant's model

```http
GET /v1/tenant/model
```

<a id="set-a-model-providers-credentials"></a>

### Set a model provider's credentials

```http
PUT /v1/tenant/model
```

<a id="choose-the-provider-and-model"></a>

### Choose the provider and model

```http
PUT /v1/tenant/model/selection
```

<a id="get-what-the-tenants-model-calls-used"></a>

### Get what the Tenant's model calls used

```http
GET /v1/tenant/usage
```

Totals from the model usage ledger, which the model gate writes once per call: for the Tenant, one agent or one turn, over the current UTC day or month, or all time.

<a id="export-committed-model-calls-in-safe-transaction-order"></a>

### Export committed model calls in safe transaction order

```http
GET /v1/tenant/calls/model
```

<a id="export-every-workspaces-events-in-safe-transaction-order"></a>

### Export every workspace's events in safe transaction order

```http
GET /v1/tenant/workspace-events
```

Every workspace's lifecycle events (the events of `GET /v1/workspaces/{workspaceId}/events`), in the order their transactions committed: an event that commits later never sorts before one already read, so a reader that keeps `next` misses none and repeats none.

<a id="export-the-events-that-ended-a-turn-in-safe-transaction-order"></a>

### Export the events that ended a turn, in safe transaction order

```http
GET /v1/tenant/turn-ends
```

Every `turn.completed`, `turn.failed` and `turn.cancelled` of the Tenant's sessions, in the order their transactions committed: an event that commits later never sorts before one already read, so a reader that keeps `next` misses none and repeats none.

<a id="get-the-tenants-model-budgets"></a>

### Get the Tenant's model budgets

```http
GET /v1/tenant/budgets
```

<a id="set-the-tenants-model-budgets"></a>

### Set the Tenant's model budgets

```http
PUT /v1/tenant/budgets
```

Replaces every budget. Before each model call the gate checks the scope's spend against its cap; once a cap is reached the call fails with `budget_exhausted` and the turn with `model.budget_exhausted`.

<a id="tag-tool-policy"></a>

## Tool policy

The rules the Tool Gate applies to every MCP tool call of every harness: refuse it, hold it for a person's approval, or run it. `admin.toolPolicy`.

| Operation | Method and path |
| --- | --- |
| [Get the Tenant's tool policy](#get-the-tenants-tool-policy) | `GET /v1/tenant/tool-policy` |
| [Set the Tenant's tool policy](#set-the-tenants-tool-policy) | `PUT /v1/tenant/tool-policy` |

<a id="get-the-tenants-tool-policy"></a>

### Get the Tenant's tool policy

```http
GET /v1/tenant/tool-policy
```

<a id="set-the-tenants-tool-policy"></a>

### Set the Tenant's tool policy

```http
PUT /v1/tenant/tool-policy
```

Replaces every rule. The Tool Gate applies them to each MCP tool call of every harness, before it sends the call: the strictest rule that matches decides.

<a id="tag-credential-coverage"></a>

## Credential coverage

Which secret of a workspace's vault each MCP server of an agent version would get, before a session opens. The secrets themselves are written on the Runtime API. `admin.coverage`.

| Operation | Method and path |
| --- | --- |
| [Check an agent's credentials in a workspace](#check-an-agents-credentials-in-a-workspace) | `POST /v1/tenant/credential-coverage` |

<a id="check-an-agents-credentials-in-a-workspace"></a>

### Check an agent's credentials in a workspace

```http
POST /v1/tenant/credential-coverage
```

For each remote MCP server that agent version `agent` (`name`, its latest, or `name@n`) declares (its own, its agents used as tools' and a flow's agents'), the credential a session on it in workspace `workspace` would send: the workspace's secret bound to the URL (`covered`), or none (`missing`).

<a id="tag-mcp-servers"></a>

## MCP servers

See a remote MCP server's tools before an agent names it, with a workspace's credential for its URL: their model names, sizes and annotations, or that it needs a person's sign-in. `admin.mcp`.

| Operation | Method and path |
| --- | --- |
| [Preview an MCP server's tools](#preview-an-mcp-servers-tools) | `POST /v1/tenant/mcp/preview` |

<a id="preview-an-mcp-servers-tools"></a>

### Preview an MCP server's tools

```http
POST /v1/tenant/mcp/preview
```

Connects to the remote MCP server at `url` with the credential for that URL in the vault of workspace `workspace`, if given (its headers and `via`; never an identity header), under the Host's address policy, lists its tools within 15 s and closes the connection.

<a id="tag-signing-keys"></a>

## Signing keys

The keys the Runtime signs capability links and run tokens with; their public halves are the Runtime API's JWKS. `admin.signingKeys`.

| Operation | Method and path |
| --- | --- |
| [List signing keys](#list-signing-keys) | `GET /v1/tenant/signing-keys` |
| [Rotate the signing keys](#rotate-the-signing-keys) | `POST /v1/tenant/signing-keys/rotate` |
| [Revoke a signing key](#revoke-a-signing-key) | `POST /v1/tenant/signing-keys/{kid}/revoke` |

<a id="list-signing-keys"></a>

### List signing keys

```http
GET /v1/tenant/signing-keys
```

<a id="rotate-the-signing-keys"></a>

### Rotate the signing keys

```http
POST /v1/tenant/signing-keys/rotate
```

The standby key signs from now on; the current one still verifies tokens it signed.

<a id="revoke-a-signing-key"></a>

### Revoke a signing key

```http
POST /v1/tenant/signing-keys/{kid}/revoke
```

<a id="tag-audit"></a>

## Audit

The Tenant's stream (Host feature `tenant-audit`): keys put and deleted, signing keys rotated and revoked, tool policy and settings changes, vault credentials written and used, and Studio sign-ins, each with who did it and never a secret, newest first. `admin.tenant.audit`.

| Operation | Method and path |
| --- | --- |
| [Read the Tenant's audit](#read-the-tenants-audit) | `GET /v1/tenant/audit` |
| [Record a Studio sign-in](#record-a-studio-sign-in) | `POST /v1/tenant/audit/studio-sign-in` |

<a id="read-the-tenants-audit"></a>

### Read the Tenant's audit

```http
GET /v1/tenant/audit
```

The Tenant's stream, newest first: `key.created`, `key.revoked`, `signing_key.rotated`, `signing_key.revoked`, `policy.changed`, `settings.changed`, `credential.created`, `credential.rotated`, `credential.deleted`, `credential.used`, `studio.signed_in`, `session.deleted`.

<a id="record-a-studio-sign-in"></a>

### Record a Studio sign-in

```http
POST /v1/tenant/audit/studio-sign-in
```

Studio's server records that a browser signed in (`studio.signed_in`): on its loopback address, with a login token, or through a sign-in proxy (`forwarded`), and the person's subject when there is one.

<a id="tag-settings"></a>

## Settings

The Tenant's sandbox backend and compute, artifact and skill settings, and its Runtime limits. `admin.settings`.

| Operation | Method and path |
| --- | --- |
| [Get the Tenant's sandbox backend and Agent compute settings](#get-the-tenants-sandbox-backend-and-agent-compute-settings) | `GET /v1/tenant/sandbox` |
| [Set the Tenant's Agent compute settings](#set-the-tenants-agent-compute-settings) | `PUT /v1/tenant/sandbox` |
| [Get the Tenant's artifact limits](#get-the-tenants-artifact-limits) | `GET /v1/tenant/artifacts` |
| [Set the Tenant's artifact limits](#set-the-tenants-artifact-limits) | `PUT /v1/tenant/artifacts` |
| [Get the Tenant's skill limit](#get-the-tenants-skill-limit) | `GET /v1/tenant/skills` |
| [Set the Tenant's skill limit](#set-the-tenants-skill-limit) | `PUT /v1/tenant/skills` |
| [Get the Tenant's Runtime limits](#get-the-tenants-runtime-limits) | `GET /v1/tenant/limits` |
| [Set the Tenant's Runtime limits](#set-the-tenants-runtime-limits) | `PUT /v1/tenant/limits` |

<a id="get-the-tenants-sandbox-backend-and-agent-compute-settings"></a>

### Get the Tenant's sandbox backend and Agent compute settings

```http
GET /v1/tenant/sandbox
```

`config` is the Tenant's settings as stored: only what it set, in exactly the shape `PUT` takes, so a client changes one setting by putting `config` back with that change.

<a id="set-the-tenants-agent-compute-settings"></a>

### Set the Tenant's Agent compute settings

```http
PUT /v1/tenant/sandbox
```

Replaces the Tenant's settings (Tenant setting `environments.config`): the limits every agent version's runtime must fit, the pods' stop grace, where harnesses may run, idle pause (`limits.idle`) and how long a workspace a session made for itself is kept once unused (`lifecycle.deleteAfter`).

<a id="get-the-tenants-artifact-limits"></a>

### Get the Tenant's artifact limits

```http
GET /v1/tenant/artifacts
```

<a id="set-the-tenants-artifact-limits"></a>

### Set the Tenant's artifact limits

```http
PUT /v1/tenant/artifacts
```

The largest file one upload may store, and the most bytes all artifacts may hold.

<a id="get-the-tenants-skill-limit"></a>

### Get the Tenant's skill limit

```http
GET /v1/tenant/skills
```

<a id="set-the-tenants-skill-limit"></a>

### Set the Tenant's skill limit

```http
PUT /v1/tenant/skills
```

The most bytes one skill's files may hold together, for every agent version the Tenant stores, whose runtime section may set a lower one (`limits.skills`).

<a id="get-the-tenants-runtime-limits"></a>

### Get the Tenant's Runtime limits

```http
GET /v1/tenant/limits
```

The sizes, counts and deadlines the Runtime holds what crosses it to: the Tenant's (Tenant setting `limits.config`), with the default for each it leaves out.

<a id="set-the-tenants-runtime-limits"></a>

### Set the Tenant's Runtime limits

```http
PUT /v1/tenant/limits
```

Replaces the Tenant's Runtime limits: a limit left out takes its default. A limit above its ceiling, which a dependency sets, is `400` naming the ceiling, and nothing is written.
