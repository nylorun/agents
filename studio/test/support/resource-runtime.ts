/** Deterministic public HTTP fixture; no Studio-specific Runtime endpoints. */
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { PROTOCOL_FEATURES, PROTOCOL_VERSION, RUNTIME_LIMIT_DEFAULTS } from "@nylorun/agents";
import { tenantStatus } from "./tenant-status.ts";

export const TENANT = "tn_00000000000000000000000001";
export const SESSION = "s-resource";
/** `s-resource`'s sandbox: a kept pod running `analyst-box@2` (v3 is the latest); a subagent's session runs on it too. */
export const SANDBOX = "sbx_01k7resourceresourceresou";
/** A session on `pod-box@1`, not kept: its sandbox has setup commands and an input file. */
export const POD = "s-pod";
/** A session on `analyst-box@3` (no sandbox) that waits on a person. */
export const ASKING = "s-ask";
export const INPUT_ARTIFACT = "af_01k7aaaaaaaaaaaaaaaaaaaaaa";
const time = "2026-10-10T00:00:00.000Z";
const html =
  "<h1>Report version 1</h1><script>window.previewExecuted=true</script>";
const text = "Report version 2";
const version = (n: number, contentType = "text/html") => ({
  version: n,
  size: n === 1 ? Buffer.byteLength(html) : Buffer.byteLength(text),
  contentType,
  sha256: "a".repeat(64),
  source: "upload",
  createdAt: time,
});
const file = {
  artifactId: "a-report",
  kind: "file",
  name: "report.html",
  contentType: "text/html",
  sessionId: SESSION,
  latestVersion: 2,
  createdAt: time,
  updatedAt: time,
  versions: [version(1), version(2)],
};
const folder = {
  ...file,
  artifactId: "a-folder",
  kind: "folder",
  name: "outputs",
  contentType: "application/vnd.nylorun.folder+json",
  versions: [version(1), version(2)],
};
const entry = {
  path: "nested/a +b.html",
  size: Buffer.byteLength(html),
  contentType: "text/html",
  sha256: "b".repeat(64),
};
/** What `s-resource`'s sandbox runs: analyst-box v2's runtime section, resolved. */
const githubSlot = { type: "bearer", url: "https://api.githubcopilot.com/mcp/" };
const runtime = {
  image: "python:3.13-slim",
  resources: { cpus: 1, memory: "1024MiB" },
  network: { allowedHosts: ["pypi.org"] },
  harness: "nylorun",
  lifecycle: { idle: "15m" },
  secrets: { github: githubSlot },
};
/** Session `session`'s sandbox as `GET /v1/sessions/{id}/sandbox` answers it (protocol 21). */
const sandboxOf = (session: string, fields: Record<string, unknown> = {}) => ({
  id: session === SESSION ? SANDBOX : `sbx_${session}`,
  session,
  state: "sleeping",
  attention: [],
  desired: "on",
  compute: {
    state: "ready",
    pod: { desired: "running", observed: "running", volumeGeneration: 1, hostEpoch: 1 },
  },
  limits: {
    artifacts: { fileBytes: 1, totalBytes: 1 },
    skills: { totalBytes: 1 },
    disk: { versionBytes: 1, versionEntries: 1 },
  },
  sessions: [{ id: SESSION, ownerUserId: "alice", status: "idle", activeTurnId: null }],
  disk: { latestVersion: null, operation: null },
  lastUsedAt: time,
  createdAt: time,
  updatedAt: time,
  keep: true,
  kind: "pod",
  recipe: runtime,
  computer: null,
  agent: { name: "analyst-box", version: 2 },
  deleteAt: null,
  ...fields,
});
/** A flow agent's manifest, saved once: its harness is a workflow (not in the list, opened by name). */
const digest = {
  name: "digest",
  version: 1,
  hash: "d1",
  manifest: {
    manifestSchemaVersion: 8,
    name: "digest",
    harness: {
      kind: "workflow",
      workflowSchemaVersion: 3,
      root: { chain: [{ agent: "fetch" }, { tool: { name: "file_report" } }] },
      agents: { fetch: { manifestSchemaVersion: 7, id: "fetch", instructions: ["Read the source."] } },
    },
  },
  savedBy: { actor: "application" },
  createdAt: time,
  agents: 0,
};
/**
 * A saved agent's versions: v3 is the latest. v1 and v2 give its sessions a pod; v3 dropped
 * the sandbox (kind none).
 */
