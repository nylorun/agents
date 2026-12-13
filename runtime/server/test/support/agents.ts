/**
 * Agents and their sessions over the Runtime API, for tests: publish a loop manifest (what an SDK
 * builder makes: agent manifest v7's shape, or a workflow manifest v3) as an agent manifest v8
 * with a runtime section at `/v1/agents/{name}`, and open sessions on it (`PUT /v1/sessions/{id}`
 * with `agent`). Each session has a sandbox of its own (protocol 21), so the secrets a test gives
 * `deploy` are kept here and written into each session's sandbox as `openSession` opens it.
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

/** `PUT /v1/agents/{name}`: the status and the answer. */
export async function writeManifest(
  url: string,
  headers: Record<string, string>,
  manifest: AgentManifestV8 | AgentManifestV9,
  options: { ifMatch?: number; dryRun?: boolean } = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(
    `${url}/v1/agents/${encodeURIComponent(manifest.name)}${options.dryRun ? "?dryRun=true" : ""}`,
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

/** What `deploy` was given for an agent, for each session `openSession` opens on it, by URL and id. */
interface Deployed {
  /** Deployed under the agent's own name: sessions on the agent get its secrets. */
  readonly byName?: boolean;
  /** The agent's name, when `deploy` made it. */
  readonly agent?: string;
  readonly owner?: string;
  readonly labels?: Record<string, string>;
  readonly secrets: Map<string, SecretBody>;
}
const deployed = new Map<string, Deployed>();
const deployedKey = (url: string, id: string) => `${url}|${id.split("@")[0]}`;

/**
 * Sessions opened on an agent `deploy` kept secrets for, by any path (`openSession`, the SDK's
 * `createSession`, a raw `PUT /v1/sessions/{id}`), get those secrets in their sandbox before the
 * open returns: `fetch` is wrapped once, for this test file, to write them with the caller's own
 * headers. Only an agent deployed under its own name is matched; `writeDeployedSecrets` writes
 * those of another id.
 */
let wrapped = false;
function writeSecretsOnOpen(): void {
  if (wrapped) return;
  wrapped = true;
  const original = globalThis.fetch;
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const response = await original(input, init);
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const match = /^(.*)\/v1\/sessions\/([^/?]+)$/.exec(url);
    if (!match || (init?.method ?? "GET").toUpperCase() !== "PUT" || response.status !== 200 || typeof init?.body !== "string")
      return response;
    let agent: unknown;
    try {
      agent = (JSON.parse(init.body) as { agent?: unknown }).agent;
    } catch {
      return response;
    }
    const kept = typeof agent === "string" ? deployed.get(deployedKey(match[1]!, agent)) : undefined;
    if (!kept?.byName || kept.secrets.size === 0) return response;
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    for (const [name, secret] of kept.secrets) {
      const written = await original(`${match[1]}/v1/sessions/${match[2]}/secrets/${encodeURIComponent(name)}`, {
        method: "PUT",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify(secret),
      });
      if (written.status !== 200) throw new Error(`writing deployed secret ${name} failed: ${await written.text()}`);
    }
    return response;
  };
}
// Wrapped as this module loads, before any test makes a client that keeps `fetch`.
writeSecretsOnOpen();

/**
 * Notes an agent's owner and labels for the sessions a test opens on it (each session has
 * its own sandbox): a 200 with what was kept. The manifest is the sessions' to name.
 */
export async function writeAgent(
  url: string,
  _headers: Record<string, string>,
  id: string,
  body: PutAgentRequest,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const prior = deployed.get(deployedKey(url, id));
  deployed.set(deployedKey(url, id), {
    ...(prior?.byName ? { byName: true } : {}),
    ...(body.owner === undefined ? {} : { owner: body.owner }),
    ...(body.labels === undefined ? {} : { labels: body.labels }),
    secrets: prior?.secrets ?? new Map(),
  });
  return {
    status: 200,
    body: { id, ...(body.owner === undefined ? {} : { owner: body.owner }), labels: body.labels ?? {} },
  };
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
  /** Secrets to write into each session's sandbox as `openSession` opens it, by name. */
  secrets?: Record<string, SecretBody>;
  /**
   * Insert the version into this Tenant's store (`storeVersion`) rather than save it: for a
   * manifest that uses memory or triggers, which a save refuses.
   */
  store?: StoredTenant;
}

/**
 * Saves `source` as an agent manifest, and keeps `secrets` for the sessions `openSession` opens
 * on it: what a test needs before `PUT /v1/sessions/{id}` names the agent. A test may deploy the
 * same agent again.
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
  const key = deployedKey(url, options.id ?? manifest.name);
  deployed.set(key, {
    ...deployed.get(key)!,
    agent: manifest.name,
    ...((options.id ?? manifest.name) === manifest.name ? { byName: true } : {}),
  });
  for (const [name, body] of Object.entries(options.secrets ?? {})) await putSecret(url, headers, agent.id, name, body);
  return agent;
}

/**
 * `PUT /v1/sessions/{id}/secrets/{name}`: the status and the answer. `id` may name an agent
 * `deploy` made rather than a session: the secret is then kept for the sessions opened on it
 * (a 200 with `{ kept: true }`).
 */
export async function writeSecret(
  url: string,
  headers: Record<string, string>,
  sessionId: string,
  name: string,
  body: SecretBody,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(
    `${url}/v1/sessions/${encodeURIComponent(sessionId)}/secrets/${encodeURIComponent(name)}`,
    { method: "PUT", headers, body: JSON.stringify(body) },
  );
  const answer = (await response.json()) as Record<string, unknown>;
  const agent = deployed.get(deployedKey(url, sessionId));
  if (response.status === 404 && agent !== undefined) {
    agent.secrets.set(name, body);
    return { status: 200, body: { name, kept: true } };
  }
  return { status: response.status, body: answer };
}

/** `writeSecret`, expecting a 200. */
export async function putSecret(
  url: string,
  headers: Record<string, string>,
  sessionId: string,
  name: string,
  body: SecretBody,
): Promise<Record<string, unknown>> {
  const written = await writeSecret(url, headers, sessionId, name, body);
  expect(written.status, JSON.stringify(written.body)).toBe(200);
  return written.body;
}

/**
 * `PUT /v1/sessions/{id}` on agent `agent` for `ownerUserId`: the response. When it opens, the
 * secrets `deploy` kept for the agent are written into the session's sandbox.
 */
export async function openSession(
  url: string,
  headers: Record<string, string>,
  id: string,
  body: {
    agent: string;
    ownerUserId: string;
    info?: Record<string, unknown>;
    requestId?: string;
    metadata?: Record<string, string>;
    keep?: boolean;
  },
): Promise<Response> {
  const response = await fetch(`${url}/v1/sessions/${encodeURIComponent(id)}`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ requestId: `open-${id}`, ...body }),
  });
  if (response.status !== 200) return response;
  // Under its own name, the wrapped `fetch` wrote them already.
  if (!deployed.get(deployedKey(url, body.agent))?.byName) await writeDeployedSecrets(url, headers, id, body.agent);
  return response;
}

