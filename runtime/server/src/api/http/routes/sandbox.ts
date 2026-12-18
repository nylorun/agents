/**
 * A session's sandbox and secrets (protocol 21): `/v1/sessions/{sessionId}/sandbox/**` reads it
 * and changes its computer settings, reads its lifecycle stream, stops and resets its pod and
 * works its disk versions; `/v1/sessions/{sessionId}/secrets/**` writes its vault's secrets. A
 * subagent's or a flow's session reaches the sandbox it shares. A caller acting for a person
 * reaches only its sessions. Secret values are write-only: no route reads one back.
 */
import type { OpenAPIHono } from "@hono/zod-openapi";
import { z } from "zod";
import {
  AddSandboxStepsRequestSchema,
  PatchSandboxRequestSchema,
  RestoreSandboxRequestSchema,
  SANDBOX_EVENT_TYPES,
  type SandboxEventType,
} from "@nylorun/core/contracts";
import {
  deleteEnvironmentVersion,
  environmentVersions,
  restoreEnvironment,
  snapshotEnvironment,
} from "../../../artifacts/disk.js";
import {
  AddSandboxStepsRequest,
  AgentSecretView,
  DeletedResponse,
  ListAgentSecretsResponse,
  ListSandboxEventsResponse,
  PatchSandboxRequest,
  PutAgentSecretRequest,
  PutAgentSecretValueRequest,
  RestoreSandboxRequest,
  SandboxDiskVersions,
  SandboxRestore,
  SandboxSnapshot,
  SandboxView,
} from "../../components.js";
import { asSandboxEvent, storedTypesOf } from "../../../record/index.js";
import { fail } from "../../../tenant/http.js";
import { resetAgent, secretRequestFor, stopAgent, vaultActorOf } from "../../../tenant/agents.js";
import { readRuntimeLimits } from "../../../tenant/runtime-limits.js";
import { addSandboxSteps, getSandbox, patchSandbox, sandboxOwnerOf, sessionSandbox } from "../../../tenant/sandboxes.js";
import type { AuthScope, TenantContext } from "../../../tenant/context.js";
import type { TenantEnv } from "../app.js";
import { readJson } from "../body.js";
import { tenantRoute, type RouteAccess } from "../define.js";
import { jsonResponse } from "../respond.js";

/** A session's sandbox and secrets: whoever reaches the session (a person, its own). */
const SANDBOX: RouteAccess = {
  credentials: ["application", "subject", "token"],
  scopes: ["sessions:own"],
};

const json = (schema: z.ZodType, description: string) => ({
  description,
  content: { "application/json": { schema } },
});
const sessionPath = z.object({ sessionId: z.string().meta({ description: "The session's id" }) });
const secretPath = sessionPath.extend({
  name: z.string().meta({
    description: "The secret's name: the variable for `environment_secret` and `environment_variable`, a label for `bearer` and `headers`",
  }),
});
const TAG = "Session sandboxes";

/** The sandbox the path's session runs on, and the session that owns it. */
async function sandboxOf(
  ctx: TenantContext,
  sessionId: string | undefined,
  scope: AuthScope,
): Promise<{ sandboxId: string; owner: string }> {
  const { session, sandboxId } = await sessionSandbox(ctx, sessionId ?? "", scope);
  return { sandboxId, owner: sandboxOwnerOf(session) };
}

/** A disk answer naming the session that owns the sandbox in place of the sandbox's own id. */
function bySession<T extends { agentId: string }>(answer: T, sessionId: string): Omit<T, "agentId"> & { sessionId: string } {
  const { agentId: _agentId, ...rest } = answer;
  return { sessionId, ...rest };
}

