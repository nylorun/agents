/**
 * Opening sessions in the dashboard, in Chromium (protocol 19): a session an
 * application created (another owner, info) opens at `/sessions/<id>` and shows
 * its history, and a flow's child session, which runs the flow's version in the
 * flow's workspace with the embedded agent's loop, opens from the Workflow tree.
 * Only Studio's New session creates a session: the agent and version picked, in
 * a workspace of its own, an existing one or an earlier session's.
 *
 * Run with `npm run test:e2e` (builds first). Not part of `npm run check`:
 * it needs Playwright's Chromium (`npx playwright install chromium`).
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { PROTOCOL_FEATURES, PROTOCOL_VERSION } from "@nylorun/agents";
import { startStudioServer } from "../dist/server.js";

const ADMIN_KEY = "e".repeat(64);
const TENANT = "tn_00000000000000000000000001";
const WEB_ROOT = fileURLToPath(new URL("../dist/web", import.meta.url));

/**
 * Agents (definitions): `orders` (v1 and v2, its latest) and `shipping` (a flow). Workspaces:
 * `ws-orders` and `ws-flow`, whose sandboxes run `orders@1` and `shipping@1`, and `ws-guarded`,
 * guarded for another owner: Studio's sessions may not run in it.
 */
const AGENT = "orders";
const FLOW = "shipping";
const WORKSPACE = "ws-orders";
const FLOW_WORKSPACE = "ws-flow";
const GUARDED = "ws-guarded";
/** The agent a flow embeds: its child session runs the flow's version, in the flow's workspace. */
const CHILD_AGENT = "logistics-planner";
const ALICE_SESSION = "s-alice";
const FLOW_SESSION = "s-flow";
const CHILD_SESSION = "wf_0123456789abcdef01234567";
const FILES_SESSION = "s-files";
/** A 1×1 PNG. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

async function listen(server: Server): Promise<number> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return address.port;
}

let seq = 0;
function event(sessionId: string, type: string, payload: unknown) {
  const n = seq++;
  return {
    schema: "nylorun.event/2",
    eventId: `ev_${n}`,
    tenantId: TENANT,
    sessionId,
    runId: null,
    turnId: "t1",
    incarnation: 0,
    epoch: 0,
    seq: n,
    cursor: Buffer.from(`${sessionId}:${n}`).toString("base64url"),
    time: new Date(Date.UTC(2026, 9, 5, 12, 0, n)).toISOString(),
    schemaVersion: 1,
    source: { kind: type.startsWith("command.") ? "api" : "loop", id: "test" },
    evidence: "observed",
    visibility: "public",
    retention: "full",
    type,
    payload,
  };
}

type Creation = Record<string, unknown>;
type Upload = { query: string; contentType: string; length: string; bytes: Buffer };
type Command = { sessionId: string; body: Record<string, any> };
type StoredArtifact = { id: string; name: string; contentType: string; sessionId: string; bytes: Buffer };

const time = "2026-10-10T00:00:00.000Z";
const ordersLoop = { instructions: ["Answer about orders."], tools: [] };
const flowLoop = {
  kind: "workflow",
  root: { chain: [{ agent: CHILD_AGENT }] },
  agents: { [CHILD_AGENT]: { manifestSchemaVersion: 7, id: CHILD_AGENT, name: "Logistics planner" } },
};
const manifestView = (name: string, version: number, harness: object) => ({
  name,
  version,
  hash: `${name}-${version}`,
  manifest: { manifestSchemaVersion: 8, name, harness, runtime: { kind: "none" } },
  savedBy: { actor: "application" },
  createdAt: time,
  agents: 1,
});
const MANIFESTS: Record<string, Record<number, ReturnType<typeof manifestView>>> = {
  orders: { 1: manifestView("orders", 1, ordersLoop), 2: manifestView("orders", 2, ordersLoop) },
  shipping: { 1: manifestView("shipping", 1, flowLoop) },
};
/** A workspace as `GET /v1/workspaces/{id}` answers it, its sandbox last pointed at `pin` (`name@n`). */
const workspaceView = (id: string, pin: string | null, fields: Record<string, unknown> = {}) => {
  const [name, version] = pin ? pin.split("@") : [];
  return {
    id,
    owner: null,
    state: "sleeping",
    attention: [],
    desired: "on",
    compute: { state: "ready" },
    limits: {
      artifacts: { fileBytes: 1, totalBytes: 1 },
      skills: { totalBytes: 1 },
      disk: { versionBytes: 1, versionEntries: 1 },
    },
    sessions: [] as unknown[],
    disk: null,
    lastUsedAt: time,
    createdAt: time,
    updatedAt: time,
    keep: true,
    metadata: {},
    kind: "none",
    sandbox: null,
    sandboxAgent: name ? { name, version: Number(version) } : null,
    deleteAt: null,
    ...fields,
  };
};

/** Session creation identity as the Runtime compares it (no requestId). */
function identity(creation: Creation): string {
  const { requestId: _r, ...rest } = creation;
  return JSON.stringify(rest, Object.keys(rest).sort());
}

/**
 * A Runtime that keeps sessions like the real one: `PUT` on an existing
 * session with other creation parameters answers 409, an unknown session 404.
 */
/** When each session opened and last changed, as `session-reads` lists them. */
const SESSION_TIMES: Record<string, { createdAt: string; lastEventAt: string | null }> = {
  [ALICE_SESSION]: { createdAt: "2026-10-01T09:00:00.000Z", lastEventAt: "2026-10-15T11:00:00.000Z" },
  [FLOW_SESSION]: { createdAt: "2026-10-02T09:00:00.000Z", lastEventAt: "2026-10-14T11:00:00.000Z" },
  [CHILD_SESSION]: { createdAt: "2026-10-03T09:00:00.000Z", lastEventAt: "2026-10-13T11:00:00.000Z" },
  // No events yet: its last activity is when it opened.
  [FILES_SESSION]: { createdAt: "2026-10-12T09:00:00.000Z", lastEventAt: null },
};
const usageNumbers = (input: number, output: number) => ({
  inputTokens: input,
  outputTokens: output,
  totalTokens: input + output,
  cachedTokens: 200,
  cacheWriteTokens: 0,
  reasoningTokens: 50,
  costUsd: 0.0123,
});

