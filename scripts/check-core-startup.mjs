// Startup only: no sessions, commands, customer functions, or model requests. The Tenant lives
// in Postgres: NYLORUN_DATABASE_URL, or the runtime test stack's database
// (npm run test:stack:up -w @nylorun/runtime).
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEphemeralRuntime } from "@nylorun/runtime/core";
import { Agent, createClient } from "@nylorun/agents";

const agent = Agent({ id: "startup-only", name: "Startup import check" }).build();
const database =
  process.env.NYLORUN_DATABASE_URL ?? "postgres://nylorun:nylorun@127.0.0.1:55432/nylorun";
const hostRoot = await mkdtemp(join(tmpdir(), "nylorun-core-startup-"));
let runtime;
try {
  runtime = await startEphemeralRuntime({
    hostRoot,
    applicationKey: "startup-server-key-onlyyyy",
    baseline: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
    },
    retainRoot: true,
    database,
  });
  const client = createClient({
    url: runtime.url,
    key: runtime.applicationKey,
    tenant: runtime.tenantId,
  });
  // Publishes an agent (the Runtime runs no code of the app's), opens a session on it and reads
  // both back.
  await client.agents.publish({ agent }, { requestId: "startup-only" });
  await client.createSession({ id: agent.id, agent: agent.id });
  assert.ok(
    (await client.agents.list()).some((published) => published.name === agent.id),
    "the published agent is listed",
  );
  assert.ok(
    (await client.sandboxes.get(agent.id)).kind === "none",
    "the session's sandbox is read",
  );
  console.log("/v1/agents published and a session opened with its sandbox read", agent.id);
} finally {
  await runtime?.close();
  await rm(hostRoot, { recursive: true, force: true });
}
console.log("Agent published, session opened and ephemeral Runtime shut down cleanly. No functionality checks run.");
