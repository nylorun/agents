# Secrets and credentials

Write the keys a workspace's sessions use for their MCP servers and their shell.

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
await client.workspaces.put("projects/acme");

// The agent's runtime section declares the slot "linear": a bearer token for
// https://mcp.linear.app/mcp. Opening a session points the workspace at that version, and the
// value takes the slot's type and URL.
await client.workspaces.secrets.put("projects/acme", "linear", { value: process.env.LINEAR_TOKEN! });

const session = await client.createSession({ agent: "triage", workspace: "projects/acme" });
await session.input("List my open issues", { idempotencyKey: crypto.randomUUID() });
```

Secrets live in a [workspace's](workspaces.md) vault. Your app server writes them on the
Runtime API, and every session in the workspace uses them. Each workspace has its own vault; a
key many workspaces use is written into each. Model keys are separate: they stay in the Tenant;
see [Models](models.md).

`PUT` to an existing name replaces the secret; the next request uses the new value. Values are
write-only: `list`, `get`, and `delete` return names, types, and bindings, never a value. An
application key writes secrets in every workspace of the Tenant. Acting for a person with
`client.as()`, writing one takes `workspaces:write`; a trusted issuer's token reaches only the
workspaces its identity file's `workspaces` grants, and those whose owner guard is its subject.

| Call                                                      | HTTP                                          | Does                                                                                                   |
| --------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `client.workspaces.secrets.put(workspace, name, secret)`  | `PUT /v1/workspaces/{id}/secrets/{name}`      | Create or replace one: `{ value }` for a [slot](#secret-slots), or a [typed secret](#typed-secrets).   |
| `client.workspaces.secrets.list(workspace)`               | `GET /v1/workspaces/{id}/secrets`             | Every secret's name, type, and binding.                                                                |
| `client.workspaces.secrets.get(workspace, name)`          | `GET /v1/workspaces/{id}/secrets/{name}`      | One secret's metadata.                                                                                 |
| `client.workspaces.secrets.delete(workspace, name)`       | `DELETE /v1/workspaces/{id}/secrets/{name}`   | Remove one. The next request that would have used it gets none.                                        |

In Studio, write them on the workspace's **Vault** tab (pick the workspace in the sessions
list's **Workspace** filter): it lists each slot the version its
sandbox follows declares, and **Set value** asks only for the value. From a terminal,
`nylorun workspaces secrets put <id> <name>` reads a slot's value from standard input, never
from the arguments:

```sh
printf %s "$LINEAR_TOKEN" | npx nylorun workspaces secrets put projects/acme linear
```

`workspaces secrets list`, `get`, and `rm` do the rest. Request and response shapes are on
[Write a workspace's secret](../reference/runtime-api.md#write-a-workspaces-secret).

## Secret slots

An [agent](agents.md) declares the secrets it needs in its runtime section's `secrets`: each
name, its type, its binding, whether it is `required`, and a `description`, never a value. Its
harness section names the slot each MCP server authenticates with in `credential`, and the
slots a skill's scripts read in its `secrets`. In an agent folder, a `${NAME}` in an `mcp.json`
header declares both: `"Authorization": "Bearer ${LINEAR_TOKEN}"` becomes the server's
`credential` and a `bearer` slot bound to its URL (see [MCP](../build/mcp.md#credentials)). The
compiled document:

```json
"harness": {
  "mcpServers": {
    "linear": { "name": "linear", "type": "streamable-http", "url": "https://mcp.linear.app/mcp", "credential": "linear" }
  }
},
"runtime": {
  "kind": "none",
  "secrets": {
    "linear": { "type": "bearer", "url": "https://mcp.linear.app/mcp", "required": true }
  }
}
```

Both are checked when the agent is published: a `credential` names a `bearer` or `headers` slot
bound to the server's exact URL, and a skill's `secrets` name `environment_secret` or
`environment_variable` slots, or the publish is `422 manifest_inconsistent`. A server that names
no `credential` still matches a secret by its URL.

### The slots a workspace takes

A workspace takes the slots of the agent version its sandbox follows (`sandboxAgent` in its
view): a session that opens in it, or starts a turn, while no other session in it has a turn
points it at the session's version. A new workspace has no slots yet, so you can write a slot's
value before its first session: it is kept as an `environment_variable`, and the session that
opens there moves it into the slot of its name, with the slot's type and binding. A value the
slot cannot take (a `headers` slot needs `{ headers }`) stays a plain variable, unused.

* **With slots.** A write sends the value: `{ value }`, or `{ headers }` for a `headers` slot.
  The slot's `url` comes from the agent, so app code cannot change which server a key is for. A
  name the version does not declare is `409 secret_not_in_manifest`, and so is a typed write
  whose binding differs from the slot's.
* **Without slots** (no session has opened in it yet, or its version declares none). A typed
  write, or `{ value }`, which writes an `environment_variable` until a session binds the
  workspace to a version that declares the name as another slot.

To add a slot, publish a version that declares it and open a session on it in the workspace,
then write the value. While a required slot of the version has no value, the workspace's state
is `input_required`, with the reason `secret_unset` (see [State](workspaces.md#state)). Secrets
the version does not declare stay, unused.

### Route a slot

A `bearer` or `headers` slot's write may also name `via`, where the credential's requests go
(Host feature `secret-routing`). The agent names the server's own URL, and each installation
routes it:

```json title="runtime.json"
{
  "secrets": {
    "delegate": { "type": "bearer", "url": "https://tools.example.internal/delegate", "required": true }
  }
}
```

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
await client.workspaces.secrets.put("teams/web", "delegate", {
  value: process.env.DELEGATE_TOKEN!,
  via: "https://tools.prod.example.com/delegate",
});
```

