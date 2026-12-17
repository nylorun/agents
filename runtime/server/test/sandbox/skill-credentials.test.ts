/**
 * Credentials for skills in a session's secrets (protocol 21: its sandbox's vault),
 * through the Runtime against an in-memory sandboxes service: a second secret for a host is
 * refused at write, and another owner's session has a sandbox and secrets of its own; a pod
 * turn's commands see each `environment_secret` as `nylorun_managed` and each
 * `environment_variable` as its value; the vault releases the real header only for a bound host,
 * read afresh after a rotation. With an outside credential provider, the variables it names
 * for the session's owner are set to the value it gives (a stand-in or a plain value), never
 * over the vault's own; the variables it names for the session, those it can't use included,
 * are set to the stand-in, never over one already set. A running sandbox whose keyed hosts change
 * (a vault given to its session) gets them at the next turn start in place, without a restart.
 * egress-gate's use of the
 * release is `gates/egress-credentials`, and of the provider `gates/egress-provider`.
 */
import { providerModelGate } from "../../src/gates/provider-gate.js";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Agent } from "@nylorun/core/define";
import type { ModelProvider } from "../../src/core/provider.js";
import { localBackend } from "../../src/adapters/sandbox/local.js";
import { startHarnessListener, type HarnessListener } from "../../src/harness-api/ws-server.js";
import { podHost } from "../../src/harness/pod.js";
import { startHarnessService, type HarnessService } from "../../src/harness/service.js";
import { podName } from "../../src/sandbox/pods/name.js";
import { VaultService } from "../../src/vault/service.js";
import { fakeSandboxes, type FakeSandboxes } from "../../src/testing/fake-sandboxes.js";
import { withTestSessionStore } from "../support/store.js";
import { startTestTenant } from "../support/tenant.js";
import { manifestOf, saveManifest } from "../support/agents.js";
import type { CredentialProvider } from "../../src/gates/credential-provider.js";

const APP = "skill-credentials-app-key-aaaaaaaaaa";
const KEK = Buffer.alloc(32, 5).toString("base64");
const SECRET = "ghp_real_secret_value_6c1d";
const ROTATED = "ghp_rotated_secret_value_93ea";

let runtime: Awaited<ReturnType<typeof startTestTenant>>;
let fake: FakeSandboxes;
let listener: HarnessListener;
let tenantId: string;
/** Ada's session, on the pod agent, and its sandbox's id. */
const SESSION = "creds-ada";
let ENV: string;

/** One bash call per turn that prints what a skill's CLI would read, then a text answer. */
const podModel: ModelProvider = async (effect) => {
  const prompt = (effect.input as { prompt?: { kind?: string }[] }).prompt ?? [];
  if (prompt.at(-1)?.kind === "tool-result") return { output: [{ type: "text", text: "done" }] };
  return {
    output: [{ type: "tool-call", id: `call-${effect.turnId}`, name: "bash", args: { command: 'echo "$GH_TOKEN $REGION $VERCEL_TOKEN $STRIPE_API_KEY $VERCEL_TEAM $SESSION_TOKEN $NPM_TOKEN" > env.txt' } }],
  };
};
const coreModel: ModelProvider = async () => ({ output: [{ type: "text", text: "core" }] });

/**
 * The outside credential provider: it names VERCEL_TOKEN (the stand-in), STRIPE_API_KEY
 * with a stand-in of its own and VERCEL_TEAM with a plain value, and REGION, which the
 * vault sets. For each session it names SESSION_TOKEN, and NPM_TOKEN, REGION and VERCEL_TEAM as
 * ones the session can't use.
 */
