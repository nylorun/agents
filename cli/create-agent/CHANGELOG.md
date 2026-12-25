# Changelog

## 0.18.25-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.18.24-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.18.23-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.18.22-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.18.21-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.18.20-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.18.19-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.18.18-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.18.17-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.18.16-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.18.15-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.18.14-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.18.13-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.18.12-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.18.11-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.18.10-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.18.9-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.18.8-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.18.7-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.18.6-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.18.5-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.18.4-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.18.3-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.18.2-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.18.1-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.18.0-beta

### Minor Changes

- 708a18b: Protocol 21: each session owns its sandbox, and workspaces are gone. A session opened with `PUT /v1/sessions/{id}` gets a sandbox of its own (`sbx_…`): its computer, its `/workspace` disk, the disk's versions and a vault of secrets; its subagents and flows run on it, and it is deleted with the session, or by the Tenant's retention unless the session has `keep: true`. `from: { session, version }` starts a new session's disk from another session's disk version, `computer` gives a session its own computer settings, and `PATCH /v1/sessions/{id}` changes `metadata` and `keep`. Group sessions by `metadata` (per user, per project) and list them with `metadata.<key>`.

  The `/v1/workspaces` routes are replaced by `/v1/sessions/{id}/sandbox` (`GET`, `PATCH { computer }`, `events`, `stop`, `reset`, `snapshot`, `restore`, `versions`) and `/v1/sessions/{id}/secrets/{name}`; `GET /v1/tenant/workspace-events` is `GET /v1/tenant/sandbox-events`, and its events are `sandbox.*`, each naming the owning `sessionId`. Errors are `sandbox_busy`, `sandbox_lost`, `sandbox_mismatch` and `sandbox_unavailable`. The scopes `workspaces:read` and `workspaces:write`, and an identity file's `workspaces` grants, are refused with a fix: `sessions:own` reaches a subject's own sessions with their sandboxes and secrets. Model `callHeaders` read `session.metadata`, `session.id` and `session.owner` (`agent.label` and `agent.id` are read as those). Credential coverage and MCP previews take `session`, and a Tenant reset takes `sessions` or `all`.

  The Harness API is version 6 (schema `harness-api/v6.0.json`): `hello.features.sandbox` and the requests `sandbox.read`, `sandbox.write`, `sandbox.exec`, `sandbox.report`, `sandbox.sweep` and `sandbox.remove` replace their `workspace` names, and `turn.start.agent.id` is the session's sandbox id. The Tenant status's harness says `sandboxes`.

  A Host serves protocol 21 only: a client of protocol 20 or earlier gets `426`. Stored data is kept: migration 0063 gives each existing sandbox the first session that ran in it as its owner. `@nylorun/agents` adds `client.sandboxes`, `client.secrets` and `patchSession` and drops `client.workspaces`; `@nylorun/admin` renames `exportWorkspaceEvents` to `exportSandboxEvents`. The CLI's `nylorun workspaces` becomes `nylorun sessions sandbox …` and `nylorun sessions secrets …`, with `sessions create --keep --from <session>[@<version>]`. Studio shows each session's sandbox on its Agent tab, filters sessions by metadata, and opens old workspace links on the sessions list.

### Patch Changes

- 23166d7: Refresh workspace dependencies and migrate the runtime's trace provider and span processors to OpenTelemetry SDK 3 to match the OTLP and Prometheus exporters.

  The pi-ai 1.9.0 catalog no longer lists `groq/llama-3.1-8b-instant` or `anthropic/claude-sonnet-4-5`. If a tenant uses either ID, select an available model from the updated catalog.

- b46870b: Update the examples recipe to use AG-UI client 1.0.5 so the generated examples share the patched Zod dependency.
- 326d5d6: Use Postgres.js 4 in the examples test harness and keep the creator recipe in sync with the generated project.
- 568d567: Use Zod 4.6.7 in the starter and generated examples.
- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.17.15-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.17.14-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.17.13-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.17.12-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.17.11-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.17.10-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.17.9-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.17.8-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.17.7-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.17.6-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.17.5-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.17.4-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.17.3-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.17.2-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.17.1-beta

### Patch Changes

- e1cd109: READMEs: `@nylorun/core`'s folder list drops `tools/` and `triggers/`; `@nylorun/admin`'s Runtime limits say the HTTP tool, trigger, wake and memory limits are accepted and unused; the starter's README no longer says the beta supports HTTP tools.
- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.17.0-beta

### Minor Changes

- 59b2447: **Breaking: protocol 19, agents, sessions and workspaces.** Clients speak protocol 19 and a Runtime serves it by default; a protocol 16–18 client gets `426`. Upgrade the Runtime, the SDKs, the CLI and Studio together, and start from an empty database: protocol 18 data is not migrated. Custom harnesses need no change (Harness API 5). See "Agents, sessions and workspaces (protocol 19)" in `docs/upgrading/migration.md`.

  - `@nylorun/core`: `PROTOCOL_VERSION` is 19, `PROTOCOL_FEATURES` and `HOST_PROTOCOL` are protocol 19's, and `parseSubjectHeaders` reads protocol 19 scopes.
  - `@nylorun/runtime`: serves protocol 19, and so do `startEphemeralRuntime` and the OpenAPI documents. The protected resource metadata names the workspace scopes.
  - `@nylorun/agents`: `client.agents` is agents (definitions) at `/v1/agents/{name}`: `publish`, `publishFolder`, `plan`, `planFolder`, `get`, `list`, `versions`, `source`, `sourceDiff` and `delete` (`client.agentManifests` and `save` are gone). `client.workspaces` replaces the Agents client: `create`, `put`, `patch`, `get`, `list`, `page`, `stop`, `reset`, `snapshot`, `restore`, `versions`, `delete`, `events` and `secrets`; fork, restart, triggers, memories and `client.runs` are gone. `createSession({ agent, workspace?, metadata?, message? })` opens a session on `name` or `name@n`, in a workspace or one of its own, and sends its first message; `listSessions` and `sessions.page` filter on `agent`, `workspace`, `status` and `metadata`, and `deleteSessions({ metadata })` deletes by metadata. Session views carry `agent`, `workspace` and `metadata` in place of `agentId`. The AG-UI and A2A handlers take agent names, and AG-UI's `session` may name a `workspace` and `metadata`.
  - `@nylorun/admin`: `tenant.reset` takes `sessions`, `workspaces` or `all`; `tenant.exportWorkspaceEvents` replaces `exportAgentEvents`; `coverage({ agent, workspace })`; `mcp.preview({ workspace })`; `tenant.status()` lists `workspaces`.
  - `nylorun`: `apply` publishes (`--agent` is refused); `nylorun agents` is agents (definitions: `list`, `get`, `versions`, `diff`, `rm`); `nylorun workspaces` replaces the Agent verbs; `sessions create --agent [--workspace] [--message]`, `sessions list` filters and `sessions rm`; `chat <agent>[@n] [--workspace]`; `tenant reset --sessions|--workspaces|--all`. The old verbs and `agent-manifests` are refused with what to run instead, and the scopes `agents:write` and `agent-manifests:write` with their new names.
  - `@nylorun/create-agent`: the starter publishes its agents, then opens one session with a first message and prints the reply.
  - Studio: works on protocol 19; its Agent pages show workspaces, and the Triggers, Memory and Fork tabs are gone.

