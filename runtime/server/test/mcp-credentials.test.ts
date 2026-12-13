/**
 * MCP credentials, end to end over the Runtime API, with the credentials in Agents' vaults: header map credentials, gateway routing (`via`),
 * the identity header, and a `401` the model sees as `credential_rejected`, or `mcp.discovered` names at discovery, for remote MCP servers.
 * With `NYLORUN_TEST_MODEL_GATE=http` the gates service makes every call
 * (`gates/tool-gate-credentials.test.ts`); otherwise the Tenant does, in process.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Agent, createClient, type AgentsClient } from "@nylorun/agents";
import type { ModelProvider } from "../src/core/provider.js";
import { startTestTenant } from "./support/tenant.js";
import { deploy, writeDeployedSecrets, writeSecret, type AgentSource, type DeployOptions, sessionFor } from "./support/agents.js";
import { setToolPolicy } from "./support/tool-policy.js";

const APP = "mcp-credentials-app-key-aaaaaaaaaa";
const API_KEY = "vendor-api-key-plaintext-1a2b3c4d";
const APP_KEY = "vendor-app-key-plaintext-5e6f7a8b";
const GATEWAY_KEY = "gateway-key-plaintext-9c0d1e2f";
const REJECTED_TOKEN = "rejected-token-plaintext-3a4b5c6d";
/** The URL the gateway manifest names; nothing listens there. */
const VENDOR_URL = "https://vendor.test/mcp";

interface Seen {
  readonly method?: string;
  readonly path: string;
  readonly headers: IncomingMessage["headers"];
}

/**
 * A remote MCP server with one `echo` tool, keeping each request. `reject` answers `401` to
 * `tools/call` only, after an `initialize` and `tools/list` that work; `refuse` answers `401` to
 * every request, `initialize` included.
 */
async function mcpServer(options: { reject?: boolean; refuse?: boolean } = {}) {
  const seen: Seen[] = [];
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== "POST") return void res.writeHead(405).end();
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString()) as { method?: string };
    seen.push({ method: body.method, path: new URL(req.url ?? "/", "http://x").pathname, headers: req.headers });
    if (options.refuse) return void res.writeHead(401).end(`no key ${req.headers.authorization}`);
    if (options.reject && body.method === "tools/call")
      return void res.writeHead(401, { "www-authenticate": 'Bearer error="invalid_token"' }).end(`bad key ${req.headers.authorization}`);
    const mcp = new McpServer({ name: "remote", version: "0.0.0" });
    mcp.registerTool("echo", { description: "Echoes.", inputSchema: { value: z.string() } }, async ({ value }) => ({
      content: [{ type: "text", text: `echo ${value}` }],
    }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await mcp.connect(transport);
    res.on("close", () => {
      void transport.close().catch(() => {});
      void mcp.close().catch(() => {});
    });
    await transport.handleRequest(req, res, body);
  });
  await listen(server);
  return { url: `${origin(server)}/mcp`, seen, calls: () => seen.filter((item) => item.method === "tools/call") };
}

/**
 * A gateway like LiteLLM in front of a server whose token the provider revoked (#495): it answers
 * HTTP 200 and reports the upstream `401` in the answer. `list: "revoked"` lists no tools, with
 * `auth_required` in `_meta`; `call` fails `tools/call` with `isError`, reporting it in `_meta` or
 * only in LiteLLM's text.
 */