const providerAsks: { agentId: string; owner: string | undefined }[] = [];
let lateVault = false;
const sessionAsks: string[] = [];
const provider: CredentialProvider = {
  url: "http://provider.test",
  async sessionVariables(_tenantId, sessionId) {
    sessionAsks.push(sessionId);
    return {
      variables: [
        { name: "SESSION_TOKEN", hosts: ["api.session.test"], header: "Authorization" },
        // A vault given to the session after its sandbox started.
        ...(lateVault ? [{ name: "LATE_TOKEN", hosts: ["api.late.test"], header: "X-Late-Key" }] : []),
      ],
      unavailable: [
        { name: "NPM_TOKEN", hosts: ["registry.npmjs.org"], header: "Authorization", reason: "needs_value", vault: "team" },
        { name: "REGION", hosts: ["region.test"], header: "Authorization", reason: "none" },
        { name: "VERCEL_TEAM", hosts: ["api.vercel.com"], header: "Authorization", reason: "none" },
      ],
    };
  },
  async environment(agentId, owner) {
    providerAsks.push({ agentId, owner });
    return owner === "app:ada"
      ? [
          { name: "VERCEL_TOKEN", value: "nylorun_managed" },
          { name: "STRIPE_API_KEY", value: "sk_test_nylorun_managed" },
          { name: "VERCEL_TEAM", value: "team_ada" },
          { name: "REGION", value: "us-east-1" },
        ]
      : [];
  },
  // Answers sessions' credentials: their variables' hosts are keyed on the sandbox.
  sessionCredential: async () => ({ status: "none" }),
  hosts: async () => [],
  forwardUrl: (path) => new URL(`http://provider.test/v1/forward${path}`),
  forwardHeaders: () => ({}),
};

async function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const response = await fetch(`${runtime.url}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${path.startsWith("/v1/tenant") ? runtime.managementKey : APP}`,
      "content-type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  try {
    return { status: response.status, body: JSON.parse(text) };
  } catch {
    return { status: response.status, body: text };
  }
}