const analystBox = (version: number) => ({
  name: "analyst-box",
  version,
  hash: `m${version}`,
  manifest: {
    manifestSchemaVersion: 8,
    name: "analyst-box",
    description: "Answers questions about data.",
    harness: {
      instructions: ["Analyse the data."],
      mcpServers: { github: { name: "github", type: "streamable-http", url: "https://api.githubcopilot.com/mcp/" } },
    },
    runtime: {
      ...(version === 3 ? { kind: "none" } : { kind: "pod", image: "python:3.13-slim", network: { allowedHosts: ["pypi.org"] } }),
      lifecycle: { idle: "15m" },
      secrets: { github: githubSlot },
      triggers: { "weekly-kpi": { schedule: "0 8 * * 1", timezone: "Europe/Berlin", session: "kpi", prompt: "Write the weekly KPI digest." } },
    },
  },
  savedBy: { actor: "application" },
  createdAt: time,
  agents: version === 2 ? 1 : version === 3 ? 1 : 0,
  // v1 was saved as JSON; v2 and v3 from an agent folder.
  ...(version === 1 ? {} : { source: { compiler: "agent-folder/1", ...sourceSize(version) } }),
});
/** The pod's runtime section: an image, setup commands and an input file. */
const podRuntime = {
  image: "python:3.13-slim",
  resources: { cpus: 1, memory: "1024MiB" },
  storage: "5GiB",
  network: { allowedHosts: ["pypi.org"] },
  harness: "nylorun",
  lifecycle: { idle: "15m" },
  setup: [{ command: "pip install -r requirements.txt", cwd: "/workspace/app" }],
  files: [{ artifactId: INPUT_ARTIFACT, version: 1, path: "/workspace/data" }],
};
/** An agent whose sessions get a pod with setup commands and an input file; saved once, as JSON. */
const podBox = {
  name: "pod-box",
  version: 1,
  hash: "p1",
  manifest: {
    manifestSchemaVersion: 8,
    name: "pod-box",
    description: "Runs Python in a pod.",
    harness: { instructions: ["Run the scripts."] },
    runtime: { kind: "pod", ...podRuntime },
  },
  savedBy: { actor: "application" },
  createdAt: time,
  agents: 1,
};
/** The agent folder analyst-box v2 and v3 were saved from: v3 changed AGENT.md and added a skill. */
export const SOURCE_AGENT_MD = "---\nname: analyst-box\ndescription: Answers questions about data.\n---\nAnalyse the data.\n";
const sourceEntries = (version: number) => [
  { path: "AGENT.md", size: Buffer.byteLength(SOURCE_AGENT_MD), sha256: version === 3 ? "3".repeat(64) : "2".repeat(64) },
  { path: "files/logo.png", size: 4, sha256: "4".repeat(64) },
  { path: "mcp.json", size: 20, sha256: "5".repeat(64) },
  ...(version === 3 ? [{ path: "skills/sql/SKILL.md", size: 30, sha256: "6".repeat(64) }] : [{ path: "README.md", size: 9, sha256: "7".repeat(64) }]),
];
const sourceSize = (version: number) => ({
  files: sourceEntries(version).length,
  bytes: sourceEntries(version).reduce((sum, entry) => sum + entry.size, 0),
});
/** `s-ask`'s sandbox, last pointed at `analyst-box@3` (no pod); its session waits on a person. */
const asking = sandboxOf(ASKING, {
  agent: { name: "analyst-box", version: 3 },
  kind: "none",
  recipe: { harness: "nylorun", lifecycle: { idle: "15m" }, secrets: { github: githubSlot } },
  compute: { state: "ready" },
  state: "input_required",
  attention: [{ state: "input_required", sessionId: ASKING, reason: "paused" }],
  sessions: [{ id: ASKING, ownerUserId: "local-developer", status: "paused", activeTurnId: null }],
  lastUsedAt: "2026-09-01T00:00:00.000Z",
});
/** The folder artifact that holds `s-resource`'s sandbox's disk versions. */
const disk = {
  ...folder,
  artifactId: "a-disk",
  name: "disk",
  sessionId: undefined,
  sandboxId: SANDBOX,
};
/** A Tenant-owned file an application uploaded: a pod's input file. */
const input = {
  ...file,
  artifactId: INPUT_ARTIFACT,
  name: "requirements.txt",
  contentType: "text/plain",
  sessionId: undefined,
  latestVersion: 1,
  labels: { purpose: "input" },
  versions: [version(1, "text/plain")],
};
/** `s-pod`'s sandbox (not kept), on `pod-box@1`. */
const pod = sandboxOf(POD, {
  agent: { name: "pod-box", version: 1 },
  recipe: podRuntime,
  keep: false,
  deleteAt: "2027-01-10T00:00:00.000Z",
  sessions: [{ id: POD, ownerUserId: "alice", status: "idle", activeTurnId: null }],
});
/** `s-resource`'s sandbox: its disk keeps versions, and a subagent's session runs on it too. */
const build = sandboxOf(SESSION, {
  disk: { latestVersion: 2, operation: null },
  sessions: [
    { id: SESSION, ownerUserId: "alice", status: "idle", activeTurnId: null },
    { id: "s-other", ownerUserId: "alice", status: "running", activeTurnId: "t9" },
  ],
});
const secret = {
  name: "github",
  type: "bearer",
  binding: { url: "https://api.githubcopilot.com/mcp/" },
  createdAt: time,
};
const summary = {
  id: SESSION,
  sandboxOf: SESSION,
  agent: { name: "analyst-box", version: 2, hash: "m2" },
  metadata: { project: "build" },
  ownerUserId: "alice",
  status: "idle",
  activeTurnId: null,
};
/** The other sessions the list holds: one waits on a person, one runs on a pod. */
const others = [
  {
    ...summary,
    id: ASKING,
    sandboxOf: ASKING,
    agent: { name: "analyst-box", version: 3, hash: "m3" },
    metadata: { team: "data" },
    ownerUserId: "local-developer",
    status: "paused",
  },
  { ...summary, id: POD, sandboxOf: POD, agent: { name: "pod-box", version: 1, hash: "p1" }, metadata: {} },
];
const event = {
  schema: "nylorun.event/2",
  eventId: "ev_artifact",
  tenantId: TENANT,
  sessionId: SESSION,
  runId: null,
  turnId: "t1",
  incarnation: 0,
  epoch: 0,
  seq: 0,
  cursor: "c0",
  time,
  schemaVersion: 1,
  source: { kind: "loop", id: "fixture" },
  evidence: "observed",
  visibility: "public",
  retention: "full",
  type: "file.version_created",
  payload: { artifactId: file.artifactId, version: 1, name: file.name },
};

