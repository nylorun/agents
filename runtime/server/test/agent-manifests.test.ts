/**
 * Agents (`/v1/agents/{name}`): versions published with `If-Match` and a dry-run plan by
 * section; the checks between the harness and runtime sections (`422 manifest_inconsistent`);
 * a delete refused while a session pins a version; and secret slots, written by value into the
 * workspace a session on the version runs in.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Agent } from "@nylorun/core/define";
import type { AgentManifestV8 } from "@nylorun/core/contracts";
import type { ModelProvider } from "../src/core/provider.js";
import { startTestTenant } from "./support/tenant.js";
import { manifestOf } from "./support/agents.js";

const APP = "manifests-app-key-aaaaaaaaaaaaaaaa";
const KEK = Buffer.alloc(32, 7).toString("base64");

interface Reply {
  status: number;
  body: any;
}

const model: ModelProvider = async () => ({ output: [{ type: "text", text: "ok" }] });
let runtime: Awaited<ReturnType<typeof startTestTenant>>;

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
  const response = await fetch(`${runtime.url}${path}`, {
    method,
    headers: { authorization: `Bearer ${APP}`, "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* empty */
  }
  return { status: response.status, body: parsed };
}

const manifests = (name: string, rest = "") => `/v1/agents/${name}${rest}`;
const workspaces = (id: string) => `/v1/workspaces/${encodeURIComponent(id)}`;
const bot = Agent({ id: "bot", name: "Bot" }).instructions("Work.").build();
/** A manifest named `name` running `bot` on a pod with `runtime`'s fields. */
const box = (name = "box", runtime: Record<string, unknown> = {}, top: Partial<AgentManifestV8> = {}): AgentManifestV8 => ({
  ...manifestOf(bot, { name, runtime: { kind: "pod", network: { allowedHosts: ["api.github.com"] }, ...runtime } as never }),
  ...top,
});

function open(id: string, agent: string, workspace?: string): Promise<Reply> {
  return call("PUT", `/v1/sessions/${id}`, {
    requestId: `open-${id}`,
    agent,
    ownerUserId: "app:ada",
    ...(workspace === undefined ? {} : { workspace }),
  });
}

beforeAll(async () => {
  runtime = await startTestTenant({
    applicationKey: APP,
    vaultKek: KEK,
    modelProvider: model,
  });
});

afterAll(async () => {
  await runtime?.close();
});

describe("saving", () => {
  it("saves versions, answers an unchanged save as it is, and lists them", async () => {
    const first = await call("PUT", manifests("box"), box());
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body).toMatchObject({
      unchanged: false,
      warnings: [],
      manifest: { name: "box", version: 1, savedBy: { actor: "application" }, agents: 0 },
    });
    expect(first.body.manifest.hash).toMatch(/^[0-9a-f]{64}$/);
    const again = await call("PUT", manifests("box"), box());
    expect(again.body).toMatchObject({ unchanged: true, manifest: { version: 1, hash: first.body.manifest.hash } });
    const second = await call("PUT", manifests("box"), box("box", {}, { description: "With a description" }));
    expect(second.body).toMatchObject({ unchanged: false, manifest: { version: 2 } });
    expect((await call("GET", manifests("box"))).body).toMatchObject({ version: 2, manifest: { description: "With a description" } });
    expect((await call("GET", manifests("box", "/versions/1"))).body.manifest.description).toBeUndefined();
    const versions = await call("GET", manifests("box", "/versions"));
    expect(versions.body).toMatchObject({ name: "box", latest: 2 });
    expect(versions.body.versions.map((v: { version: number }) => v.version)).toEqual([2, 1]);
    expect((await call("GET", "/v1/agents")).body.manifests.map((m: { name: string }) => m.name)).toContain("box");
    expect((await call("GET", manifests("box", "/versions/9"))).body).toMatchObject({ code: "agent_version_not_found" });
    expect((await call("GET", manifests("missing"))).status).toBe(404);
  });

  it("refuses a manifest whose name is not the path's, a version it does not know, or $schema", async () => {
    expect((await call("PUT", manifests("other"), box())).status).toBe(400);
    const version = await call("PUT", manifests("box"), { ...box(), manifestSchemaVersion: 7 });
    expect(version.status).toBe(400);
    expect(JSON.stringify(version.body)).toContain("nylorun migrate v8");
    expect((await call("PUT", manifests("box"), { ...box(), $schema: "x" })).status).toBe(400);
    // Definitions and environment manifests are gone.
    expect((await call("PUT", "/v1/environment-manifests/box", {})).status).toBe(404);
  });

  it("refuses a save over a version the saver has not read (If-Match)", async () => {
    expect((await call("PUT", manifests("gated"), box("gated"), { "if-match": "0" })).status).toBe(200);
    const stale = await call("PUT", manifests("gated"), box("gated", {}, { description: "x" }), { "if-match": "0" });
    expect(stale.status).toBe(412);
    expect(stale.body).toMatchObject({ code: "manifest_changed", details: { latest: 1 } });
    expect((await call("PUT", manifests("gated"), box("gated", {}, { description: "x" }), { "if-match": "1" })).body.manifest.version).toBe(2);
    expect((await call("PUT", manifests("fresh"), box("fresh"), { "if-match": "3" })).status).toBe(412);
  });

  it("plans a save with dryRun: changes by section, errors and warnings, moving nothing", async () => {
    await call("PUT", manifests("planned"), box("planned"));
    const next = box("planned", { network: { allowedHosts: ["api.github.com", "pypi.org"] }, image: "python:3.13-slim" });
    const instructed = { ...next, harness: { ...next.harness, instructions: ["Work harder."] } };
    const plan = await call("PUT", `${manifests("planned")}?dryRun=true`, instructed);
    expect(plan.status, JSON.stringify(plan.body)).toBe(200);
    expect(plan.body).toMatchObject({ name: "planned", from: 1, to: 2, unchanged: false, errors: [], behind: 0, moves: { now: 0, nextStart: 0, secrets: 0 } });
    expect(plan.body.changes.map((change: { section: string; path: string; op: string }) => `${change.section} ${change.path} ${change.op}`)).toEqual([
      "harness instructions replace",
      "runtime image add",
      "runtime network.allowedHosts replace",
    ]);
    expect(plan.body.warnings.map((warning: { code: string }) => warning.code)).toEqual(["image_tag"]);
    // Nothing was saved.
    expect((await call("GET", manifests("planned"))).body.version).toBe(1);
    const tooBig = box("planned", { resources: { cpus: 64 } });
    const refused = await call("PUT", `${manifests("planned")}?dryRun=true`, tooBig);
    expect(refused.body.errors.join(" ")).toContain("resources.cpus");
    expect((await call("PUT", manifests("planned"), tooBig)).status).toBe(400);
  });
});

