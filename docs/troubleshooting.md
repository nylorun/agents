# Troubleshooting

Recover when the Tenant, a connection, a publish, a session, a tool, a model, or Studio fails.

Start with the smallest failing layer: Tenant, connection, publish, session, tool, then Studio.

```sh
npx nylorun doctor
npx nylorun status
```

## Tenant does not start

* Run `npx nylorun doctor` and `npx nylorun status --json`.
* Follow `npx nylorun local logs runtime -f`.
* `/ready` returns `503` until the listener, the Tenant, Postgres, and Restate are ready. It does
  not check S2: an unreachable S2 shows as `streams.reachable: false` in the Tenant's status
  (`GET /v1/tenant`).
* Ports are in the Tenant's `docker/.env`. Another Tenant may already hold `8787` or `4161`.
* An identity file of protocol 18 (an `agents` entry with `/`, or `agents` without
  `workspaces`) stops the Runtime at boot. Move the workspace grants to `workspaces`. See
  [Upgrading from protocol 18](self-hosting/identity.md#upgrading-from-protocol-18).
* `NYLORUN_TUNING: <path>: …` means a Host tuning key is unknown, of the wrong kind, or past its
  ceiling. `tenant.upgradeIdleMs` and `tenant.upgradeStartMs` are gone: remove them. See
  [Host tuning](deploy/vm.md#host-tuning). `NYLORUN_CLI_TUNING` stops a `nylorun` command the
  same way; see [The CLI's own waits](run/cli.md#the-clis-own-waits).
* `start` exits 5: this `nylorun` pins an older Runtime than the Tenant last ran. Upgrade
  `nylorun`.

## No Runtime connection

Clients need a complete `{ url, key }`: both `NYLORUN_RUNTIME_URL` and `NYLORUN_SERVER_KEY`, or
`.nylorun/link.json` plus `credentials.json`. A partial environment blocks the Project link
fallback.

The Project link is read from the nearest `.nylorun/` directory, searching upward from the
working directory. The search stops below your home directory, so a `~/.nylorun/` is never read
as a project. A link without `credentials.json`, or a link or credentials file that does not
validate, is `connection_missing` naming the file. `ConnectionError` (`connection_missing`)
names the fix: run `npx nylorun start` in the project, or set `NYLORUN_RUNTIME_URL` and
`NYLORUN_SERVER_KEY`. Outside the project, give the process a key of its own
(`npx nylorun tenant keys put <id>`) and the URL `npx nylorun status` prints.

A `401` means the Runtime refused the key: `credential_required` when none was sent,
`credential_invalid` when the Tenant does not know it (rotated, deleted, or another Tenant's).
Run `npx nylorun tenant keys list` to see the Tenant's keys.

## `426` or an incompatible Runtime

This Runtime serves protocol 19 only. A client of protocol 16, 17, or 18 (an older
`@nylorun/agents`, `@nylorun/admin`, Studio, or `nylorun`) gets
`426 protocol_unsupported`, with the range the Runtime serves in the body. Upgrade the client.

A new client against an older Runtime throws `IncompatibleRuntimeError` (`@nylorun/agents`) or
`incompatible_host` (`@nylorun/admin`) before any authenticated work. Its `remedy` says which
side to upgrade. Restart a local Tenant on the current release:

```sh
npx nylorun@beta start
npx nylorun@beta status
```

Protocol 19 starts from an empty database. See [Compatibility](compatibility.md#upgrading).

## A publish is refused

Check an agent without publishing it with `npx nylorun apply <dir> --dry-run`, or
`client.agents.plan()` and `planFolder()`. Each lists every error and change, and publishes
nothing.

* **The folder does not compile.** `npx nylorun check <dir>` prints each problem by file, line,
  and column, offline, and `apply` sends nothing until it compiles. The Runtime answers such a
  folder with `422 folder_invalid`, each problem in `details.diagnostics`; `planFolder()` and
  `publishFolder()` throw `FolderInvalidError` first. See
  [Diagnostics](build/agent-manifests.md#diagnostics).

  ```text
  agents/support/AGENT.md:4:1 error: Unknown key 'skils'. Did you mean 'skills'? (fixable with --fix)
  agents/support: 1 error
  ```

  * Some errors hide later ones: run `check` again after each fix.
  * A problem marked `(fixable with --fix)` is fixed by `npx nylorun check <dir> --fix`. See
    [Fix](build/agent-manifests.md#fix).
  * A `warning` or a `note` does not block the publish. Read it: the folder is kept as the
    version's source. See [Warnings](build/agent-manifests.md#warnings).
* **`400 builtin_unavailable`.** The version uses memory (`harness.memory`, the
  `nylorun-memory` plugin), triggers (`runtime.triggers`, `harness.engine.triggers`, the
  `nylorun-triggers` plugin), or wakes (`runtime.selfWake: true`). They are not in this
  release. `details.fields` names them and `fix` says what to remove; `apply` refuses before
  sending.
* **`400 http_tools_removed`.** The version has an HTTP tool, a flow's HTTP stage, or a loop's
  HTTP verifier. Serve the tool from a remote MCP server and declare the server instead. In a
  folder, `tools/<name>.json`, and a stage or a `verify` that names one, is the compiler error
  `http_tool_removed`. See [MCP](build/mcp.md).
* **`400 virtual_sandbox_removed`.** The runtime section says `"kind": "virtual"`. Use `pod` or
  `none`; `npx nylorun migrate pod` rewrites the JSON files of a project.
* **`400 manifest_is_flow`.** The agent's own body is a flow. A flow runs only as a tool an agent
  calls: make it a subagent of an agent. See [Flows](build/flows.md).
* **An unresolved `extends`.** The Runtime refuses a folder whose `runtime.json` names `extends`
  (`not_supported`). `nylorun check`, `apply`, and `packFolder()` merge the file it names
  first. See [extends](build/agent-manifests.md#extends).
* **A folder past the Tenant's folder limits.** More files or bytes than `folderFiles` or
  `folderBytes` is `413 limit_exceeded`, with `details.limit` naming the limit; a Markdown or
  JSON file larger than `folderTextFileBytes` is `422 folder_invalid`. See
  [Runtime limits](run/limits.md#agent-manifests).
* **`422 manifest_inconsistent`.** The harness and runtime sections do not fit. `details.gaps`
  lists each gap, such as
  `harness.mcpServers.github.credential "GITHUB_TOKEN" is not a secret slot in runtime.secrets`:
  * a custom harness (`harness.id` other than `nylorun`) needs `runtime.kind: "pod"` and an
    `image`;
  * an MCP server's `credential` must name a `bearer` or `headers` slot of `runtime.secrets`
    bound to its exact URL;
  * a skill's `secrets` must name `environment_secret` or `environment_variable` slots;
  * skills need a sandbox: `runtime.kind: "pod"`.

  See [Sections that fit](run/agents.md#sections-that-fit). The SDK throws `ManifestGapsError`
  (`manifest`, `gaps`) before sending.
* **A tool runs your code.** `client.agents.publish()` refuses, before sending anything, an agent
  with a `tool({ run })` tool. Serve it from a remote [MCP server](build/mcp.md).
* **The agent sets `approval`.** `nylorun check` refuses it (`approval_removed`), and so does the
  Runtime. Remove it and add an `ask` rule to the [tool policy](run/tool-policy.md).
* **An older manifest.** The Runtime takes `manifestSchemaVersion` 8 and 9. A v7 manifest is
  refused with "Rebuild it with nylorun migrate v8": run `npx nylorun migrate v8 <agent.json>`,
  then `npx nylorun apply <dir>`.
* **`412 manifest_changed`.** The publish's `If-Match` named a version that is no longer the
  latest. Read the agent again and publish over the new version, or publish without `If-Match`.
* **`400 definition_files_missing`.** The version names skill or runtime files the Runtime does
  not hold; the hashes are in `details.missing`. `client.agents.publish()` and `nylorun apply`
  upload them first. When you call `PUT /v1/agents/{name}` yourself, upload each file with
  `PUT /v1/files/sha256:<hex>` first.
* **`413 limit_exceeded` for a skill.** A skill holds more than the Tenant's skill limit
  (`PUT /v1/tenant/skills`) or the runtime section's `limits.skills.totalBytes`.
* **`409 agent_in_use`** on a delete: a session pins one of the agent's versions. Delete those
  sessions first.

## A session does not open

Opening a session, or starting a turn, checks its agent version and its workspace.

| Code | Status | Fix |
| --- | --- | --- |
| `agent_not_found` | `404` | No agent has this name, or the token's `agents` grants do not name it. Publish it with `nylorun apply`. |
| `agent_version_not_found` | `404` | The agent has no version `n` (`name@n`). |
| `workspace_not_found` | `404` | No workspace has this id, nor does the session named in its place. |
| `workspace_unavailable` | `409` | The agent has a sandbox (kind `pod`) and this Runtime has no cluster (run `npx nylorun local sandbox enable` once per Tenant) or its sandboxes service is not ready (`npx nylorun local sandbox status`). Or the workspace is gone. |
| `workspace_sandbox_mismatch` | `409` | Other sessions are running in the workspace on a version with other sandbox settings (`details.differs`), or another volume size. Wait for their turns to end or cancel them, or open the session in another workspace, as `fix` says. See [Sessions that share a workspace](run/workspaces.md#sessions-that-share-a-workspace). |
| `workspace_busy` | `409` | A disk copy (snapshot, restore) runs in the workspace. Retry when it ends. |
| `workspace_lost` | `409` | The workspace's volume or node is gone. Reset it (`npx nylorun workspaces reset <id>`), or restore a disk version. |
| `workspace_owner_mismatch` | `403` | The workspace names another owner than the session's. A caller acting for a person gets `404`. See [Owner guard](run/workspaces.md#owner-guard). |
| `workspace_not_granted` | `403` | The token's `workspaces` grants do not reach the workspace. Add a grant for its id or prefix. |
| `builtin_unavailable` | `409` | The session was opened on a version that uses memory, triggers, or wakes, which are not in this release. Publish a version without them and open a new session. |
| `agent_is_flow` | `409` | The version is a flow, which runs only as a tool an agent calls. |
| `placement_refused` | `409` | The Tenant's placement keeps the session's harness off the host its version needs. |
| `harness_mismatch` | `409` | The workspace's sandbox runs another harness than the session. Open a new session. |
| `unknown_role` | `400` | `role` names a role the version does not declare in `harness.roles`. |
| `limit_exceeded` | `409` | The Tenant already holds its most workspaces (`limits.environments`). Delete workspaces you no longer need. See [Tenant limits](deploy/kubernetes.md#tenant-limits). |

## A message is refused

| Code | Status | Fix |
| --- | --- | --- |
| `session_busy` | `409` | The message was sent with `delivery: "reject"` (`--reject-if-busy`) while a turn runs or waits. Without it, the message is queued and starts the next turn. See [Messages while a turn runs](run/sessions.md#messages-while-a-turn-runs). |
| `queue_full` | `429` | The session already holds `sessionQueuedMessages` queued messages. Wait for the running turn to end. |
| `unknown_skill` | `400` | The message's `skill` names none of the agent's skills. |
| `invalid_request` | `400` | The message has more parts than `messageParts`, or cannot be read; the message names the limit. |
| `limit_exceeded` | `413` | The body is larger than `requestBodyBytes`, or the record entry it writes is larger than `recordEntryBytes` (`details.limit`). |

Any file may be sent; the harness decides how the model sees it. A model call that fails with
`unsupported_input` means the model or its API does not read a part the harness sent. One that
fails with `invalid_request` before anything is sent means the gateway cannot fetch a file the
call names: not the session's, missing, larger than `modelFileBytes`, or audio other than WAV or
MP3 on OpenAI-compatible completions. Neither is retried. See [Files](run/files.md) and
[Runtime limits](run/limits.md).

## A workspace refuses work

* **`409 workspace_busy`.** Stop, reset, snapshot, restore, or delete while a turn runs in the
  workspace. Wait for the turn to end, or cancel it.
* **`409 secret_not_in_manifest`.** A secret write named a secret the agent version the
  workspace's sandbox runs does not declare. Add the slot to the version's runtime section,
  publish it, and open a session on the new version in the workspace. A workspace whose sandbox
  runs no version with slots takes `{ "value": … }` as an `environment_variable`, which the
  first session on a version that declares the name moves into its slot.
* **`409 credential_conflict`.** A secret write would bind two credentials to one URL, or two
  secrets to one host. See [Secrets and credentials](run/credentials.md).

## An MCP tool fails

* The model sees a failed tool result with a code such as `mcp.unreachable`, `mcp.forbidden`, or
  `credential_rejected`. See [MCP errors](build/mcp.md#errors) for each code and whether it is
  retried.
* The credential comes from the vault of the workspace the session runs in. A session opened
  without a workspace has an empty vault: write the secret in a workspace
  (`npx nylorun workspaces secrets put <id> <name>`) and open the session there.
* List the tools a server offers with a workspace's credential:
  `npx nylorun tenant mcp inspect <url> --workspace <id>`. A server that answers `401` needs a
  credential; see [Preview an MCP server](run/credentials.md#preview-an-mcp-server).
* Check which of a workspace's secrets each MCP server of an agent would get with
  `npx nylorun tenant coverage --agent <name> --workspace <id>` or
  `admin.coverage({ agent, workspace })`; see [Coverage](run/credentials.md#coverage).
* `502 mcp_preview_failed` means the preview could not list the tools; `details.failure` holds
  the code a tool call would fail with.
* Through a gateway (a credential with `via`), `credential_rejected` also means the gateway
  reported that the server behind it answered `401`. Sign the person in again, or rotate the key,
  at the gateway.
* Tools listed with the gateway's prefix (`github-create_issue` where the server's own name is
  `create_issue`) mean the credential has no `toolPrefix`. Write it again with the prefix. See
  [Gateway tool prefix](run/credentials.md#gateway-tool-prefix).
* On a server, a refused private address is `mcp.unreachable`. See
  [Docker Compose](deploy/vm.md#private-addresses).

## A tool call is refused or waits

The Runtime ends some calls itself. The model sees a failed tool result with one of these codes,
and the call's `tool.completed` event says `status: "failed"`.

| Code | Cause |
| --- | --- |
| `tool.denied` | A `deny` rule of the Tenant's [tool policy](run/tool-policy.md) refused the call, or a person denied a held call. It was not sent. |
| `tool.interrupted` | A crash or lost connection interrupted the call. It may have run. |
| `tool.disabled` | The agent's MCP server settings disable the tool. |
| `mcp.lost` | The call was sent and its answer lost: the tool may have run. The model decides whether to call it again. |
| `artifact.unsupported` | `read_artifact` named a file of a type the Tenant's model does not read. See [Files](run/files.md). |
| `tool.unavailable` | The Runtime cannot run the tool, such as an HTTP tool of a version published before HTTP tools were removed. |

A call that an `ask` rule holds pauses the turn with one `approval` interaction per call. Resolve
it with `session.approve()` or `npx nylorun sessions approve <id> <interaction>`. See
[Approve a held call](run/tool-policy.md#approve-a-held-call).

A sandbox's refused outbound connection is a `workspace.egress` event on the workspace, with
`outcome: "refused"`, a `reason` such as `host_not_allowed`, and the turns that were running
(`runningTurns`). Read them with
`client.workspaces.events(id, { types: ["workspace.egress"] })` or
`npx nylorun workspaces events <id> --types workspace.egress`. To allow the host, add it to
`network.allowedHosts` in a new version of the agent, and open new sessions on it. See
[Events](run/workspaces.md#events).

## A turn fails at its start

A turn that fails at its start with `agent.build-failed`, naming a tool, means an agent's tool
shares a name with one of our harness's own tools, such as a subagent named `bash` on an agent
with a sandbox. Rename the agent's tool.

A custom harness that says an older `api` in `hello` is refused: rebuild it for Harness API 5.
See [Harness](build/harness.md).

## Custom harness gate codes

A harness of your own sends each MCP tool call through the gateway under its run token.

| Code | Cause |
| --- | --- |
| `400 key_required` | The call carries no `Idempotency-Key`. Send the call's effect id. |
| `409 effect_not_journaled` | The effect journal holds no running call with that key for the run's turn, tool, and input. Journal the intent before you send the call. |

See [Harness API](build/harness-api.md).

## Traces do not arrive

A batch the collector refuses (`429`, `5xx`, or a lost connection) is tried three times, then
dropped and logged as `trace_export_dropped` in `npx nylorun local logs runtime`. Read the missed
turns with `session.trace(turnId)` and post them to the collector. See
[Docker Compose](deploy/vm.md#traces).

## Model errors and budgets

* Confirm the provider on the **Models** tab of Studio's [Tenant page](run/studio.md#the-tenant)
  or with `npx nylorun tenant models get`; change it with `npx nylorun tenant models set`.
* `model.budget_exhausted` means a hard cap of `PUT /v1/tenant/budgets` was reached. A
  `manifest` budget caps every session of that agent. See
  [Usage and budgets](run/models.md#usage-and-budgets).
* Provider keys stay in the Tenant's model vault. Check `npx nylorun local logs gateway`.

## Studio sign-in

On this machine, open Studio at its loopback URL (`npx nylorun status` prints it); it needs no
login there. `npx nylorun studio` signs a browser in. Over an SSH tunnel, forward to the same
port and open `http://localhost:<port>`.

## Error codes

`ERROR_CODES` is exported from `@nylorun/agents`. A refusal's body is
`{ status: "rejected", code, message }`, with `details` and `fix` when it has them.

| Code | When |
| --- | --- |
| `not_found` | `404`: a missing route or resource. |
| `credential_required` | `401`: no key or token was sent. |
| `credential_invalid` | `401`: the Tenant does not know the key, or the token fails a check. |
| `protocol_unsupported` | `426`: the request's `Nylorun-Protocol` is outside the Runtime's range (19). The body names the range. |
| `host_rejected` | `421`: the `Host` header is not an address the Runtime serves. |
| `origin_rejected` | `403`: a key was sent with an `Origin` header. |
| `unsupported_media_type` | `415`: the body's content type is not accepted. |
| `connection_missing` | No complete Runtime URL and key, or a link or credentials file that does not validate. |
| `incompatible_host` | Protocol or required-feature mismatch. |
| `subject_invalid` | `400`: the `Nylorun-Subject` or `Nylorun-Scopes` header is malformed or repeated, or `Nylorun-Scopes` came without a subject. |
| `scope_required` | `403`: the token or `client.as()` lacks the route's scope. |
| `key_role_mismatch` | `403`: an application key on the Management API, or a management key on the Runtime API. |
| `token_expired` | `401`: the token is past `exp`. |
| `limit_exceeded` | A Tenant limit was hit: a [Runtime limit](run/limits.md) (`413`, `details.limit`), the most workspaces the Tenant holds, a skill over the skill limit, or an artifact limit. |
| `request_rejected` | The Runtime refused the request for the reason its message gives. |
| `invalid_request` | `400`: the Runtime could not read the headers, body, or query. |
| `subject_required` | `400`: a route that acts for a person was called without `Nylorun-Subject`. |
| `session_busy` | `409`: a message sent with `delivery: "reject"` while the session's turn runs or waits. |
| `queue_full` | `429`: the session already holds `sessionQueuedMessages` queued messages. |
| `virtual_sandbox_removed` | `400`: a version with runtime kind `virtual` was published. |
| `placement_refused` | `409`: the Tenant's placement keeps the harness off the host. |
| `harness_mismatch` | `409`: the workspace runs another harness than the session. |
| `session_closed` | `409`: the session cannot take turns any more; its history stays readable. |
| `issuer_unavailable` | `401`: a token names a new signing key and the issuer's JWKS cannot be fetched. Retry later. |
| `definition_files_missing` | `400`: the version names files the Runtime does not hold. |
| `credential_rejected` | Not an HTTP answer: the tool error the model sees when an MCP server answers `401`, or a gateway reports that the server behind it did. |
| `mcp_preview_failed` | `502`: an MCP server preview could not list its tools. |
| `credential_conflict` | `409`: a secret write would bind two credentials to one URL or host. |
| `secret_not_in_manifest` | `409`: a secret write named a secret the version the workspace's sandbox runs does not declare. |
| `manifest_inconsistent` | `422`: an agent's harness and runtime sections do not fit. |
| `manifest_changed` | `412`: `If-Match` named a version that is no longer the latest. |
| `folder_invalid` | `422`: an agent folder does not compile. |
| `unknown_role` | `400`: a session's `role` is not declared by its version. |
| `unknown_skill` | `400`: a message's `skill` names none of the agent's skills. |
| `workspace_sandbox_mismatch` | `409`: sessions running in the workspace need other sandbox settings. |
| `workspace_busy` | `409`: disk work or a delete while a turn runs in the workspace, or a turn while a disk copy runs. |
| `workspace_lost` | `409`: the workspace's volume or node is gone; only a reset brings it back. |
| `workspace_unavailable` | `409`: the workspace is gone, or its sandbox cannot run on this Runtime. |
| `workspace_owner_mismatch` | `403`: the workspace names another owner than the session's. |
| `workspace_not_granted` | `403`: the token's workspace grants do not reach the workspace. |
| `workspace_not_found` | `404`: no workspace has this id, nor does the session named in its place. |
| `agent_not_found` | `404`: no agent has this name. |
| `agent_version_not_found` | `404`: the agent has no version with this number. |
| `agent_in_use` | `409`: a session pins one of the agent's versions, so it cannot be deleted. |
| `builtin_unavailable` | `400` at publish, `409` on a session's turn: the version uses memory, triggers, or wakes, which are not in this release. |
| `internal_error` | `5xx`: the Runtime failed. Check `npx nylorun local logs runtime`. |

Some refusals carry codes outside this list: `http_tools_removed`, `manifest_is_flow`, and
`agent_is_flow`.

## Next step

- [Compatibility](compatibility.md): Which versions work together.
- [Local Tenants](run/tenants.md): Start, reset, and inspect the Tenant.