/** `artifactReads: false`: a Host without artifact pages. */
export async function resourceRuntime({ artifactReads = true } = {}) {
  const requests: {
    method: string;
    path: string;
    body: unknown;
    range?: string;
    ifMatch?: string;
  }[] = [];
  // `s-resource`'s sandbox's events: one more after the first read of them all.
  const buildEvents = [{ seq: 0, type: "sandbox.created" }];
  // The sessions Studio opened.
  const created = new Map<string, Record<string, unknown>>();
  // The Tenant's settings, as its page reads and changes them.
  let toolRules: unknown[] = [
    { effect: "deny", server: "github", tool: "delete_repository", reason: "Repositories are deleted by people" },
  ];
  let budgets: unknown[] = [{ scope: "tenant", period: "month", limitUsd: 250 }];
  let limitOverrides: Record<string, number> = { modelAttempts: 5 };
  const MiB = 1024 ** 2;
  // The Tenant's sandbox settings as stored (`config`): what it set, as `PUT` takes them.
  let sandboxConfig: {
    limits?: {
      network?: string[];
      resources?: { cpus?: number; memory?: string };
      defaultResources?: { cpus?: number; memory?: string };
      idle?: string;
      environments?: number;
    };
    lifecycle?: { stopGrace?: string };
    placement?: Record<string, { hosts: string[] }>;
  } = {
    limits: { network: ["pypi.org", "github.com"] },
    placement: { nylorun: { hosts: ["sandbox"] } },
  };
  /** The settings in force (`effective`): the stored ones over the defaults. */
  const sandboxEffective = () => {
    const mib = (size: string | undefined, fallback: number) =>
      size === undefined ? fallback : Number.parseInt(size, 10) * (size.endsWith("GiB") ? 1024 : 1);
    const limits = sandboxConfig.limits ?? {};
    return {
      limits: {
        network: limits.network ?? [],
        resources: { cpus: limits.resources?.cpus ?? 4, memoryMiB: mib(limits.resources?.memory, 8192) },
        defaultResources: {
          cpus: limits.defaultResources?.cpus ?? 1,
          memoryMiB: mib(limits.defaultResources?.memory, 1024),
        },
        idle: limits.idle ?? "15m",
        environments: limits.environments ?? 100,
      },
      lifecycle: { stopGrace: sandboxConfig.lifecycle?.stopGrace ?? "10s" },
      placement: sandboxConfig.placement ?? { "*": { hosts: ["harness-container", "sandbox"] } },
    };
  };
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const url = new URL(req.url!, "http://fixture");
    const path = url.pathname;
    requests.push({
      method: req.method!,
      path: req.url!,
      // A definition file's bytes are not JSON.
      body: raw ? (/json/.test(req.headers["content-type"] ?? "") ? JSON.parse(raw) : raw) : undefined,
      range: req.headers.range,
      ...(req.headers["if-match"] === undefined ? {} : { ifMatch: String(req.headers["if-match"]) }),
    });
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (path === "/health")
      return send(200, {
        status: "ok",
        protocol: {
          min: PROTOCOL_VERSION,
          max: PROTOCOL_VERSION,
          features: [
            ...PROTOCOL_FEATURES,
            "session-reads",
            "environment-setup",
            "environment-disk-versions",
            ...(artifactReads ? ["artifact-reads"] : []),
          ],
        },
      });
    if (path === "/v1/tenant") return send(200, tenantStatus(TENANT, "Resource fixture", [SESSION, ASKING, POD]));
    if (path === "/v1/agents") return send(200, { manifests: [analystBox(3), podBox] });
    if (path === "/v1/agents/pod-box" || path === "/v1/agents/pod-box/versions/1") return send(200, podBox);
    if (path === "/v1/agents/pod-box/versions") {
      const { manifest: _, name: __, ...rest } = podBox;
      return send(200, { name: "pod-box", latest: 1, versions: [rest] });
    }
    if (path === "/v1/agents/analyst-box") return send(200, analystBox(3));
    if (path === "/v1/agents/digest" || path === "/v1/agents/digest/versions/1") return send(200, digest);
    if (path === "/v1/agents/digest/versions") {
      const { manifest: _, name: __, ...rest } = digest;
      return send(200, { name: "digest", latest: 1, versions: [rest] });
    }
    if (path === "/v1/agents/analyst-box/versions")
      return send(200, {
        name: "analyst-box",
        latest: 3,
        versions: [3, 2, 1].map((n) => {
          const { manifest: _, name: __, ...rest } = analystBox(n);
          return rest;
        }),
      });
    if (/^\/v1\/agents\/analyst-box\/versions\/[1-3]$/.test(path))
      return send(200, analystBox(Number(path.split("/")[5])));
    if (/^\/v1\/agents\/analyst-box\/versions\/[23]\/source$/.test(path)) {
      const n = Number(path.split("/")[5]);
      return send(200, { name: "analyst-box", version: n, compiler: "agent-folder/1", ...sourceSize(n), entries: sourceEntries(n) });
    }
    if (path === "/v1/agents/analyst-box/versions/3/source/files/AGENT.md") {
      res.writeHead(200, { "content-type": "text/markdown" });
      return res.end(SOURCE_AGENT_MD);
    }
    if (path === "/v1/agents/analyst-box/versions/3/source/files/files%2Flogo.png") {
      res.writeHead(200, { "content-type": "image/png" });
      return res.end(Buffer.from([0x89, 0x50, 0x4e, 0x00]));
    }
    if (path === "/v1/agents/analyst-box/source/diff") {
      if (url.searchParams.get("from") !== "2" || url.searchParams.get("to") !== "3")
        return send(404, { code: "not_found", message: "Version 1 of agent manifest analyst-box was saved as JSON: it has no source." });
      const [before, after] = [sourceEntries(2), sourceEntries(3)];
      return send(200, {
        name: "analyst-box",
        from: 2,
        to: 3,
        added: [after[3]],
        removed: [before[3]],
        changed: [{ path: "AGENT.md", from: { size: before[0]!.size, sha256: before[0]!.sha256 }, to: { size: after[0]!.size, sha256: after[0]!.sha256 } }],
        unchanged: 2,
      });
    }
    // Upload folder: the Runtime holds no file yet; a folder saves as `uploaded` v1.
    if (/^\/v1\/files\/sha256:[0-9a-f]{64}$/.test(path) && req.method === "HEAD")
      return (res.writeHead(404), res.end());
    if (/^\/v1\/files\/sha256:[0-9a-f]{64}$/.test(path) && req.method === "PUT")
      return send(201, { file: path.slice("/v1/files/".length), size: Buffer.byteLength(raw), contentType: "application/octet-stream" });
    if (path === "/v1/agents/uploaded" && req.method === "PUT") {
      assert.equal(req.headers["content-type"], "application/vnd.nylorun.folder+json");
      const manifest = { manifestSchemaVersion: 8, name: "uploaded", description: "Uploaded from Studio.", harness: { instructions: ["Work."] } };
      if (url.searchParams.get("dryRun") === "true")
        return send(200, {
          name: "uploaded",
          from: null,
          to: 1,
          unchanged: false,
          changes: [
            { section: "manifest", path: "description", op: "add", to: "Uploaded from Studio." },
            { section: "harness", path: "", op: "add", to: manifest.harness },
          ],
          warnings: [],
          errors: [],
          behind: 0,
          moves: { now: 0, nextStart: 0, secrets: 0 },
          manifest,
          diagnostics: [{ severity: "note", code: "file_not_compiled", message: "Kept with the source; not part of the agent", file: "README.md" }],
          compiler: "agent-folder/1",
        });
      return send(200, {
        manifest: { name: "uploaded", version: 1, hash: "u1", manifest, savedBy: { actor: "studio" }, createdAt: time, agents: 0, source: { compiler: "agent-folder/1", files: 2, bytes: 60 } },
        unchanged: false,
        warnings: [],
      });
    }
    if (path.startsWith("/v1/agents/"))
      return send(404, { code: "agent_not_found", message: "No agent has this name" });
    const sandboxPath = /^\/v1\/sessions\/([^/]+)\/sandbox(\/.*)?$/u.exec(path);
    if (sandboxPath) {
      const [, id, rest = ""] = sandboxPath;
      const session = decodeURIComponent(id!);
      if (rest === "" && req.method === "GET") {
        if (session === SESSION) return send(200, build);
        if (session === POD) return send(200, pod);
        if (session === ASKING) return send(200, asking);
        // A session Studio opened: a sandbox with no pod yet.
        if (created.has(session))
          return send(200, sandboxOf(session, { sessions: [], kind: "none", recipe: null, agent: null, compute: { state: "ready" }, keep: false }));
        return send(404, { code: "session_not_found", message: "Session not found" });
      }
      if (session !== SESSION) return send(404, { code: "session_not_found", message: "Session not found" });
      if (rest === "/versions")
        return send(200, {
          sandboxId: SANDBOX,
          artifactId: disk.artifactId,
          latest: 2,
          versions: [
            { version: 2, bytes: 4096, createdAt: time },
            { version: 1, bytes: 2048, createdAt: time },
          ],
        });
      if (rest === "/snapshot" && req.method === "POST")
        return send(200, {
          sandboxId: SANDBOX,
          artifactId: disk.artifactId,
          version: 3,
          format: "nylorun.folder.v2",
          files: 12,
          bytes: 4096,
          storedBytes: 1024,
          durationMs: 40,
          unchanged: false,
          createdAt: time,
        });
      if (rest === "/restore" && req.method === "POST")
        return send(200, { sandboxId: SANDBOX, restored: JSON.parse(raw).version, status: "done" });
      if (/^\/versions\/\d+$/.test(rest) && req.method === "DELETE")
        return send(200, { sandboxId: SANDBOX, version: Number(rest.split("/")[2]), deleted: true });
      if ((rest === "/stop" || rest === "/reset") && req.method === "POST") return send(200, build);
      if (rest === "/events") {
        // Its connections: none. Its lifecycle, from the seq asked for.
        if (url.searchParams.has("types")) return send(200, { events: [] });
        const from = Number(url.searchParams.get("from") ?? 0);
        const events = buildEvents
          .filter((event) => event.seq >= from)
          .map((event) => ({
            schema: "nylorun.sandbox-event/1",
            eventId: `sandbox_${event.seq}`,
            tenantId: TENANT,
            sandboxId: SANDBOX,
            sessionId: SESSION,
            time,
            payload: {},
            ...event,
          }));
        if (buildEvents.length === 1) buildEvents.push({ seq: 1, type: "sandbox.attached" });
        return send(200, { events });
      }
      return send(404, { code: "not_found", message: "Unknown sandbox route" });
    }
    const secretsPath = /^\/v1\/sessions\/([^/]+)\/secrets(?:\/([^/]+))?$/u.exec(path);
    if (secretsPath) {
      const [, id, name] = secretsPath;
      if (decodeURIComponent(id!) !== SESSION) return send(200, { secrets: [] });
      if (name === undefined) return send(200, { secrets: [secret] });
      if (req.method === "PUT") return send(200, { ...secret, name: decodeURIComponent(name), rotatedAt: time });
      if (req.method === "DELETE") return send(200, { name: decodeURIComponent(name), deleted: true });
      return send(200, secret);
    }
    if (path === "/v1/sessions")
      return send(
        200,
        url.searchParams.has("limit")
          ? {
              sessions: [
                ...[summary, ...others].map((item) => ({
                  ...item,
                  createdAt: time,
                  lastEventAt: item.id === ASKING ? "2026-09-01T00:00:00.000Z" : time,
                  lastTurnId: "t1",
                })),
              ],
              nextCursor: null,
            }
          : { sessions: [summary, ...others] },
      );
    // A new session, with a sandbox of its own (its disk a copy of another's when `from` names one).
    const opened = path.match(/^\/v1\/sessions\/([^/]+)$/u);
    if (req.method === "PUT" && opened) {
      const body = JSON.parse(raw) as { agent: string; metadata?: Record<string, string>; ownerUserId?: string };
      const id = decodeURIComponent(opened[1]!);
      const [name, version] = body.agent.split("@");
      const session = {
        ...summary,
        id,
        ownerUserId: body.ownerUserId ?? "application",
        agent: { name, version: Number(version ?? 3), hash: `m${version ?? 3}` },
        sandboxOf: id,
        metadata: body.metadata ?? {},
        status: "idle",
        activeTurnId: null,
      };
      created.set(id, session);
      return send(200, session);
    }
    const made = opened ? created.get(decodeURIComponent(opened[1]!)) : undefined;
    if (made && req.method === "GET") return send(200, made);
    // Its metadata and keep change; the answer is the session.
    if (opened && req.method === "PATCH") {
      const { requestId: _, keep: __, ...patch } = JSON.parse(raw) as Record<string, unknown>;
      const id = decodeURIComponent(opened[1]!);
      const before = id === SESSION ? summary : (others.find((item) => item.id === id) ?? created.get(id));
      if (!before) return send(404, { code: "session_not_found", message: "Session not found" });
      return send(200, { ...before, ...patch });
    }
    if (path === `/v1/sessions/${SESSION}`)
      return send(200, {
        ...summary,
        harness: "nylorun",
        mcpSnapshot: null,
        mcpDiagnostics: [],
        model: null,
        uncertainEffects: [],
      });
    // The other sessions the list holds read as views with no history.
    const other = opened ? others.find((item) => item.id === decodeURIComponent(opened[1]!)) : undefined;
    if (other && req.method === "GET")
      return send(200, { ...other, harness: "nylorun", mcpSnapshot: null, mcpDiagnostics: [], model: null, uncertainEffects: [] });
    const otherRead = /^\/v1\/sessions\/(s-ask|s-pod)\/(items|events|manifest)$/u.exec(path);
    if (otherRead) {
      const [, id, read] = otherRead;
      if (read === "items") return send(200, { items: [], cursor: null });
      if (read === "events") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.flushHeaders();
        return;
      }
      const item = others.find((entry) => entry.id === id)!;
      return send(200, {
        sessionId: id,
        definition: { name: item.agent.name, version: item.agent.version },
        manifest: { manifestSchemaVersion: 7, id: item.agent.name, instructions: ["Work."] },
        manifestHash: "h",
      });
    }
    if (path === `/v1/sessions/${SESSION}/items`)
      return send(200, { items: [event], cursor: "c0" });
    if (path === `/v1/sessions/${SESSION}/events`) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.flushHeaders();
      return;
    }
    if (path === `/v1/sessions/${SESSION}/manifest`)
      return send(200, {
        sessionId: SESSION,
        definition: { name: "analyst-box", version: 2 },
        manifest: { manifestSchemaVersion: 7, id: "analyst-box", instructions: ["Analyse the data."] },
        manifestHash: "h",
      });
    if (path === "/v1/artifacts" && url.searchParams.has("limit")) {
      // Newest first; page 2 holds the oldest. Filters as the Runtime applies them.
      const sessionFilter = url.searchParams.get("sessionId");
      const kindFilter = url.searchParams.get("kind");
      const labelFilters = url.searchParams.getAll("label");
      const all = [input, disk, folder, file]
        .filter((a) => sessionFilter === null || a.sessionId === sessionFilter)
        .filter((a) => kindFilter === null || a.kind === kindFilter)
        .filter((a) =>
          labelFilters.every((l) => {
            const [k, v] = [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)];
            return (a as { labels?: Record<string, string> }).labels?.[k] === v;
          }),
        )
        .map(({ versions: _, ...a }) => a);
      const second = url.searchParams.get("cursor") === "artifacts2";
      const items = second ? all.slice(3) : all.slice(0, 3);
      return send(200, {
        artifacts: items,
        nextCursor: !second && all.length > 3 ? "artifacts2" : null,
      });
    }
    if (path === "/v1/artifacts")
      return send(200, {
        // A session's: the resource session's report and outputs.
        artifacts: (url.searchParams.has("sessionId") && url.searchParams.get("sessionId") !== SESSION
          ? []
          : [file, folder]
        ).map(({ versions: _, ...a }) => a),
      });
    if (path === "/v1/artifacts/a-report") return send(200, file);
    if (path === "/v1/artifacts/a-disk") return send(200, disk);
    if (path === `/v1/artifacts/${INPUT_ARTIFACT}`) return send(200, input);
    if (path === "/v1/artifacts/a-folder") return send(200, folder);
    if (path === "/v1/artifacts/a-slow") {
      setTimeout(() => {
        if (!res.destroyed)
          send(200, { ...file, artifactId: "a-slow", name: "Stale report" });
      }, 250);
      return;
    }
    if (/^\/v1\/artifacts\/(a-report|a-folder)\/links$/.test(path)) {
      const body = JSON.parse(raw);
      return send(200, {
        path: `/v1/artifact-links/v${body.version}`,
        artifactId: path.split("/")[3],
        version: body.version,
        expiresAt: time,
      });
    }
    if (/^\/v1\/artifact-links\/v\d+$/.test(path)) {
      assert.equal(req.headers.authorization, undefined);
      res.writeHead(200, {
        "content-type": "text/html",
        "content-disposition": 'attachment; filename="report.html"',
      });
      return res.end(html);
    }
    if (path.endsWith("/tree"))
      return send(200, {
        artifactId: "a-folder",
        version: Number(path.split("/")[5]),
        entries: [entry],
      });
    if (path.endsWith("/diff"))
      return send(200, {
        artifactId: "a-folder",
        from: 1,
        to: 2,
        added: [entry],
        removed: [],
        changed: [],
      });
    if (path.endsWith("/content") || path.includes("/files/")) {
      res.writeHead(200, { "content-type": "text/html" });
      return res.end(path.includes("/versions/1/") ? html : text);
    }
    if (path.startsWith("/v1/artifacts/"))
      return send(404, { code: "not_found", message: "Artifact not found" });
    if (path === "/v1/tenant/limits" && req.method === "PUT") {
      limitOverrides = JSON.parse(raw).limits ?? {};
      return send(200, { limits: { ...RUNTIME_LIMIT_DEFAULTS, ...limitOverrides } });
    }
    if (path === "/v1/tenant/limits") return send(200, { limits: { ...RUNTIME_LIMIT_DEFAULTS, ...limitOverrides } });
    if (path === "/v1/tenant/sandbox") {
      if (req.method === "PUT") {
        const { requestId: _requestId, ...body } = JSON.parse(raw);
        sandboxConfig = body;
      }
      return send(200, {
        preference: "auto",
        backend: "virtual",
        isolation: "process",
        reason: "No container runtime: Agents run in the harness's sandbox",
        probes: [
          { name: "virtual", available: true, isolation: "process" },
          { name: "local", available: false, isolation: "process", reason: "Not enabled" },
        ],
        defaultImage: "ghcr.io/nylorun/sandbox:0.29",
        config: sandboxConfig,
        effective: sandboxEffective(),
        cluster: null,
      });
    }
    if (path === "/v1/tenant/artifacts")
      return send(200, { limits: { fileBytes: 100 * MiB, totalBytes: 10 * 1024 * MiB }, usedBytes: 12 * MiB });
    if (path === "/v1/tenant/skills") return send(200, { limits: { totalBytes: 2 * 1024 * MiB } });
    if (path === "/v1/tenant/usage") {
      const period = url.searchParams.get("period") ?? "total";
      const calls = period === "day" ? 4 : period === "month" ? 120 : 300;
      return send(200, {
        scope: url.searchParams.get("scope") ?? "tenant",
        period,
        ...(period === "total" ? {} : { since: period === "day" ? "2026-10-18T00:00:00.000Z" : "2026-10-01T00:00:00.000Z" }),
        calls,
        tokens: calls * 10_000,
        costUsd: calls * 0.5,
      });
    }
    if (path === "/v1/tenant/budgets") {
      if (req.method === "PUT") budgets = JSON.parse(raw).budgets;
      return send(200, { budgets });
    }
    if (path === "/v1/tenant/tool-policy") {
      if (req.method === "PUT") toolRules = JSON.parse(raw).rules;
      return send(200, { rules: toolRules });
    }
    if (path === "/v1/tenant/keys") return send(200, { keys: [{ id: "web-app", role: "application", createdAt: time }] });
    if (path === "/v1/tenant/audit" && req.method === "GET") {
      // Two pages, newest first; `types` filters them as the Runtime does.
      const all = [
        { seq: 3, type: "credential.used", source: "runtime", principal: "host", payload: { vaultId: "v1", credentialId: "c1", sessionId: "s1", target: "https://api.githubcopilot.com/mcp/", outcome: "approved" } },
        { seq: 2, type: "policy.changed", source: "api", principal: "studio", payload: { rules: 1, updatedAt: time } },
        { seq: 1, type: "studio.signed_in", source: "studio", principal: "studio", payload: { method: "loopback" } },
        { seq: 0, type: "key.created", source: "api", principal: "ops", payload: { keyId: "web-app", role: "application", rotated: false } },
      ].map((event) => ({ schema: "nylorun.tenant-event/1", time, ...event }));
      const types = url.searchParams.get("types")?.split(",");
      const matching = all.filter((event) => types === undefined || types.includes(event.type));
      const second = url.searchParams.get("cursor") === "audit2";
      const events = types !== undefined ? matching : second ? matching.slice(2) : matching.slice(0, 2);
      return send(200, { events, nextCursor: types === undefined && !second ? "audit2" : null });
    }
    if (path === "/v1/tenant/signing-keys")
      return send(200, {
        keys: [
          {
            id: "sk_current",
            state: "current",
            alg: "ES256",
            publicKey: { kty: "EC", crv: "P-256", x: "x", y: "y", kid: "sk_current", alg: "ES256", use: "sig" },
            createdAt: time,
            activatedAt: time,
            retiredAt: null,
            revokedAt: null,
          },
        ],
      });
    if (path === "/v1/tenant/reset" && req.method === "POST") return send(200, { ok: true });
    if (path === "/v1/tenant/providers" || path === "/v1/tenant/models")
      return send(200, { providers: [] });
    if (path === "/v1/tenant/model") return send(200, { configured: false });
    if (path === "/v1/tenant/credential-coverage" && req.method === "POST") {
      const { agent, session } = JSON.parse(raw);
      return send(200, {
        agent: { name: String(agent).split("@")[0], version: 2 },
        session,
        complete: true,
        entries: [
          {
            kind: "mcp",
            name: "github",
            serverName: "github",
            url: "https://api.githubcopilot.com/mcp/",
            required: false,
            status: "covered",
            credential: { session, name: "github" },
            message: "Sends the session's github credential.",
          },
        ],
      });
    }
    return send(404, { code: "not_found", message: "Unknown fixture API" });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}