describe("the checks between the sections", () => {
  it("refuses an MCP server whose credential is no declared slot, naming every gap in one 422", async () => {
    const manifest: AgentManifestV8 = {
      manifestSchemaVersion: 8,
      name: "linear",
      harness: {
        instructions: ["Triage."],
        mcpServers: {
          linear: { name: "linear", type: "streamable-http", url: "https://mcp.linear.app/mcp", credential: "LINEAR_KEY" },
        },
        skills: {
          notes: { name: "notes", description: "Takes notes", files: { "SKILL.md": `sha256:${"a".repeat(64)}` } },
        },
      },
      runtime: { kind: "none" },
    };
    const refused = await call("PUT", manifests("linear"), manifest);
    expect(refused.status, JSON.stringify(refused.body)).toBe(422);
    expect(refused.body).toMatchObject({
      code: "manifest_inconsistent",
      details: {
        gaps: [
          'harness.mcpServers.linear.credential "LINEAR_KEY" is not a secret slot in runtime.secrets',
          'harness.skills needs a sandbox; runtime.kind "none" has none',
        ],
      },
    });
    // The plan reports them as errors, first; nothing is saved.
    const plan = await call("PUT", `${manifests("linear")}?dryRun=true`, manifest);
    expect(plan.body.errors.slice(0, 2)).toEqual(refused.body.details.gaps);
    expect((await call("GET", manifests("linear"))).status).toBe(404);
    // A custom harness needs a pod with an image.
    const custom = await call("PUT", manifests("custom"), { ...box("custom"), harness: { id: "acme-loop" } });
    expect(custom.body.details.gaps).toEqual([`harness.id "acme-loop" needs runtime.image: a custom harness runs from its pod's image`]);
    const bare = await call("PUT", manifests("custom"), {
      ...manifestOf(bot, { name: "custom", runtime: { kind: "none" } }),
      harness: { id: "acme-loop" },
    });
    expect(bare.body.details.gaps).toEqual(['harness.id "acme-loop" needs runtime.kind "pod"; the runtime is "none"']);
  });

  it("saves the server once the slot is declared, bound to the server's URL", async () => {
    const saved = await call("PUT", manifests("linear-ok"), {
      manifestSchemaVersion: 8,
      name: "linear-ok",
      harness: {
        mcpServers: {
          linear: { name: "linear", type: "streamable-http", url: "https://mcp.linear.app/mcp", credential: "LINEAR_KEY" },
        },
      },
      runtime: { kind: "none", secrets: { LINEAR_KEY: { type: "bearer", url: "https://mcp.linear.app/mcp", required: true } } },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    // Without a runtime section, kind none: a session on it runs in a workspace with no sandbox.
    const bare = await call("PUT", manifests("bare"), { manifestSchemaVersion: 8, name: "bare", harness: { instructions: ["Hi."] } });
    expect(bare.status).toBe(200);
    const session = await open("bare-s1", "bare");
    expect(session.status, JSON.stringify(session.body)).toBe(200);
    const workspace = await call("GET", workspaces(session.body.workspace));
    expect(workspace.body).toMatchObject({ kind: "none", sandbox: null, compute: { state: "ready" } });
  });

  it("refuses schedule, at and webhook triggers, and selfWake", async () => {
    for (const [name, section, field] of [
      ["woken", { triggers: { daily: { schedule: "0 9 * * *", session: "s", prompt: "Wake." } } }, "runtime.triggers"],
      ["hooked", { triggers: { h: { webhook: "standard-webhooks", session: "s", prompt: "x" } } }, "runtime.triggers"],
      ["self", { selfWake: true }, "runtime.selfWake"],
    ] as const) {
      const saved = await call("PUT", manifests(name), box(name, section));
      expect(saved.status, JSON.stringify(saved.body)).toBe(400);
      expect(saved.body).toMatchObject({ code: "builtin_unavailable", details: { fields: [field] } });
    }
    const other = await call("PUT", manifests("github"), box("github", { triggers: { h: { webhook: "github", session: "s", prompt: "x" } } }));
    expect(other.status).toBe(400);
  });
});

describe("deleting", () => {
  it("refuses to delete an agent while a session pins one of its versions", async () => {
    await call("PUT", manifests("held"), box("held", {}, { runtime: { kind: "none" } }));
    expect((await open("held-s1", "held")).status).toBe(200);
    const refused = await call("DELETE", manifests("held"));
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: "agent_in_use", details: { sessions: 1 } });
    expect((await call("DELETE", "/v1/sessions/held-s1")).status).toBe(200);
    expect((await call("DELETE", manifests("held"))).body).toEqual({ name: "held", deleted: true });
    expect((await call("DELETE", manifests("held"))).body).toEqual({ name: "held", deleted: false });
  });
});