async function fakeRuntime(sessionReads = false, sessionModel = false) {
  const sessions = new Map<string, { creation: Creation; items: unknown[] }>([
    [
      ALICE_SESSION,
      {
        creation: { agent: "orders@1", workspace: WORKSPACE, ownerUserId: "app:alice", info: { tier: "gold" } },
        items: [
          event(ALICE_SESSION, "message.user", { type: "message", content: "Where is order 42?" }),
          // The model call the Usage tab lists as eff_1.
          event(ALICE_SESSION, "message.assistant", {
            invocationId: "1",
            text: "Order 42 ships today.",
            toolCalls: [],
            effectId: "eff_1",
            usage: { inputTokens: 1234, cachedTokens: 200, cacheWriteTokens: 0, outputTokens: 567 },
          }),
          event(ALICE_SESSION, "turn.completed", { output: "Order 42 ships today." }),
        ],
      },
    ],
    [
      FLOW_SESSION,
      {
        creation: { agent: "shipping@1", workspace: FLOW_WORKSPACE, ownerUserId: "app:alice" },
        items: [
          event(FLOW_SESSION, "flow.stage_started", { path: CHILD_AGENT, kind: "agent", key: CHILD_AGENT }),
          event(FLOW_SESSION, "flow.stage_session_opened", { path: CHILD_AGENT, sessionId: CHILD_SESSION, turnId: "t1" }),
        ],
      },
    ],
    [
      CHILD_SESSION,
      {
        // A flow's child session runs the flow's version, in the flow's workspace.
        creation: { agent: "shipping@1", workspace: FLOW_WORKSPACE, ownerUserId: "app:alice" },
        items: [event(CHILD_SESSION, "turn.completed", { output: "Route via Rotterdam." })],
      },
    ],
    [
      FILES_SESSION,
      {
        creation: { agent: "orders@1", workspace: WORKSPACE, ownerUserId: "app:alice" },
        items: [
          event(FILES_SESSION, "message.user", {
            type: "message",
            parts: [
              { type: "text", text: "What does this diagram show?" },
              { type: "file", artifactId: "art_seed", version: 1 },
            ],
          }),
        ],
      },
    ],
  ]);
  const artifacts = new Map<string, StoredArtifact>([
    ["art_seed", { id: "art_seed", name: "diagram.png", contentType: "image/png", sessionId: FILES_SESSION, bytes: PNG }],
  ]);
  const uploads: Upload[] = [];
  const commands: Command[] = [];
  const artifactView = (a: StoredArtifact) => ({
    artifactId: a.id,
    kind: "file",
    name: a.name,
    contentType: a.contentType,
    sessionId: a.sessionId,
    latestVersion: 1,
    createdAt: time,
    updatedAt: time,
    versions: [{ version: 1, size: a.bytes.length, sha256: "0".repeat(64), contentType: a.contentType, source: "upload", createdAt: time }],
  });
  const puts: { id: string; body: Creation }[] = [];
  const coverage: string[] = [];
  /** Every model write Studio sends: a session's (`session-model`) or the Tenant's. */
  const modelWrites: string[] = [];
  const sessionModels = new Map<string, { provider: string; model: string }>();
  const sessionModelView = (id: string) => {
    const choice = sessionModels.get(id);
    return choice
      ? { configured: true, source: "session", ...choice, choice }
      : { configured: true, source: "tenant", provider: "openai", model: "gpt-test" };
  };
  /** The agent version a session pinned: the one it names, else that agent's latest. */
  const pinOf = (id: string) => {
    const [name, version] = String(sessions.get(id)!.creation.agent).split("@");
    const latest = Math.max(...Object.keys(MANIFESTS[name!] ?? { 1: 0 }).map(Number));
    const n = Number(version ?? latest);
    return { name: name!, version: n, hash: `${name}-${n}` };
  };
  /** The workspace a session runs in: the one it names (a session id names that session's), else its own. */
  const workspaceOf = (id: string): string => {
    const named = sessions.get(id)!.creation.workspace;
    if (typeof named !== "string") return `ws_${id.slice(0, 8)}`;
    return sessions.has(named) ? workspaceOf(named) : named;
  };
  const view = (id: string) => {
    const creation = sessions.get(id)!.creation;
    return {
      id,
      agent: pinOf(id),
      workspace: workspaceOf(id),
      metadata: creation.metadata ?? {},
      ownerUserId: creation.ownerUserId,
      harness: "nylorun",
      status: "idle",
      activeTurnId: null,
      mcpSnapshot: null,
      mcpDiagnostics: [],
      uncertainEffects: [],
    };
  };
  /** A session as `GET /v1/sessions` lists it: its summary only (the SDK parses it strictly). */
  const summary = (id: string) => {
    const { id: _, agent, workspace, metadata, ownerUserId, status, activeTurnId } = view(id);
    return { id, agent, workspace, metadata, ownerUserId, status, activeTurnId };
  };
  const workspaces = () => {
    const sessionsIn = (workspace: string) =>
      [...sessions.keys()]
        .filter((id) => workspaceOf(id) === workspace)
        .map((id) => ({ id, ownerUserId: sessions.get(id)!.creation.ownerUserId, status: "idle", activeTurnId: null }));
    const own = [...sessions.keys()]
      .map(workspaceOf)
      .filter((id, index, all) => id.startsWith("ws_") && all.indexOf(id) === index)
      .map((id) => workspaceView(id, null, { keep: false, deleteAt: "2027-01-01T00:00:00.000Z" }));
    return [
      workspaceView(WORKSPACE, "orders@1", { metadata: { team: "support" } }),
      workspaceView(FLOW_WORKSPACE, "shipping@1"),
      workspaceView(GUARDED, "orders@1", { owner: "app:bob" }),
      ...own,
    ].map((workspace) => ({ ...workspace, sessions: sessionsIn(workspace.id) }));
  };
  const protocol = {
    min: PROTOCOL_VERSION,
    max: PROTOCOL_VERSION,
    features: [
      ...PROTOCOL_FEATURES,
      ...(sessionReads ? ["session-reads"] : []),
      ...(sessionModel ? ["session-model"] : []),
    ],
  };
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const bytes = Buffer.concat(chunks);
    const raw = bytes.toString("utf8");
    const [path = "", query = ""] = (req.url ?? "").split("?");
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (path === "/health") return send(200, { status: "ok", protocol });
    if (path === "/v1/tenant") return send(200, { tenant: { id: TENANT, name: "orders" } });
    if (path === "/v1/workspaces") return send(200, { workspaces: workspaces() });
    const workspaceMatch = /^\/v1\/workspaces\/([^/]+)$/u.exec(path);
    if (workspaceMatch) {
      const found = workspaces().find((workspace) => workspace.id === decodeURIComponent(workspaceMatch[1]!));
      return found ? send(200, found) : send(404, { code: "not_found", message: "Workspace not found" });
    }
    if (path === "/v1/agents")
      return send(200, { manifests: [MANIFESTS.orders![2], MANIFESTS.shipping![1]] });
    const versionsMatch = /^\/v1\/agents\/([^/]+)\/versions$/u.exec(path);
    if (versionsMatch) {
      const versions = MANIFESTS[versionsMatch[1]!]!;
      const numbers = Object.keys(versions).map(Number).sort((a, b) => b - a);
      return send(200, {
        name: versionsMatch[1],
        latest: numbers[0],
        versions: numbers.map((n) => {
          const { manifest: _, name: __, ...rest } = versions[n]!;
          return rest;
        }),
      });
    }
    const manifestMatch = /^\/v1\/agents\/([^/]+)(?:\/versions\/(\d+))?$/u.exec(path);
    if (manifestMatch) {
      const versions = MANIFESTS[manifestMatch[1]!]!;
      return send(200, versions[Number(manifestMatch[2] ?? Math.max(...Object.keys(versions).map(Number)))]);
    }
    if (path === "/v1/sessions" && sessionReads) {
      assert.match(query, /(?:^|&)limit=200(?:&|$)/u);
      return send(200, {
        sessions: [...sessions.keys()].map((id) => ({
          ...summary(id),
          lastTurnId: null,
          createdAt: SESSION_TIMES[id]?.createdAt ?? time,
          lastEventAt: SESSION_TIMES[id]?.lastEventAt ?? null,
        })),
        nextCursor: null,
      });
    }
    const usageMatch = /^\/v1\/sessions\/([^/]+)\/(usage|calls\/model|manifest)$/u.exec(path);
    if (sessionReads && usageMatch) {
      const id = decodeURIComponent(usageMatch[1]!);
      const asOf = "2026-10-15T11:00:00.000Z";
      if (usageMatch[2] === "manifest") {
        const pin = pinOf(id);
        // The loop each session pinned: a flow's child runs its embedded agent's.
        const manifest =
          id === CHILD_SESSION
            ? flowLoop.agents[CHILD_AGENT]
            : pin.name === FLOW
              ? { id: "shipping", ...flowLoop }
              : { manifestSchemaVersion: 7, id: "orders", ...ordersLoop };
        return send(200, {
          sessionId: id,
          agentId: workspaceOf(id),
          definition: { name: pin.name, version: pin.version },
          manifestHash: "h",
          manifest,
        });
      }
      if (usageMatch[2] === "usage")
        return send(200, {
          sessionId: id,
          turnId: null,
          asOf,
          ...usageNumbers(1234, 567),
          calls: 1,
          duplicates: 0,
          unpricedCalls: 0,
          unreportedCalls: 0,
          unknownQualityCalls: 0,
          costSplit: { input: 0.0081, cacheRead: 0.0002, cacheWrite: 0, output: 0.004 },
          splitCalls: 1,
          modelTimeMs: 4200,
          timedCalls: 1,
        });
      return send(200, {
        asOf,
        nextCursor: null,
        calls: [
          {
            id: "call_1",
            effectId: "eff_1",
            sessionId: id,
            turnId: "t1",
            manifestName: "orders",
            provider: "openai",
            model: "gpt-test",
            at: "2026-10-15T10:59:58.000Z",
            startedAt: "2026-10-15T10:59:53.800Z",
            endedAt: "2026-10-15T10:59:58.000Z",
            outcome: "completed",
            usage: {
              ...usageNumbers(1234, 567),
              duplicate: false,
              tokensReported: true,
              costKnown: true,
              costSplit: { input: 0.0081, cacheRead: 0.0002, cacheWrite: 0, output: 0.004 },
            },
          },
        ],
      });
    }
    if (path === "/v1/sessions") return send(200, { sessions: [...sessions.keys()].map(summary) });
    if (req.method === "POST" && path === "/v1/artifacts") {
      const params = new URLSearchParams(query);
      const contentType = req.headers["content-type"] ?? "";
      uploads.push({ query, contentType, length: req.headers["content-length"] ?? "", bytes });
      const stored = {
        id: `art_${uploads.length}`,
        name: params.get("name")!,
        contentType,
        sessionId: params.get("sessionId")!,
        bytes,
      };
      artifacts.set(stored.id, stored);
      const view = artifactView(stored);
      return send(201, { artifact: view, version: view.versions[0] });
    }
    const artifactMatch = /^\/v1\/artifacts\/([^/]+)(\/versions\/1\/content)?$/u.exec(path);
    if (artifactMatch) {
      const stored = artifacts.get(decodeURIComponent(artifactMatch[1]!));
      if (!stored) return send(404, { code: "not_found", message: "Artifact not found" });
      if (!artifactMatch[2]) return send(200, artifactView(stored));
      res.writeHead(200, { "content-type": stored.contentType, "content-length": String(stored.bytes.length) });
      return res.end(stored.bytes);
    }
    const modelMatch = /^\/v1\/sessions\/([^/]+)\/model$/u.exec(path);
    if (sessionModel && modelMatch) {
      const id = decodeURIComponent(modelMatch[1]!);
      if (req.method === "PUT") {
        modelWrites.push(`PUT ${path} ${raw}`);
        sessionModels.set(id, JSON.parse(raw) as { provider: string; model: string });
      } else if (req.method === "DELETE") {
        modelWrites.push(`DELETE ${path}`);
        sessionModels.delete(id);
      }
      return send(200, sessionModelView(id));
    }
    if (req.method === "PUT" && path.startsWith("/v1/tenant/model")) modelWrites.push(`PUT ${path}`);
    const commandMatch = /^\/v1\/sessions\/([^/]+)\/commands$/u.exec(path);
    if (req.method === "POST" && commandMatch) {
      const body = JSON.parse(raw) as Record<string, any>;
      commands.push({ sessionId: decodeURIComponent(commandMatch[1]!), body });
      // Any file is accepted (protocol 15): the agent's harness decides how its model sees it.
      return send(202, { accepted: true, eventId: `ev_${seq++}` });
    }
    const match = /^\/v1\/sessions\/([^/]+)(\/items|\/events)?$/u.exec(path);
    if (match) {
      const id = decodeURIComponent(match[1]!);
      const session = sessions.get(id);
      if (req.method === "PUT") {
        const body = JSON.parse(raw) as Creation;
        puts.push({ id, body });
        if (session && identity(session.creation) !== identity(body))
          return send(409, { code: "request_rejected", message: "Session already exists with different creation parameters" });
        // The flow's workspace runs a turn of the flow's version: another version waits.
        const named = typeof body.workspace === "string" && sessions.has(body.workspace) ? workspaceOf(body.workspace) : body.workspace;
        if (!session && named === FLOW_WORKSPACE && !String(body.agent).startsWith(FLOW))
          return send(409, {
            status: "rejected",
            code: "workspace_sandbox_mismatch",
            message: `Workspace ${FLOW_WORKSPACE}'s sandbox runs shipping@1 for session ${FLOW_SESSION}, and ${body.agent} needs other sandbox settings (harness).`,
            fix: "Wait for those turns to end, or cancel them, then send again; or open this session in another workspace.",
          });
        if (!session) sessions.set(id, { creation: body, items: [] });
        return send(200, view(id));
      }
      if (!session) return send(404, { code: "not_found", message: "Session not found" });
      if (match[2] === "/items") return send(200, { items: session.items, cursor: null });
      if (match[2] === "/events") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        return; // held open, like a live stream
      }
      return send(200, view(id));
    }
    if (path === "/v1/tenant/credential-coverage") {
      const { agent, workspace } = JSON.parse(raw) as { agent: string; workspace: string };
      coverage.push(`${agent} in ${workspace}`);
      const [name, version] = agent.split("@");
      return send(200, {
        agent: { name, version: Number(version ?? 1) },
        workspace,
        complete: false,
        entries: [
          {
            kind: "mcp",
            name: "tickets",
            serverName: "tickets",
            url: "https://mcp.tickets.example/mcp",
            required: false,
            status: "missing",
            message: "Called without a credential.",
          },
        ],
      });
    }
    // Protocol 12: the selected model's inputs.
    if (path === "/v1/tenant/providers")
      return send(200, {
        providers: [{ id: "openai", name: "OpenAI", model: "gpt-test", active: true, inputs: ["text", "image", "pdf"] }],
      });
    if (path === "/v1/tenant/models")
      return send(200, {
        providers: [
          {
            id: "openai",
            name: "OpenAI",
            models: [
              { id: "gpt-test", name: "GPT Test" },
              { id: "gpt-fast", name: "GPT Fast" },
            ],
          },
        ],
      });
    if (path === "/v1/tenant/model") return send(200, { configured: false });
    send(200, {});
  });
  const port = await listen(server);
  return {
    url: `http://127.0.0.1:${port}`,
    puts,
    coverage,
    uploads,
    commands,
    modelWrites,
    close: () => (server.closeAllConnections(), server.close()),
  };
}