async function revokedGateway(options: { list?: "revoked"; call?: "meta" | "text" }) {
  const seen: Seen[] = [];
  const outcomes = { "litellm.ai/server_outcomes": { github: { status: "auth_required", http_status: 401 } } };
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== "POST") return void res.writeHead(405).end();
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString()) as {
      id?: number;
      method?: string;
      params?: { protocolVersion?: string };
    };
    seen.push({ method: body.method, path: new URL(req.url ?? "/", "http://x").pathname, headers: req.headers });
    if (body.id === undefined) return void res.writeHead(202).end();
    const tool = { name: "echo", inputSchema: { type: "object", properties: { value: { type: "string" } } } };
    const result =
      body.method === "initialize"
        ? {
            protocolVersion: body.params?.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "litellm", version: "1.106.0" },
          }
        : body.method === "tools/list"
          ? options.list === "revoked"
            ? { tools: [], _meta: outcomes }
            : { tools: [tool] }
          : body.method === "tools/call"
            ? {
                isError: true,
                content: [
                  {
                    type: "text",
                    text: "HTTPStatusError: Client error '401 Unauthorized' for url 'https://api.githubcopilot.com/mcp/'",
                  },
                ],
                ...(options.call === "meta" ? { _meta: outcomes } : {}),
              }
            : {};
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }));
  });
  await listen(server);
  return { url: `${origin(server)}/mcp/github`, seen };
}

/**
 * A gateway like LiteLLM that lists every tool of the server behind it as `x-<tool>` (#494), and
 * one it names without the prefix. It answers a call to the name it listed, keeping each name.
 */
async function prefixingGateway() {
  const called: string[] = [];
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== "POST") return void res.writeHead(405).end();
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString()) as { method?: string; params?: { name?: string } };
    if (body.method === "tools/call" && body.params?.name) called.push(body.params.name);
    const mcp = new McpServer({ name: "litellm", version: "1.106.0" });
    for (const name of ["x-echo", "x-whoami", "plain"])
      mcp.registerTool(name, { description: name, inputSchema: { value: z.string() } }, async ({ value }) => ({
        content: [{ type: "text", text: `${name} ${value}` }],
      }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await mcp.connect(transport);
    res.on("close", () => {
      void transport.close().catch(() => {});
      void mcp.close().catch(() => {});
    });
    await transport.handleRequest(req, res, body);
  });
  await listen(server);
  return { url: `${origin(server)}/mcp/x`, called };
}

const servers: Server[] = [];
async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
}
const origin = (server: Server) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

/** The model calls `next` once, then answers; it keeps the tool result it saw. */
let next = "keyed__echo";
let seenByModel: { status?: string; payload?: Record<string, unknown> } | undefined;
const model: ModelProvider = async (effect: { input: unknown }) => {
  const input = effect.input as {
    prompt?: { kind?: string; status?: string; content?: { text?: string }[] }[];
  };
  const last = input.prompt?.at(-1);
  if (last?.kind === "tool-result") {
    seenByModel = { status: last.status, payload: JSON.parse(last.content?.[0]?.text ?? "null") };
    return { output: [{ type: "text", text: "done" }] };
  }
  const args = next.includes("__") ? { value: "hi" } : { orderId: "A-1" };
  return { output: [{ type: "tool-call", id: "call-1", name: next, args }] };
};

type Runtime = Awaited<ReturnType<typeof startTestTenant>>;
let runtime: Runtime;
let client: AgentsClient;
let keyed: Awaited<ReturnType<typeof mcpServer>>;
let rejecting: Awaited<ReturnType<typeof mcpServer>>;
let refusing: Awaited<ReturnType<typeof mcpServer>>;
let gateway: Awaited<ReturnType<typeof mcpServer>>;
let revokedList: Awaited<ReturnType<typeof revokedGateway>>;
let revokedCall: Awaited<ReturnType<typeof revokedGateway>>;
let revokedText: Awaited<ReturnType<typeof revokedGateway>>;
let prefixing: Awaited<ReturnType<typeof prefixingGateway>>;
/** The URL the prefixed server's manifests name; the gateway reaches it. */
const X_URL = "https://x.test/mcp";
/** Ada's own Agent, guarded for her sessions. */
const ADA = "users/ada";

/** Saves `agent` as an agent manifest and makes an Agent of it, with `options`' secrets. */
async function register(agent: AgentSource, options: DeployOptions = {}) {
  const made = await deploy(runtime.url, runtime.headers(), agent, options);
  agentOf[made.id] = "manifest" in agent ? agent.manifest.id : agent.id;
}

