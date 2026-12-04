/**
 * Agent manifests and Agents over the Runtime API, for tests: save a loop manifest (what an SDK
 * builder makes: agent manifest v7's shape, or a workflow manifest v3) as an agent manifest v8
 * with a runtime section, and make an Agent from it, so a session can open on it
 * (`PUT /v1/sessions/{id}` with `agent`).
 *
 * The calls follow the protocol the headers name (`Nylorun-Protocol`): under protocol 19 a save
 * publishes the agent at `/v1/agents/{name}`, the Agent is a workspace (`/v1/workspaces/{id}`),
 * and a session names the agent and the workspace.
 */
import { expect } from "vitest";
import { harnessSectionOf, lowerManifestV9 } from "@nylorun/core/define";
import type {
  AgentManifest,
  AgentManifestV8,
  AgentManifestV9,
  AgentMemorySettings,
  AgentView,
  PutAgentRequest,
  PutAgentSecretRequest,
  PutAgentSecretValueRequest,
  RuntimeSection,
  WorkflowManifest,
} from "@nylorun/core/contracts";
import { agentManifestHash } from "../../src/tenant/agent-manifests.js";
import { withTestSessionStore } from "./store.js";

export type Loop = AgentManifest | WorkflowManifest;
/** A secret write's body: typed, or a slot's value with this installation's routing (`secret-routing`). */
export type SecretBody = PutAgentSecretRequest | Omit<PutAgentSecretValueRequest, "requestId">;
/** A built agent or flow (`{ id, manifest }`), or its loop manifest itself. */
export type AgentSource = Loop | { readonly id: string; readonly manifest: Loop };

/** Whether `headers` speak protocol 19. */
export function speaks19(headers: Record<string, string>): boolean {
  return Object.entries(headers).some(([key, value]) => key.toLowerCase() === "nylorun-protocol" && value === "19");
}
const manifestsPath = (headers: Record<string, string>) => (speaks19(headers) ? "/v1/agents" : "/v1/agent-manifests");
const agentsPath = (headers: Record<string, string>) => (speaks19(headers) ? "/v1/workspaces" : "/v1/agents");

const loopOf = (source: AgentSource): Loop => ("manifest" in source ? source.manifest : source);

export interface ManifestOptions {
  /** The manifest's name; default the loop manifest's id. */
  name?: string;
  /** The runtime section; default none (kind `none`). */
  runtime?: RuntimeSection;
  /** The harness that runs the loop; default ours. */
  harness?: string;
  /** The harness section's `loop` settings. */
  loop?: Record<string, unknown>;
  /** The harness section's `memory`. */
  memory?: AgentMemorySettings;
  /** The harness section's `model`, `<provider>/<model>` (Host feature `agent-model`). */
  model?: string;
  /** The harness section's `roles`, role → `<provider>/<model>` (Host feature `model-roles`). */
  roles?: Record<string, string>;
  /** The harness section's `engine`: the engine features the agent declares. */
  engine?: { readonly triggers?: boolean } & Record<string, unknown>;
}

/** The agent manifest v8 a loop manifest makes, with its id as the name unless `name` is given. */
export function manifestOf(source: AgentSource, options: ManifestOptions = {}): AgentManifestV8 {
  const loop = loopOf(source);
  const harness = harnessSectionOf(loop, options.harness === undefined ? {} : { harness: options.harness });
  return {
    manifestSchemaVersion: 8,
    name: options.name ?? loop.id,
    ...(loop.description === undefined ? {} : { description: loop.description }),
    ...(loop.metadata === undefined ? {} : { metadata: loop.metadata }),
    harness: {
      ...harness,
      ...(options.loop === undefined ? {} : { loop: options.loop }),
      ...(options.memory === undefined ? {} : { memory: options.memory }),
      ...(options.model === undefined ? {} : { model: options.model }),
      ...(options.roles === undefined ? {} : { roles: options.roles }),
      ...(options.engine === undefined ? {} : { engine: options.engine }),
    },
    ...(options.runtime === undefined ? {} : { runtime: options.runtime }),
  } as AgentManifestV8;
}