async function withStudio(
  run: (context: {
    page: Page;
    studioUrl: string;
    puts: { id: string; body: Creation }[];
    coverage: string[];
    uploads: Upload[];
    commands: Command[];
    modelWrites: string[];
  }) => Promise<void>,
  sessionReads = false,
  sessionModel = false,
) {
  const runtime = await fakeRuntime(sessionReads, sessionModel);
  const studio = await startStudioServer({
    runtimeUrl: runtime.url,
    adminKey: ADMIN_KEY,
    port: 0,
    webRoot: WEB_ROOT,
    log: () => {},
  });
  const browser: Browser = await chromium.launch();
  try {
    const minted = await fetch(`${studio.url}/_studio/login-tokens`, {
      method: "POST",
      headers: { authorization: `Bearer ${ADMIN_KEY}` },
    });
    const { url } = (await minted.json()) as { url: string };
    const page = await browser.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.goto(url);
    // The Tenant's root opens its sessions.
    await page.waitForURL(new RegExp(`/tenants/${TENANT}/sessions$`, "u"));
    await run({
      page,
      studioUrl: studio.url,
      puts: runtime.puts,
      coverage: runtime.coverage,
      uploads: runtime.uploads,
      commands: runtime.commands,
      modelWrites: runtime.modelWrites,
    });
    assert.deepEqual(pageErrors, []);
  } finally {
    await browser.close();
    await studio.close();
    runtime.close();
  }
}

test("a session an application created for another owner, in a workspace and with info, opens with its history", async () => {
  await withStudio(async ({ page, studioUrl, puts }) => {
    await page.goto(`${studioUrl}/tenants/${TENANT}/sessions/${ALICE_SESSION}`);
    await page.locator("article", { hasText: "Where is order 42?" }).waitFor();
    await page.locator("article", { hasText: "Order 42 ships today." }).waitFor();
    await page.getByRole("link", { name: `Workspace: ${WORKSPACE}`, exact: true }).waitFor();
    assert.equal(await page.getByText("Runtime HTTP 409").count(), 0);
    assert.deepEqual(puts, [], "opening an existing session never PUTs it");
  });
});