/** Writes the secrets `deploy` kept for `agent` into session `sessionId`'s sandbox. */
export async function writeDeployedSecrets(
  url: string,
  headers: Record<string, string>,
  sessionId: string,
  agent: string,
): Promise<void> {
  for (const [name, secret] of deployed.get(deployedKey(url, agent))?.secrets ?? []) {
    const written = await fetch(
      `${url}/v1/sessions/${encodeURIComponent(sessionId)}/secrets/${encodeURIComponent(name)}`,
      { method: "PUT", headers, body: JSON.stringify(secret) },
    );
    expect(written.status, await written.clone().text()).toBe(200);
  }
}

/**
 * A session on what `deploy` made as `id` (its agent, with the secrets kept for `id` written into
 * its sandbox), opened once per URL and id: where a test reads and writes those secrets now that
 * each session has its own. Its id.
 */
export async function sessionFor(url: string, headers: Record<string, string>, id: string): Promise<string> {
  const sessionId = `secrets-${id.replace(/[^A-Za-z0-9_-]/g, "-")}`;
  const agent = deployed.get(deployedKey(url, id))?.agent ?? id;
  const opened = await fetch(`${url}/v1/sessions/${encodeURIComponent(sessionId)}`, {
    method: "PUT",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ requestId: `open-${sessionId}`, agent, ownerUserId: "application" }),
  });
  expect(opened.status, await opened.clone().text()).toBe(200);
  if (!deployed.get(deployedKey(url, id))?.byName) await writeDeployedSecrets(url, headers, sessionId, id);
  return sessionId;
}