/** `PUT /v1/agent-manifests/{name}`: the status and the answer. */
export async function writeManifest(
  url: string,
  headers: Record<string, string>,
  manifest: AgentManifestV8 | AgentManifestV9,
  options: { ifMatch?: number; dryRun?: boolean } = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(
    `${url}${manifestsPath(headers)}/${encodeURIComponent(manifest.name)}${options.dryRun ? "?dryRun=true" : ""}`,
    {
      method: "PUT",
      headers: { ...headers, ...(options.ifMatch === undefined ? {} : { "if-match": String(options.ifMatch) }) },
      body: JSON.stringify(manifest),
    },
  );
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

/** `writeManifest`, expecting a 200; the saved version. */
export async function saveManifest(
  url: string,
  headers: Record<string, string>,
  manifest: AgentManifestV8 | AgentManifestV9,
): Promise<number> {
  const saved = await writeManifest(url, headers, manifest);
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  return (saved.body as { manifest: { version: number } }).manifest.version;
}

/** A test Tenant's database (`startTestTenant`'s `root` and `tenantId`). */
export interface StoredTenant {
  readonly root: string;
  readonly tenantId: string;
}

/**
 * Inserts `manifest` as its manifest's next version straight into the Tenant's store, as a save
 * before the Runtime refused memory and triggers did (`builtin_unavailable`): versions saved then
 * still read and run. None of a save's checks run, and no Agent moves. A manifest the latest
 * version already holds is not inserted again. The version.
 */
export async function storeVersion(tenant: StoredTenant, manifest: AgentManifestV8 | AgentManifestV9): Promise<number> {
  const hash = agentManifestHash(manifest);
  const body = manifest.manifestSchemaVersion === 9 ? lowerManifestV9(manifest) : manifest;
  return withTestSessionStore(tenant, (store) =>
    store.tx(async (t) => {
      await t.lockAgentManifest(manifest.name);
      const latest = await t.agentManifest(manifest.name);
      if (latest?.hash === hash) return latest.version;
      const version = (latest?.version ?? 0) + 1;
      await t.insertAgentManifest({
        name: manifest.name,
        version,
        body,
        hash,
        savedBy: { actor: "test" },
        createdAt: new Date().toISOString(),
        ...(manifest.manifestSchemaVersion === 9 ? { document: manifest } : {}),
      });
      return version;
    }),
  );
}

/**
 * `PUT /v1/agents/{id}`: the status and the answer. Under protocol 19, `PUT /v1/workspaces/{id}`
 * with the owner and the labels as metadata; the manifest is the sessions' to name.
 */
export async function writeAgent(
  url: string,
  headers: Record<string, string>,
  id: string,
  body: PutAgentRequest,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const sent = speaks19(headers)
    ? {
        ...(body.requestId === undefined ? {} : { requestId: body.requestId }),
        ...(body.owner === undefined ? {} : { owner: body.owner }),
        ...(body.labels === undefined ? {} : { metadata: body.labels }),
      }
    : body;
  const response = await fetch(`${url}${agentsPath(headers)}/${encodeURIComponent(id)}`, {
    method: "PUT",
    headers,
    body: JSON.stringify(sent),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

/** `writeAgent`, expecting a 200; the Agent. */
export async function putAgent(
  url: string,
  headers: Record<string, string>,
  id: string,
  body: PutAgentRequest,
): Promise<AgentView> {
  const written = await writeAgent(url, headers, id, body);
  expect(written.status, JSON.stringify(written.body)).toBe(200);
  return written.body as unknown as AgentView;
}

export interface DeployOptions extends ManifestOptions {
  /** The Agent's id; default the manifest's name. */
  id?: string;
  owner?: string;
  labels?: Record<string, string>;
  /** Secrets to write into the Agent's vault once it exists, by name. */
  secrets?: Record<string, SecretBody>;
  /**
   * Insert the version into this Tenant's store (`storeVersion`) rather than save it: for a
   * manifest that uses memory or triggers, which a save refuses.
   */
  store?: StoredTenant;
}

/**
 * Saves `source` as an agent manifest and makes an Agent from it (tracking the manifest), with
 * `secrets` written into its vault: what a test needs before `PUT /v1/sessions/{id}` names the
 * Agent. Both calls are get-or-create, so a test may deploy the same agent again.
 */
export async function deploy(
  url: string,
  headers: Record<string, string>,
  source: AgentSource,
  options: DeployOptions = {},
): Promise<AgentView> {
  const manifest = manifestOf(source, options);
  if (options.store) await storeVersion(options.store, manifest);
  else await saveManifest(url, headers, manifest);
  const agent = await putAgent(url, headers, options.id ?? manifest.name, {
    manifest: manifest.name,
    ...(options.owner === undefined ? {} : { owner: options.owner }),
    ...(options.labels === undefined ? {} : { labels: options.labels }),
  });
  for (const [name, body] of Object.entries(options.secrets ?? {})) await putSecret(url, headers, agent.id, name, body);
  return agent;
}

/** `PUT /v1/agents/{id}/secrets/{name}`: the status and the answer. */
export async function writeSecret(
  url: string,
  headers: Record<string, string>,
  agentId: string,
  name: string,
  body: SecretBody,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(
    `${url}${agentsPath(headers)}/${encodeURIComponent(agentId)}/secrets/${encodeURIComponent(name)}`,
    { method: "PUT", headers, body: JSON.stringify(body) },
  );
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

/** `writeSecret`, expecting a 200. */
export async function putSecret(
  url: string,
  headers: Record<string, string>,
  agentId: string,
  name: string,
  body: SecretBody,
): Promise<Record<string, unknown>> {
  const written = await writeSecret(url, headers, agentId, name, body);
  expect(written.status, JSON.stringify(written.body)).toBe(200);
  return written.body;
}

/**
 * `PUT /v1/sessions/{id}` on Agent `agent` for `ownerUserId`: the response. Under protocol 19,
 * `agent` names the agent and `workspace` (default the same id, as `deploy` makes it) where it runs.
 */
export function openSession(
  url: string,
  headers: Record<string, string>,
  id: string,
  body: { agent: string; workspace?: string; ownerUserId: string; info?: Record<string, unknown>; requestId?: string },
): Promise<Response> {
  if (speaks19(headers)) body = { workspace: body.agent, ...body };
  return fetch(`${url}/v1/sessions/${encodeURIComponent(id)}`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ requestId: `open-${id}`, ...body }),
  });
}