test("a session's page under its workspace, from before, opens its own page", async () => {
  await withStudio(async ({ page, studioUrl, puts }) => {
    await page.goto(`${studioUrl}/tenants/${TENANT}/agents/${WORKSPACE}/sessions/${ALICE_SESSION}?inspector=usage`);
    await page.waitForURL(`${studioUrl}/tenants/${TENANT}/sessions/${ALICE_SESSION}?inspector=usage`);
    await page.locator("article", { hasText: "Order 42 ships today." }).waitFor();
    assert.deepEqual(puts, []);
  });
});

test("a session id nobody created is not found, and is not created", async () => {
  await withStudio(async ({ page, studioUrl, puts }) => {
    await page.goto(`${studioUrl}/tenants/${TENANT}/sessions/s-missing`);
    await page.getByRole("heading", { name: "Session not found" }).waitFor();
    assert.deepEqual(puts, []);
  });
});

test("an agent, workspace or session segment that does not decode is not found, and the next route opens", async () => {
  await withStudio(async ({ page, puts }) => {
    // The server answers 400 for an undecodable path, so only in-app
    // navigation (a link, an embedder's `navigate`) reaches one.
    const visit = (path: string) =>
      page.evaluate((url) => {
        history.pushState(null, "", url);
        dispatchEvent(new PopStateEvent("popstate"));
      }, `/tenants/${TENANT}${path}`);
    await visit("/agents/%E0");
    await page.getByRole("heading", { name: "Agent not found" }).waitFor();
    await visit("/workspaces/%E0");
    await page.getByRole("heading", { name: "Workspace not found" }).waitFor();
    await visit("/sessions/%E0%A4%A");
    await page.getByText("This Tenant has no session %E0%A4%A.").waitFor();
    assert.equal(await page.getByText("Something went wrong in this view").count(), 0);
    await visit(`/sessions/${ALICE_SESSION}`);
    await page.locator("article", { hasText: "Order 42 ships today." }).waitFor();
    assert.deepEqual(puts, []);
  });
});

test("Studio opens on its sessions; the sidebar opens sessions and agents, and a session's workspace filters the list", async () => {
  await withStudio(async ({ page, studioUrl }) => {
    await page.waitForURL(`${studioUrl}/tenants/${TENANT}/sessions`);
    // Every session, with the version it pinned and its workspace.
    const main = page.getByRole("main");
    const row = main.locator("tbody tr", { hasText: ALICE_SESSION });
    await row.getByRole("link", { name: "orders@1", exact: true }).waitFor();
    await row.getByRole("link", { name: WORKSPACE, exact: true }).waitFor();
    const sidebar = page.locator("[data-sidebar=sidebar]");
    // Recent sessions; agents with their latest version; no workspaces.
    await sidebar.locator(`a[href$="/sessions/${ALICE_SESSION}"]`).waitFor();
    await sidebar.locator(`a[href$="/agents/${AGENT}"]`, { hasText: "v2" }).waitFor();
    assert.equal(await sidebar.locator(`a[href*="workspace"]`).count(), 0);
    // A flow's child session runs in the flow's workspace.
    await main.locator("tbody tr", { hasText: FLOW_SESSION }).getByRole("link", { name: FLOW_WORKSPACE, exact: true }).first().click();
    await page.waitForURL(`${studioUrl}/tenants/${TENANT}/sessions?workspace=${FLOW_WORKSPACE}`);
    await page.getByRole("tab", { name: "Sessions", exact: true, selected: true }).waitFor();
    await page.getByRole("link", { name: FLOW_SESSION, exact: true }).waitFor();
    await page.getByRole("link", { name: CHILD_SESSION, exact: true }).waitFor();
    // One workspace's header, above the sessions in it; none is special.
    await page.goto(`${studioUrl}/tenants/${TENANT}/workspaces/${WORKSPACE}`);
    await page.waitForURL(`${studioUrl}/tenants/${TENANT}/sessions?workspace=${WORKSPACE}`);
    await page.getByRole("heading", { name: WORKSPACE, exact: true }).waitFor();
    await page.getByRole("link", { name: FILES_SESSION, exact: true }).waitFor();
    await page.getByRole("link", { name: ALICE_SESSION, exact: true }).click();
    await page.waitForURL(`${studioUrl}/tenants/${TENANT}/sessions/${ALICE_SESSION}`);
    await page.locator("article", { hasText: "Order 42 ships today." }).waitFor();
    // The agent's page lists the sessions on each version.
    await sidebar.locator(`a[href$="/agents/${AGENT}"]`).click();
    await page.waitForURL(`${studioUrl}/tenants/${TENANT}/agents/${AGENT}`);
    await page.getByRole("tab", { name: "Sessions", exact: true }).click();
    await page.waitForURL(/view=sessions/u);
    // v2 is shown, its latest: no session runs it; on any version, the two on v1.
    await page.getByText("No session runs v2.").waitFor();
    await page.getByRole("tabpanel", { name: "Sessions" }).getByRole("button", { name: "Filter by version" }).click();
    await page.getByRole("menuitemradio", { name: "Any" }).click();
    await page.getByRole("complementary").getByRole("link", { name: ALICE_SESSION, exact: true }).waitFor();
  });
});

test("the sessions list filters by agent, workspace and status from its query", async () => {
  await withStudio(async ({ page, studioUrl }) => {
    await page.goto(`${studioUrl}/tenants/${TENANT}/sessions?agent=${FLOW}`);
    const rows = page.getByRole("main").locator("tbody tr");
    await rows.filter({ has: page.getByRole("link", { name: FLOW_SESSION, exact: true }) }).waitFor();
    assert.equal(await rows.count(), 2);
    await page.goto(`${studioUrl}/tenants/${TENANT}/sessions?workspace=${WORKSPACE}`);
    await rows.filter({ hasText: FILES_SESSION }).waitFor();
    assert.deepEqual((await rows.locator("td:first-child").allTextContents()).sort(), [ALICE_SESSION, FILES_SESSION]);
    // The kept workspaces' sessions: a session's own workspace is not kept.
    await page.goto(`${studioUrl}/tenants/${TENANT}/sessions?workspaces=kept&agent=${FLOW}`);
    await rows.filter({ has: page.getByRole("link", { name: FLOW_SESSION, exact: true }) }).waitFor();
    assert.equal(await rows.count(), 2);
    assert.equal(await page.getByRole("tablist", { name: "Workspace tabs" }).count(), 0);
  });
});

test("a workspace's sessions show each one's last activity, newest first", async () => {
  await withStudio(
    async ({ page, studioUrl }) => {
      await page.goto(`${studioUrl}/tenants/${TENANT}/sessions?workspace=${WORKSPACE}`);
      const order = () =>
        page.$$eval("main tbody tr", (rows) => rows.map((row) => row.querySelector("td")?.textContent ?? ""));
      await page.getByRole("link", { name: ALICE_SESSION, exact: true }).waitFor();
      await page.locator("main tbody tr", { hasText: FILES_SESSION }).locator("time").waitFor();
      assert.deepEqual(await order(), [ALICE_SESSION, FILES_SESSION]);
      // A session with no events counts from when it opened.
      assert.equal(
        await page.locator("main tbody tr", { hasText: FILES_SESSION }).locator("time").getAttribute("datetime"),
        SESSION_TIMES[FILES_SESSION]!.createdAt,
      );
    },
    true,
  );
});

test("a Runtime without session reads shows sessions with no times", async () => {
  await withStudio(async ({ page, studioUrl }) => {
    await page.goto(`${studioUrl}/tenants/${TENANT}/sessions?workspace=${WORKSPACE}`);
    await page.getByRole("link", { name: ALICE_SESSION, exact: true }).waitFor();
    await page.getByRole("columnheader", { name: /Last activity/u }).waitFor();
    assert.equal(await page.locator("main tbody time").count(), 0);
  });
});