- 55d7a32: The starter's runtime section is a pod (`"kind": "pod"`): every sandbox runs on Kubernetes. Its README and next steps add a local cluster (`kind create cluster --name nylorun`) and `npx nylorun@beta local sandbox enable` after `start`.

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.66-beta

### Patch Changes

- 431e357: The starter's assistant shows how to add tools from a remote MCP server (`.mcp({ orders: { type: "streamable-http", url } })`), and its README describes a tool as one of a remote MCP server's or another agent used as a tool.
- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.65-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.64-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.63-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.62-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.61-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.60-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.59-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.58-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.57-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.56-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.55-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.54-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.53-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.52-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.51-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.50-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.49-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.48-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.47-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.46-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.45-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.44-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.43-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.42-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.41-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.40-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.39-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.38-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.37-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.36-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.35-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.34-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.33-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.32-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.31-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.30-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.29-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.28-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.27-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.26-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.25-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.24-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.23-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.22-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.21-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.20-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.19-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.18-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.17-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.16-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.15-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.14-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.13-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.12-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.11-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.10-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.9-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.8-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.7-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.6-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.5-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.4-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.3-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.2-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.1-beta

### Patch Changes

- ed08ba8: The starter's `npm run dev` no longer passes `--dev`, which `src/main.ts` stopped reading when the Agent began tracking its manifest, and its README empties the Tenant with `npx nylorun tenant reset --all` instead of `npx -p nylorun nylo reset --all`, which exits 2.
- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.16.0-beta

### Minor Changes