export function sandboxRoutes(api: OpenAPIHono<TenantEnv>): void {
  tenantRoute(
    api,
    SANDBOX,
    {
      method: "get",
      path: "/v1/sessions/{sessionId}/sandbox",
      tags: [TAG],
      summary: "Get a session's sandbox",
      description:
        "The session's computer and `/workspace` disk: its kind and the agent version it was last pointed at (`agent`), derived state with the sessions behind it (`attention`), compute, disk versions, `keep` and when it is deleted if it stays unused (`deleteAt`), and the sessions that run on it (the session, and the subagents and flows it opened).",
      request: { params: sessionPath },
      responses: { 200: json(SandboxView, "The sandbox"), 404: { description: "No such session" } },
    },
    async (c) => jsonResponse(200, await getSandbox(c.env.tenant, c.req.param("sessionId") ?? "", c.get("scope"))),
  );

  tenantRoute(
    api,
    SANDBOX,
    {
      method: "patch",
      path: "/v1/sessions/{sessionId}/sandbox",
      tags: [TAG],
      summary: "Change a session's computer settings",
      description:
        "Sets the session's own computer settings (`computer`: image, network, setup, variables), each replacing the agent version's, from the computer's next start; `null` clears them. A running computer is not stopped. Only the session that owns the sandbox changes it.",
      request: {
        params: sessionPath,
        body: { required: true, content: { "application/json": { schema: PatchSandboxRequest } } },
      },
      responses: {
        200: json(SandboxView, "The sandbox"),
        400: { description: "A host outside the Tenant's network limit (`computer_invalid`)" },
        409: { description: "The session runs on another session's sandbox (`request_rejected`)" },
      },
    },
    async (c) => {
      const body = PatchSandboxRequestSchema.parse(await readJson(c));
      return jsonResponse(200, await patchSandbox(c.env.tenant, c.req.param("sessionId") ?? "", body, c.get("scope")));
    },
  );

  tenantRoute(
    api,
    SANDBOX,
    {
      method: "post",
      path: "/v1/sessions/{sessionId}/sandbox/steps",
      tags: [TAG],
      summary: "Add setup steps to a session's sandbox",
      description:
        "Adds setup steps (Host feature `session-setup-steps`): commands, or input files by hash, after the session's own steps (`steps`). Each runs once on each disk, tracked by its `id`: a running or suspended computer runs the new ones now (waking a suspended one, whose resume runs no setup), one not started yet at its first start, before the agent version's setup commands. A step whose `id` is already there is left as it is when it is the same, and refused when it differs (`step_conflict`). A step that fails records `sandbox.setup_completed` with its `id` and stays to run again; added while the computer runs, its failure doesn't stop the sandbox. At most the Runtime limit `sessionSetupSteps` per sandbox. Only the session that owns the sandbox adds steps.",
      request: {
        params: sessionPath,
        body: { required: true, content: { "application/json": { schema: AddSandboxStepsRequest } } },
      },
      responses: {
        202: json(SandboxView, "The sandbox, with its steps"),
        400: { description: "A step the Runtime limits refuse, or files it doesn't hold (`invalid_request`)" },
        409: {
          description:
            "A step with the same `id` that differs (`step_conflict`), or the session runs on another session's sandbox (`request_rejected`)",
        },
      },
    },
    async (c) => {
      const body = AddSandboxStepsRequestSchema.parse(await readJson(c));
      return jsonResponse(202, await addSandboxSteps(c.env.tenant, c.req.param("sessionId") ?? "", body, c.get("scope")));
    },
  );

  tenantRoute(
    api,
    SANDBOX,
    {
      method: "get",
      path: "/v1/sessions/{sessionId}/sandbox/events",
      tags: [TAG],
      summary: "Read a session's sandbox events",
      description:
        "`sandbox.created`, `.attached`, `.detached`, `.deleted`, its pod's `.running`, `.resumed`, `.suspended`, `.relaunched`, `.lost`, `.reset` and `.failed`, `.repointed` when it was pointed at another agent version, and `sandbox.egress` for every connection it opens through egress-gate, naming the turns that were running, in order, numbered from 0, at most the Tenant's Runtime limit `environmentEventItems` (default 1000) per call: `from` reads on.",
      request: {
        params: sessionPath,
        query: z.object({
          from: z.string().optional().meta({ description: "The first `seq` to return" }),
          types: z
            .string()
            .optional()
            .meta({ description: "Only these event types, comma-separated (`sandbox.egress`)" }),
          since: z.string().optional().meta({ description: "Only events recorded at or after this ISO time" }),
          until: z.string().optional().meta({ description: "Only events recorded before this ISO time" }),
        }),
      },
      responses: { 200: json(ListSandboxEventsResponse, "The events") },
    },
    async (c) => {
      const from = c.req.query("from");
      if (from !== undefined && !/^\d+$/.test(from)) fail(400, "from must be a seq");
      const types = c.req.query("types")?.split(",").map((type) => type.trim()).filter(Boolean);
      const known: readonly string[] = SANDBOX_EVENT_TYPES;
      const unknown = types?.find((type) => !known.includes(type));
      if (unknown !== undefined) fail(400, `types: ${unknown} is not a sandbox event type`);
      const time = (name: "since" | "until") => {
        const value = c.req.query(name);
        if (value === undefined) return undefined;
        const at = Date.parse(value);
        if (!Number.isFinite(at)) fail(400, `${name} must be an ISO time`);
        return new Date(at).toISOString();
      };
      const since = time("since");
      const until = time("until");
      const ctx = c.env.tenant;
      const { sandboxId, owner } = await sandboxOf(ctx, c.req.param("sessionId"), c.get("scope"));
      const stored = types === undefined || types.length === 0 ? undefined : storedTypesOf(types as SandboxEventType[]);
      // One read returns at most the Tenant's Runtime limit `environmentEventItems`; `from` reads on.
      const events = await ctx.store.tx(async (t) =>
        t.agentEvents(sandboxId, {
          ...(from === undefined ? {} : { fromSeq: Number(from) }),
          ...(stored === undefined ? {} : { types: stored }),
          ...(since === undefined ? {} : { since }),
          ...(until === undefined ? {} : { until }),
          limit: (await readRuntimeLimits(t)).environmentEventItems,
        }),
      );
      return jsonResponse(200, { events: events.flatMap((event) => asSandboxEvent(event, owner) ?? []) });
    },
  );

  for (const [action, summary, description, run] of [
    [
      "stop",
      "Stop a session's sandbox",
      "Suspends its pod: its volume is kept, and the session's next turn starts it again. Refused during a turn (`sandbox_busy`).",
      stopAgent,
    ],
    [
      "reset",
      "Reset a session's sandbox",
      "A new pod on a new, empty volume with the recipe applied; the old pod and volume are deleted. The way out of `sandbox_lost`. Refused during a turn (`sandbox_busy`).",
      resetAgent,
    ],
  ] as const)
    tenantRoute(
      api,
      SANDBOX,
      {
        method: "post",
        path: `/v1/sessions/{sessionId}/sandbox/${action}`,
        tags: [TAG],
        summary,
        description,
        request: { params: sessionPath },
        responses: {
          200: json(SandboxView, "The sandbox"),
          400: { description: "The sandbox has no pod" },
          409: { description: "A turn holds it (`sandbox_busy`), or no sandbox pods (`sandbox_unavailable`)" },
        },
      },
      async (c) => {
        const sessionId = c.req.param("sessionId") ?? "";
        const { sandboxId } = await sandboxOf(c.env.tenant, sessionId, c.get("scope"));
        await run(c.env.tenant, sandboxId, c.get("scope"));
        return jsonResponse(200, await getSandbox(c.env.tenant, sessionId, c.get("scope")));
      },
    );

  tenantRoute(
    api,
    SANDBOX,
    {
      method: "post",
      path: "/v1/sessions/{sessionId}/sandbox/snapshot",
      tags: [TAG],
      summary: "Snapshot a session's disk",
      description:
        "Between turns, a new version of the sandbox's disk (`/workspace`, and a pod's `/harness` but the engine's own files): files with their modes and modification times, links and empty directories, as a version of the folder artifact the sandbox owns. Unchanged files are stored once; an unchanged disk makes no version (`unchanged`). A stopped pod is started first. Refused during a turn or another copy (`sandbox_busy`).",
      request: { params: sessionPath },
      responses: {
        201: json(SandboxSnapshot, "The version"),
        400: { description: "The sandbox has no pod" },
        409: { description: "A turn or another copy holds the disk (`sandbox_busy`), or the pod could not start (`sandbox_unavailable`)" },
        413: { description: "Past the entries, bytes or Tenant total a version may hold (`limit_exceeded`)" },
      },
    },
    async (c) => {
      const { sandboxId, owner } = await sandboxOf(c.env.tenant, c.req.param("sessionId"), c.get("scope"));
      return jsonResponse(201, bySession(await snapshotEnvironment(c.env.tenant, sandboxId, c.get("scope")), owner));
    },
  );

  tenantRoute(
    api,
    SANDBOX,
    {
      method: "post",
      path: "/v1/sessions/{sessionId}/sandbox/restore",
      tags: [TAG],
      summary: "Restore a version of a session's disk",
      description:
        "Puts disk version `version` (or `latest`) back. The pod gets a new volume seeded from the version before any turn (`pending`, with `disk.operation` in the view until it ends). The session keeps its sandbox and secrets. Refused during a turn or another copy (`sandbox_busy`).",
      request: {
        params: sessionPath,
        body: { required: true, content: { "application/json": { schema: RestoreSandboxRequest } } },
      },
      responses: {
        200: json(SandboxRestore, "Restored, or being restored"),
        404: { description: "No such session, or no such version" },
        409: { description: "A turn or another copy holds the disk (`sandbox_busy`)" },
      },
    },
    async (c) => {
      const body = RestoreSandboxRequestSchema.parse(await readJson(c));
      const { sandboxId, owner } = await sandboxOf(c.env.tenant, c.req.param("sessionId"), c.get("scope"));
      return jsonResponse(200, bySession(await restoreEnvironment(c.env.tenant, sandboxId, c.get("scope"), body.version), owner));
    },
  );

  tenantRoute(
    api,
    SANDBOX,
    {
      method: "get",
      path: "/v1/sessions/{sessionId}/sandbox/versions",
      tags: [TAG],
      summary: "List a session's disk versions",
      description:
        "Newest first. Read a version's tree, files, diff and zip through `/v1/files/{file}/versions/{version}/…`, or start a new session's disk from one (`PUT /v1/sessions/{id}` with `from`).",
      request: { params: sessionPath },
      responses: { 200: json(SandboxDiskVersions, "The versions") },
    },
    async (c) => {
      const { sandboxId, owner } = await sandboxOf(c.env.tenant, c.req.param("sessionId"), c.get("scope"));
      return jsonResponse(200, bySession(await environmentVersions(c.env.tenant, sandboxId, c.get("scope")), owner));
    },
  );

  tenantRoute(
    api,
    SANDBOX,
    {
      method: "delete",
      path: "/v1/sessions/{sessionId}/sandbox/versions/{version}",
      tags: [TAG],
      summary: "Delete a session's disk version",
      description: "Deletes the version, and the stored files no other version names. Refused while a seed reads it.",
      request: { params: sessionPath.extend({ version: z.string() }) },
      responses: {
        200: json(z.object({ sessionId: z.string(), version: z.number(), deleted: z.boolean() }), "Deleted, or there was none"),
        409: { description: "A new volume is being seeded from it (`sandbox_busy`)" },
      },
    },
    async (c) => {
      const version = c.req.param("version") ?? "";
      if (!/^[1-9]\d{0,8}$/.test(version)) fail(400, "version must be a version number");
      const { sandboxId, owner } = await sandboxOf(c.env.tenant, c.req.param("sessionId"), c.get("scope"));
      return jsonResponse(
        200,
        bySession(await deleteEnvironmentVersion(c.env.tenant, sandboxId, c.get("scope"), Number(version)), owner),
      );
    },
  );

  tenantRoute(
    api,
    SANDBOX,
    {
      method: "get",
      path: "/v1/sessions/{sessionId}/secrets",
      tags: [TAG],
      summary: "List a session's secrets",
      description: "Each secret's name, type and binding (its URL, or its hosts and header). Never a value.",
      request: { params: sessionPath },
      responses: { 200: json(ListAgentSecretsResponse, "The secrets") },
    },
    async (c) => {
      const { sandboxId } = await sandboxOf(c.env.tenant, c.req.param("sessionId"), c.get("scope"));
      return jsonResponse(200, { secrets: await c.env.tenant.vault.listEnvironmentSecrets(sandboxId) });
    },
  );

  tenantRoute(
    api,
    SANDBOX,
    {
      method: "get",
      path: "/v1/sessions/{sessionId}/secrets/{name}",
      tags: [TAG],
      summary: "Get a session's secret",
      description: "Its name, type and binding. Never its value.",
      request: { params: secretPath },
      responses: { 200: json(AgentSecretView, "The secret") },
    },
    async (c) => {
      const { sandboxId } = await sandboxOf(c.env.tenant, c.req.param("sessionId"), c.get("scope"));
      return jsonResponse(200, await c.env.tenant.vault.getEnvironmentSecret(sandboxId, c.req.param("name") ?? ""));
    },
  );

  tenantRoute(
    api,
    SANDBOX,
    {
      method: "put",
      path: "/v1/sessions/{sessionId}/secrets/{name}",
      tags: [TAG],
      summary: "Write a session's secret",
      description:
        "Creates or replaces one credential of the session's vault, which the subagents and flows it opens use too: an `environment_secret` (the variable `name` reads the sentinel `nylorun_managed` in the sandbox, and egress-gate sets the value as a header on requests to `allowedHosts`), an `environment_variable` (a plain variable), or a `bearer` token or `headers` map for the MCP servers at `url`. The same name and type re-seals the value and binding; another type replaces it. A rotated value is used from the next request. A second credential for a host or a URL is `409 credential_conflict`. When the agent version the sandbox follows declares secret slots, send only the value (`{ value }`, or `{ headers }` for a `headers` slot): the type and binding come from the slot, and a name it does not declare is `409 secret_not_in_manifest`. A `bearer` or `headers` slot's write may add `via`, where this installation sends the credential's requests (it wins over the slot's `via`; the slot's `url` still picks the credential), and the gateway's `toolPrefix`, which needs a `via` and gives way to the slot's.",
      request: {
        params: secretPath,
        body: {
          required: true,
          content: { "application/json": { schema: z.union([PutAgentSecretRequest, PutAgentSecretValueRequest]) } },
        },
      },
      responses: {
        200: json(AgentSecretView, "The secret, without its value"),
        409: { description: "Another credential is bound to one of its hosts or to its URL (`credential_conflict`)" },
      },
    },
    async (c) => {
      const scope = c.get("scope");
      const { sandboxId } = await sandboxOf(c.env.tenant, c.req.param("sessionId"), scope);
      const name = c.req.param("name") ?? "";
      const write = await secretRequestFor(c.env.tenant, sandboxId, name, await readJson(c));
      const secret = await c.env.tenant.keys.putEnvironmentSecret(
        sandboxId,
        name,
        write.request,
        vaultActorOf(scope),
        ...(write.viaFromSlot ? [{ viaFromSlot: true }] : []),
      );
      return jsonResponse(200, secret);
    },
  );

  tenantRoute(
    api,
    SANDBOX,
    {
      method: "delete",
      path: "/v1/sessions/{sessionId}/secrets/{name}",
      tags: [TAG],
      summary: "Delete a session's secret",
      description: "The next request that would have used it gets none.",
      request: { params: secretPath },
      responses: { 200: json(DeletedResponse, "Deleted") },
    },
    async (c) => {
      const scope = c.get("scope");
      const { sandboxId } = await sandboxOf(c.env.tenant, c.req.param("sessionId"), scope);
      return jsonResponse(
        200,
        await c.env.tenant.vault.deleteEnvironmentSecret(sandboxId, c.req.param("name") ?? "", vaultActorOf(scope)),
      );
    },
  );
}
