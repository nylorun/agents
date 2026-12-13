import { expect, it } from "vitest";
import { Agent } from "@nylorun/core/define";
import { startTestTenant } from "./support/tenant.js";
import { deploy, openSession } from "./support/agents.js";
import type { ModelProvider } from "../src/core/provider.js";

const APP = "server-token-value-aaaaaaaa";
const serverHeaders = {
  authorization: `Bearer ${APP}`,
  "content-type": "application/json",
};

/** Loops declare no sandbox; sessions are opened on an Agent whose runtime section has one. */
const sandboxed = (id: string) => Agent({ id, name: id }).instructions("Work.").build();

async function boot(modelProvider?: ModelProvider) {
  return startTestTenant({
    mode: "test",
    applicationKey: APP,
    vaultKek: null,
    modelProvider:
      modelProvider ??
      (async () => ({ output: [{ type: "text", text: "ok" }] })),
  });
}

/** Opens session `id` on agent `agent` for `ownerUserId`, with its own sandbox. */
const open = (runtime: { url: string }, id: string, agent: string, ownerUserId = "ada") =>
  openSession(runtime.url, serverHeaders, id, { agent, ownerUserId });

const sandboxCall = (runtime: { url: string }, id: string, tool: string, body: unknown) =>
  fetch(`${runtime.url}/v1/sessions/${id}/sandbox/${tool}`, {
    method: "POST",
    headers: serverHeaders,
    body: JSON.stringify(body),
  });

it("runs session sandbox tools in the session's own sandbox, apart from another session's", async () => {
  const runtime = await boot();
  try {
    await deploy(runtime.url, serverHeaders, sandboxed("owner"), { runtime: { kind: "pod" } });

    const ownerSession = await open(runtime, "wf-1", "owner");
    expect(ownerSession.ok, await ownerSession.clone().text()).toBe(true);

    const other = await open(runtime, "agent-1", "owner");
    expect(other.ok, await other.clone().text()).toBe(true);
    const view = (await other.json()) as Record<string, unknown>;
    expect(view).toMatchObject({ agent: { name: "owner", version: 1 } });

    const write = await fetch(`${runtime.url}/v1/sessions/wf-1/sandbox/write`, {
      method: "POST",
      headers: serverHeaders,
      body: JSON.stringify({
        path: "shared.txt",
        content: "from-owner",
      }),
    });
    expect(write.ok, await write.clone().text()).toBe(true);

    const read = await sandboxCall(runtime, "wf-1", "read", { path: "shared.txt" });
    expect(read.ok, await read.clone().text()).toBe(true);
    const body = (await read.json()) as {
      kind: string;
      output: string;
    };
    expect(body.kind).toBe("completed");
    expect(body.output).toContain("from-owner");
    // The other session's sandbox has its own disk.
    expect(await (await sandboxCall(runtime, "agent-1", "read", { path: "shared.txt" })).text()).toContain("sandbox.not_found");
  } finally {
    await runtime.close();
  }
});

it("refuses session sandbox tools while an agent turn is active", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const runtime = await boot(async () => {
    await gate;
    return { output: [{ type: "text", text: "done" }] };
  });
  try {
    await deploy(runtime.url, serverHeaders, sandboxed("owner"), { runtime: { kind: "pod" } });
    const opened = await open(runtime, "s1", "owner");
    expect(opened.ok, await opened.clone().text()).toBe(true);
    const message = await fetch(`${runtime.url}/v1/sessions/s1/commands`, {
      method: "POST",
      headers: serverHeaders,
      body: JSON.stringify({
        type: "message",
        requestId: "m1",
        idempotencyKey: "m1",
        content: "go",
      }),
    });
    expect(message.ok).toBe(true);

    for (let i = 0; i < 40; i++) {
      const session = (await (
        await fetch(`${runtime.url}/v1/sessions/s1`, { headers: serverHeaders })
      ).json()) as { activeTurnId: string | null };
      if (session.activeTurnId) break;
      await new Promise((r) => setTimeout(r, 25));
    }

    const refused = await fetch(`${runtime.url}/v1/sessions/s1/sandbox/bash`, {
      method: "POST",
      headers: serverHeaders,
      body: JSON.stringify({ command: "echo hi" }),
    });
    expect(refused.status).toBe(409);
    release();
  } finally {
    release();
    await runtime.close();
  }
});

it("refuses sandbox tools to a session without a sandbox", async () => {
  const runtime = await boot();
  try {
    // Kind none: without a runtime section, or one that says so.
    await deploy(runtime.url, serverHeaders, sandboxed("other"));
    await deploy(runtime.url, serverHeaders, sandboxed("other"), { name: "plain", runtime: { kind: "none" } });

    // A session with no sandbox has no sandbox tools: an agent version of kind none.
    expect((await open(runtime, "bare", "other")).ok).toBe(true);
    expect((await open(runtime, "plain", "plain")).ok).toBe(true);
    for (const id of ["bare", "plain"]) {
      const refused = await fetch(`${runtime.url}/v1/sessions/${id}/sandbox/bash`, {
        method: "POST",
        headers: serverHeaders,
        body: JSON.stringify({ command: "echo hi" }),
      });
      expect(refused.status, id).toBe(404);
      expect(await refused.text()).toContain("Session has no sandbox");
    }
  } finally {
    await runtime.close();
  }
});