- 22c61ce: Protocol 16, Agents from one manifest, a fresh start. An agent manifest (v8) is one versioned document at `/v1/agent-manifests/{name}` with a `harness` section (what runs inside the loop, including the harness's id) and a `runtime` section (what an environment manifest said). The Runtime checks the two against each other when it is saved (`422 manifest_inconsistent` with `details.gaps`), in place of `requires` at session open. Agent definitions and environment manifests are gone.

  Environments are Agents: `/v1/agents/{id}` and its sub-routes, made from a saved manifest only (`manifest: "name"` tracks it, `"name@n"` pins a version; either resolves once, into `resolvedVersion`), with a derived `state` (`working`, `sleeping`, `input_required`, `failing`, `paused`) and `attention`. Every session runs on one Agent (`PUT /v1/sessions/{id} { agent, ownerUserId }`) and pins its manifest version. No session is special. Error codes, events (`agent.*`), scopes (`agents:write`, `agent-manifests:write`) and identity-file grants (`agents`) say Agent; model budget scope `agent` is `manifest`. Harness API 5: `turn.start.agent` replaces `turn.start.environment`, with `definition` and `loop`. Migration 0032 closes older sessions (`protocol_16`) and drops Environments with their disks and vaults.

  The SDK has `client.agentManifests`, `client.agents` and `composeManifest(dir)` for three-file authoring; the CLI has `nylorun apply`, `nylorun agent-manifests`, `nylorun agents` and `nylorun migrate v8`; Studio has an Agents screen, an Agent page and an Agent manifests screen. See MIGRATION.md.

### Patch Changes

- cc8d034: Agents that evolve, in the clients. The SDK has `client.agents.plan(id, input)` (what a move would do), `client.agents.restart(id, { retry? })` and `list({ outdated: true })`. The CLI has `nylorun agents pin <id> <n>`, `track <id>`, `restart <id> [--retry]`, `put --dry-run`, and `list --outdated` (`--behind` kept as its alias), and prints the version an Agent moves to. Studio's Agent page moves an Agent (Move to vN, Pin, Track), restarts it on a pending version or retries a failed one, and shows "vN at next start", a version waiting for secrets, or one that failed to start. The starter's dev loop no longer deletes and remakes its Agent: the tracking Agent moves on each save.
- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.15.2-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.15.1-beta

### Patch Changes

- 000ff75: **READMEs and help text match protocol 14.**

  - `nylorun --help` lists `environments fork`, `manifests` and `delete-version`. The package description no longer offers `nylo` as the Runtime client, and the README says nylorun depends on `@nylorun/agents` too.
  - The READMEs name the current commands: `nylorun tenant keys`, `nylorun tenant mcp inspect`, `nylorun local logs` and `nylorun local reset`. `@nylorun/admin` says it speaks protocol 14.
  - `@nylorun/agents`: a lost MCP or HTTP tool call is sent again with its key, then fails to the model as `tool.interrupted` (it is not left `uncertain`). Every manifest is v7. A2A takes `raw` files. A delegated agent cannot pause.
  - `@nylorun/runtime`: the README describes protocol 14, `PUT /v1/sessions/{id}` says it answers an identical session (vaults are no longer attached), and the database-layout error names `nylorun local reset`.
  - `@nylorun/create-agent`: `nylorun start` writes the project's keys (no key is derived any more).

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.15.0-beta

### Minor Changes

- 9b07bdd: **Studio and the starter for environment manifests (protocol 14).**

  - **Studio, Environments page:** lists the environment manifests (each one's latest version, its kind, how many Environments were made from it, and who saved it). It saves a new version from JSON, with Check showing the plan first, under `If-Match`, so a save over someone else's is refused. It also makes an Environment from a version. Studio is one more client: any credential that may write Environments can do the same from the CLI or the SDK.
  - **Studio, Environment page:** shows the manifest version it was made from and whether a newer one exists ("Fork to vN"), the Environment it was forked from, its secret slots set or missing, and its pod's image digest. **Fork** opens the fork with its plan (disk, secrets copied and left behind, slots still missing, changes) before it makes the new Environment.
  - **The starter** ships `environments/scratch.json` (a virtual workspace with no network). `src/main.ts` saves each manifest in `environments/` beside the agents.
  - `@nylorun/agents` exports the manifest and fork contract types (`EnvironmentManifestView`, `EnvironmentManifestPlan`, `EnvironmentForkPlan`, …).

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.14.7-beta

### Patch Changes

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.14.6-beta

### Patch Changes

- 1345f61: **`nylo` ships in `nylorun`; `@nylorun/cli` is deprecated.** One package runs a project's local Tenant (`nylorun`) and is the Runtime client of the linked installation (`nylo`). MIGRATION.md ("`nylo` ships in `nylorun`") has the details.

  - `nylorun`: a second bin, `nylo` (`npx -p nylorun nylo <command>`), with the same commands, flags, output and exit codes as `@nylorun/cli`'s. The `nylorun` command never loads it. nylorun now depends on `@nylorun/admin`, which `nylo` uses. `nylo configure`'s provider sign-in comes from `@earendil-works/pi-ai` (about 100 MB with its provider SDKs), which is not a dependency: the first `nylo configure` installs the tested version into `~/.nylorun/lib/pi-ai-<version>/` with npm, without install scripts, unless it resolves beside nylorun, so `npx nylorun` stays about 11 MB. `nylorun configure`, `nylorun status --env` and `nylorun doctor sandbox` still exit 2, now naming `npx -p nylorun nylo …`. `nylorun status|reset` (the local Tenant's containers and volumes) and `nylo status|reset` (the Management API) keep their meanings; both usages and the README say which is which.
  - **Deprecated (`@nylorun/cli`):** its `nylo` prints one line on stderr and runs nylorun's `nylo` with the same arguments and exit code; stdout is unchanged, so `eval "$(npx @nylorun/cli env)"` still works. It depends on `nylorun` only. A later release removes it.
  - **Breaking (`@nylorun/admin`): the `./project` subpath is removed.** It re-exported `@nylorun/core/project` for `nylo`, which now imports Core directly. Import `@nylorun/core/project` instead.
  - `@nylorun/create-agent`: `compatibility.json` no longer pins `@nylorun/cli`; the examples run `nylo` from their `nylorun` devDependency.

- Update the tested Harness, SDK, Admin and Runtime compatibility combination.

## 0.14.5-beta

### Patch Changes

- Update the tested Harness, SDK, Runtime, and CLI compatibility combination.

## 0.14.4-beta

### Patch Changes

- Update the tested Harness, SDK, Runtime, and CLI compatibility combination.

## 0.14.3-beta

### Patch Changes

- Update the tested Harness, SDK, Runtime, and CLI compatibility combination.

## 0.14.2-beta

### Patch Changes

- Update the tested Harness, SDK, Runtime, and CLI compatibility combination.

## 0.14.1-beta

### Patch Changes

- Update the tested Harness, SDK, Runtime, and CLI compatibility combination.

## 0.14.0-beta

### Major Changes

- c135267: **Action endpoints are removed (manifest-only agents).** The Runtime runs no code of yours during a session: an agent's tools are HTTP tools, remote MCP servers, agents used as tools and the Runtime's built-ins. Protocol stays 8; the `action-endpoints` feature is gone, so a client that requires it is refused. See MIGRATION.md, "Action endpoints are removed".

  - **Breaking (`@nylorun/core`):** the `Action`, endpoint (`PutEndpointsRequest`, `Endpoint`, `EndpointHealth`, …) and delivery schemas, `SIGNATURE_HEADER`, `OUTCOME_HEADER`, `DELIVERY_TOKEN_TYPE` and the `action.*` events (`action.pending`, `.delivered`, `.delivery_failed`, `.completed`, `.uncertain`) are removed, and `ToolDefinition.background` with them. `ActionOutcome` is renamed `EffectOutcome`. Tenant status loses `checks.endpoints`, `agents[].registered` and `agents[].endpoint`, and `counts.pendingActions`; the session view loses `actions`. A `turn.paused` interaction carries the tool call's `callId`. New `codeToolsOf` and `codeToolRefusal` name a definition's tools that would run your code. The Harness API is v2 (`HARNESS_API_VERSION = 2`): `TurnStart.options.holdMs` and `effect.resolved` are removed.
  - **Breaking (`@nylorun/harness`):** held runs are gone: `createHarness` loses `holdMs`, and `apiHost` its `hold` option.
  - **Breaking (`@nylorun/agents`):** `createActionHandler`, `executeAction`, `createActionSandbox`, `definitionDeclaresSandbox`, `isActionSandboxTool` and the `Action`, `ActionOutcome`, `ActionHandler`, `ActionHandlerOptions`, `RegisterOptions`, `ExecuteActionOptions` and `ExecutableDefinition` types are removed. `saveAgent` refuses a code tool (`tool({ run })`) or a flow tool stage before sending; its `implementationVersion` is optional (`NYLORUN_IMPLEMENTATION_VERSION`, else `dev`).
  - **Breaking (`@nylorun/runtime`):** `/v1/endpoints` and `/v1/actions/*` answer `404`; delivery tokens, the deliverer, background tools, held runs (`TenantConfig.actionHoldMs`), `DurableExecution.deliver`, the Restate `NylorunAction` object, the `action_result` wake and the gates service's `/nylorun/v1/deliveries` are removed, and a migration drops the `actions` and `endpoints` tables. `PUT /v1/agents/:id` refuses a definition with a code tool or a flow tool stage (`400`); a tool the Runtime cannot run fails with `tool.unavailable`. The fixture model answers in text when the agent offers no `lookup_order` tool.
  - **Breaking (`@nylorun/cli`):** `nylo endpoints` is removed (a usage error that says why); `nylo status` shows uncertain effects instead of pending Actions.
  - **Breaking (`@nylorun/create-agent`):** the starter saves its agent with `saveAgent` and runs no server: no Action endpoint, `PORT` or `NYLORUN_ACTIONS_URL`. Its assistant has no tools, with a commented `http()` tool to start from.
  - `nylorun`: the local stack's comments speak of MCP servers and HTTP tools on this machine, not Action endpoints.
  - `@nylorun/studio`: the `action.*` event views and delivery status are removed; the chat shows `tool.completed`, and the Agent Manifest tab lists tools without a target as code tools.

### Patch Changes

- Update the tested Harness, SDK, Runtime, and CLI compatibility combination.

## 0.13.5-beta

### Patch Changes

- Update the tested Harness, SDK, Runtime, and CLI compatibility combination.

## 0.13.4-beta

### Patch Changes

- bd478ee: **Subject tokens, browser keys and derived principals leave open source (protocol 7).** Upgrade these with the Runtime: they speak protocol 7, which this Runtime serves beside 4, 5 and 6; protocol 6 clients keep working on every route that remains. Browsers and apps present a trusted issuer's token, servers an operator key, and a person's own credentials come from the operator's credential resolver. See MIGRATION.md.

  - **Breaking (`@nylorun/runtime`, `@nylorun/core`): subject tokens are gone.** `POST /v1/tokens`, `POST /v1/access/revocations`, subject-token verification, revocation epochs and the `subject.revoked` stream signal are removed; the routes answer `404`, and a JWT no trusted issuer signed is the opaque `404`. A stream opened with a token now ends only at its expiry (`event: nylorun.closed`, reason `token_expired`; `StreamClosedFrame` loses `revoked`). Migration `0010_oss_auth_removals` drops the `subject_epochs`, `subject_usage` and `publishable_keys` tables. The `token` caller is a trusted issuer's token only: it loses `role`, `limits` and `epoch`, and `issuer` is always set; `GET /v1/me` no longer reports `via: token`. Core drops `SUBJECT_TOKEN_TYPE`, `SUBJECT_TOKEN_AUDIENCE`, `subjectTokenIssuer` (the Runtime's own tokens use `tenantTokenIssuer`, same value), `CreateTokenRequest`/`Response`, `RevokeSubject*`, `SubjectTokenClaims`, `TOKEN_TTL_MIN_SECONDS` and `TOKEN_TTL_DEFAULT_SECONDS`; `TOKEN_SCOPES` is `agents:read`, `sessions:own`, `sandboxes:write`.
  - **Breaking (`@nylorun/runtime`, `@nylorun/core`): the access policy and role limits are gone.** `GET`/`PUT /v1/access/policy` answer `404`, a turn is never refused with `429 limit_exceeded` for a role (limit requests at your proxy), and an existing `access.policy` setting is ignored. Core drops `AccessPolicy*`, `AccessRole*`, `RoleLimits*`, `DEFAULT_ACCESS_POLICY`, `PutAccessPolicyRequest` and `ROLE_NAME_PATTERN`.
  - **Breaking (`@nylorun/runtime`, `@nylorun/core`): publishable keys and the Runtime's CORS are gone.** `/v1/access/publishable-keys*` answer `404`, `Nylorun-Key` is ignored, `NYLORUN_BROWSER_ACCESS` and `browserAccess` (host.json, `createHost`, `startEphemeralRuntime`) are removed, and the Runtime sends no CORS headers. A request with `Origin` reaches the Tenant routes of the public listener with no toggle: a trusted issuer's token is served, an application key or delivery token is `403 origin_rejected`; admin routes, `/health`, `/ready` and the operator listener still refuse `Origin`. Any `OPTIONS` request is `204` with `Allow` and no CORS header: the operator's proxy answers preflights. Route declarations lose `browser` (`x-nylorun-browser` leaves the OpenAPI document) and the `publishable` credential; the token security scheme is `issuerToken`. Core drops `PUBLISHABLE_KEY_HEADER`, `PUBLISHABLE_KEY_PATTERN`, `PUBLISHABLE_KEY_ID_PATTERN`, `tenantOfPublishableKey`, `newPublishableKey`, `newPublishableKeyId`, `PublishableKey*`, `OriginEntrySchema`, `originAllowed` and `LOOPBACK_ORIGIN_WILDCARDS`.
  - **Breaking (`@nylorun/runtime`, `@nylorun/core`, `@nylorun/agents`): vault routes are application-only, and `vaults:own` is retired.** Every `/v1/vaults` route takes an application key acting for no one (operator keys, Studio); a request acting for a subject or a trusted issuer's token gets `403 scope_required`. `vaults:own` leaves `SUBJECT_SCOPES`, `TOKEN_SCOPES` and the issuer scopes; `Nylorun-Scopes` may still name it and it grants nothing. Existing user vaults stay attachable to their own owner's sessions. `client.createVault` takes `{ scope: "installation" }` or `ownerUserId`, and `client.listVaults()` takes an optional owner.
  - **Breaking (`@nylorun/runtime`, `@nylorun/core`, `@nylorun/admin`, `nylorun`): derived principals are gone.** Only Studio's key is derived from the admin key. `NYLORUN_DERIVED_PRINCIPALS` is ignored and no longer written, `hostPrincipals` takes no `derived`, `startEphemeralRuntime` no `derivedPrincipals`, and `@nylorun/admin` drops `deriveTenantKey`, `PROJECT_PRINCIPAL_ID` and `admin.deriveTenantKey`. Keys an earlier Host derived stay in the database and keep working as ordinary keys; replace them with operator keys. Core renames `DERIVED_PRINCIPAL_ID_PATTERN` to `APPLICATION_KEY_ID_PATTERN`.
  - **Breaking (`@nylorun/agents`):** `createTokenEndpoint`, `createBrowserClient` and the `@nylorun/agents/browser` entry, `client.tokens`, `TokensClient`, `PublishableKeysClient`, `client.access.getPolicy`/`putPolicy`/`revokeSubject`/`publishableKeys` and `Destination.publishableKey` are removed. `client.access.signingKeys` and `client.access.jwks()` stay, and `Destination.token` takes a trusted issuer's tokens.
  - **Breaking (`@nylorun/cli`):** `nylo access policy|keys|revoke|token` are removed and name what replaces them; `nylo access signing-keys list|rotate|revoke` stays.
  - **Breaking (`@nylorun/core`, `@nylorun/agents`, `@nylorun/studio`): the Studio embed message `open.babai` is now `open.session`** (`{ sessionId }`): it asks the embedding app to open that session in its own UI. Studio sends no such message itself.
  - **Breaking (`nylorun`): Studio embedding is opt-in.** No origin may frame Studio by default; list your app's origins with `nylorun start --studio-embed-origin <origin>`. A Tenant's `.env` from an earlier nylorun keeps the origins it had until `--studio-embed-origin-reset`.
  - `PROTOCOL_VERSION` is 7 and `HOST_PROTOCOL` 4–7; the Host features `subject-tokens`, `browser-access` and `derived-principals` are removed. `@nylorun/studio` and `@nylorun/create-agent` speak protocol 7.

- Update the tested Harness, SDK, Runtime, and CLI compatibility combination.

## 0.13.3-beta

### Patch Changes

- b352feb: **File artifacts, message parts and capability links (protocol 6).** Upgrade these with the Runtime: they speak protocol 6, which this Runtime serves beside 4 and 5. See MIGRATION.md.

  - **`@nylorun/runtime`: file artifacts.** A file is an artifact: an `af_` id, a name and numbered immutable versions, with rows in the new `artifacts` and `artifact_versions` tables (migration `0004_artifacts`) and bytes in the Object store (`BlobStore`). `POST /v1/artifacts?name=&sessionId=` uploads a file in one streamed request and `POST /v1/artifacts/{id}/versions` adds a version, within the Tenant's limits (`GET`/`PUT /v1/tenant/artifacts`: 100 MiB per file and 10 GiB in all by default); a body past either is `413 limit_exceeded`, refused mid-stream with nothing stored. `GET /v1/artifacts` lists them (by session), `GET /v1/artifacts/{id}` reads one with its versions, `GET /v1/artifacts/{id}/versions/{n|latest}/content` downloads through the Runtime with HTTP Range (`206`, `Content-Range`, `416`), and `DELETE /v1/artifacts/{id}` deletes it with its bytes. A session's artifacts go with it on a sessions reset, and appear in its history as `artifact.created`, `artifact.version.created` and `artifact.deleted` (new in the event catalog). A subject reaches only the artifacts of their own sessions.
  - **`@nylorun/runtime`: capability links.** `POST /v1/artifacts/{id}/links` mints a short-lived path, `/v1/artifact-links/<token>`, that downloads one version (with Range) with no credential and no `Nylorun-Protocol`: an ES256 JWT (`typ: nylorun-artifact+jwt`) signed with the Tenant's signing key, at most 15 minutes, and dead once the artifact is deleted. The Host logs its path without the token.
  - **Breaking (`@nylorun/core`, `@nylorun/runtime`): message `parts`.** A user message may carry `parts`: `text`, and `file` by `artifactId` (and `version`, else the latest, pinned when the message is accepted). Model-gate reads the file from the Object store: an image goes to the model as image input, a text file as text, and any other file fails the call (`invalid_request`). The record and the transcript hold only the reference. The gateway builds its `BlobStore` from `NYLORUN_OBJECT_STORE_*` (the Tenant's `fs` store without it). `PROTOCOL_VERSION` is 6; `HOST_PROTOCOL` is 4–6 and protocol 6 clients require the feature `artifacts`.
  - **`@nylorun/runtime`: `save_artifact`.** A session with a sandbox gets the `nylorun.artifacts` capability, whose `save_artifact` tool saves a sandbox file (`path`) or text (`content`) as an artifact of the session, carrying the turn and tool call on its event.
  - **Breaking (`@nylorun/runtime`): `MediaStore` is removed.** `MediaStore` and `localMedia` leave `@nylorun/runtime/node`, and `piModel` takes `files` (a resolver from an artifact reference to its bytes) instead of `media`; images are file artifacts. The image checks (`decodeImageBase64`, `validateImageBytes`, `IMAGE_MEDIA_TYPES`, `MAX_IMAGE_BYTES`) stay.
  - **`@nylorun/agents`:** `client.artifacts` (`upload`, `uploadVersion`, `list`, `get`, `download` with a range, `link`, `delete`), also on `BrowserClient`, and `session.inputParts(parts)`. A request with a body of its own type keeps it.
  - `@nylorun/admin`, `@nylorun/cli`, `nylorun`, `@nylorun/studio`: speak protocol 6.

- Update the tested Harness, SDK, Runtime, and CLI compatibility combination.

## 0.13.2-beta

### Patch Changes

- Update the tested Harness, SDK, Runtime, and CLI compatibility combination.

## 0.13.1-beta

### Patch Changes

- Update the tested Harness, SDK, Runtime, and CLI compatibility combination.

## 0.13.0-beta

### Minor Changes

- 4b9906f: **Breaking: "Tenant" replaces "stack", and `nylorun start` works anywhere.** Each local installation holds one Tenant, and its name is the Tenant's name, so help, output, errors and docs say Tenant. See MIGRATION.md.

  - **Breaking (`nylorun`): selection.** Every command acts on the Tenant `--tenant <name>` names (replaces `--name`, which is removed), else `NYLORUN_TENANT` (replaces `NYLORUN_STACK`), else the Project link's `tenant`; `start` in a project names a new one after the project directory. Outside a project, or with `start --no-link`, commands act on the Tenant `default`. In a project without a link, commands other than `start` exit 2 and list the machine's Tenants. A name starting with `tn_` (a Tenant id) is refused.
  - **Breaking (`nylorun`): files.** Host roots are under `~/.nylorun/tenants/<name>/` (was `~/.nylorun/stacks/<name>/`) with `tenant.json` (was `stack.json`); the `.env` key is `NYLORUN_TENANT_NAME` (was `NYLORUN_STACK_NAME`); `NYLORUN_COMPOSE_PROJECT` replaces `NYLORUN_STACK_PROJECT`. Compose projects stay `nylorun-<name>`. Every command first moves 0.4 Host roots from `~/.nylorun/stacks/` to `~/.nylorun/tenants/` (renaming `stack.json` and the `.env` key), so they keep their volumes and keys. `nylorun ls` lists only directories with `tenant.json`.
  - **Breaking (`nylorun`): removed.** `nylorun legacy` and all handling of the single stack of releases before 0.4; the hidden `nylorun stack <cmd>` alias; `nylorun doctor stack|runtime`. Output says Tenant: `ls` prints `TENANT` and JSON `{ "tenants": [...] }`, `status` prints the Tenant id on its own line, and `doctor`'s row is `tenant`.
  - **Breaking: Project link format 3.** `.nylorun/link.json` is `{ "format": 3, "tenant", "tenantId", "hostUrl", "hostId" }`; `tenant` replaces `stack`. `@nylorun/agents`, `@nylorun/cli` and `@nylorun/admin` refuse an older link and name `npx nylorun start`, which rewrites it. `@nylorun/core`'s `ProjectLinkFileSchema` parses formats 0–3 with `tenant`.
  - **Breaking (`@nylorun/admin`):** `createAdmin({ tenant })` replaces `{ stack }`, `tenantHostRoot(name)` replaces `stackHostRoot(name)`, and local resolution reads `NYLORUN_TENANT` and the link's `tenant`.
  - `@nylorun/cli`: `status` and `endpoints` drop the `stack` line and JSON key; messages say Tenant. `@nylorun/agents`: a Runtime too old for the client says "update the Runtime (npx nylorun@latest start)". `@nylorun/studio`: setup hints say Tenant. `@nylorun/create-agent`: the next steps describe `npx nylorun@beta start` as this project's Tenant and its link.

### Patch Changes

- Update the tested Harness, SDK, Runtime, and CLI compatibility combination.

## 0.12.0-beta

### Minor Changes

- 5ca1923: **Clients for one Tenant per installation: a stack per project, nothing selects a Tenant.** Upgrade these with the Runtime; they speak protocol 5. Existing stacks are left as they are: see MIGRATION.md.

  - **Breaking (`nylorun`): one stack per project.** `nylorun start` in a project creates the project's stack (named after the project directory, or `--name`; Host root `~/.nylorun/stacks/<name>/`, Compose project `nylorun-<name>`, its own free ports and volumes), waits for its Runtime to create the stack's Tenant, writes the Project link (`.nylorun/link.json` format 2: `stack`, `hostUrl`, `hostId`, `tenantId`) and `.nylorun/credentials.json` (the key of the derived principal `project`, derived from the stack's admin key), and seeds the model provider from the project's `.env`. `nylorun ls` lists the machine's stacks and `nylorun delete <name>` removes one with its volumes and Host root. `nylorun status` shows the stack's Tenant; `nylorun studio` opens it. The old single stack under `~/.nylorun` is never touched: `start` notes it, and `nylorun legacy stop|delete` handles it. Every stack command takes `--name <stack>` (or `NYLORUN_STACK`, or the Project link's stack); `start --no-link` starts a stack without linking the directory; `nylorun reset` resets the selected stack only. The runtime container's healthcheck is now `/health`, so a Tenant that cannot open is reported by `start` from the Admin status at once instead of after a 300 s wait. `NYLORUN_HOME` still overrides the Host root. Stacks start and stop only when you say so.
  - **Breaking (`@nylorun/cli`): no Tenant commands.** `nylo tenant create|use|list|current|delete` are removed; `nylo status`, `nylo reset` and `nylo endpoints` replace `nylo tenant status|reset|endpoints` on the linked installation. `nylo env` prints `NYLORUN_RUNTIME_URL` and `NYLORUN_SERVER_KEY` only. `nylo` no longer writes Project links.
  - **Breaking (`@nylorun/agents`): no Tenant to name.** The `tenant` option (`createClient`, `Transport`, `resolveConnection`, `createActionHandler({ runtime })`, `JwksCache`) and `NYLORUN_TENANT` are gone, and no request sends `Nylorun-Tenant`; a connection is a URL and a key. A Project link of format 0 or 1 is refused with `connection_missing`, naming `npx nylorun start`. `verifyDeliveryToken`'s `tenantId` is optional: without it any Tenant issuer is accepted, since the installation's keys bind it. `TENANT_HEADER` is no longer re-exported.
  - **Breaking (`@nylorun/admin`): status only.** `createTenant`, `listTenants`, `getTenant` and `deleteTenant` are removed; `status().tenant` names the Host's Tenant, and `deriveTenantKey` / `deriveStudioToken` derive its keys. Local Host resolution reads the stack's Host root (`stack` option, `NYLORUN_STACK`, or the Project link's `stack`); `NYLORUN_HOME` and `home` still override it. `stackHostRoot(name)` is exported.
  - **Breaking (`@nylorun/studio`): Studio serves its installation's Tenant.** The Tenant picker, list and create are gone, with `/_studio/tenants`; `/` opens `/tenants/<id>`. The `/tenants/:tenant` routes and the login token's `tenant` claim stay for embedders and must name that Tenant. The proxy sends no `Nylorun-Tenant`.
  - **`@nylorun/create-agent`:** the next steps are `npx nylorun start`, then `npm run dev`.
  - `@nylorun/core`: `ProjectLinkFileSchema` accepts format 2 with `stack`, and `tenantId` is optional; `ERROR_CODES` loses `tenant_conflict` and `active_work`.

### Patch Changes

- Update the tested Harness, SDK, Runtime, and CLI compatibility combination.

## 0.11.0-beta

### Minor Changes

- e28b8a9: **New projects serve their tools as an Action endpoint.** Everything Nylorun ships now uses Action endpoints instead of executors. `connectAgents` still works, but it is deprecated.

  - **Starter (`create-agent`).** `src/main.ts` serves the agents with `createActionHandler` on `http://localhost:3001/nylorun/actions` (`PORT`, `NYLORUN_ACTIONS_URL`) and registers it. `npm run dev` and `npm start` work as before. The README explains which URL the Runtime must reach.
  - **Local stack (`nylorun`).** The Runtime container sets `NYLORUN_ENDPOINT_LOOPBACK=docker-host` and maps `host.docker.internal` to the Docker host, so a `localhost` endpoint on the developer's machine is reachable, on Linux Docker Engine too.
  - **Examples.** The AG-UI and browser-direct apps serve their Action endpoint at `/nylorun/actions` beside their other routes, and `register(origin)` replaces `connection.ready`.
  - **Docs.** The README, `DEPLOYMENT.md` and the `@nylorun/agents` README describe Action endpoints.

### Patch Changes

- 4282d5f: **Breaking: executors are removed; protocol 3.** The Runtime delivers every Action (tool, hook, `fn`, `verify`) to the Action endpoint an agent registers. It no longer offers Actions for executors to claim. See `MIGRATION.md`, "Action endpoints replace executors".

  - **Core.** `PROTOCOL_VERSION` is 3 and a Host serves only protocol 3. `action-endpoints` is a protocol feature instead of an optional Host feature. Removed:

    - the executor, claim and Action-list schemas;
    - `action_result` from `SessionCommandSchema`;
    - the `claimed` Action status, `claimId` and `leaseExpiresAt`.

    New: `ActionResultReceiptSchema`, the receipt of `POST /v1/actions/:id/result`, which is `AcceptedResponse` without `requestId`.

  - **Runtime.** Removed:

    - `PUT`/`GET /v1/executors`, `DELETE /v1/executors/:agentId`, `GET /v1/executors/connect`;
    - `GET /v1/actions`, `POST /v1/actions/:id/claim`, and the executor form of `POST /v1/actions/:id/heartbeat`;
    - the `tenant/work` stream;
    - claim expiry;
    - executor credentials.

    `POST /v1/actions/:id/sandbox/:tool` takes the delivery token only. Tenant summaries report `inFlightDeliveries` instead of `connectedExecutors`. Tenant status lists each agent's endpoint and has an `endpoints` check instead of `executors`.

    Postgres migration 6 drops the `executors` table. Actions an executor had claimed are handled like lost deliveries: a tool becomes `uncertain`, and a hook, `fn` or `verify` is delivered again.

  - **Agents.** Removed: `connectAgents`, the `@nylorun/agents/executor` subpath, derived executor keys and `NYLORUN_EXECUTOR_KEY`. Serve agents with `createActionHandler` and call `register({ url })`.
  - **CLI.** Executor keys are gone from Project credentials. `nylo tenant endpoints` shows each endpoint and its health.

- Update the tested Harness, SDK, Runtime, and CLI compatibility combination.

## 0.10.4-beta

### Patch Changes

- Update the tested Harness, SDK, Runtime, and CLI compatibility combination.

## 0.10.3-beta

### Patch Changes

- c82aa6f: `nylorun up` prints Studio as `http://localhost:<port>`, with no login token in it, and in a terminal opens Studio in the browser already signed in (`--no-open` keeps the browser closed). The Studio sign-in lasts 30 days and survives Studio restarts: the session cookie is signed with a key derived from the admin key instead of being held in memory. `nylorun studio` prints the plain URL when it opens the browser; `nylorun studio --no-open` still prints the single-use login URL.
- Update the tested Harness, SDK, Runtime, and CLI compatibility combination.

## 0.10.2-beta

### Patch Changes

- Update the tested Harness, SDK, Runtime, and CLI compatibility combination.

## 0.10.1-beta

### Patch Changes

- Update the tested Harness, SDK, Runtime, and CLI compatibility combination.

## 0.10.0-beta

### Minor Changes

- bf1c2da: **The local Runtime and Studio run as a Docker Compose stack that the CLI manages; Studio ships only as its image (breaking beta).**

  - `nylorun start` writes `<Host root>/stack/compose.yaml` and `.env` (mode 0600) and starts Postgres, Restate, s2-lite, the Runtime and Studio on loopback ports, with the Runtime and Studio images this CLI pins (`nylorun.runtime`, `nylorun.studio`; `NYLORUN_RUNTIME_IMAGE` and `NYLORUN_STUDIO_IMAGE` override them). `nylorun stop` keeps the volumes; `nylorun status [--json] [--env]` reports services and health; `nylorun reset [--yes]` deletes the volumes and every Tenant.
  - `nylorun dev` starts the stack if it is not running, creates the Project's Tenant on first run, opens Studio on that Tenant through a single-use login URL (`next=/tenants/<id>`), and runs the application with `NYLORUN_RUNTIME_URL=http://localhost:<port>`. `--no-open` prints the URL only; `--no-studio` skips Studio. `--local-ui` is removed (exit 2).
  - `nylorun logs` and `nylorun studio` are the stack commands (`nylorun stack <command>` still works). `nylorun studio` lands on the linked Project's Tenant.
  - `nylorun runtime up|down|restart|run|status|logs` and the `up`/`down` aliases are removed; they exit 2 and name `nylorun start|stop|status|logs`. `nylorun runtime status --env` is now `nylorun status --env`.
  - `nylorun doctor` checks Node 24+, Docker, Compose v2 and the stack's health; `doctor runtime` is an alias of it.
  - `@nylorun/studio` is private and ships only as `ghcr.io/nylorun/studio`: `startStudio`, the hosted (`local.nylorun.studio`) and local UI modes, pairing, the `nylorun-studio` bin and the UI bundle download are removed.
  - `npm create @nylorun/agent` no longer adds `@nylorun/studio` or a `studio` script, checks for Docker with Compose v2 instead of a global `@nylorun/runtime`, and accepts `--no-studio` only as a deprecated no-op.

- ba1b239: **`nylorun` sets up the local stack; `@nylorun/cli` becomes the Runtime client `nylo` (breaking beta).**

  - New unscoped package **`nylorun`**: `npx nylorun up` sets up the Docker stack on the first run and starts it after that, from any directory; `npx nylorun down` stops it (volumes are kept). `up` and `down` are aliases of `start` and `stop`. It also owns `status`, `logs`, `studio`, `reset` and `doctor`, pins the Runtime and Studio images (`package.json` `nylorun.runtime` / `nylorun.studio`), depends on `@nylorun/core` only, and never creates Tenants.
  - **`@nylorun/cli`** is the Runtime client with the command **`nylo`**: `nylo tenant create [name]` (creates the Tenant; in a project, writes the Project link and seeds the model provider and sandbox from `.env`), `nylo tenant current|list|use|status|reset|delete`, `nylo configure`, `nylo env` (was `nylorun status --env`) and `nylo doctor sandbox`. It no longer provides the `nylorun` command or the stack commands.
  - **Removed:** `nylorun dev` and `nylorun dev --ephemeral`. Link once with `nylo tenant create`, then run the project's own `npm run dev`. Moved commands exit 2 and name their replacement.
  - **Starter:** the generated project depends on `@nylorun/agents` only (no Nylorun devDependency); `dev` is `tsx watch --env-file-if-exists=.env src/main.ts`. `npm create @nylorun/agent` installs the project and prints the next steps (`npx nylorun up`, `npx @nylorun/cli tenant create`, `npm run dev`) instead of starting development; `--no-open` is accepted and ignored.
  - `connectAgents` names those steps when it finds no Runtime connection. Runtime repair hints, model errors and core's sandbox message name `nylo` and `nylorun up`.

- 1d84b3e: **Native Windows is no longer supported; Windows developers use WSL2.** Nylorun runs on macOS and Linux. On native Windows, `nylorun` and `npm create @nylorun/agent` stop with WSL2 guidance. Install Node 24 and Docker (Docker Desktop's WSL integration) inside your WSL distribution and keep projects in its Linux filesystem. The Windows-only process handling (`taskkill`, `.cmd` shims, `npm.cmd`) is removed. `nylorun doctor` reports WSL as `Linux (WSL: <distribution>)`.

### Patch Changes

- Update the tested Harness, SDK, Runtime, and CLI compatibility combination.

## 0.9.0-beta

### Minor Changes

- c49efed: **Breaking (pre-1.0 minor):** Generated starter matches Runtime Clients layout.

  - Adds `src/main.ts` with `connectAgents({ agents })`.
  - `start` → `node dist/src/main.js`; `studio` → `nylorun-studio`.
  - `@nylorun/cli` and `@nylorun/studio` move to `devDependencies`; production depends on `@nylorun/agents` (and `zod`) only.
  - `--no-studio` removes Studio without rewriting `dev`.
  - Before `npm run dev`, checks the prerequisites (Node 24+ and `nylorun-runtime` on PATH). If one is missing, it stops after creating the project and prints the install commands; it never installs them.

### Patch Changes

- Update the tested Harness, SDK, Runtime, and Studio compatibility combination.

## 0.8.1-beta

### Patch Changes

- Update the tested Harness, SDK, Runtime, and Studio compatibility combination.

## 0.8.0-beta

### Minor Changes

- b8d822a: Generated projects run `nylorun serve` for `npm start` and plain `nylorun studio`, which
  resolves the active Runtime scope instead of a hardcoded loopback URL. The starter README
  explains that the Runtime keeps running after `npm run dev` stops, that a source edit
  re-registers agents rather than restarting the host, and that `npx nylorun down` stops it.
  Release preparation must update the creator CLI compatibility pin with this release.

### Patch Changes

- Update the tested Harness, SDK, Runtime, and Studio compatibility combination.

## 0.7.1-beta

### Patch Changes

- Update the tested Harness, SDK, Runtime, and Studio compatibility combination.

## 0.7.0-beta

### Minor Changes

- c0e74f1: Migrate the creator to the SDK registry, separate local Runtime and connected executor. Replace the Hono app template with a text-and-tool starter and canonical session Studio.
- 41e613c: Ship the local SDK registry workflow with an independent SQLite Runtime, connected tool executor, authenticated Studio proxy, and a text-and-tool starter. Replace the legacy Hono starter and AG-UI transport. Require Node 24 and include the SDK in exact release compatibility pins.

  Break the Harness execution import from `/engine` to `/run` and rename hosted execution APIs to durable execution APIs, including RunBinding, BoundRunOptions, and createRunState. Update all consumers without compatibility aliases; retain persisted checkpoint fields and version pins.

- 2898d02: Extract shared definitions and contracts into core and local orchestration into
  CLI. Harness becomes execution-only; the SDK no longer installs the engine and
  Runtime no longer depends on the SDK. Author applications through agents and
  install cli for the unchanged nylorun commands. See the package architecture and
  migration guide. Cloud installs published packages from npm independently.

### Patch Changes

- Update the tested Harness, SDK, Runtime, and Studio compatibility combination.

## 0.6.0-beta

### Minor Changes

- c5bbb1a: Breaking beta: make Harness `run()` a direct async state-in/state-out executor with
  serializable pauses, application `info`, cancellation signals, awaited recording, and
  agent-level output schemas. Runtime owns session scheduling with memory-default or exclusive
  local storage and imports Harness contracts. Isolate Node adapters under `runtime/node`, stream
  observations incrementally, and add opt-in bounded token previews with Studio reconciliation.
  Migrate consumers and deployment guidance together; legacy event records remain archived, not
  automatically replayed. Starter docs cover memory-default sessions and opt-in
  `localSessions` from `@nylorun/runtime/node`. Studio tests cover capability-manifest discovery
  with legacy `middleware` fallback.

### Patch Changes

- Update the tested Harness, Runtime, and Studio compatibility combination.

## 0.5.0-beta

### Minor Changes

- fa1860a: Use standard MODEL_PROVIDER, MODEL, MODEL_PROVIDER_API_KEY, and MODEL_PROVIDER_BASE_URL environment configuration. Export starter Hono apps and provide CLI development and production Node launchers. Existing starters require manual migration. Release preparation must update the creator Runtime compatibility pin with this release.

### Patch Changes

- Update the tested Harness, Runtime, and Studio compatibility combination.

## 0.4.0-beta

### Minor Changes

- 9c350be: Provide `nylorun dev` with optional Studio and browser opening, automatic development loopback CORS, and inferred Hono mount paths. Move local model selection to `.env/model.json` with legacy fallback and migration. Generate starters without copied launcher scripts, a top-level config directory, or a separate TypeScript build config. Release preparation must update the creator's Runtime compatibility pin together with these changes.

### Patch Changes

- Update the tested Harness, Runtime, and Studio compatibility combination.

## 0.3.1-beta

### Patch Changes

- fd24b00: Flatten Runtime agent routes to `/:id/...` and pass matching `basePath` from the Hono mount so discovery, manifests, and AG-UI resolve at `/agents/:id/...` for Studio.
- Update the tested Harness, Runtime, and Studio compatibility combination.

## 0.3.0-beta

### Minor Changes

- 4badb5b: Move model execution to session startup, provide Runtime as a mountable Hono router, and generate Hono-first projects with supervised application and Studio development. Studio now resolves root-relative Runtime endpoints correctly for custom mount paths.

### Patch Changes

- Update the tested Harness, Runtime, and Studio compatibility combination.

## 0.2.1-beta

### Patch Changes

- Update the tested Harness, Runtime, and Studio compatibility combination.

## 0.2.0-beta

### Minor Changes

- 54ab304: Configure the provider and model after project installation and before development
  starts. Add --skip-config for deferred setup and require it for noninteractive
  creation. Retain the project with recovery instructions when setup fails or is
  cancelled, and cancel pending prompts, authentication, and child processes on
  shutdown.

### Patch Changes

- 54ab304: Group generated npm scripts by workflow and remove the redundant `dev:host` alias.
  Use `npm run dev -- --no-studio` for headless development.
- 54ab304: Support portable Runtime protocol version 2 while retaining legacy Studio
  manifest support. Move the Studio CLI into Runtime: use `nylorun studio
--agent-url <url>` instead of `nylo studio`. Applications should install Runtime
  directly and keep Studio as a development dependency.

  Retain session lists and media across development reloads, and recognize agent
  file changes on Windows. Validate noninteractive creator startup during release
  verification with deferred provider configuration.

  Include Harness in this release so the creator does not rely on an unpublished
  compatibility pin. Ship and verify all four packages together.

- Update the tested Harness, Runtime, and Studio compatibility combination.

Release notes are maintained with Changesets.