```sh
printf %s "$TOKEN" | npx nylorun workspaces secrets put teams/web delegate --via https://tools.prod.example.com/delegate
```

At each request the secret's `via` wins, else the slot's `via` in the version the workspace
follows, else none: the request goes to the slot's `url`. The slot's `url` still picks the
credential. `via` takes the same URLs as [Gateway credentials](#gateway-credentials). A secret's
view shows the `via` in force, never its value.

## Typed secrets

A workspace with no slots takes typed writes: the type, the binding, and the value together.

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
await client.workspaces.secrets.put("projects/beta", "linear", {
  type: "bearer",
  url: "https://mcp.linear.app/mcp",
  value: process.env.LINEAR_TOKEN!,
});
```

The CLI takes the same JSON from a file, or from standard input with `-`:
`nylorun workspaces secrets put <id> <name> <secret.json|->`.

## Secret types

| `type`                 | Fields                                               | Used by                                                                                                                                                              |
| ---------------------- | ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bearer`               | `url`, `value`, `via?`, `identity?`, `toolPrefix?`   | MCP servers at `url`: sends `Authorization: Bearer <value>`.                                                                                                         |
| `headers`              | `url`, `headers`, `via?`, `identity?`, `toolPrefix?` | MCP servers at `url`: sends every header of the map, such as `x-api-key`, or two keys at once.                                                                       |
| `workload`             | `url`, `via`, `identity?`, `toolPrefix?`             | MCP servers at `url`, through the gateway at `via`: sends the Runtime's workload token. It holds no value. See [The workload credential](#the-workload-credential). |
| `environment_secret`   | `value`, `allowedHosts`, `inject?`                   | A CLI in the workspace's sandbox. See [Shell credentials](#shell-credentials).                                                                                      |
| `environment_variable` | `value`                                              | A plain variable every command in the sandbox sees.                                                                                                                  |

A slot declares the same fields without `value` or `headers`, and no slot is of type
`workload`. For `bearer`, `headers`, and `workload` the name is a label of 1 to 64 letters,
digits, `.`, `_`, and `-`. For `environment_secret` and `environment_variable` the name is the
variable's name.

Header names may not be the MCP transport's own headers (`Content-Type`, `Accept`,
`Mcp-Session-Id`, and the like), `Idempotency-Key`, or `Nylorun-*` (`400`). A credential header
replaces a header of the same name the agent sets.

