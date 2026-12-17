# Models

Choose the model providers and the model a Tenant's sessions call.

The Tenant holds each provider's credential. Your app, the agent loop and the sandbox never see
it.

```sh
npx nylorun tenant models set
```

The command lists the Tenant's model catalog, asks for a provider, a model, and its sign-in (an
API key, or the provider's OAuth), and sets the Tenant's model. It does not make a test request:
[test the key](#test-or-remove-a-provider) or send a message in Studio to check access. The
**Models** tab of Studio's [Tenant page](studio.md#the-tenant) uses the same routes. The first
run installs the provider sign-in library under `~/.nylorun/lib/`.

For CI, pass the provider and model, and pipe the API key in on standard input. The key is never
an argument, and a terminal on standard input is refused (exit 2). OAuth providers need the
prompts.

```sh
printenv OPENAI_API_KEY | npx nylorun tenant models set --provider openai --model gpt-5
```

| Command                                                                                                   | What it does                                                                                                             |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `tenant models set`                                                                                       | Prompts for a provider, model, and sign-in.                                                                              |
| `tenant models set --provider <id> --model <id> [--base-url <url>]`                                       | The same with the API key on standard input. `--base-url` is for a custom OpenAI-compatible endpoint, provider `custom`. |
| `tenant models set --provider google-vertex --model <id> --host-identity --project <id> --location <loc>` | Uses the Host's Google identity, with no key. See [The Host's identity](#the-hosts-identity).                            |
| `tenant models select <provider> [--model <id>]`                                                          | Switches to a provider that already has a credential, keeping its model (or `--model`) and endpoint.                     |
| `tenant models get [--json]`                                                                              | The Tenant's model.                                                                                                      |
| `tenant models providers [--json]`                                                                        | The providers with a credential, and the one in use.                                                                     |
| `tenant models catalog [--json]`                                                                          | Every provider and model the Runtime knows.                                                                              |

Every command takes `--tenant <name>`.

## Providers and the Tenant's model

A Tenant keeps one credential per provider it connected, and one of them is the model in force.
These routes are the Management API: they take a management key. `admin.models` in the
[Admin SDK](../reference/admin-sdk.md) calls them.

| Route                                       | Admin SDK                  | What it does                                                         |
| ------------------------------------------- | -------------------------- | -------------------------------------------------------------------- |
| `GET /v1/tenant/models`                     | `admin.models.catalog()`   | Every provider and model the Runtime knows, with what each reads.    |
| `GET /v1/tenant/providers`                  | `admin.models.providers()` | The providers with a credential: model, auth type, and `active`.     |
| `GET /v1/tenant/model`                      | `admin.models.get()`       | The model in force, or `{ "configured": false }`.                    |
| `PUT /v1/tenant/model`                      | `admin.models.put()`       | Stores a provider's credential and makes its model the one in force. |
| `PUT /v1/tenant/model/selection`            | `admin.models.select()`    | Chooses among the providers that have a credential.                  |
| `POST /v1/tenant/providers/{provider}/test` | None                       | Makes one short call with the stored key.                            |
| `DELETE /v1/tenant/providers/{provider}`    | None                       | Removes the provider and its key.                                    |

<!-- doc-test: typescript -->

```ts
import { createAdmin } from "@nylorun/admin";

const admin = createAdmin();

await admin.models.put({
  idempotencyKey: crypto.randomUUID(),
  provider: "openai",
  model: "gpt-5",
  auth: { type: "api_key", key: process.env.OPENAI_API_KEY! },
});
await admin.models.select({
  idempotencyKey: crypto.randomUUID(),
  provider: "openai",
  model: "gpt-4.1",
});
```

`auth` is one of `api_key` (`key`), `oauth` (what the provider's sign-in returns), `workload`
(see [The workload token](#the-workload-token)), `host_identity`, or `provider`. The answer and
`GET /v1/tenant/model` name the `authType`, never the secret.

`auth: { type: "provider" }` keeps no key: on a Host whose operator runs a credential provider
for sessions (Host feature `session-credentials`, else `400`), each model call asks it for the
key of the session the call belongs to. A call it has no key for, or that it fails to answer,
fails as `auth` with a message that starts `credential_unavailable:`. A provider test of such a
model is `409`. See
[A session's credentials](../self-hosting/docker-compose.md#a-sessions-credentials).

### Test or remove a provider

`POST /v1/tenant/providers/{provider}/test` makes one short call to the provider's model with its
stored credential, once and without retries. It answers `ok`, else a `code` (`auth` for a
rejected key) and a `message`, with the time it took in `ms`. Saving a key never waits on a test.

```sh
curl -X POST "$NYLORUN_RUNTIME_URL/v1/tenant/providers/openai/test" \
  -H "Authorization: Bearer $NYLORUN_MANAGEMENT_KEY" -H "Nylorun-Protocol: 21"
```

```json
{ "provider": "openai", "model": "gpt-5", "ok": true, "ms": 412 }
```

`DELETE /v1/tenant/providers/{provider}` removes the provider and its key, and answers the
providers left. When it was the model in force, the Tenant falls back to another connected
provider, or has none. Both routes answer `404` for a provider that is not connected.

### The Host's identity

On a Host whose operator sets `NYLORUN_MODEL_HOST_IDENTITY=google-vertex`, a Tenant may call
Google's Vertex AI models with the Host's own Google credentials (Application Default
Credentials) in place of a key. The credential (`auth: { type: "host_identity", project,
location }`) holds only the Google Cloud project and location. Every Tenant on the Host may use
it, so a Host that serves several organizations must not set the variable.

## A session's model

A session calls the Tenant's model unless its agent version or the session itself names another.
`GET /v1/sessions/{id}` answers `model`: the model the session's turns call, and why.

```json
{
  "model": {
    "provider": "google-vertex",
    "model": "gemini-4-argon",
    "source": "tenant",
    "reason": "provider_not_connected",
    "requested": { "provider": "anthropic", "model": "claude-opus-5-5", "by": "manifest" }
  }
}
```

| Field       | Meaning                                                                                                                                                                                                         |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `source`    | `manifest`: the model the session's agent version names (`model` in `AGENT.md`). `role`: the model the version names for the session's role. `session`: the session's own choice. `tenant`: the Tenant's model. |
| `role`      | With `source: "role"`, the role.                                                                                                                                                                                |
| `reason`    | On a fallback to the Tenant's model, why the model asked for isn't used: `provider_not_connected`, `not_in_catalog`, or `invalid_model`.                                                                        |
| `requested` | The model asked for, and `by` whom (`manifest`, `role` or `session`).                                                                                                                                           |

It is `null` for a flow, and while the Tenant has no model. Each change is a
[`session.model_changed`](events.md#turn-payloads) event, with the `previous` record. `SessionView.model`
types it in `@nylorun/agents`.

### Choose a session's model

An application can choose one of a connected provider's models for one session. The Tenant's
model and every other session's stay as they are.

| Route                            | `@nylorun/agents`      | What it does                                                                |
| -------------------------------- | ---------------------- | --------------------------------------------------------------------------- |
| `GET /v1/sessions/{id}/model`    | `session.model()`      | The model the next turn uses: `source` `session` or `tenant`, and `choice`. |
| `PUT /v1/sessions/{id}/model`    | `session.setModel()`   | Chooses `{ provider, model }` for the session's turns.                      |
| `DELETE /v1/sessions/{id}/model` | `session.clearModel()` | Clears the choice: the next turns use the Tenant's model.                   |

<!-- doc-test: typescript -->

```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
const session = client.session("support-42");
await session.setModel({ provider: "anthropic", model: "claude-opus-5-5" });
console.log(await session.model());
```

A turn calls one model, so the choice changes only while no turn runs or waits
(`409 session_busy`). A provider that is not connected, or a model its catalog does not list, is
`422 request_rejected`. A trusted issuer's token cannot set it (`403 scope_required`). While the
chosen provider is disconnected, the session calls the Tenant's model and keeps its `choice`.

### A subagent's model

A subagent may name its own model: `model:` in its `AGENT.md` or `agents/<name>.md`, or
`.model()` in code. Its calls use it, through the same checks as `model`; when the Runtime can't
use it, the subagent runs on the agent's model and `subagent.started` carries `model` with the
`reason`. A session's own model and its role change only the agent's model. The Model Gate takes
a model a call names only when the session's version names it for one of its subagents. Needs the
Host feature `subagent-model`.

### Roles

An agent may name a model per role, and a session opened with a role runs on that role's model.
Declare roles in the version: `roles:` in `AGENT.md`, `roles` in an agent plugin's
`runtime.json`, or `harness.roles` in an agent manifest. Each maps a role name (a lowercase
letter, then up to 31 lowercase letters, digits and `-`) to `<provider>/<model>`.

```yaml
---
name: builder
model: anthropic/claude-sonnet-4-5
roles:
  planner: anthropic/claude-opus-5-5
  reviewer: openai/gpt-5
---
```

Open the session with `role`: `PUT /v1/sessions/{id}` with `{ "agent": "builder", "role":
"planner" }`, `createSession({ agent: "builder", role: "planner" })`, or an A2A message's
`metadata.role`. The role is fixed once the session exists. Its model goes through the same
checks as `model`, so a provider that is not connected falls back to the Tenant's model with a
`reason`. A role the version does not declare is `400 unknown_role`, and `details.roles` lists the
roles it declares.

### Reasoning effort

An agent may say how hard the model reasons: `effort:` in `AGENT.md` (and in a subagent's file),
`plugin.effort` in an agent manifest v9, or `harness.effort`. The levels are `low`, `medium`,
`high`, `xhigh` and `max`.

```yaml
---
name: reviewer
model: anthropic/claude-opus-5-5
effort: high
---
```

A subagent with no `effort` of its own takes its agent's when it runs on the same model, and the
operator's default otherwise. The Model Gate sends the level only to models that reason:

- A call that names no level is sent at the operator's default (Host tuning
  `gates.effortDefault`, `medium`).
- No call goes above the operator's ceiling (`gates.effortMax`, `max`).
- A level the model lacks is sent as the highest level it has below, else its lowest. A model with
  `low` to `high` asked for `max` is sent `high`.

`GET /v1/tenant/models` lists each model's levels, up to the ceiling (`efforts`; empty for a model
that doesn't reason), and each model call records the level it was sent at (`effort` in
`GET /v1/sessions/{id}/model-calls`). Host feature `model-effort`.

## First-start seed

On the first `nylorun start`, an empty Tenant can take its model from `.env`:

```dotenv
MODEL_PROVIDER=openai
MODEL=gpt-4.1
MODEL_PROVIDER_API_KEY=sk-...
MODEL_PROVIDER_BASE_URL=https://your-provider.example/v1
```

`MODEL_PROVIDER_BASE_URL` is required only for a custom OpenAI-compatible endpoint. After the
first write, the Tenant's model vault is authoritative.

## Custom and local models

Point a custom OpenAI-compatible endpoint (provider `custom`) at its base URL. A local server
such as Ollama is reached at `host.docker.internal`.

```sh
printenv MODEL_KEY | npx nylorun tenant models set --provider custom \
  --model llama3.2 --base-url http://host.docker.internal:11434/v1
```

The Runtime cannot learn some facts from a custom endpoint, so you give them in `settings` when
you set the model (`admin.models.put`, `PUT /v1/tenant/model`):

| Setting         | Default   | Meaning                                                                                                     |
| --------------- | --------- | ----------------------------------------------------------------------------------------------------------- |
| `contextWindow` | 32,768    | The model's context window, in tokens.                                                                      |
| `maxTokens`     | 8,192     | The most tokens one answer may hold.                                                                        |
| `reasoning`     | Unset     | Whether the model reasons.                                                                                  |
| `inputs`        | Text only | What else it reads: `image`, `pdf`, `audio`, or `video`. See [Inputs](#inputs).                             |
| `compat`        | Unset     | Compatibility settings for the endpoint's OpenAI dialect, such as `thinkingFormat` or `chatTemplateKwargs`. |
| `headers`       | Unset     | Headers sent on every call, such as a gateway's routing header.                                             |
| `callHeaders`   | Unset     | Headers whose value comes from the calling session, per call. See [Headers per call](#headers-per-call).    |

The defaults are small on purpose: an early compaction is better than a failed call. Set them
from the model's documentation.

### Headers per call

A custom endpoint behind a model gateway, such as LiteLLM, can carry headers that are not
credentials. A Runtime that serves several organizations can name each call's organization, so
the gateway attributes and budgets it while the call is made:

<!-- doc-test: typescript -->

```ts
import { createAdmin } from "@nylorun/admin";

const admin = createAdmin();

await admin.models.put({
  idempotencyKey: crypto.randomUUID(),
  provider: "custom",
  model: "claude",
  baseUrl: "https://litellm.internal/v1",
  auth: { type: "api_key", key: process.env.GATEWAY_KEY! },
  settings: {
    callHeaders: { "x-nylorun-org": { from: "session.metadata", key: "org" } },
  },
});
```

A `callHeaders` value takes its source from the session that makes the call:

| Source                              | Sends                                       |
| ----------------------------------- | ------------------------------------------- |
| `{ from: "session.metadata", key }` | The value of `key` in the session's metadata. |
| `{ from: "session.id" }`            | The session's id.                           |
| `{ from: "session.owner" }`         | The session's owner, when it is a person.   |

A subagent's or flow step's call reads the session that owns its sandbox, so a whole run sends the
same values. A source with no value sends no header. Settings saved with the older names
(`agent.label`, `agent.id`) read as `session.metadata` and `session.id`. Both maps are settings, read back by
`GET /v1/tenant/model`, never secrets: neither may set `authorization` (the `auth` sends it), a
hop-by-hop or transport header, or `Nylorun-*`, and a name appears once across both. Studio keeps
them when it saves the model. A Runtime that serves one organization needs none of this: the
gateway's key already names it.

### The workload token

A custom endpoint may take `auth: { type: "workload" }` in place of a key: the Runtime sends its
workload token, a short-lived token your platform rotates through a file, as the endpoint's
bearer, read at each call. Only provider `custom` takes it. The operator gives the Runtime the
token; see [The workload token](../deploy/vm.md#the-workload-token). `nylorun start` does not
pass the workload token's variables yet, so a local Tenant cannot use it.

## Inputs

Every model reads `text`. A model also reads `image`, `pdf`, `office` (Word, Excel, PowerPoint),
`audio`, or `video` when its catalog says so, or when you add the input and its API carries it.

| Field           | Where                                       | Meaning                                                     |
| --------------- | ------------------------------------------- | ----------------------------------------------------------- |
| `inputs`        | Each model in `GET /v1/tenant/models`       | What it reads: its catalog's inputs and the ones you added. |
| `addableInputs` | Each model in `GET /v1/tenant/models`       | What its API carries that its catalog does not list.        |
| `inputs`        | Each provider in `GET /v1/tenant/providers` | What the provider's current model reads.                    |

| Input            | APIs that can carry it                                                             |
| ---------------- | ---------------------------------------------------------------------------------- |
| `image`          | Every API                                                                          |
| `pdf`            | Anthropic, OpenAI (Responses and OpenAI-compatible completions), Azure, and Google |
| `office`         | OpenAI Responses                                                                   |
| `audio`, `video` | Google, and OpenAI-compatible completions                                          |

Add inputs to a catalog model with the Management API:

<!-- doc-test: typescript -->

```ts
import { createAdmin } from "@nylorun/admin";

const admin = createAdmin();

await admin.models.setInputs({
  provider: "openai",
  model: "gpt-4.1",
  inputs: ["pdf"],
});
```

`setInputs` (`PUT /v1/tenant/models/inputs`) takes only inputs in the model's `addableInputs`
and replaces the ones you added before; its catalog's inputs always stay, and an empty list
removes the additions. The Tenant keeps them in its setting `model.inputs`.

**A custom endpoint reads text only by default.** Set what it reads in `settings.inputs` when you
set the model: `image`, `pdf`, `audio`, or `video`. `office` is refused there.

<!-- doc-test: typescript -->

```ts
import { createAdmin } from "@nylorun/admin";

const admin = createAdmin();

await admin.models.put({
  idempotencyKey: crypto.randomUUID(),
  provider: "custom",
  model: "llava",
  baseUrl: "http://host.docker.internal:11434/v1",
  settings: { inputs: ["image"], contextWindow: 131_072 },
  auth: { type: "api_key", key: process.env.MODEL_KEY! },
});
```

On the Tenant page's **Models** tab in Studio, each connected provider's model has an **Inputs**
line: what its catalog reads is checked and fixed, and what you may add toggles through
`setInputs`. The custom endpoint's form has **Images**, **PDF**, **Audio**, and **Video**
checkboxes, saved in `settings.inputs`.

Any file may be sent in a message, whatever the model reads. The harness learns the model's
inputs when each turn starts (`turn.start.model`) and decides how each file reaches the model:
Nylorun's harness sends a file the model reads as itself, inlines a text file, and writes a note
for anything else. A [custom harness](../build/harness.md) that sends a kind the model cannot read
fails the call with the model failure `unsupported_input`, and a file past the Runtime limit
`modelFileBytes` fails it with `invalid_request`. See [Files](files.md#what-the-model-reads).

## Timeouts and retries

The Model Gate makes each provider call within the Tenant's [Runtime limits](limits.md), read for
each call:

| Limit                  | Default | Meaning                                                                                               |
| ---------------------- | ------- | ----------------------------------------------------------------------------------------------------- |
| `modelRequestMs`       | 600 s   | The longest one provider request may take.                                                            |
| `modelIdleMs`          | 300 s   | How long a provider's stream may go without an event before the attempt is abandoned and tried again. |
| `modelAttempts`        | 3       | Attempts per model call, the first included.                                                          |
| `modelRetryDelayMs`    | 2 s     | The delay before the second attempt. It doubles each time, with jitter.                               |
| `modelProviderRetries` | 2       | Retries the provider's SDK makes within one attempt.                                                  |
| `modelRetryDelayMaxMs` | 60 s    | The longest delay the provider's SDK waits before one of those retries.                               |
| `modelCallBytes`       | 32 MiB  | The largest model call body the Model Gate reads.                                                     |
| `modelFileBytes`       | 8 MiB   | The largest file the Model Gate sends a model.                                                        |

A slow local model may need a longer `modelRequestMs`:

```sh
echo '{ "limits": { "modelRequestMs": 1200000 } }' > limits.json
npx nylorun tenant settings limits put limits.json
```

A `put` replaces every limit, so keep each limit the Tenant changes in that file.

The hop to the Model Gate has its own timeout, set in the deployment's
[Host tuning](../deploy/vm.md#host-tuning): a `modelRequestMs` longer than it is cut there.

## Usage and budgets

<!-- doc-test: typescript -->

```ts
import { createAdmin } from "@nylorun/admin";

const admin = createAdmin();

await admin.models.budgets.put({
  budgets: [
    { scope: "tenant", period: "month", limitUsd: 500 },
    { scope: "manifest", id: "triage", period: "day", limitUsd: 5 },
    { scope: "turn", limitTokens: 200_000 },
  ],
});

const used = await admin.models.usage({ scope: "manifest", id: "triage", period: "day" });
console.log(used.costUsd);
```

A budget is a hard cap on model spend. Before each call, the Model Gate checks the scope's spend
against it; once it is reached, the call fails and the turn fails with `model.budget_exhausted`.

| Scope      | Caps                                                    | Rules                                   |
| ---------- | ------------------------------------------------------- | --------------------------------------- |
| `tenant`   | Every session of the Tenant.                            | Needs `period`, `day` or `month` (UTC). |
| `manifest` | The sessions of the agent `id` names, all its versions. | Needs `id` and `period`.                |
| `turn`     | Each turn on its own.                                   | Takes no `id` and no `period`.          |

Each budget sets `limitUsd`, `limitTokens`, or both. A custom endpoint's calls cost $0, so cap
them with `limitTokens`. `put` replaces every budget, and an empty list removes them. Set one
budget per scope and `id`, and at most the Runtime limit `modelBudgets` (100 by default).

Usage takes the same scopes, with `period` `day`, `month`, or `total`. Each recorded call that
`admin.models.exportCalls()` and `nylorun tenant calls` return carries, in `manifestName`, the
name of the agent it ran for. A call a subagent made also names it in `agent` (`{id, path}`, the
path `<agent>/<subagent>`); `agent` is null for the agent's own calls and for calls recorded before
the Runtime kept it. Budgets and usage by `manifest` count a subagent's calls as its agent's.

| Route                            | Admin SDK                         | CLI                                                              |
| -------------------------------- | --------------------------------- | ---------------------------------------------------------------- |
| `GET /v1/tenant/usage`           | `admin.models.usage()`            | `nylorun tenant usage --scope manifest --id triage --period day` |
| `GET` / `PUT /v1/tenant/budgets` | `admin.models.budgets.get\|put()` | `nylorun tenant budgets get\|put <file>`                         |
| `GET /v1/tenant/calls/model`     | `admin.models.exportCalls()`      | `nylorun tenant calls`                                           |

These routes are the Management API: they take a management key. The Tenant page's **Usage** tab
in [Studio](studio.md#the-tenant) shows what model calls used today, this month, and in all, and
edits the budgets. Each endpoint's request and response are in the
[Management API reference](../reference/management-api.md#models).

### A session's usage by token kind

A session's usage splits its cost by the kind of token it paid for, at the prices in force when
each call was made:

<!-- doc-test: typescript -->

```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
const session = client.session("support-42");
const usage = await session.usage();
console.log(usage.costUsd, usage.costSplit); // { input, cacheRead, cacheWrite, output } in USD
console.log(usage.modelTimeMs); // the calls' durations, added up

const { calls } = await session.modelCalls();
for (const call of calls) console.log(call.startedAt, call.endedAt, call.usage?.costSplit);
```

| Field         | Meaning                                                                                                                                        |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `costSplit`   | Cost in USD of uncached input (`input`), input read from the provider's cache (`cacheRead`), input written to it (`cacheWrite`), and `output`. |
| `splitCalls`  | How many calls `costSplit` counts.                                                                                                             |
| `modelTimeMs` | The calls' durations, added up.                                                                                                                |
| `timedCalls`  | How many calls `modelTimeMs` counts.                                                                                                           |

Each model call also says what its input was made of (`promptParts`), in tokens: `instructions`
(the system prompt, with the skills' descriptions), `tools` (the tool definitions), `messages` (what
the user and the model said, with the model's tool calls), `toolOutputs`, `files` (files and
images), `summary` (a compaction's summary of earlier history) and `context` (other context the
harness added). Providers report one input total, so the Runtime estimates the parts from the call
it sent (by characters, a file or image at a fixed size) and scales them to that total: they add up
to the call's uncached, cached and cache-write input. It is `null` on calls recorded before the
Runtime kept it.

The routes are `GET /v1/sessions/{id}/usage` and `GET /v1/sessions/{id}/calls/model` (each with
an optional `turnId`). Studio's session **Usage** tab shows this ledger. See
[Read a session's recorded model usage](../reference/runtime-api.md#read-a-sessions-recorded-model-usage).

> [!NOTE]
> **Provider keys stay in the Runtime**
>
> Do not put provider keys in agents, sessions, session secrets, the project link, or source
> control. They never reach your app, the agent loop, or a sandbox.

## Next step

- [Sessions](sessions.md): Open a session that uses this model.
- [Secrets and credentials](credentials.md): Where the model key and an agent's secrets live.