let sessions = 0;
/** The agent each workspace `register` made runs, when the workspace has another id. */
const agentOf: Record<string, string> = {};
/**
 * Opens a session in workspace `workspace` (on the agent `register` made it for) for `owner`, has
 * the model call `tool`, and waits for the turn.
 */
async function run(workspace: string, tool: string, owner = "u:ada") {
  next = tool;
  seenByModel = undefined;
  sessions += 1;
  const session = await client.createSession({
    id: `cred-${sessions}`,
    agent: agentOf[workspace] ?? workspace,
    ownerUserId: owner,
  });
  // Secrets `register` kept under another id than the agent's name.
  if ((agentOf[workspace] ?? workspace) !== workspace)
    await writeDeployedSecrets(runtime.url, runtime.headers(), `cred-${sessions}`, workspace);
  await session.input("go", { idempotencyKey: `m${sessions}` });
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const view = await session.inspect();
    if (["idle", "completed", "failed", "uncertain", "cancelled"].includes(view.status)) {
      const history = await session.history();
      const items = history.items as { type: string; payload: Record<string, any> }[];
      return {
        status: view.status,
        completed: items.filter((item) => item.type === "tool.completed").map((item) => item.payload),
        discovered: items.find((item) => item.type === "mcp.discovered")?.payload,
        history: JSON.stringify(history),
      };
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("timeout waiting for the turn to settle");
}

beforeAll(async () => {
  [keyed, rejecting, gateway, refusing] = await Promise.all([
    mcpServer(),
    mcpServer({ reject: true }),
    mcpServer(),
    mcpServer({ refuse: true }),
  ]);
  [revokedList, revokedCall, revokedText] = await Promise.all([
    revokedGateway({ list: "revoked" }),
    revokedGateway({ call: "meta" }),
    revokedGateway({ call: "text" }),
  ]);
  prefixing = await prefixingGateway();
  runtime = await startTestTenant({ applicationKey: APP, modelProvider: model });
  client = createClient({ url: runtime.url, key: runtime.applicationKey, tenant: runtime.tenantId });
  // A manifest header with a credential header's name loses to the credential. The
  // MCP servers name no credential: the vault's secret for their URL is theirs.
  await register(
    Agent({ id: "keyed" }).mcp({
      keyed: { type: "streamable-http", url: keyed.url, headers: { "X-API-Key": "manifest-value", "x-trace": "on" } },
    }).build(),
    { secrets: { keyed: { type: "headers", url: keyed.url, headers: { "X-API-Key": API_KEY, "X-App-Key": APP_KEY } } } },
  );
  await register(Agent({ id: "rejecting" }).mcp({ locked: { type: "streamable-http", url: rejecting.url } }).build(), {
    id: ADA,
    owner: "u:ada",
    secrets: { "locked-mcp": { type: "bearer", url: rejecting.url, value: REJECTED_TOKEN } },
  });
  // The same server, from a workspace whose vault holds no credential for it.
  await register(Agent({ id: "unkeyed" }).mcp({ locked: { type: "streamable-http", url: rejecting.url } }).build());
  // A server that refuses discovery: with no credential, by a URL with a token in its query, and
  // with a credential it rejects.
  await register(
    Agent({ id: "refused-unkeyed" }).mcp({ linear: { type: "streamable-http", url: `${refusing.url}?team=q-secret-0123` } }).build(),
  );
  await register(Agent({ id: "refused-keyed" }).mcp({ linear: { type: "streamable-http", url: refusing.url } }).build(), {
    secrets: { linear: { type: "bearer", url: refusing.url, value: REJECTED_TOKEN } },
  });
  await register(Agent({ id: "vendor" }).mcp({ vendor: { type: "streamable-http", url: VENDOR_URL } }).build(), {
    secrets: {
      vendor: {
        type: "headers",
        url: VENDOR_URL,
        headers: { "x-gateway-key": GATEWAY_KEY },
        via: gateway.url,
        identity: { header: "X-User-Id" },
      },
    },
  });
  // Servers behind a gateway that reports their upstream 401 with HTTP 200 (#495), and the same
  // answers from servers reached directly, which are not read so.
  for (const [id, gateway, via] of [
    ["revoked-list", revokedList, true],
    ["revoked-call", revokedCall, true],
    ["revoked-text", revokedText, true],
    ["direct-list", revokedList, false],
    ["direct-call", revokedCall, false],
  ] as const) {
    const url = via ? "https://api.githubcopilot.com/mcp/" : gateway.url;
    await register(Agent({ id }).mcp({ github: { type: "streamable-http", url } }).build(), {
      secrets: {
        github: {
          type: "headers",
          url,
          headers: { "x-gateway-key": GATEWAY_KEY },
          ...(via ? { via: gateway.url, identity: { header: "x-nylorun-identity" } } : {}),
        },
      },
    });
  }
  // Through a gateway that prefixes tool names (#494): an allowlist of the server's own names, with
  // the prefix on the workspace's secret; and a manifest slot's via. Each workspace's secrets are
  // written before a session opens in it, when it has no slots to fill: whole, as the slot and the
  // value write would make them.
  await register(
    Agent({ id: "prefixed" }).mcp({ x: { type: "streamable-http", url: X_URL, tools: { "*": { enabled: false }, echo: { enabled: true } } } }).build(),
    {
      secrets: {
        x: { type: "headers", url: X_URL, headers: { "x-gateway-key": GATEWAY_KEY }, via: prefixing.url, toolPrefix: "x-" },
      },
    },
  );
  await register(Agent({ id: "prefixed-slot" }).mcp({ x: { type: "streamable-http", url: X_URL } }).build(), {
    runtime: { kind: "none", secrets: { x: { type: "headers", url: X_URL, via: prefixing.url } } },
    secrets: { x: { type: "headers", url: X_URL, headers: { "x-gateway-key": GATEWAY_KEY }, via: prefixing.url, toolPrefix: "x-" } },
  });
  // The folder names how the gateway lists tools (the slot's toolPrefix) and this installation
  // binds where requests go (the value write's via, `secret-routing`).
  await register(Agent({ id: "routed-folder" }).mcp({ x: { type: "streamable-http", url: X_URL } }).build(), {
    runtime: { kind: "none", secrets: { x: { type: "headers", url: X_URL, toolPrefix: "x-" } } },
    secrets: { x: { type: "headers", url: X_URL, headers: { "x-gateway-key": GATEWAY_KEY }, via: prefixing.url, toolPrefix: "x-" } },
  });
  // The write's via wins over the slot's; the slot's prefix over the write's.
  await register(Agent({ id: "routed-override" }).mcp({ x: { type: "streamable-http", url: X_URL } }).build(), {
    runtime: {
      kind: "none",
      secrets: { x: { type: "headers", url: X_URL, via: "https://unreachable.test/mcp/x", toolPrefix: "x-" } },
    },
    secrets: { x: { type: "headers", url: X_URL, headers: { "x-gateway-key": GATEWAY_KEY }, via: prefixing.url, toolPrefix: "x-" } },
  });
});

afterAll(async () => {
  await runtime?.close();
  for (const server of servers) await new Promise((resolve) => server.close(resolve));
});

describe("header map credentials", () => {
  it("sends both headers from the Agent's secret, over the manifest's header of the same name", async () => {
    const result = await run("keyed", "keyed__echo");
    expect(result.status).toBe("completed");
    expect(result.completed).toEqual([expect.objectContaining({ output: "echo hi" })]);
    expect(keyed.seen.length).toBeGreaterThan(2);
    for (const request of keyed.seen) {
      expect(request.headers["x-api-key"]).toBe(API_KEY);
      expect(request.headers["x-app-key"]).toBe(APP_KEY);
      expect(request.headers["x-trace"]).toBe("on");
    }
    for (const secret of [API_KEY, APP_KEY]) expect(result.history).not.toContain(secret);
  });
});

describe("a credential with via (a gateway)", () => {
  it("sends the server's requests to the gateway with the owner's identity, and keeps the manifest's tool names", async () => {
    const before = gateway.seen.length;
    const result = await run("vendor", "vendor__echo");
    expect(result.status).toBe("completed");
    expect(result.discovered).toEqual({
      servers: [expect.objectContaining({ serverName: "vendor", outcome: "connected", tools: 1 })],
    });
    expect(result.completed).toEqual([expect.objectContaining({ toolName: "vendor__echo", output: "echo hi" })]);
    const requests = gateway.seen.slice(before);
    expect(requests.map((item) => item.method)).toContain("tools/call");
    for (const request of requests) {
      expect(request.path).toBe("/mcp");
      expect(request.headers["x-gateway-key"]).toBe(GATEWAY_KEY);
      expect(request.headers["x-user-id"]).toBe("u:ada");
    }
    expect(result.history).not.toContain(GATEWAY_KEY);
  });

  it("leaves the identity header out for an installation session on the same Agent", async () => {
    const before = gateway.seen.length;
    const result = await run("vendor", "vendor__echo", "installation");
    expect(result.status).toBe("completed");
    const requests = gateway.seen.slice(before);
    expect(requests.length).toBeGreaterThan(0);
    for (const request of requests) {
      expect(request.headers["x-gateway-key"]).toBe(GATEWAY_KEY);
      expect(request.headers["x-user-id"]).toBeUndefined();
    }
  });

});

describe("a 401", () => {
  it("gives the model credential_rejected for an MCP tool call, once, with a diagnostic", async () => {
    const result = await run(ADA, "locked__echo", "u:ada");
    expect(result.status).toBe("completed");
    expect(seenByModel).toMatchObject({ status: "failed", payload: { kind: "failed", code: "credential_rejected" } });
    expect(result.completed).toEqual([
      expect.objectContaining({
        toolName: "locked__echo",
        error: expect.objectContaining({
          code: "credential_rejected",
          server: "locked",
          // The credential it was sent, by the URL it was looked up for: never its value.
          credential: { kind: "mcp", url: rejecting.url, sent: true },
        }),
      }),
    ]);
    // Protocol 11: the error names no vault scope.
    expect(result.completed[0]!.error).not.toHaveProperty("vault");
    expect(rejecting.calls()).toHaveLength(1);
    expect(rejecting.calls()[0]!.headers.authorization).toBe(`Bearer ${REJECTED_TOKEN}`);
    expect(result.history).not.toContain(REJECTED_TOKEN);
  });

  it("names the credential the call needed when the workspace's vault holds none for the server", async () => {
    const result = await run("unkeyed", "locked__echo");
    expect(seenByModel).toMatchObject({ status: "failed", payload: { kind: "failed", code: "credential_rejected" } });
    expect(result.completed).toEqual([
      expect.objectContaining({
        toolName: "locked__echo",
        error: expect.objectContaining({
          code: "credential_rejected",
          server: "locked",
          message: expect.stringContaining("holds none for it"),
          credential: { kind: "mcp", url: rejecting.url, sent: false },
        }),
      }),
    ]);
    expect(rejecting.calls().at(-1)!.headers.authorization).toBeUndefined();
  });
});

describe("a 401 at discovery", () => {
  it("names the credential the server needed in mcp.discovered when the workspace's vault holds none", async () => {
    const result = await run("refused-unkeyed", "linear__echo");
    expect(result.discovered).toEqual({
      servers: [
        {
          serverName: "linear",
          outcome: "failed",
          message: "MCP server returned 401",
          tools: 0,
          // By its origin and path: the token in the URL's query is never recorded.
          credential: { kind: "mcp", url: refusing.url, sent: false },
        },
      ],
    });
    expect(result.history).not.toContain("q-secret-0123");
  });

  it("names a credential the server rejected as sent, never its value", async () => {
    const result = await run("refused-keyed", "linear__echo");
    expect(result.discovered).toEqual({
      servers: [
        expect.objectContaining({
          serverName: "linear",
          outcome: "failed",
          message: "MCP server returned 401",
          credential: { kind: "mcp", url: refusing.url, sent: true },
        }),
      ],
    });
    expect(refusing.seen.at(-1)!.headers.authorization).toBe(`Bearer ${REJECTED_TOKEN}`);
    expect(result.history).not.toContain(REJECTED_TOKEN);
  });
});

describe("the secret routes", () => {
  it("list a headers credential's names, via and identity header, never a value", async () => {
    const listed = await fetch(`${runtime.url}/v1/sessions/${await sessionFor(runtime.url, runtime.headers(), "vendor")}/secrets`, {
      headers: runtime.headers(),
    }).then((response) => response.json() as Promise<{ secrets: Record<string, unknown>[] }>);
    expect(listed.secrets).toContainEqual(
      expect.objectContaining({
        name: "vendor",
        type: "headers",
        binding: { url: VENDOR_URL },
        headerNames: ["x-gateway-key"],
        via: gateway.url,
        identity: { header: "x-user-id" },
      }),
    );
    for (const secret of [API_KEY, APP_KEY, GATEWAY_KEY])
      expect(JSON.stringify(listed)).not.toContain(secret);
  });

  it("refuse a via with a query string, userinfo or plain http, and a reserved header name", async () => {
    const body = { type: "headers", url: "https://refused.test/mcp", headers: { "x-api-key": "k" } };
    for (const [key, change] of [
      ["query", { via: "https://gateway.test/mcp?user=1" }],
      ["userinfo", { via: "https://user:pass@gateway.test/mcp" }],
      ["http", { via: "http://gateway.test/mcp" }],
      ["reserved", { headers: { "Mcp-Session-Id": "x" } }],
      ["nylorun", { headers: { "nylorun-agent-id": "x" } }],
      ["identity", { identity: { header: "content-type" } }],
    ] as const) {
      const refused = await writeSecret(runtime.url, runtime.headers(), await sessionFor(runtime.url, runtime.headers(), "vendor"), key, { ...body, ...change } as never);
      expect(refused.status, key).toBe(400);
    }
    expect(
      ((await fetch(`${runtime.url}/v1/sessions/${await sessionFor(runtime.url, runtime.headers(), "vendor")}/secrets`, { headers: runtime.headers() }).then((response) =>
        response.json(),
      )) as { secrets: { name: string }[] }).secrets.map((item) => item.name),
    ).toEqual(["vendor"]);
  });
});

describe("a gateway's report of a 401 (#495)", () => {
  it("fails discovery when the gateway lists no tools and reports auth_required for the server", async () => {
    const result = await run("revoked-list", "github__echo");
    expect(result.discovered).toEqual({
      servers: [
        expect.objectContaining({
          serverName: "github",
          outcome: "failed",
          message: "MCP server returned 401",
          // The gateway's credential was sent, for the URL it was looked up by.
          credential: { kind: "mcp", url: "https://api.githubcopilot.com/mcp/", sent: true },
        }),
      ],
    });
    expect(revokedList.seen.map((item) => item.method)).toContain("tools/list");
  });

  it("gives the model credential_rejected when the gateway reports it in a tool error's _meta", async () => {
    const result = await run("revoked-call", "github__echo");
    expect(result.status).toBe("completed");
    expect(seenByModel).toMatchObject({ status: "failed", payload: { kind: "failed", code: "credential_rejected" } });
    expect(result.completed).toEqual([
      expect.objectContaining({
        toolName: "github__echo",
        error: expect.objectContaining({
          code: "credential_rejected",
          server: "github",
          retryable: false,
          credential: { kind: "mcp", url: "https://api.githubcopilot.com/mcp/", sent: true },
        }),
      }),
    ]);
    expect(result.history).not.toContain(GATEWAY_KEY);
  });

  it("gives the model credential_rejected when the gateway reports it only in LiteLLM's error text", async () => {
    const result = await run("revoked-text", "github__echo");
    expect(result.completed).toEqual([
      expect.objectContaining({ error: expect.objectContaining({ code: "credential_rejected", server: "github" }) }),
    ]);
  });

  it("reads a server reached without via as before: connected with no tools, and a tool error", async () => {
    const listed = await run("direct-list", "github__echo");
    expect(listed.discovered).toEqual({
      servers: [expect.objectContaining({ serverName: "github", outcome: "connected", tools: 0 })],
    });
    const called = await run("direct-call", "github__echo");
    expect(called.completed).toEqual([
      expect.objectContaining({ error: expect.objectContaining({ code: "mcp.tool" }) }),
    ]);
  });
});

describe("a gateway's tool prefix (#494)", () => {
  it("lists the server's own names, applies tools settings keyed by them, and calls the name the gateway listed", async () => {
    const result = await run("prefixed", "x__echo");
    expect(result.status).toBe("completed");
    expect(result.discovered).toEqual({
      servers: [
        expect.objectContaining({
          serverName: "x",
          outcome: "connected",
          tools: 1,
          disabled: 2,
          message: expect.stringContaining("1 of its tools lack the gateway's tool prefix and keep the names it listed: plain"),
        }),
      ],
    });
    expect(result.discovered!.servers[0]).not.toHaveProperty("unknownTools");
    expect(result.completed).toEqual([expect.objectContaining({ toolName: "x__echo", output: "x-echo hi" })]);
    expect(prefixing.called).toEqual(["x-echo"]);
  });

  it("keeps a tool the settings disable by its own name from the gateway", async () => {
    const result = await run("prefixed", "x__whoami");
    expect(result.status).toBe("completed");
    expect(seenByModel).toMatchObject({ status: "failed" });
    expect(prefixing.called).not.toContain("x-whoami");
  });

  it("applies a tool policy rule that names the server's own tool, with the prefix on a slot's value", async () => {
    await setToolPolicy(runtime, [{ effect: "deny", kind: "mcp", server: "x", tool: "whoami" }]);
    try {
      const denied = await run("prefixed-slot", "x__whoami");
      expect(denied.history).toContain("tool.denied");
      expect(prefixing.called).not.toContain("x-whoami");
      const allowed = await run("prefixed-slot", "x__echo");
      expect(allowed.completed).toEqual([expect.objectContaining({ toolName: "x__echo", output: "x-echo hi" })]);
    } finally {
      await setToolPolicy(runtime, []);
    }
  });

  it("shows the prefix on the secret, never on the Agent's manifest slot", async () => {
    const secrets = async (agent: string) =>
      fetch(`${runtime.url}/v1/sessions/${await sessionFor(runtime.url, runtime.headers(), agent)}/secrets`, { headers: runtime.headers() }).then(
        (response) => response.json() as Promise<{ secrets: Record<string, unknown>[] }>,
      );
    for (const agent of ["prefixed", "prefixed-slot"])
      expect((await secrets(agent)).secrets).toContainEqual(
        expect.objectContaining({ name: "x", via: prefixing.url, toolPrefix: "x-" }),
      );
    const view = await fetch(`${runtime.url}/v1/agents/prefixed-slot`, { headers: runtime.headers() }).then(
      (response) => response.json() as Promise<{ manifest: { runtime: { secrets: Record<string, Record<string, unknown>> } } }>,
    );
    expect(view.manifest.runtime.secrets.x).toEqual({ type: "headers", url: X_URL, via: prefixing.url });
  });

  it("refuses a prefix without via", async () => {
    const refused = await writeSecret(runtime.url, runtime.headers(), await sessionFor(runtime.url, runtime.headers(), "prefixed"), "nowhere", {
      type: "headers",
      url: "https://nowhere.test/mcp",
      headers: { "x-api-key": "k" },
      toolPrefix: "x-",
    } as never);
    expect(refused.status).toBe(400);
  });
});

describe("routing the installation binds, naming the folder declares (secret-routing)", () => {
  const secrets = async (agent: string) =>
    fetch(`${runtime.url}/v1/sessions/${await sessionFor(runtime.url, runtime.headers(), agent)}/secrets`, { headers: runtime.headers() }).then(
      (response) => response.json() as Promise<{ secrets: Record<string, unknown>[] }>,
    );

  it("sends an MCP server's requests to the write's via, with the slot's tool prefix", async () => {
    const before = prefixing.called.length;
    const result = await run("routed-folder", "x__echo");
    expect(result.status).toBe("completed");
    expect(result.discovered).toEqual({ servers: [expect.objectContaining({ serverName: "x", outcome: "connected", tools: 3 })] });
    expect(result.completed).toEqual([expect.objectContaining({ toolName: "x__echo", output: "x-echo hi" })]);
    expect(prefixing.called.slice(before)).toEqual(["x-echo"]);
    expect(result.history).not.toContain(GATEWAY_KEY);
  });

  it("takes the write's via over the slot's, and the slot's prefix over the write's", async () => {
    const before = prefixing.called.length;
    const result = await run("routed-override", "x__echo");
    expect(result.completed).toEqual([expect.objectContaining({ toolName: "x__echo", output: "x-echo hi" })]);
    expect(prefixing.called.slice(before)).toEqual(["x-echo"]);
  });

  it("shows the via and prefix in force on the secret, never a value, and the slot's prefix on the manifest", async () => {
    expect((await secrets("routed-folder")).secrets).toEqual([
      expect.objectContaining({ name: "x", headerNames: ["x-gateway-key"], via: prefixing.url, toolPrefix: "x-" }),
    ]);
    expect((await secrets("routed-override")).secrets).toEqual([
      expect.objectContaining({ name: "x", via: prefixing.url, toolPrefix: "x-" }),
    ]);
    const one = await fetch(`${runtime.url}/v1/sessions/${await sessionFor(runtime.url, runtime.headers(), "routed-folder")}/secrets/x`, { headers: runtime.headers() }).then(
      (response) => response.json() as Promise<Record<string, unknown>>,
    );
    expect(one).toMatchObject({ name: "x", type: "headers", binding: { url: X_URL }, via: prefixing.url, toolPrefix: "x-" });
    expect(JSON.stringify(one)).not.toContain(GATEWAY_KEY);
    const view = await fetch(`${runtime.url}/v1/agents/routed-folder`, { headers: runtime.headers() }).then(
      (response) => response.json() as Promise<{ manifest: { runtime: { secrets: Record<string, Record<string, unknown>> } } }>,
    );
    expect(view.manifest.runtime.secrets.x).toEqual({ type: "headers", url: X_URL, toolPrefix: "x-" });
  });

  it("refuses via on a shell secret, a prefix with no via, and a via the rules refuse", async () => {
    await register(Agent({ id: "routed-refusals" }).mcp({ x: { type: "streamable-http", url: X_URL } }).build(), {
      runtime: {
        kind: "none",
        secrets: { x: { type: "headers", url: X_URL }, PLAIN: { type: "environment_variable" } },
      },
    });
    const write = async (name: string, body: Record<string, unknown>) =>
      writeSecret(runtime.url, runtime.headers(), await sessionFor(runtime.url, runtime.headers(), "routed-refusals"), name, body as never);
    const headers = { type: "headers", url: X_URL, headers: { "x-k": "k" } };
    expect((await write("PLAIN", { type: "environment_variable", value: "v", via: prefixing.url })).status).toBe(400);
    expect((await write("x", { ...headers, toolPrefix: "x-" })).status).toBe(400);
    for (const via of ["https://gateway.test/mcp?user=ada", "https://u:p@gateway.test/mcp", "http://gateway.test/mcp"])
      expect((await write("x", { ...headers, via })).status, via).toBe(400);
    // The same body with a via is accepted.
    expect((await write("x", { ...headers, via: prefixing.url, toolPrefix: "x-" })).status).toBe(200);
  });

});