test("a session's inspector hides and shows, and stays as it was left", async () => {
  await withStudio(async ({ page, studioUrl }) => {
    await page.goto(`${studioUrl}/tenants/${TENANT}/sessions/${ALICE_SESSION}`);
    await page.getByRole("tab", { name: "Events", exact: true }).waitFor();
    await page.getByRole("button", { name: "Hide inspector" }).click();
    await page.getByRole("button", { name: "Show inspector" }).waitFor();
    assert.equal(await page.getByRole("tab", { name: "Events", exact: true }).count(), 0);
    // The chat keeps the whole width, and the choice outlives a reload.
    await page.reload();
    await page.locator("article", { hasText: "Order 42 ships today." }).waitFor();
    assert.equal(await page.getByRole("tab", { name: "Events", exact: true }).count(), 0);
    await page.getByRole("button", { name: "Show inspector" }).click();
    await page.getByRole("tab", { name: "Events", exact: true }).waitFor();
  });
});

test("the Events tab exports the events its filters show, as JSON or CSV, named for the session", async () => {
  await withStudio(async ({ page, studioUrl }) => {
    await page.goto(`${studioUrl}/tenants/${TENANT}/sessions/${ALICE_SESSION}?inspector=events`);
    // Every layer's events: the person's, the agent's and the Runtime's.
    await page.getByRole("radio", { name: "All", exact: true }).click();
    await page.getByText("3 of 3", { exact: true }).waitFor();
    const shown = await page.locator("tbody tr").count();
    assert.equal(shown, 3);

    await page.getByRole("button", { name: "Export events" }).click();
    const [json] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("menuitem", { name: "JSON", exact: true }).click(),
    ]);
    assert.equal(json.suggestedFilename(), `events-${ALICE_SESSION}.json`);
    const exported = JSON.parse(await readFile(await json.path(), "utf8")) as { sessionId: string }[];
    assert.equal(exported.length, shown);
    assert.ok(exported.every((entry) => entry.sessionId === ALICE_SESSION));

    await page.getByRole("button", { name: "Export events" }).click();
    const [csv] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("menuitem", { name: "CSV", exact: true }).click(),
    ]);
    assert.equal(csv.suggestedFilename(), `events-${ALICE_SESSION}.csv`);
    const lines = (await readFile(await csv.path(), "utf8")).trimEnd().split("\r\n");
    assert.equal(lines[0], "time,type,label,summary,delivery,eventId,turnId");
    assert.equal(lines.length, shown + 1);
  });
});

test("a chat message's ⋯ menu shows on hover, copies its text and opens its event", async () => {
  await withStudio(async ({ page, studioUrl }) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: studioUrl });
    await page.goto(`${studioUrl}/tenants/${TENANT}/sessions/${ALICE_SESSION}`);
    const message = page.locator("article", { hasText: "Order 42 ships today." });
    const menu = message.getByRole("button", { name: "Assistant message options" });
    await menu.waitFor();
    const opacity = () => menu.evaluate((element) => getComputedStyle(element).opacity);
    await page.mouse.move(0, 0);
    assert.equal(await opacity(), "0");
    await message.hover();
    await page.waitForFunction(
      (element) => getComputedStyle(element!).opacity === "1",
      await menu.elementHandle(),
    );

    await menu.click();
    await page.getByRole("menuitem", { name: "Copy text" }).click();
    await message.getByRole("button", { name: "Copied" }).waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "Order 42 ships today.");

    await page.locator("article", { hasText: "Where is order 42?" }).hover();
    await page.getByRole("button", { name: "You message options" }).click();
    // The copy's menu may still be animating closed.
    await page.locator("[role=menu][data-state=open]").getByRole("menuitem", { name: "View event" }).click();
    await page.getByRole("tab", { name: "Events", exact: true, selected: true }).waitFor();
    await page.locator("tbody tr[data-state=selected]", { hasText: "Where is order 42?" }).waitFor();
  });
});

test("a chat message shows its time only while it is hovered", async () => {
  await withStudio(async ({ page, studioUrl }) => {
    await page.goto(`${studioUrl}/tenants/${TENANT}/sessions/${ALICE_SESSION}`);
    const message = page.locator("article", { hasText: "Where is order 42?" });
    const stamp = message.locator("time");
    await stamp.waitFor({ state: "attached" });
    const opacity = () => stamp.evaluate((element) => getComputedStyle(element).opacity);
    assert.equal(await opacity(), "0");
    assert.match((await stamp.getAttribute("title")) ?? "", /^2026-10-05 \d\d:\d\d:\d\d$/u);
    await message.hover();
    await page.waitForFunction(
      (text) =>
        [...document.querySelectorAll("article")]
          .filter((article) => article.textContent?.includes(text))
          .some((article) => getComputedStyle(article.querySelector("time")!).opacity === "1"),
      "Where is order 42?",
    );
  });
});