describe("secret slots", () => {
  it("takes a slot's value only, binds it from the slot, and refuses a name it does not declare", async () => {
    await call(
      "PUT",
      manifests("slotted"),
      box("slotted", {
        secrets: {
          GH_TOKEN: { type: "environment_secret", allowedHosts: ["api.github.com"], required: true, description: "Reads repos" },
          MODE: { type: "environment_variable" },
        },
      }),
    );
    // The workspace takes the slots of the version a session points its sandbox at.
    expect((await call("PUT", workspaces("slotted/one"), {})).status).toBe(200);
    const opened = await open("slotted-s1", "slotted", "slotted/one");
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    const written = await call("PUT", `${workspaces("slotted/one")}/secrets/GH_TOKEN`, { value: "ghp_example" });
    expect(written.status, JSON.stringify(written.body)).toBe(200);
    expect(written.body).toMatchObject({ name: "GH_TOKEN", type: "environment_secret", binding: { allowedHosts: ["api.github.com"] } });
    expect((await call("PUT", `${workspaces("slotted/one")}/secrets/MODE`, { value: "fast" })).status).toBe(200);
    const undeclared = await call("PUT", `${workspaces("slotted/one")}/secrets/OTHER`, { value: "x" });
    expect(undeclared.status).toBe(409);
    expect(undeclared.body).toMatchObject({ code: "secret_not_in_manifest", details: { declared: ["GH_TOKEN", "MODE"] } });
    // A full body is accepted only with the slot's own binding.
    expect(
      (await call("PUT", `${workspaces("slotted/one")}/secrets/GH_TOKEN`, {
        type: "environment_secret",
        value: "ghp_rotated",
        allowedHosts: ["api.github.com"],
      })).status,
    ).toBe(200);
    const widened = await call("PUT", `${workspaces("slotted/one")}/secrets/GH_TOKEN`, {
      type: "environment_secret",
      value: "ghp_rotated",
      allowedHosts: ["api.github.com", "evil.example.com"],
    });
    expect(widened.status).toBe(409);
    expect(widened.body.code).toBe("secret_not_in_manifest");
  });

  it("keeps typed writes in a workspace whose version declares no slots", async () => {
    expect((await call("PUT", workspaces("slotless/one"), {})).status).toBe(200);
    expect(
      (await call("PUT", `${workspaces("slotless/one")}/secrets/ANY`, { type: "environment_variable", value: "x" })).status,
    ).toBe(200);
  });
});