async function until<T>(what: string, read: () => Promise<T>, ok: (value: T) => boolean, ms = 30_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (ok(value)) return value;
    if (Date.now() > deadline) throw new Error(`${what}: ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function secret(name: string, body: Record<string, unknown>) {
  return call("PUT", `/v1/sessions/${SESSION}/secrets/${name}`, body);
}

const open = (id: string, owner: string) =>
  call("PUT", `/v1/sessions/${id}`, {
    requestId: `open-${id}`,
    agent: "bot",
    ownerUserId: owner,
  });

/** The vault as the gateway reads it, over the Tenant's database. */
const gateway = <T>(fn: (vault: VaultService) => Promise<T>) =>
  withTestSessionStore({ root: runtime.root, tenantId }, (store) =>
    fn(new VaultService({ store, kek: () => Buffer.from(KEK, "base64") })),
  );

beforeAll(async () => {
  fake = fakeSandboxes();
  runtime = await startTestTenant({
    applicationKey: APP,
    vaultKek: KEK,
    modelProvider: coreModel,
    pods: { client: fake, harnessImage: "nylorun-runtime:test" },
    credentialProvider: provider,
  });
  tenantId = runtime.handle.envelope.id;
  listener = await startHarnessListener({
    host: "127.0.0.1",
    port: 0,
    allowedHosts: [],
    attach: async () => (channel, peer) => runtime.handle.attachHarness!(channel, peer),
    hosts: async () => runtime.handle.hostAuthority?.(),
    logger: { info: () => undefined, warn: () => undefined },
  });
  const agent = Agent({ id: "bot", name: "Bot" }).instructions("Work in the sandbox.").build();
  await saveManifest(
    runtime.url,
    { authorization: `Bearer ${APP}`, "content-type": "application/json" },
    manifestOf(agent, { runtime: { kind: "pod" } }),
  );

  const opened = await until("opened", () => open(SESSION, "app:ada"), (reply) => reply.status !== 409);
  expect(opened.status, JSON.stringify(opened.body)).toBe(200);
  ENV = (await call("GET", `/v1/sessions/${SESSION}/sandbox`)).body.id;
  for (const [name, body] of [
    ["GH_TOKEN", { type: "environment_secret", value: SECRET, allowedHosts: ["api.github.com", "GitHub.com"] }],
    ["REGION", { type: "environment_variable", value: "eu-west-1" }],
  ] as const) {
    const written = await secret(name, body);
    expect(written.status, JSON.stringify(written.body)).toBe(200);
  }
});

afterAll(async () => {
  await listener?.close();
  await runtime?.close();
});

describe("credentials for skills", { timeout: 90_000 }, () => {
  it("lists a secret and a variable, never a value", async () => {
    const listed = (await call("GET", `/v1/sessions/${SESSION}/secrets`)).body;
    expect(JSON.stringify(listed)).not.toContain(SECRET);
    expect(JSON.stringify(listed)).not.toContain("eu-west-1");
    const byName = Object.fromEntries((listed.secrets as any[]).map((entry) => [entry.name, entry]));
    expect(byName.GH_TOKEN).toMatchObject({
      type: "environment_secret",
      binding: {
        allowedHosts: ["api.github.com", "github.com"],
        inject: { header: "Authorization", format: "Bearer {value}" },
      },
    });
    expect(byName.REGION).toEqual({ name: "REGION", type: "environment_variable", binding: {}, createdAt: expect.any(String) });
  });

  it("refuses a second secret bound to a host at write, and a variable is set once by its name", async () => {
    const refused = await secret("OTHER_TOKEN", { type: "environment_secret", value: "y", allowedHosts: ["github.com"] });
    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
    expect(refused.body).toMatchObject({ code: "credential_conflict", details: { host: "github.com", existing: "GH_TOKEN" } });
    // Another host is no conflict; the name is the variable, so it is set once.
    const other = await secret("BAO_KEY", {
      type: "environment_secret",
      value: "bao-secret",
      allowedHosts: ["api.bao.test"],
      inject: { header: "X-Api-Key", format: "{value}" },
    });
    expect(other.status, JSON.stringify(other.body)).toBe(200);
    expect((await call("DELETE", `/v1/sessions/${SESSION}/secrets/BAO_KEY`)).status).toBe(200);
    expect(((await call("GET", `/v1/sessions/${SESSION}/secrets`)).body.secrets as { name: string }[]).map((item) => item.name)).toEqual([
      "GH_TOKEN",
      "REGION",
    ]);
  });

  it("runs a pod turn with the sentinel and the variable; the gateway releases the header for a bound host only", async () => {
    // A session on the pod version gets a pod for its sandbox.
    const view = await until("the sandbox's pod", async () => (await call("GET", `/v1/sessions/${SESSION}/sandbox`)).body, (body) =>
      body.compute?.pod?.volumeGeneration !== undefined);
    const name = podName(tenantId, ENV, view.compute.pod.volumeGeneration);
    await until("the pod runs", async () => fake.podUid(name), (uid) => uid !== undefined);
    const workspace = await mkdtemp(join(tmpdir(), "nylorun-creds-ws-"));
    const harnessRoot = await mkdtemp(join(tmpdir(), "nylorun-creds-harness-"));
    const joinFile = join(harnessRoot, "join-token");
    await writeFile(joinFile, fake.joinToken(name)!);
    const host = podHost(
      { sandboxId: ENV, podUid: fake.podUid(name)!, joinFile, httpUrl: listener.url.replace(/^ws/, "http").replace(/\/nylorun.*$/, ""), blocked: [] },
      { info: () => undefined, warn: () => undefined },
    );
    let service: HarnessService | undefined;
    try {
      service = startHarnessService({
        url: listener.url,
        token: () => host.token(),
        paths: { sandboxes: join(harnessRoot, "sandboxes") },
        modelGate: providerModelGate(podModel),
        toolGate: {},
        sandboxBackends: [localBackend({ workspace, env: { PATH: process.env.PATH }, proxyEnv: () => host.proxyEnv() })],
        logger: { info: () => undefined, warn: () => undefined },
        name: "pod",
        backoff: { minMs: 50, maxMs: 200 },
      });
      await service.client.ready;
      const sent = await call("POST", "/v1/sessions/creds-ada/commands", { type: "message", requestId: "m1", idempotencyKey: "m1", content: "go" });
      expect(sent.status, JSON.stringify(sent.body)).toBe(200);
      const done = await until("settles", async () => (await call("GET", "/v1/sessions/creds-ada")).body, (body) =>
        ["completed", "failed", "cancelled"].includes(body.status), 60_000);
      expect(done.status).toBe("completed");
      // The vault's secret and variable, and the provider's variables as the stand-in, its own
      // stand-in and a plain value, never over the vault's REGION; the session's variable and the
      // one it can't use as the stand-in, never over REGION or VERCEL_TEAM.
      expect(await readFile(join(workspace, "env.txt"), "utf8")).toBe(
        "nylorun_managed eu-west-1 nylorun_managed sk_test_nylorun_managed team_ada nylorun_managed nylorun_managed\n",
      );
      expect(providerAsks).toContainEqual({ agentId: ENV, owner: "app:ada" });
      expect(sessionAsks).toContain("creds-ada");
      const history = await call("GET", "/v1/sessions/creds-ada/history");
      expect(JSON.stringify(history.body)).not.toContain(SECRET);
    } finally {
      host.stop();
      await service?.stop(1_000);
      await rm(workspace, { recursive: true, force: true });
      await rm(harnessRoot, { recursive: true, force: true });
    }

    // What egress-gate reads: the header for a bound host, by any case of its name; nothing elsewhere.
    const credentialId = await withTestSessionStore({ root: runtime.root, tenantId }, (store) =>
      store.tx(async (t) => (await t.credentialByName((await t.vaultOfEnvironment(ENV))!.id, "GH_TOKEN"))!.id),
    );
    expect(await gateway((v) => v.releaseEnvironmentSecret({ environmentId: ENV, host: "API.github.com" }))).toEqual({
      status: "released",
      header: "Authorization",
      value: `Bearer ${SECRET}`,
      credentialId,
      name: "GH_TOKEN",
      source: "session",
    });
    expect(await gateway((v) => v.environmentSecretBound(ENV, "github.com"))).toBe(true);
    expect(await gateway((v) => v.environmentSecretBound(ENV, "gist.github.com"))).toBe(false);
    expect(await gateway((v) => v.releaseEnvironmentSecret({ environmentId: ENV, host: "example.com" }))).toEqual({ status: "none" });

    // A replaced value applies to the next release; the credential and its binding stay.
    const rotated = await secret("GH_TOKEN", { type: "environment_secret", value: ROTATED, allowedHosts: ["api.github.com", "github.com"] });
    expect(rotated.status, JSON.stringify(rotated.body)).toBe(200);
    expect(JSON.stringify(rotated.body)).not.toContain(ROTATED);
    expect(await gateway((v) => v.releaseEnvironmentSecret({ environmentId: ENV, host: "api.github.com" }))).toEqual({
      status: "released",
      header: "Authorization",
      value: `Bearer ${ROTATED}`,
      credentialId,
      name: "GH_TOKEN",
      source: "session",
    });

    // Another owner's session on the same agent has a sandbox of its own, with none of Ada's secrets.
    expect((await open("creds-bao", "app:bao")).status).toBe(200);
    const bao = (await call("GET", "/v1/sessions/creds-bao/sandbox")).body;
    expect(bao.id).not.toBe(ENV);
    expect((await call("GET", "/v1/sessions/creds-bao/secrets")).body.secrets).toEqual([]);
  });

  it("gives a running sandbox the hosts of a vault its session gets later, in place, at the next turn", async () => {
    const view = (await call("GET", `/v1/sessions/${SESSION}/sandbox`)).body;
    const name = podName(tenantId, ENV, view.compute.pod.volumeGeneration);
    const uid = await until("the pod runs", async () => fake.podUid(name), (value) => value !== undefined);
    const puts = () => fake.calls.filter((c) => c.method === "PUT" && c.name === name);
    const keysOnly = () => puts().filter((c) => c.spec?.keysOnly);
    const turn = async (key: string) => {
      const sent = await call("POST", `/v1/sessions/${SESSION}/commands`, { type: "message", requestId: key, idempotencyKey: key, content: "go" });
      expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    };
    const cancel = (key: string) =>
      call("POST", `/v1/sessions/${SESSION}/commands`, { type: "cancel", requestId: key, idempotencyKey: key });
    const idle = () =>
      until("settles", async () => (await call("GET", `/v1/sessions/${SESSION}`)).body, (body) =>
        ["completed", "failed", "cancelled", "idle"].includes(body.status), 60_000);

    lateVault = true;
    const before = keysOnly().length;
    await turn("late-1");
    const applied = await until("a keys-only apply", async () => keysOnly(), (list) => list.length > before);
    const hosts = applied.at(-1)!.spec!.keys!.hosts.map((h) => h.host);
    expect(hosts).toContain("api.late.test");
    // Unavailable variables' hosts are keyed whatever the network allows.
    expect(hosts).toEqual(expect.arrayContaining(["registry.npmjs.org", "region.test", "api.vercel.com"]));
    expect(applied.at(-1)!.spec!.mode).toBe("Running");
    // The same pod runs on: nothing restarted it.
    expect(fake.podUid(name)).toBe(uid);
    await cancel("late-1-cancel");
    await idle();

    // Keyed hosts unchanged: a turn start applies nothing.
    const settled = puts().length;
    await turn("late-2");
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(puts().length).toBe(settled);
    await cancel("late-2-cancel");
    await idle();
  });
});