## How a credential is chosen

A tool credential is bound to one URL: the URL the agent names for the MCP server. A session
uses the slot the server names in `credential`, else the credential bound to its URL. A
workspace holds at most one `bearer` or `headers` credential per URL; a second one is
`409 credential_conflict` at the write. With no match, the server is called without a
credential; one that needs a key answers `401`.

On a Host whose operator runs a credential provider for sessions (Host feature
`session-credentials`), a server with no match in the workspace's vault gets the headers the
provider gives for the session, and a shell variable the provider lists for the session is
released only to the hosts it names. The workspace's own secret still wins. When the provider
fails, the call is refused with `credential_unavailable`; a `401` or `403` on a credential it gave
asks it again and retries once. A variable the provider says the session's workspace can't use
(no vault the workspace attaches holds it, or the one that does has no value) is still set to
`nylorun_managed`, so a script runs; a request that sends it to one of its hosts is refused with
`credential_unavailable`, a message naming the variable, and a
[`credential.missing`](events.md#egress-payloads) event with the reason and vault. A request to
that host without it goes as it was sent when the sandbox may reach the host anyway, such as by
`network.allow`; such a variable never lets a sandbox reach a host it could not before. Each credentialed request is an
[`egress.request`](events.md#egress-payloads) event. See
[A session's credentials](../self-hosting/docker-compose.md#a-sessions-credentials).

A `401` from the server, or from the gateway named by `via`, reaches the model as
`credential_rejected` and is not retried. So does a gateway's report that the server behind it
answered `401`, such as LiteLLM's `auth_required` for a token the provider revoked, even when
the gateway itself answers `200`; the server's discovery is then `failed`, so your product can
ask the person to connect again. The call's `tool.completed` names the credential in
[`error.credential`](events.md#tool-payloads): the server's URL without its query string or fragment, whether one was sent, and, from a
credential provider that had none, its reason. A server that refuses at discovery adds no tools, so
the model never calls it: its [`mcp.discovered`](events.md#tool-payloads) entry names the same
`credential`. See [MCP errors](../build/mcp.md#errors).

A key acts as whoever made it. Put a person's own token, such as a personal access token, in
their own workspace with `owner` set to them (the [owner guard](workspaces.md#owner-guard)), and
a key that acts for your organization in the workspaces your app gives everyone.

## Coverage

Before opening sessions, check what an agent version's MCP servers would get from a workspace's
secrets, with the [Admin SDK](../reference/admin-sdk.md):

<!-- doc-test: typescript -->
```ts
import { createAdmin } from "@nylorun/admin";

const admin = createAdmin();
const coverage = await admin.coverage({ agent: "triage", workspace: "projects/acme" });

for (const entry of coverage.entries) console.log(entry.status, entry.name, entry.message);
```

`POST /v1/tenant/credential-coverage` with `{ agent, workspace }` (the Management API, Host
feature `credential-coverage`) answers one entry per remote MCP server the version declares,
its subagents' and a flow's agents' included. `agent` is `name` or `name@n`.

| `status`  | A session would                                                                                       |
| --------- | ----------------------------------------------------------------------------------------------------- |
| `covered` | Send `credential`: the workspace, the secret's name, and its `via`.                                   |
| `missing` | Call the MCP server without a credential, which only a public server accepts.                         |

`complete` is `true` when every entry is `covered`. Nothing reads a secret or calls a server. In
Studio, a session's **Agent** tab shows this check in its **Workspace** view. The CLI runs it
with a management key:

```sh
npx nylorun tenant coverage --agent triage --workspace projects/acme
```

See [Check an agent's credentials in a workspace](../reference/management-api.md#check-an-agents-credentials-in-a-workspace).

## Gateway credentials

Nylorun does not sign people in to MCP servers or refresh their tokens. For a server that takes
only a person's OAuth sign-in, use an MCP gateway that holds each person's sign-in. Write one
credential with the gateway's key, with `via` and an identity header:

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
await client.workspaces.secrets.put("users/u_7c41/web", "notion", {
  type: "bearer",
  url: "https://mcp.notion.com/mcp", // what the agent names
  value: process.env.GATEWAY_KEY!, // the gateway's key
  via: "https://gateway.internal/mcp/notion", // where the requests go
  identity: { header: "X-User-Id" }, // the session owner
});
```

| Field      | Meaning                                                                                                                                                                                                              |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `via`      | Send the requests to this URL instead of `url`. `url` still picks the credential, and tool names keep the agent's server name. An `https` URL (`http` only to a loopback host) with no userinfo, query, or fragment. |
| `identity` | `{ header }`: add the session's `ownerUserId` in this header, for a gateway that keeps each person's accounts. A session owned by `installation` sends none.                                                        |

For a session owned by `u_7c41`, the gateway receives `Authorization: Bearer <the gateway's
key>` and `X-User-Id: u_7c41`. The value comes from the session record; nothing the model or an
agent says changes it. A session your app opens with an application key and no `ownerUserId` is
owned by `application`, which is what the gateway then receives: set `ownerUserId` on every
session a gateway serves. Check that your gateway does not treat a missing identity header as an
administrator or a default user. Every tool argument and result passes through the gateway.

### Gateway tool prefix

Some gateways put a prefix before each tool name they list: LiteLLM's per-server endpoint lists
GitHub's `create_issue` as `github-create_issue`, and no setting turns that off. Give the prefix
in `toolPrefix`, with `via`:

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
await client.workspaces.secrets.put("users/u_7c41/web", "github", {
  type: "headers",
  url: "https://api.githubcopilot.com/mcp/", // what the agent names
  via: "https://litellm.internal/mcp/github", // LiteLLM's endpoint for the server
  toolPrefix: "github-", // what LiteLLM puts before each tool name
  headers: { Authorization: `Bearer ${process.env.LITELLM_KEY!}` },
});
```

The Runtime takes the prefix off what the gateway lists, and calls each tool by the name the
gateway listed. Tool names (`github__create_issue`), the agent's `tools` settings, and
[tool policy](tool-policy.md) rules then name the server's own tools, whether or not a gateway
is in between. A listed tool that lacks the prefix keeps its name, and the server's
`mcp.discovered` message names it.

A `bearer` or `headers` slot may name `toolPrefix` too, with or without its own `via` (Host
feature `secret-routing`), so the agent says how the gateway lists the tools and each
installation routes them:

```json title="runtime.json"
{
  "secrets": {
    "github": { "type": "headers", "url": "https://api.githubcopilot.com/mcp/", "toolPrefix": "github-", "required": true }
  }
}
```

```sh
printf '{"headers":{"Authorization":"Bearer %s"}}' "$LITELLM_KEY" \
  | npx nylorun workspaces secrets put teams/web github - --via https://litellm.internal/mcp/github
```

The prefix applies whenever the credential's requests go to a `via`. A write may also send
`toolPrefix` when there is a `via`, the write's or the slot's; the slot's prefix wins, and a
write that names another is accepted, with a warning in the Runtime's log. A secret's view
(`list`, `get`) shows the `via` and `toolPrefix` in force. A `PUT` to the same name replaces
them with the rest of the credential.

### The workload credential

A `workload` credential holds no value: the Runtime sends its own workload token, a short-lived
token your platform rotates through a file, as `Authorization: Bearer <token>` to `via`, with
the identity header when it sets one, and only when the operator allows `via`'s origin. It
fills no secret slot, so write it as a [typed secret](#typed-secrets), bound to the URL the
agent names. A `401` from the gateway is `credential_rejected`, with `error.gateway` naming its
origin, so an expired or unrotated token shows.

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
await client.workspaces.secrets.put("users/u_7c41/web", "notion", {
  type: "workload",
  url: "https://mcp.notion.com/mcp",
  via: "https://connections.example.com/mcp/notion",
  identity: { header: "X-User-Id" },
});
```

The operator gives the Runtime the token and the origins it may go to; see
[The workload token](../deploy/vm.md#the-workload-token). `nylorun start` does not pass the
workload token's variables yet, so a local Tenant cannot use a `workload` credential.

## Preview an MCP server

List a server's tools with a workspace's credential for its URL, before an agent names it. The
preview connects, lists the tools within 15 seconds, and calls none.

```sh
npx nylorun tenant mcp inspect https://mcp.linear.app/mcp --server linear --workspace projects/acme
```

| Flag               | Meaning                                                                                                             |
| ------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `--server <name>`  | The server name the model's tool names are made with. Default: from the URL's host (`linear` for `mcp.linear.app`). |
| `--workspace <id>` | The workspace whose credential for the URL is sent. Without it, none is sent.                                       |
| `--sse`            | The server speaks `sse`. Default `streamable-http`.                                                                 |
| `--tenant <name>`  | The local Tenant to ask.                                                                                            |
| `--json`           | Print the answer as JSON.                                                                                           |

`admin.mcp.preview({ url, name?, type?, workspace? })` returns the same answer. Each tool comes
with the name the model would call it in our harness, its hints, and the size of its input
schema; `renamed` lists the tools whose model name is not `<server>__<tool>`. A preview sends
the credential's headers and `via`, never an identity header.

A server that answers `401` returns `authRequired` instead of tools, with the server's sign-in
metadata: it needs a key, or a gateway. A server that cannot be listed is
`502 mcp_preview_failed`, with `details.failure` the code a tool call would have had. See
[Preview an MCP server's tools](../reference/management-api.md#preview-an-mcp-servers-tools).

## Shell credentials

A skill that runs a CLI such as `gh`, `aws`, or `curl` in the workspace's sandbox authenticates
with an `environment_secret`. The value never enters the sandbox. The secret's name is the
variable's name, and the skill names the slots it reads in its `secrets`.

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
await client.workspaces.secrets.put("users/alice/web", "GH_TOKEN", {
  type: "environment_secret",
  value: process.env.ALICE_GITHUB_TOKEN!,
  allowedHosts: ["api.github.com", "github.com"],
});
```

| `type`                 | Fields                             | The sandbox sees                                                                        |
| ---------------------- | ---------------------------------- | --------------------------------------------------------------------------------------- |
| `environment_secret`   | `value`, `allowedHosts`, `inject?` | `$<name>` set to `nylorun_managed`, never the value.                                    |
| `environment_variable` | `value`                            | `$<name>` set to the value, such as a region. Every command in the sandbox can read it. |

A name is a letter or `_` followed by letters, digits, or `_`. `PATH`, `HOME`, the proxy and CA
bundle variables, and `NYLORUN_*` are reserved.

When a command sends HTTPS to one of `allowedHosts` (exact host names, port 443, at most 32 by
default, the Runtime limit `secretHosts`), the egress gateway sets a header on each request with
the secret's value. `inject` names it, with both fields:

| `inject` field | Without `inject` | Example                                 |
| -------------- | ---------------- | --------------------------------------- |
| `header`       | `Authorization`  | `PRIVATE-TOKEN`                         |
| `format`       | `Bearer {value}` | `Basic {base64:x-access-token:{value}}` |

`{value}` appears once in `format`; `{base64:…}` encodes its part.

The value is read on every request, so a new value applies to the next one. A second
`environment_secret` bound to a host another one has is `409 credential_conflict` at the write.
The host must also be in the version's `network.allowedHosts`. A CLI that pins certificates or
ignores the standard CA bundle variables cannot use this path. See
[Kubernetes](../deploy/kubernetes.md#shell-credentials).

## Next step

- [MCP](../build/mcp.md): Declare MCP servers on the agent.
- [Workspaces](workspaces.md): Share a vault between sessions.
