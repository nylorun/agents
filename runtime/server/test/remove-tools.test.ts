/**
 * A message's `removeTools` (Host feature `remove-tools`): the Runtime takes the named tools out of
 * the version the session pinned when it opened, for that turn only. A publish moves no session:
 * the next turn still runs the pinned version.
 */
import { expect, it } from "vitest";
import { Agent } from "@nylorun/agents";
import { startTestTenant } from "./support/tenant.js";
import { deploy, manifestOf, openSession, saveManifest } from "./support/agents.js";
import type { ModelProvider } from "../src/core/provider.js";

const APP = "remove-tools-token-aaaaaaaaaaaa";
const headers = { authorization: `Bearer ${APP}`, "content-type": "application/json", "nylorun-protocol": "19" };
/** An agent used as a tool, `refund` or `lookup`. */
const subagent = (id: string, description = `${id[0]!.toUpperCase()}${id.slice(1)}s an order.`) =>
  Agent({ id, description }).instructions(`Answer about ${id}.`);

const bot = (instructions: string) =>
  Agent({ id: "bot", name: "bot" })
    .instructions(instructions)
    .subagents(subagent("refund"), subagent("lookup"))
    .build();

/** A model that answers `ok` and keeps the tools each call offered, and its input. */
function recording(seen: { tools: string[]; text: string }[]): ModelProvider {
  return async (effect) => {
    const request = effect.input as { tools?: { name: string }[] };
    seen.push({ tools: (request.tools ?? []).map((tool) => tool.name).sort(), text: JSON.stringify(effect.input) });
    return { output: [{ type: "text", text: "ok" }] };
  };
}

async function boot(modelProvider: ModelProvider) {
  return startTestTenant({ mode: "test", applicationKey: APP, vaultKek: null, modelProvider });
}
type Runtime = Awaited<ReturnType<typeof boot>>;

async function turn(runtime: Runtime, id: string, key: string, extra: Record<string, unknown> = {}) {
  const sent = await fetch(`${runtime.url}/v1/sessions/${id}/commands`, {
    method: "POST",
    headers,
    body: JSON.stringify({ type: "message", requestId: key, idempotencyKey: key, content: "go", ...extra }),
  });
  expect(sent.ok, await sent.clone().text()).toBe(true);
  let session: Record<string, any> = { status: "" };
  for (let attempt = 0; attempt < 400 && !["completed", "failed"].includes(session.status); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 25));
    session = (await (await fetch(`${runtime.url}/v1/sessions/${id}`, { headers })).json()) as Record<string, any>;
  }
  return session;
}

const toolNames = (seen: { tools: string[] }) => seen.tools.filter((name) => name === "refund" || name === "lookup");

it("takes removeTools out of the turn's manifest, on the version the session pinned", async () => {
  const seen: { tools: string[]; text: string }[] = [];
  const runtime = await boot(recording(seen));
  try {
    await deploy(runtime.url, headers, bot("Answer as version one."));
    expect((await openSession(runtime.url, headers, "s1", { agent: "bot", ownerUserId: "ada" })).ok).toBe(true);
    expect((await turn(runtime, "s1", "m1", { removeTools: ["refund", "not-a-tool"] })).status).toBe("completed");
    expect(toolNames(seen.at(-1)!)).toEqual(["lookup"]);
    // The next message names nothing: the turn has every tool again.
    expect((await turn(runtime, "s1", "m2")).status).toBe("completed");
    expect(toolNames(seen.at(-1)!)).toEqual(["lookup", "refund"]);

    // A publish moves no session: the next turn still runs version one.
    await saveManifest(runtime.url, headers, manifestOf(bot("Answer as version two.")));
    const after = await turn(runtime, "s1", "m3", { removeTools: ["refund"] });
    expect(after.status).toBe("completed");
    expect(after.agent).toMatchObject({ name: "bot", version: 1 });
    expect(seen.at(-1)!.text).toContain("Answer as version one.");
    expect(toolNames(seen.at(-1)!)).toEqual(["lookup"]);

    const items = (await (await fetch(`${runtime.url}/v1/sessions/s1/items`, { headers })).json()) as {
      items: { type: string; payload: any }[];
    };
    const messages = items.items.filter((item) => item.type === "command.message").map((item) => item.payload.removeTools);
    expect(messages).toEqual([["refund", "not-a-tool"], undefined, ["refund"]]);
  } finally {
    await runtime.close();
  }
});