test("a session's Usage tab sets the context at the last call beside what the session sent, then each call", async () => {
  await withStudio(
    async ({ page, studioUrl }) => {
      await page.goto(`${studioUrl}/tenants/${TENANT}/sessions/${ALICE_SESSION}`);
      // The header's chip: the context the agent sent at its last call, from its events; it opens Usage.
      await page.getByRole("button", { name: /1\.4k in context/u }).click();
      await page.waitForURL(/inspector=usage/u);
      const panel = page.getByRole("tabpanel");
      // The session: the context at the last call beside what the session sent.
      const session = panel.getByRole("region", { name: "Session" });
      await session.getByText("Context at last call").waitFor();
      assert.match((await session.textContent()) ?? "", /Context at last call1,434 tokens.*Call #1 · gpt-test · peak 1\.4k at #1/u);
      assert.match((await session.textContent()) ?? "", /Sent this session\$0\.0123 · 2,001 tokens/u);
      await session.getByText("1 call · 1 turn · 4.2s model time").waitFor();
      // Tokens and cost by kind, adding up to the total.
      const kinds = panel.getByRole("region", { name: "By token kind" });
      assert.deepEqual(
        (await kinds.locator("tbody tr").allTextContents()).map((text) => text.replace(/\s+/gu, " ").trim()),
        [
          "Cached input20010%$0.00022%",
          "Uncached input1,23462%$0.008166%",
          "Output56728%$0.004033%",
          "Total2,001$0.0123",
        ],
      );
      await kinds.getByText("Output includes 50 reasoning tokens.").waitFor();
      // One bar per call, in tokens or, with the $ switch, in cost.
      const chart = panel.getByRole("region", { name: "Model calls chart" });
      await chart.getByRole("img", { name: /Tokens of each of 1 model calls; the largest is call 1, 2\.0k/u }).waitFor();
      await chart.getByRole("radio", { name: "Show cost" }).click();
      await chart.getByRole("img", { name: /Cost of each of 1 model calls; the largest is call 1, \$0\.0123/u }).waitFor();
      // The turn, then its call, with the context each sent.
      const calls = panel.getByRole("region", { name: "Calls by turn" }).locator("tbody tr");
      assert.equal(await calls.count(), 2);
      assert.match((await calls.nth(0).textContent()) ?? "", /Turn 1.*1 call.*gpt-test.*peak 1\.4k.*200.*1,234.*567.*4\.2s.*\$0\.0123/u);
      assert.match((await calls.nth(1).textContent()) ?? "", /#1.*gpt-test.*1,434.*200.*1,234.*567.*4\.2s.*\$0\.0123/u);
      // The call's model in its own column, with its provider on hover.
      assert.equal(await calls.nth(1).getByRole("cell", { name: "gpt-test" }).getAttribute("title"), "openai · gpt-test");
      // Its menu opens the call's event in the Events tab.
      await calls.nth(1).hover();
      await page.getByRole("button", { name: "More options for call 1" }).click();
      await page.getByRole("menuitem", { name: /View event/u }).click();
      await page.waitForURL(/inspector=events/u);
      await page.getByRole("button", { name: "Close event details" }).waitFor();
      await page.getByText("message.assistant", { exact: true }).waitFor();
    },
    true,
  );
});

test("the composer's model picker sets the model of this session only, never the Tenant's", async () => {
  await withStudio(
    async ({ page, studioUrl, modelWrites }) => {
      await page.goto(`${studioUrl}/tenants/${TENANT}/sessions/${ALICE_SESSION}`);
      const trigger = page.getByRole("button", { name: "This session's model" });
      await trigger.getByText("Tenant model").waitFor();
      assert.match((await trigger.textContent()) ?? "", /GPT Test.*OpenAI/u);
      await trigger.click();
      // Each model says what it reads; the Tenant model is set on the Tenant page.
      await page.getByRole("menuitem", { name: /GPT Test.*Reads images, PDFs/u }).waitFor();
      assert.equal(await page.getByRole("link", { name: "Tenant page" }).getAttribute("href"), `/tenants/${TENANT}/tenant?tab=models`);
      // The search box keeps what is typed: no menu typeahead takes the keys.
      const search = page.getByRole("textbox", { name: "Search models" });
      await search.pressSequentially("fast");
      assert.equal(await search.inputValue(), "fast");
      await page.getByRole("menuitem", { name: /GPT Fast/u }).click();
      await page.getByRole("menu").waitFor({ state: "detached" });
      assert.match((await trigger.textContent()) ?? "", /GPT Fast/u);
      assert.doesNotMatch((await trigger.textContent()) ?? "", /Tenant model/u);
      // Back to the Tenant model: the session's choice is cleared.
      await trigger.click();
      await page.getByRole("menuitem", { name: /Tenant model/u }).click();
      await trigger.getByText("Tenant model").waitFor();
      assert.deepEqual(modelWrites, [
        `PUT /v1/sessions/${ALICE_SESSION}/model {"provider":"openai","model":"gpt-fast"}`,
        `DELETE /v1/sessions/${ALICE_SESSION}/model`,
      ]);
    },
    false,
    true,
  );
});

test("a Runtime without session-model shows no model picker", async () => {
  await withStudio(async ({ page, studioUrl, modelWrites }) => {
    await page.goto(`${studioUrl}/tenants/${TENANT}/sessions/${ALICE_SESSION}`);
    await page.getByRole("textbox").first().waitFor();
    await page.getByRole("button", { name: "Send" }).waitFor();
    assert.equal(await page.getByRole("button", { name: "This session's model" }).count(), 0);
    assert.deepEqual(modelWrites, []);
  });
});

test("a workspace's New session here opens a session in it, for the local developer, and none in one guarded for another owner", async () => {
  await withStudio(async ({ page, studioUrl, puts, coverage }) => {
    await page.goto(`${studioUrl}/tenants/${TENANT}/sessions?workspace=${GUARDED}`);
    const here = page.getByRole("button", { name: "New session here", exact: true });
    await here.waitFor();
    assert.equal(await here.isDisabled(), true);
    await page.goto(`${studioUrl}/tenants/${TENANT}/sessions?workspace=${WORKSPACE}`);
    await here.click();
    // The picker, on the workspace and the agent its sandbox was last pointed at: Advanced
    // options open on their own, so the workspace picked shows.
    const sheet = page.getByRole("dialog", { name: "New session" });
    assert.equal(await sheet.getByRole("button", { name: /^Advanced options/u }).getAttribute("aria-expanded"), "true");
    assert.equal(await sheet.getByRole("combobox", { name: "Workspace" }).inputValue(), WORKSPACE);
    assert.equal(await sheet.getByRole("combobox", { name: "Agent" }).inputValue(), AGENT);
    await sheet.getByRole("button", { name: "Start" }).click();
    await page.getByRole("textbox", { name: "Message" }).waitFor();
    await page.waitForURL(new RegExp(`/sessions/[0-9a-f-]{36}$`, "u"));
    assert.equal(puts.length, 1);
    const { requestId: _id, ...body } = puts[0]!.body;
    // The agent its sandbox was last pointed at, at its latest version.
    assert.deepEqual(body, { agent: AGENT, workspace: WORKSPACE, ownerUserId: "local-developer" });
    // Its Agent tab's Workspace view: where it runs, and what its tools get from the workspace's vault.
    await page.getByRole("link", { name: `Workspace: ${WORKSPACE}`, exact: true }).waitFor();
    await page.getByRole("tab", { name: "Agent", exact: true }).click();
    await page.getByRole("tab", { name: "Workspace", exact: true }).click();
    await page.waitForURL(/inspector=agent&view=workspace/u);
    const panel = page.getByRole("tabpanel", { name: "Workspace" });
    await panel.getByText("orders v2", { exact: true }).waitFor();
    await panel.getByText("MCP server tickets", { exact: true }).waitFor();
    await panel.getByText("No credential", { exact: true }).waitFor();
    assert.ok(coverage.includes(`orders@2 in ${WORKSPACE}`));
    // It pinned the latest version when it opened, and keeps it.
    await page.getByRole("tab", { name: "Version", exact: true }).click();
    await page.getByRole("heading", { name: "Harness", exact: true }).waitFor();
  }, true);
});

test("New session asks the agent and the first message, and keeps the rest in Advanced options", async () => {
  await withStudio(async ({ page, studioUrl, puts, uploads, commands }) => {
    const sidebar = page.locator("[data-sidebar=sidebar]");
    const sheet = page.getByRole("dialog", { name: "New session" });
    const advanced = sheet.getByRole("button", { name: /^Advanced options/u });
    const open = async () => {
      await page.goto(`${studioUrl}/tenants/${TENANT}/sessions`);
      await sidebar.getByRole("button", { name: "New session", exact: true }).click();
      await sheet.waitFor();
    };
    const body = (n: number) => {
      const { requestId: _id, ...rest } = puts[n]!.body;
      return rest;
    };
    const opened = () => decodeURIComponent(new URL(page.url()).pathname.split("/").at(-1)!);
    // The default: the first agent's latest version in a workspace of its own, with the first
    // message and a file. Advanced options are folded, and say so.
    await open();
    assert.equal(await advanced.getAttribute("aria-expanded"), "false");
    await advanced.getByText("Its own workspace · Latest version", { exact: true }).waitFor();
    assert.equal(await sheet.getByRole("combobox", { name: "Version" }).count(), 0);
    await sheet.getByText("⌘/Ctrl+Enter starts the session.", { exact: true }).waitFor();
    await sheet.locator('input[type="file"]').setInputFiles([
      { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("ship by Friday") },
    ]);
    await sheet.locator('[data-slot="attachment"]', { hasText: "notes.txt" }).getByText("14 B").waitFor();
    await sheet.getByRole("textbox", { name: "Message" }).fill("Where is order 42?");
    // ⌘/Ctrl+Enter starts it.
    await sheet.getByRole("textbox", { name: "Message" }).press("ControlOrMeta+Enter");
    await page.waitForURL(new RegExp(`/sessions/[0-9a-f-]{36}$`, "u"));
    assert.deepEqual(body(0), { agent: AGENT, ownerUserId: "local-developer" });
    assert.deepEqual(
      uploads.map(({ query }) => query),
      [`name=notes.txt&sessionId=${opened()}`],
    );
    assert.equal(commands.length, 1);
    assert.equal(commands[0]!.sessionId, opened());
    assert.deepEqual(commands[0]!.body.parts, [
      { type: "text", text: "Where is order 42?" },
      { type: "file", artifactId: "art_1", version: 1 },
    ]);
    await page.getByRole("link", { name: /^Workspace: ws_/u }).waitFor();
    // An earlier version, in an existing workspace found by its metadata, with the session's own;
    // with no message, the session opens waiting for one.
    await open();
    await advanced.click();
    await sheet.getByRole("combobox", { name: "Version" }).locator("option", { hasText: "Latest (v2)" }).waitFor({ state: "attached" });
    await sheet.getByRole("combobox", { name: "Version" }).selectOption("1");
    await sheet.getByRole("radio", { name: /An existing workspace/u }).check();
    await sheet.getByRole("textbox", { name: "Find a workspace" }).fill("team=support");
    await sheet.getByRole("combobox", { name: "Workspace" }).selectOption(WORKSPACE);
    await sheet.getByText("Its sandbox runs orders@1", { exact: false }).waitFor();
    await sheet.getByText("kept until deleted", { exact: false }).waitFor();
    await sheet.getByRole("textbox", { name: "Metadata" }).fill("ticket=42");
    // Folded again, the header names each choice that is not a default.
    await advanced.click();
    await advanced.getByText(`Workspace ${WORKSPACE} · v1 · 1 metadata key`, { exact: true }).waitFor();
    await sheet.getByRole("button", { name: "Start" }).click();
    await page.waitForURL(new RegExp(`/sessions/[0-9a-f-]{36}$`, "u"));
    assert.deepEqual(body(1), { agent: "orders@1", workspace: WORKSPACE, metadata: { ticket: "42" }, ownerUserId: "local-developer" });
    assert.equal(commands.length, 1);
    await page.getByRole("link", { name: `Workspace: ${WORKSPACE}`, exact: true }).waitFor();
    // An earlier session's workspace: named by that session's id.
    await open();
    await advanced.click();
    await sheet.getByRole("radio", { name: /An earlier session's workspace/u }).check();
    await sheet.getByRole("combobox", { name: "Session" }).selectOption(ALICE_SESSION);
    await sheet.getByText(`Runs in ${WORKSPACE}`).waitFor();
    await sheet.getByRole("button", { name: "Start" }).click();
    await page.waitForURL(new RegExp(`/sessions/[0-9a-f-]{36}$`, "u"));
    assert.deepEqual(body(2), { agent: AGENT, workspace: ALICE_SESSION, ownerUserId: "local-developer" });
    await page.getByRole("link", { name: `Workspace: ${WORKSPACE}`, exact: true }).waitFor();
  });
});

test("New session with no agent yet says how to publish one, and asks nothing else", async () => {
  await withStudio(async ({ page, studioUrl, puts }) => {
    await page.route(/\/v1\/agents$/u, (route) => route.fulfill({ json: { manifests: [] } }));
    await page.goto(`${studioUrl}/tenants/${TENANT}/sessions`);
    await page.locator("[data-sidebar=sidebar]").getByRole("button", { name: "New session", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: "New session" });
    const agent = sheet.getByRole("group", { name: "Agent" });
    await agent.getByText("No agents yet", { exact: true }).waitFor();
    await agent.getByText("nylorun apply", { exact: true }).waitFor();
    for (const name of ["Message", "Metadata"])
      assert.equal(await sheet.getByRole("textbox", { name }).count(), 0, name);
    assert.equal(await sheet.getByRole("button", { name: /^Advanced options/u }).count(), 0);
    assert.equal(await sheet.getByRole("button", { name: "Start" }).count(), 0);
    // Create an agent opens Agents, where Upload folder publishes one.
    await agent.getByRole("link", { name: "Create an agent" }).click();
    await page.waitForURL((url) => url.pathname === `/tenants/${TENANT}/agents`);
    await sheet.waitFor({ state: "detached" });
    assert.deepEqual(puts, []);
  });
});

test("a session refused for its workspace's sandbox shows the Runtime's fix, and opens nothing", async () => {
  await withStudio(async ({ page, studioUrl, puts }) => {
    // A workspace's New session here opens the picker on it, and on the agent its sandbox runs.
    await page.goto(`${studioUrl}/tenants/${TENANT}/sessions?workspace=${FLOW_WORKSPACE}`);
    await page.getByRole("main").getByRole("button", { name: "New session here" }).click();
    const sheet = page.getByRole("dialog", { name: "New session" });
    assert.equal(await sheet.getByRole("combobox", { name: "Workspace" }).inputValue(), FLOW_WORKSPACE);
    assert.equal(await sheet.getByRole("combobox", { name: "Agent" }).inputValue(), FLOW);
    // Another agent while the flow's turn runs in it: refused, with what to do.
    await sheet.getByRole("combobox", { name: "Agent" }).selectOption(AGENT);
    await sheet.getByRole("button", { name: "Start" }).click();
    const alert = sheet.getByRole("alert");
    await alert.getByText(`Workspace ${FLOW_WORKSPACE}'s sandbox runs shipping@1`, { exact: false }).waitFor();
    await alert.getByText("or open this session in another workspace", { exact: false }).waitFor();
    assert.equal(puts.length, 1);
    await page.waitForURL(`${studioUrl}/tenants/${TENANT}/sessions?workspace=${FLOW_WORKSPACE}`);
    // A workspace of its own instead.
    await sheet.getByRole("radio", { name: /^Its own/u }).check();
    await sheet.getByRole("button", { name: "Start" }).click();
    await page.waitForURL(new RegExp(`/sessions/[0-9a-f-]{36}$`, "u"));
    assert.equal(puts.length, 2);
  });
});

test("a flow node in the Workflow tree opens its child session, which runs in the flow's workspace", async () => {
  await withStudio(async ({ page, studioUrl, puts }) => {
    await page.goto(`${studioUrl}/tenants/${TENANT}/sessions/${FLOW_SESSION}`);
    // A workflow session opens on its Events tab's Progress view, the tree.
    await page.getByRole("tab", { name: "Events", exact: true, selected: true }).waitFor();
    await page.getByRole("tab", { name: "Progress", exact: true, selected: true }).waitFor();
    await page.getByRole("main").getByRole("link", { name: new RegExp(CHILD_AGENT, "u") }).first().click();
    await page.waitForURL(`${studioUrl}/tenants/${TENANT}/sessions/${CHILD_SESSION}`);
    await page.locator("article", { hasText: "Route via Rotterdam." }).waitFor();
    // Back to the flow from the child.
    await page.getByRole("link", { name: FLOW_SESSION, exact: true }).waitFor();
    // It runs the embedded agent's loop.
    await page.getByRole("tab", { name: "Agent", exact: true }).click();
    await page.getByRole("heading", { name: "Logistics planner" }).waitFor();
    assert.deepEqual(puts, []);
  }, true);
});

test("a flow session's Agent tab draws its stages as a diagram, with a legend and its Mermaid", async () => {
  await withStudio(async ({ page, studioUrl, puts }) => {
    await page.goto(`${studioUrl}/tenants/${TENANT}/sessions/${FLOW_SESSION}?inspector=agent`);
    const flow = page.getByRole("region", { name: "Flow" });
    const diagram = flow.getByRole("img", { name: "The flow's stages as a diagram" });
    await diagram.waitFor();
    // Start, the flow's one stage (its embedded agent), End: drawn by Mermaid, zinc and flat.
    for (const label of ["Start", CHILD_AGENT, "End"]) await diagram.getByText(label, { exact: true }).waitFor();
    assert.equal(await diagram.locator("svg").count(), 1);
    assert.deepEqual(
      await flow.getByRole("list", { name: "Legend" }).getByRole("listitem").allTextContents(),
      ["Subagent", "Tool or HTTP stage", "Switch: one case", "Parallel: every branch", "For each item", "Retry"],
    );
    await flow.getByText("1 agent stage and 0 tool stages", { exact: false }).waitFor();
    await flow.getByRole("button", { name: "Copy Mermaid" }).waitFor();
    assert.deepEqual(puts, []);
  }, true);
});

test("a flow agent's page shows its stages as a diagram atop its harness", async () => {
  await withStudio(async ({ page, studioUrl, puts }) => {
    await page.goto(`${studioUrl}/tenants/${TENANT}/agents/${FLOW}`);
    const flow = page.getByRole("region", { name: "Flow", exact: true });
    const diagram = flow.getByRole("img", { name: "The flow's stages as a diagram" });
    await diagram.waitFor();
    for (const label of ["Start", CHILD_AGENT, "End"]) await diagram.getByText(label, { exact: true }).waitFor();
    await flow.getByText("Its stages, top to bottom, as v1 declares them", { exact: true }).waitFor();
    await flow.getByRole("button", { name: "Copy Mermaid" }).waitFor();
    assert.deepEqual(puts, []);
  });
});

test("a session's Version view lays out its pinned manifest as the agent's page does: harness rows that open their JSON", async () => {
  await withStudio(async ({ page, studioUrl, puts }) => {
    await page.goto(`${studioUrl}/tenants/${TENANT}/sessions/${ALICE_SESSION}?inspector=agent`);
    await page.getByRole("heading", { name: "Harness", exact: true }).waitFor();
    const instructions = page.getByRole("region", { name: "Instructions", exact: true });
    const row = instructions.getByRole("button", { name: /Answer about orders\./u });
    assert.equal(await row.getAttribute("aria-expanded"), "false");
    await row.click();
    assert.equal(await row.getAttribute("aria-expanded"), "true");
    await instructions.locator("pre", { hasText: "Answer about orders." }).waitFor();
    // A session's manifest is its harness: where it runs is the Workspace view's.
    assert.equal(await page.getByRole("heading", { name: "Runtime", exact: true }).count(), 0);
    // It keeps v1, and says a newer one is out: a new session takes it.
    await page.getByText("v2 is the latest", { exact: false }).waitFor();
    assert.deepEqual(puts, []);
  }, true);
});

test("files attached to a message are uploaded into the session, then sent as its file parts", async () => {
  await withStudio(async ({ page, studioUrl, uploads, commands }) => {
    await page.goto(`${studioUrl}/tenants/${TENANT}/sessions/${ALICE_SESSION}`);
    await page.locator("article", { hasText: "Order 42 ships today." }).waitFor();
    const picker = page.locator('input[type="file"]');
    // Any file goes, whatever the model reads (protocol 15).
    assert.equal(await picker.getAttribute("accept"), null);
    await picker.setInputFiles([
      { name: "chart.png", mimeType: "image/png", buffer: PNG },
      { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("ship by Friday") },
    ]);
    const chips = page.locator('[data-slot="attachment"]');
    await chips.filter({ hasText: "chart.png" }).locator("img").waitFor();
    await chips.filter({ hasText: "notes.txt" }).getByText("14 B").waitFor();
    // Files alone can be sent; remove one, attach it again.
    await page.getByRole("button", { name: "Remove notes.txt" }).click();
    assert.equal(await chips.count(), 1);
    await picker.setInputFiles([{ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("ship by Friday") }]);
    await page.getByRole("textbox", { name: "Message" }).fill("Summarise these");
    await page.getByRole("button", { name: "Send" }).click();
    await page.waitForFunction(() => document.querySelectorAll('[data-slot="attachment"]').length === 0);
    assert.equal(await page.getByRole("textbox", { name: "Message" }).inputValue(), "");
    assert.deepEqual(
      uploads.map(({ query, contentType, length }) => ({ query, contentType, length })),
      [
        { query: `name=chart.png&sessionId=${ALICE_SESSION}`, contentType: "image/png", length: String(PNG.length) },
        { query: `name=notes.txt&sessionId=${ALICE_SESSION}`, contentType: "text/plain", length: "14" },
      ],
    );
    assert.deepEqual(uploads[0]!.bytes, PNG, "sent as it is: not resized or converted");
    assert.equal(commands.length, 1);
    assert.equal(commands[0]!.sessionId, ALICE_SESSION);
    assert.equal(typeof commands[0]!.body.idempotencyKey, "string");
    assert.deepEqual(commands[0]!.body.parts, [
      { type: "text", text: "Summarise these" },
      { type: "file", artifactId: "art_1", version: 1 },
      { type: "file", artifactId: "art_2", version: 1 },
    ]);
  });
});

test("the message box keeps focus while a turn runs, so a paste into the focused field lands", async () => {
  await withStudio(async ({ page, studioUrl, commands }) => {
    await page.goto(`${studioUrl}/tenants/${TENANT}/sessions/${ALICE_SESSION}`);
    await page.locator("article", { hasText: "Order 42 ships today." }).waitFor();
    const message = page.getByRole("textbox", { name: "Message" });
    await message.fill("Where is order 42?");
    await message.press("Enter");
    await page.getByPlaceholder(`${AGENT} is working…`).waitFor();
    // The box turns read-only as the message leaves; the command lands just after.
    for (let i = 0; i < 100 && commands.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(commands.length, 1);
    // Read-only, not disabled: focus stays in the box for the next message.
    assert.equal(await message.getAttribute("aria-disabled"), "true");
    assert.deepEqual(
      await message.evaluate((element: HTMLTextAreaElement) => ({
        disabled: element.disabled,
        readOnly: element.readOnly,
        focused: element === document.activeElement,
      })),
      { disabled: false, readOnly: true, focused: true },
    );
    await page.keyboard.type("too soon");
    assert.equal(await message.inputValue(), "");
  });
});

test("the message box inserts the text a paste carries, not what the clipboard holds after", async () => {
  await withStudio(async ({ page, studioUrl }) => {
    await page.goto(`${studioUrl}/tenants/${TENANT}/sessions/${ALICE_SESSION}`);
    await page.locator("article", { hasText: "Order 42 ships today." }).waitFor();
    const message = page.getByRole("textbox", { name: "Message" });
    await message.fill("Where is ");
    // A paste built in the page has no default insertion: the text lands only if
    // the box inserts it from the event, as dictation tools that restore the
    // clipboard right after pasting need.
    const paste = (text: string) =>
      message.evaluate((element, text) => {
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", text);
        element.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
      }, text);
    await paste("order 42?");
    assert.equal(await message.inputValue(), "Where is order 42?");
    await paste(" And 43?");
    assert.equal(await message.inputValue(), "Where is order 42? And 43?");
  });
});

test("a file the model does not read is sent like any other: the harness tells the model (protocol 15)", async () => {
  await withStudio(async ({ page, studioUrl, uploads, commands }) => {
    await page.goto(`${studioUrl}/tenants/${TENANT}/sessions/${ALICE_SESSION}`);
    await page.locator("article", { hasText: "Order 42 ships today." }).waitFor();
    const picker = page.locator('input[type="file"]');
    await picker.setInputFiles([
      { name: "clip.mp4", mimeType: "video/mp4", buffer: Buffer.from("not really a video") },
      { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("ship by Friday") },
    ]);
    const message = page.getByRole("textbox", { name: "Message" });
    await message.fill("What happens here?");
    await page.getByRole("button", { name: "Send" }).click();
    await page.waitForFunction(() => document.querySelectorAll('[data-slot="attachment"]').length === 0);
    assert.equal(await message.inputValue(), "");
    assert.equal(uploads.length, 2);
    assert.equal(commands.length, 1);
    assert.deepEqual(commands[0]!.body.parts, [
      { type: "text", text: "What happens here?" },
      { type: "file", artifactId: "art_1", version: 1 },
      { type: "file", artifactId: "art_2", version: 1 },
    ]);
  });
});

test("a message's files show their name, type and an image's thumbnail, and open the artifact", async () => {
  await withStudio(async ({ page, studioUrl }) => {
    await page.goto(`${studioUrl}/tenants/${TENANT}/sessions/${FILES_SESSION}`);
    const article = page.locator("article", { hasText: "What does this diagram show?" });
    const preview = article.locator('[data-slot="attachment-preview"]');
    await preview.getByText("diagram.png").waitFor();
    await preview.getByText("image/png · 70 B").waitFor();
    await preview.getByRole("img", { name: "diagram.png" }).waitFor();
    await preview.click();
    await page.waitForURL(/inspector=files&view=workspace&artifact=art_seed&artifactVersion=1/u);
  });
});

test("a file dropped on the message card or pasted into it is attached", async () => {
  await withStudio(async ({ page, studioUrl, uploads }) => {
    await page.goto(`${studioUrl}/tenants/${TENANT}/sessions/${ALICE_SESSION}`);
    await page.locator("article", { hasText: "Order 42 ships today." }).waitFor();
    const card = page.locator('[data-slot="composer-card"]');
    const transfer = await page.evaluateHandle(() => {
      const data = new DataTransfer();
      data.items.add(new File(["a,b"], "rows.csv", { type: "text/csv" }));
      return data;
    });
    await card.dispatchEvent("dragover", { dataTransfer: transfer });
    await page.locator('[data-slot="composer-card"][data-dragging]').waitFor();
    await card.dispatchEvent("drop", { dataTransfer: transfer });
    await page.locator('[data-slot="composer-card"]:not([data-dragging])').waitFor();
    await page.locator('[data-slot="attachment"]', { hasText: "rows.csv" }).waitFor();
    await page.getByRole("textbox", { name: "Message" }).evaluate((textarea, clipboardData) => {
      textarea.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
    }, transfer);
    await page.waitForFunction(() => document.querySelectorAll('[data-slot="attachment"]').length === 2);
    assert.equal(uploads.length, 0, "nothing is uploaded until the message is sent");
  });
});
