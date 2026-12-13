import { Agent, createClient } from "@nylorun/agents";
import * as sdk from "@nylorun/agents";
import { startEphemeralRuntime } from "@nylorun/runtime";
import { piModel } from "@nylorun/runtime/node";
import type { ModelAdapter } from "@nylorun/core/define";

const model: ModelAdapter = piModel();
void model;
const agent = Agent({ id: "test", name: "Test" }).build();
// @ts-expect-error Definitions do not execute themselves.
agent.run();
const client = createClient({
  url: "http://127.0.0.1:8787",
  key: "server",
});
// Protocol 21: an agent is published as a version, and a session names it and owns its sandbox.
await client.agents.publish({ agent, runtime: { kind: "pod", network: { allowedHosts: [] } } });
const session = await client.createSession({ agent: "test", ownerUserId: "local", metadata: { user: "local" } });
await client.createSession({ agent: "test", ownerUserId: "local", from: { session: session.id, version: "latest" } });
await client.sandboxes.get(session.id);
// @ts-expect-error Protocol 21 removed workspaces: a session owns its sandbox.
await client.createSession({ agent: "test", ownerUserId: "local", workspace: "users/local/web" });
await client.createSession({ id: "web-1", agent: "test@1", ownerUserId: "local", info: { from: "types" } });
await client.createSession({ agent: "test", message: "Say hello.", metadata: { ticket: "1" } });
// @ts-expect-error Sessions name an agent: there is no inline sandbox.
await client.createSession({ agent: "test", ownerUserId: "local", sandbox: "virtual" });
// @ts-expect-error Sessions name an agent, not an Agent id and an Environment.
await client.createSession({ agentId: agent.manifest.id, ownerUserId: "local", environment: "users/local/web" });
// @ts-expect-error Agent manifests are agents in protocol 19: publish with client.agents.
void client.agentManifests;
await session.input("hello", { idempotencyKey: "input-1" });
await session.history();
await session.cancel({ idempotencyKey: "cancel-1" });
// Definitions are published, never served: tools are remote MCP servers the Runtime calls itself.
await client.agents.publish({
  agent: Agent({ id: "orders", name: "Orders" })
    .mcp({ orders: { type: "streamable-http", url: "https://orders.example.com/mcp" } })
    .build(),
});
await client.agents.publish({ agent, runtime: { kind: "pod" } }, { ifMatch: 0, requestId: "publish-1" });
await client.agents.plan({ agent });
// @ts-expect-error saveAgent was removed in protocol 16: publish an agent.
await client.saveAgent(agent);
// With no connection fields the client resolves the Project link (what the starter does).
const linked = await createClient();
await linked.agents.publish({ agent });
await linked.createSession({ agent: "test" });
// @ts-expect-error HTTP tools were removed: serve the tool from a remote MCP server.
void sdk.http;
// @ts-expect-error Action handlers were removed: the Runtime runs agents from their manifests alone.
void sdk.createActionHandler;
// @ts-expect-error Action sandboxes went with them.
void sdk.createActionSandbox;
// @ts-expect-error Executors were removed in protocol 3.
import("@nylorun/agents/executor");
void startEphemeralRuntime;
