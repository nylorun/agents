/**
 * File artifacts (protocol 6): one streamed upload, list, Range downloads, capability links,
 * limits, `artifact.*` events, delete, a subject's reach, and an image named by a message part
 * reaching the model. Every test runs on the `fs` BlobStore; the S3 path is the conformance
 * suite's (`test/blob/`).
 */
import { afterEach, expect, it, vi } from "vitest";
import { Agent } from "@nylorun/core/define";
import { RUNTIME_LIMIT_DEFAULTS } from "@nylorun/core/contracts";
import { createClient } from "@nylorun/agents";
import { createFsBlobStore } from "../src/blob/index.js";
import { artifactFiles, FileUnavailableError } from "../src/artifacts/files.js";
import type { SessionStore } from "../src/store/types.js";
import { tenantPaths } from "../src/tenant/paths.js";
import type { ModelProvider } from "../src/core/provider.js";
import type { RuntimeSection } from "@nylorun/core/contracts";
import { startTestTenant } from "./support/tenant.js";
import { deploy, manifestOf, openSession as open, putAgent, writeManifest } from "./support/agents.js";

const APP = "artifact-test-application-key-aaaaaaaa";
const json = { authorization: `Bearer ${APP}`, "content-type": "application/json" };
const auth = { authorization: `Bearer ${APP}` };
const asAda = { ...auth, "nylorun-subject": "ada", "nylorun-scopes": "sessions:own" };
const asBob = { ...auth, "nylorun-subject": "bob", "nylorun-scopes": "sessions:own" };
/** A 1×1 PNG. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await Promise.all(closers.splice(0).map((close) => close()));
});

type Runtime = Awaited<ReturnType<typeof startTestTenant>>;

async function boot(options: Parameters<typeof startTestTenant>[0] = {}): Promise<Runtime> {
  const runtime = await startTestTenant({
    applicationKey: APP,
    ...options,
  });
  closers.push(() => runtime.close());
  return runtime;
}

/**
 * Opens session `id` for `owner`: on Agent `agent` (a sandbox's, of kind pod unless `section`
 * says otherwise, made from manifest `agent`), or on Agent `bot`, of kind none.
 */
async function openSession(
  runtime: Runtime,
  id: string,
  owner = "ada",
  agent?: string,
  section: RuntimeSection = { kind: "pod" },
): Promise<void> {
  const bot = Agent({ id: "bot", name: "Bot" }).instructions("Answer.").build();
  await deploy(runtime.url, json, bot, agent === undefined ? {} : { name: agent, runtime: section });
  const opened = await open(runtime.url, json, id, { agent: agent ?? "bot", ownerUserId: owner });
  expect(opened.ok, await opened.clone().text()).toBe(true);
}

function upload(
  runtime: Runtime,
  query: string,
  body: BodyInit,
  headers: Record<string, string> = auth,
  contentType = "text/plain",
) {
  return fetch(`${runtime.url}/v1/files?${query}`, {
    method: "POST",
    headers: { ...headers, "content-type": contentType },
    body,
    duplex: "half",
  } as RequestInit);
}

async function uploaded(response: Response) {
  expect(response.status, await response.clone().text()).toBe(201);
  return (await response.json()) as {
    artifact: { artifactId: string; latestVersion: number; sessionId?: string; name: string };
    version: { version: number; size: number; sha256: string; contentType: string };
  };
}

async function items(runtime: Runtime, sessionId: string) {
  const response = await fetch(`${runtime.url}/v1/sessions/${sessionId}/items`, { headers: auth });
  return ((await response.json()) as { items: { type: string; turnId: string | null; payload: any }[] })
    .items;
}

async function settle(runtime: Runtime, sessionId: string): Promise<string> {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const view = (await (
      await fetch(`${runtime.url}/v1/sessions/${sessionId}`, { headers: auth })
    ).json()) as { status: string };
    if (["completed", "failed", "cancelled", "uncertain"].includes(view.status)) return view.status;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("session did not settle");
}

/** A body that arrives in chunks, with no Content-Length. */
function streamOf(chunks: number, size: number): ReadableStream<Uint8Array> {
  let sent = 0;
  return new ReadableStream({
    pull(controller) {
      if (sent === chunks) return controller.close();
      sent += 1;
      controller.enqueue(new Uint8Array(size).fill(65 + sent));
    },
  });
}

it("uploads in one request, lists, downloads with Range, versions and deletes, with events", async () => {
  const runtime = await boot();
  await openSession(runtime, "s1");
  const text = "hello, artifacts: 0123456789";
  const first = await uploaded(await upload(runtime, "name=notes.txt&sessionId=s1&label=kind=notes", text));
  const id = first.artifact.artifactId;
  expect(id).toMatch(/^af_[0-9a-z]{26}$/);
  expect(first.version).toMatchObject({ version: 1, size: text.length, contentType: "text/plain" });

  // Listed by session and in all.
  const bySession = (await (
    await fetch(`${runtime.url}/v1/files?sessionId=s1`, { headers: auth })
  ).json()) as { artifacts: { artifactId: string; labels?: Record<string, string> }[] };
  expect(bySession.artifacts.map((item) => item.artifactId)).toEqual([id]);
  expect(bySession.artifacts[0]!.labels).toEqual({ kind: "notes" });

  // Whole, ranged, suffix and unsatisfiable downloads.
  const content = `${runtime.url}/v1/files/${id}/versions/latest/content`;
  const whole = await fetch(content, { headers: auth });
  expect(whole.status).toBe(200);
  expect(whole.headers.get("accept-ranges")).toBe("bytes");
  expect(whole.headers.get("etag")).toBe(`"${first.version.sha256}"`);
  expect(await whole.text()).toBe(text);
  const ranged = await fetch(content, { headers: { ...auth, range: "bytes=7-15" } });
  expect(ranged.status).toBe(206);
  expect(ranged.headers.get("content-range")).toBe(`bytes 7-15/${text.length}`);
  expect(ranged.headers.get("content-length")).toBe("9");
  expect(await ranged.text()).toBe(text.slice(7, 16));
  const suffix = await fetch(content, { headers: { ...auth, range: "bytes=-4" } });
  expect(suffix.status).toBe(206);
  expect(await suffix.text()).toBe("6789");
  const past = await fetch(content, { headers: { ...auth, range: `bytes=${text.length}-` } });
  expect(past.status).toBe(416);
  expect(past.headers.get("content-range")).toBe(`bytes */${text.length}`);

  // A second version.
  const second = await uploaded(
    await fetch(`${runtime.url}/v1/files/${id}/versions`, {
      method: "POST",
      headers: { ...auth, "content-type": "text/markdown" },
      body: "# v2",
    }),
  );
  expect(second.version).toMatchObject({ version: 2, contentType: "text/markdown" });
  const view = (await (await fetch(`${runtime.url}/v1/files/${id}`, { headers: auth })).json()) as {
    latestVersion: number;
    versions: { version: number }[];
  };
  expect(view.latestVersion).toBe(2);
  expect(view.versions.map((item) => item.version)).toEqual([1, 2]);
  expect(await (await fetch(`${runtime.url}/v1/files/${id}/versions/1/content`, { headers: auth })).text()).toBe(text);

  // Delete: rows, bytes and links go; history keeps what happened.
  const deleted = await fetch(`${runtime.url}/v1/files/${id}`, { method: "DELETE", headers: auth });
  expect(await deleted.json()).toEqual({ artifactId: id, deleted: true });
  expect((await fetch(`${runtime.url}/v1/files/${id}`, { headers: auth })).status).toBe(404);
  const blobs = createFsBlobStore({ root: tenantPaths(runtime.root).blobs });
  const left: string[] = [];
  for await (const entry of blobs.list("artifacts/")) left.push(entry.key);
  expect(left).toEqual([]);

  const history = await items(runtime, "s1");
  const events = history.filter((item) => item.type.startsWith("file."));
  expect(events.map((item) => item.type)).toEqual([
    "file.created",
    "file.version_created",
    "file.deleted",
  ]);
  expect(events[0]!.payload).toMatchObject({
    artifactId: id,
    kind: "file",
    name: "notes.txt",
    version: 1,
    size: text.length,
    sha256: first.version.sha256,
    source: "upload",
  });
});

it("opens a capability link with no credential, with Range, until it expires; a tampered one is a 404", async () => {
  const runtime = await boot();
  await openSession(runtime, "s1");
  const { artifact } = await uploaded(await upload(runtime, "name=a.bin&sessionId=s1", "0123456789", auth, "application/octet-stream"));
  const minted = await fetch(`${runtime.url}/v1/files/${artifact.artifactId}/links`, {
    method: "POST",
    headers: json,
    body: JSON.stringify({ expiresIn: 60 }),
  });
  expect(minted.status, await minted.clone().text()).toBe(200);
  const link = (await minted.json()) as { path: string; version: number; expiresAt: string };
  expect(link.path).toMatch(/^\/v1\/file-links\/[\w-]+\.[\w-]+\.[\w-]+$/);
  expect(link.version).toBe(1);

  const opened = await fetch(`${runtime.url}${link.path}`);
  expect(opened.status).toBe(200);
  expect(await opened.text()).toBe("0123456789");
  const part = await fetch(`${runtime.url}${link.path}`, { headers: { range: "bytes=2-4" } });
  expect(part.status).toBe(206);
  expect(await part.text()).toBe("234");

  // Tampered: another signature byte.
  const token = link.path.split("/").at(-1)!;
  const flipped = token.slice(0, -2) + (token.at(-2) === "A" ? "B" : "A") + token.at(-1);
  expect((await fetch(`${runtime.url}/v1/file-links/${flipped}`)).status).toBe(404);
  expect((await fetch(`${runtime.url}/v1/file-links/not-a-token`)).status).toBe(404);

  // Expired: well past its 60 s and the clock tolerance.
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 10 * 60_000 });
  const expired = await fetch(`${runtime.url}${link.path}`);
  expect(expired.status).toBe(401);
  expect(((await expired.json()) as { code: string }).code).toBe("token_expired");
  vi.useRealTimers();

  // Deleted: the link opens nothing.
  await fetch(`${runtime.url}/v1/files/${artifact.artifactId}`, { method: "DELETE", headers: auth });
  expect((await fetch(`${runtime.url}${link.path}`)).status).toBe(404);
});

it("refuses a body past the per-file cap mid-stream and stores nothing; then the Tenant total", async () => {
  const runtime = await boot();
  await openSession(runtime, "s1");
  const limits = await fetch(`${runtime.url}/v1/tenant/files`, {
    method: "PUT",
    headers: { ...runtime.managementHeaders(), "content-type": "application/json" },
    body: JSON.stringify({ limits: { fileBytes: 1024, totalBytes: 1500 } }),
  });
  expect(await limits.json()).toEqual({ limits: { fileBytes: 1024, totalBytes: 1500 }, usedBytes: 0 });

  // 4 KiB in 512-byte chunks, no Content-Length: refused once it passes 1 KiB.
  const tooBig = await upload(runtime, "name=big.bin&sessionId=s1", streamOf(8, 512));
  expect(tooBig.status).toBe(413);
  expect(((await tooBig.json()) as { code: string }).code).toBe("limit_exceeded");
  // A declared length past the cap is refused before a byte is read.
  const declared = await upload(runtime, "name=big.bin&sessionId=s1", new Uint8Array(2048));
  expect(declared.status).toBe(413);
  const blobs = createFsBlobStore({ root: tenantPaths(runtime.root).blobs });
  const keys: string[] = [];
  for await (const entry of blobs.list("artifacts/")) keys.push(entry.key);
  expect(keys).toEqual([]);
  const listed = (await (await fetch(`${runtime.url}/v1/files`, { headers: auth })).json()) as {
    artifacts: unknown[];
  };
  expect(listed.artifacts).toEqual([]);

  // The Tenant total: 1000 fits, a second 1000 does not.
  await uploaded(await upload(runtime, "name=one.bin&sessionId=s1", new Uint8Array(1000)));
  const full = await upload(runtime, "name=two.bin&sessionId=s1", streamOf(2, 500));
  expect(full.status).toBe(413);
  const view = (await (await fetch(`${runtime.url}/v1/tenant/files`, { headers: runtime.managementHeaders() })).json()) as {
    usedBytes: number;
  };
  expect(view.usedBytes).toBe(1000);
});

it("holds a sandbox's artifacts to its version's limits, within the Tenant's", async () => {
  const runtime = await boot();
  const bot = Agent({ id: "bot", name: "Bot" }).instructions("Answer.").build();
  const save = (name: string, limits: RuntimeSection["limits"]) =>
    writeManifest(runtime.url, json, manifestOf(bot, { name, runtime: { kind: "pod", limits } }));
  // Above the Tenant's own limit (100 MiB per file by default): refused when it is saved.
  const above = await save("big", { artifacts: { fileBytes: 200 * 1024 * 1024 } });
  expect(above.status).toBe(400);
  expect(JSON.stringify(above.body)).toContain(
    "limits.artifacts.fileBytes asks for 209715200 bytes; this Tenant allows at most 104857600.",
  );
  expect((await save("small", { artifacts: { fileBytes: 600, totalBytes: 1000 } })).status).toBe(200);
  await putAgent(runtime.url, json, "small", {} as never);
  // The session's sandbox takes the limits of the version the session runs.
  expect((await open(runtime.url, json, "s1", { agent: "small", ownerUserId: "ada" })).ok).toBe(true);
  const small = (await (await fetch(`${runtime.url}/v1/sessions/s1/sandbox`, { headers: json })).json()) as { limits: unknown };
  expect(small.limits).toEqual({
    artifacts: { fileBytes: 600, totalBytes: 1000 },
    skills: { totalBytes: 2 * 1024 ** 3 },
    disk: {
      versionBytes: RUNTIME_LIMIT_DEFAULTS.diskVersionBytes,
      versionEntries: RUNTIME_LIMIT_DEFAULTS.diskVersionEntries,
    },
  });
  await openSession(runtime, "s2", "ada", "plain");
  await openSession(runtime, "s3");

  // Past the sandbox's file limit, then its total: 600 and 400 fit, one more byte does not.
  const big = await upload(runtime, "name=a.bin&sessionId=s1", new Uint8Array(601));
  expect(big.status).toBe(413);
  expect(await big.json()).toMatchObject({ code: "limit_exceeded", details: { limitBytes: 600 } });
  await uploaded(await upload(runtime, "name=a.bin&sessionId=s1", new Uint8Array(600)));
  await uploaded(await upload(runtime, "name=b.bin&sessionId=s1", streamOf(2, 200)));
  const full = await upload(runtime, "name=c.bin&sessionId=s1", new Uint8Array(1));
  expect(full.status).toBe(413);
  expect(await full.json()).toMatchObject({
    message: expect.stringMatching(/^Sandbox sbx_\w+'s artifacts hold 1000 of 1000 bytes; delete some first$/),
    details: { limitBytes: 1000 },
  });

  // Another session's sandbox, one of kind none and the Tenant's own artifacts: the Tenant's limits.
  await uploaded(await upload(runtime, "name=d.bin&sessionId=s2", new Uint8Array(601)));
  await uploaded(await upload(runtime, "name=e.bin&sessionId=s3", new Uint8Array(601)));
  await uploaded(await upload(runtime, "name=f.bin", new Uint8Array(601)));

  // A Tenant that lowers its limit lowers it for every sandbox, whatever its version says.
  await fetch(`${runtime.url}/v1/tenant/files`, {
    method: "PUT",
    headers: { ...runtime.managementHeaders(), "content-type": "application/json" },
    body: JSON.stringify({ limits: { fileBytes: 100 } }),
  });
  const viewed = (await (await fetch(`${runtime.url}/v1/sessions/s1/sandbox`, { headers: auth })).json()) as {
    limits: unknown;
    recipe: { limits?: unknown };
  };
  expect(viewed.limits).toMatchObject({ artifacts: { fileBytes: 100, totalBytes: 1000 }, skills: { totalBytes: 2 * 1024 ** 3 } });
  expect(viewed.recipe.limits).toEqual({ artifacts: { fileBytes: 600, totalBytes: 1000 } });
  expect((await upload(runtime, "name=g.bin&sessionId=s2", new Uint8Array(101))).status).toBe(413);
});

it("lets a person reach only the artifacts of their own sessions", async () => {
  const runtime = await boot();
  await openSession(runtime, "ada-1", "ada");
  await openSession(runtime, "bob-1", "bob");
  const mine = await uploaded(await upload(runtime, "name=a.txt&sessionId=ada-1", "ada's", asAda));
  // Not in another person's session, and not Tenant-wide.
  expect((await upload(runtime, "name=x.txt&sessionId=bob-1", "x", asAda)).status).toBe(404);
  expect((await upload(runtime, "name=x.txt", "x", asAda)).status).toBe(400);
  // A Tenant-wide artifact an application made.
  const shared = await uploaded(await upload(runtime, "name=t.txt", "tenant"));
  expect(shared.artifact.sessionId).toBeUndefined();

  const id = mine.artifact.artifactId;
  const content = `${runtime.url}/v1/files/${id}/versions/1/content`;
  expect(await (await fetch(content, { headers: asAda })).text()).toBe("ada's");
  expect((await fetch(content, { headers: asBob })).status).toBe(404);
  expect((await fetch(`${runtime.url}/v1/files/${id}`, { headers: asBob })).status).toBe(404);
  expect(
    (await fetch(`${runtime.url}/v1/files/${shared.artifact.artifactId}`, { headers: asAda })).status,
  ).toBe(404);
  const adas = (await (await fetch(`${runtime.url}/v1/files`, { headers: asAda })).json()) as {
    artifacts: { artifactId: string }[];
  };
  expect(adas.artifacts.map((item) => item.artifactId)).toEqual([id]);
  const bobs = (await (await fetch(`${runtime.url}/v1/files`, { headers: asBob })).json()) as {
    artifacts: unknown[];
  };
  expect(bobs.artifacts).toEqual([]);
  expect((await fetch(`${runtime.url}/v1/files/${id}`, { method: "DELETE", headers: asBob })).status).toBe(404);
});

const PROVIDER = "https://models.artifact-test.invalid/v1";
const realFetch = globalThis.fetch;

for (const gate of ["in-process", "http"] as const)
  it(`sends an image a message part names to the model (${gate} gate)`, async () => {
    if (gate === "http") vi.stubEnv("NYLORUN_TEST_MODEL_GATE", "http");
    const requests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        if (!url.startsWith(PROVIDER)) return realFetch(input, init);
        requests.push(String(init?.body));
        const chunk = (delta: unknown, finish: string | null) =>
          `data: ${JSON.stringify({ id: "r", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
        return new Response(
          `${chunk({ role: "assistant", content: "A tiny image." }, null)}${chunk({}, "stop")}data: [DONE]\n\n`,
          { headers: { "content-type": "text/event-stream" } },
        );
      }),
    );
    const runtime = await boot({ useHostModel: true, modelCall: { retryBaseDelayMs: 1 } });
    const configured = await realFetch(`${runtime.url}/v1/tenant/model`, {
      method: "PUT",
      headers: { ...runtime.managementHeaders(), "content-type": "application/json" },
      body: JSON.stringify({
        requestId: "model-1",
        idempotencyKey: "model-1",
        provider: "custom",
        model: "vision-model",
        baseUrl: PROVIDER,
        settings: { inputs: ["image"] },
        auth: { type: "api_key", key: "artifact-test-provider-key" },
      }),
    });
    expect(configured.status, await configured.clone().text()).toBe(200);
    await openSession(runtime, "s1");
    const { artifact } = await uploaded(await upload(runtime, "name=room.png&sessionId=s1", PNG, auth, "image/png"));
    const sent = await realFetch(`${runtime.url}/v1/sessions/s1/commands`, {
      method: "POST",
      headers: json,
      body: JSON.stringify({
        type: "message",
        requestId: "m1",
        idempotencyKey: "m1",
        parts: [
          { type: "text", text: "What is in this picture?" },
          { type: "file", artifactId: artifact.artifactId },
        ],
      }),
    });
    expect(sent.status, await sent.clone().text()).toBe(200);
    expect(await settle(runtime, "s1")).toBe("completed");
    expect(requests).toHaveLength(1);
    expect(requests[0]).toContain(`data:image/png;base64,${PNG.toString("base64")}`);
    expect(requests[0]).toContain("What is in this picture?");
    // The record holds the reference, never the bytes.
    const history = await items(runtime, "s1");
    const message = history.find((item) => item.type === "message.user");
    expect(message?.payload.parts).toEqual([
      { type: "text", text: "What is in this picture?" },
      { type: "file", artifactId: artifact.artifactId },
    ]);
    expect(JSON.stringify(history)).not.toContain(PNG.toString("base64"));

    // Warm turns keep earlier turns' inline files intact so earlier prompt prefixes stay cacheable.
    const next = await realFetch(`${runtime.url}/v1/sessions/s1/commands`, {
      method: "POST",
      headers: json,
      body: JSON.stringify({ type: "message", requestId: "m2", idempotencyKey: "m2", content: "And now?" }),
    });
    expect(next.status, await next.clone().text()).toBe(200);
    expect(await settle(runtime, "s1")).toBe("completed");
    expect(requests).toHaveLength(2);
    expect(requests[1]).toContain(PNG.toString("base64"));
    expect(requests[1]).toContain(`[Input \\"room.png\\" · ${artifact.artifactId} v1 · read_input to view]`);

    // Any file is accepted (protocol 15): the harness reads text into the call, and writes a
    // note for a file the model does not read. The gate is sent neither as a media part.
    const { artifact: pdf } = await uploaded(
      await upload(runtime, "name=spec.pdf&sessionId=s1", "%PDF-1.4", auth, "application/pdf"),
    );
    const { artifact: zip } = await uploaded(
      await upload(runtime, "name=bundle.zip&sessionId=s1", "PK", auth, "application/zip"),
    );
    const { artifact: csv } = await uploaded(
      await upload(runtime, "name=data.csv&sessionId=s1", "a,b\n1,2", auth, "text/csv"),
    );
    const accepted = await realFetch(`${runtime.url}/v1/sessions/s1/commands`, {
      method: "POST",
      headers: json,
      body: JSON.stringify({
        type: "message",
        requestId: "m3",
        idempotencyKey: "m3",
        parts: [
          { type: "text", text: "Read these." },
          { type: "file", artifactId: pdf.artifactId },
          { type: "file", artifactId: zip.artifactId },
          { type: "file", artifactId: csv.artifactId },
        ],
      }),
    });
    expect(accepted.status, await accepted.clone().text()).toBe(200);
    expect(await settle(runtime, "s1")).toBe("completed");
    expect(requests).toHaveLength(3);
    expect(requests[2]).toContain('(File \\"spec.pdf\\", application/pdf, is not shown: this model does not read PDFs.)');
    expect(requests[2]).toContain(
      '(File \\"bundle.zip\\", application/zip, is not shown: no model reads application/zip files.)',
    );
    expect(requests[2]).toContain('<file name=\\"data.csv\\" type=\\"text/csv\\">\\na,b\\n1,2\\n</file>');
    expect(requests[2]).not.toContain("%PDF");
    const store = (runtime.handle as unknown as { ctx: { store: SessionStore } }).ctx.store;
    const session = (await store.tx((t) => t.get("sessions", "s1"))) as { fileArtifacts?: string[] };
    expect(session.fileArtifacts).toEqual(
      expect.arrayContaining([artifact.artifactId, pdf.artifactId, zip.artifactId, csv.artifactId]),
    );
  });

it("works through the @nylorun/agents client: upload, list, Range, link, delete", async () => {
  // The client speaks protocol 19: an agent `bot`, and a session in its own workspace.
  const runtime = await boot();
  const client = createClient({ url: runtime.url, key: APP });
  await client.agents.publish({ agent: Agent({ id: "bot", name: "Bot" }).instructions("Answer.").build() });
  await client.createSession({ id: "s1", agent: "bot", ownerUserId: "ada" });
  const ada = client.as("ada");
  const { artifact } = await ada.artifacts.upload(new Blob(["from a client"], { type: "text/plain" }), {
    name: "client.txt",
    sessionId: "s1",
  });
  expect((await ada.artifacts.list({ sessionId: "s1" })).map((item) => item.name)).toEqual(["client.txt"]);
  const part = await ada.artifacts.download(artifact.artifactId, { range: { start: 5 } });
  expect(part.status).toBe(206);
  expect(await part.text()).toBe("a client");
  const link = await ada.artifacts.link(artifact.artifactId);
  expect(await (await fetch(link.url)).text()).toBe("from a client");
  await ada.artifacts.delete(artifact.artifactId);
  expect(await client.artifacts.list()).toEqual([]);
});

it("never skips the session check when model-gate reads a file", async () => {
  const runtime = await boot();
  await openSession(runtime, "s1");
  const { artifact } = await uploaded(await upload(runtime, "name=a.txt&sessionId=s1", "secret"));
  const files = (sessionId: string | undefined) =>
    artifactFiles({
      store: (runtime.handle as unknown as { ctx: { store: SessionStore } }).ctx.store,
      blobs: createFsBlobStore({ root: tenantPaths(runtime.root).blobs }),
      sessionId,
    })({ artifactId: artifact.artifactId, version: 1 });
  expect(new TextDecoder().decode((await files("s1")).bytes)).toBe("secret");
  await expect(files("s2")).rejects.toBeInstanceOf(FileUnavailableError);
  await expect(files(undefined)).rejects.toBeInstanceOf(FileUnavailableError);
  await expect(files("")).rejects.toBeInstanceOf(FileUnavailableError);
});

it("lets model-gate read a Tenant-wide file only once the session's messages named it", async () => {
  const runtime = await boot();
  await openSession(runtime, "s1");
  const { artifact } = await uploaded(await upload(runtime, "name=shared.txt", "tenant-wide"));
  const files = (sessionId: string) =>
    artifactFiles({
      store: (runtime.handle as unknown as { ctx: { store: SessionStore } }).ctx.store,
      blobs: createFsBlobStore({ root: tenantPaths(runtime.root).blobs }),
      sessionId,
    })({ artifactId: artifact.artifactId, version: 1 });
  await expect(files("s1")).rejects.toBeInstanceOf(FileUnavailableError);
  const sent = await fetch(`${runtime.url}/v1/sessions/s1/commands`, {
    method: "POST",
    headers: json,
    body: JSON.stringify({
      type: "message",
      requestId: "named",
      idempotencyKey: "named",
      parts: [{ type: "text", text: "Read this." }, { type: "file", artifactId: artifact.artifactId }],
    }),
  });
  expect(sent.status).toBeLessThan(300);
  expect(new TextDecoder().decode((await files("s1")).bytes)).toBe("tenant-wide");
  await openSession(runtime, "s2");
  await expect(files("s2")).rejects.toBeInstanceOf(FileUnavailableError);
});

it("refuses a file larger than the Tenant's modelFileBytes when model-gate reads it", async () => {
  const runtime = await boot();
  await openSession(runtime, "s1");
  const { artifact } = await uploaded(await upload(runtime, "name=a.txt&sessionId=s1", "secret"));
  const read = () =>
    artifactFiles({
      store: (runtime.handle as unknown as { ctx: { store: SessionStore } }).ctx.store,
      blobs: createFsBlobStore({ root: tenantPaths(runtime.root).blobs }),
      sessionId: "s1",
    })({ artifactId: artifact.artifactId, version: 1 });
  expect(new TextDecoder().decode((await read()).bytes)).toBe("secret");
  const lowered = await fetch(`${runtime.url}/v1/tenant/limits`, {
    method: "PUT",
    headers: { ...runtime.managementHeaders(), "content-type": "application/json" },
    body: JSON.stringify({ limits: { modelFileBytes: 4 } }),
  });
  expect(lowered.status).toBe(200);
  // Read where it is checked: the next read holds the file to the lowered limit.
  await expect(read()).rejects.toThrow("a model reads files of at most 4 bytes (the Runtime limit modelFileBytes)");
});

it("refuses a file part naming another session's artifact, or one that does not exist", async () => {
  const runtime = await boot();
  await openSession(runtime, "s1");
  await openSession(runtime, "s2");
  const { artifact } = await uploaded(await upload(runtime, "name=a.txt&sessionId=s2", "other"));
  const send = (artifactId: string) =>
    fetch(`${runtime.url}/v1/sessions/s1/commands`, {
      method: "POST",
      headers: json,
      body: JSON.stringify({
        type: "message",
        requestId: artifactId,
        idempotencyKey: artifactId,
        parts: [{ type: "file", artifactId }],
      }),
    });
  expect((await send(artifact.artifactId)).status).toBe(400);
  expect((await send("af_00000000000000000000000000")).status).toBe(404);
});

/** A model that runs `steps` tool calls in turn, then answers. */
function scripted(steps: { name: string; args: Record<string, unknown> }[], seen: unknown[]): ModelProvider {
  return async (effect) => {
    const prompt = (effect.input as { prompt?: { kind?: string; content?: unknown }[] }).prompt ?? [];
    const results = prompt.filter((item) => item.kind === "tool-result");
    seen.push(results.at(-1));
    const step = steps[results.length];
    if (!step) return { output: [{ type: "text", text: "done" }] };
    return { output: [{ type: "tool-call", id: `call-${results.length}`, name: step.name, args: step.args }] };
  };
}

it("shares a sandbox file and inline text as outputs from our engine (share_file)", async () => {
  const seen: unknown[] = [];
  const runtime = await boot({
    modelProvider: scripted(
      [
        // Octal escapes, which every sh's printf reads; 0xff is no UTF-8: the bytes stay as written.
        { name: "bash", args: { command: "printf 'PNG\\000\\001\\177\\377' > /workspace/chart.png" } },
        { name: "share_file", args: { paths: ["chart.png"], title: "The chart" } },
        { name: "share_file", args: { content: "# Report", name: "report.md" } },
        { name: "share_file", args: { paths: ["missing.txt"] } },
        // The same path again: a new version of the same output.
        { name: "bash", args: { command: "printf 'PNG2' > /workspace/chart.png" } },
        { name: "share_file", args: { paths: ["/workspace/chart.png"] } },
      ],
      seen,
    ),
  });
  await openSession(runtime, "s1", "ada", "env-s1");
  const sent = await fetch(`${runtime.url}/v1/sessions/s1/commands`, {
    method: "POST",
    headers: json,
    body: JSON.stringify({ type: "message", requestId: "m1", idempotencyKey: "m1", content: "Make a chart" }),
  });
  expect(sent.status, await sent.clone().text()).toBe(200);
  expect(await settle(runtime, "s1")).toBe("completed");

  const listed = (await (await fetch(`${runtime.url}/v1/files?sessionId=s1`, { headers: auth })).json()) as {
    artifacts: { artifactId: string; name: string; contentType: string }[];
  };
  // Newest first by last version: the chart's second version came last.
  expect(listed.artifacts.map((item) => [item.name, item.contentType, (item as { role?: string }).role])).toEqual([
    ["chart.png", "image/png", "output"],
    ["report.md", "text/markdown", "output"],
  ]);
  const chartView = (await (await fetch(`${runtime.url}/v1/files/${listed.artifacts[0]!.artifactId}`, { headers: auth })).json()) as {
    title?: string;
    latestVersion: number;
    versions: { version: number; path?: string; turnId?: string; callId?: string }[];
  };
  expect(chartView).toMatchObject({ title: "The chart", latestVersion: 2 });
  expect(chartView.versions.map((version) => version.path)).toEqual(["/workspace/chart.png", "/workspace/chart.png"]);
  expect(chartView.versions[0]).toMatchObject({ turnId: expect.any(String), callId: expect.any(String) });
  const outputs = (await (await fetch(`${runtime.url}/v1/files?sessionId=s1&role=output`, { headers: auth })).json()) as {
    artifacts: unknown[];
  };
  expect(outputs.artifacts).toHaveLength(2);
  const inputs = (await (await fetch(`${runtime.url}/v1/files?sessionId=s1&role=input`, { headers: auth })).json()) as {
    artifacts: unknown[];
  };
  expect(inputs.artifacts).toEqual([]);
  const chart = await fetch(
    `${runtime.url}/v1/files/${listed.artifacts[0]!.artifactId}/versions/1/content`,
    { headers: auth },
  );
  expect([...new Uint8Array(await chart.arrayBuffer())]).toEqual([0x50, 0x4e, 0x47, 0x00, 0x01, 0x7f, 0xff]);

  const history = await items(runtime, "s1");
  const created = history.filter((item) => item.type === "file.created");
  expect(created).toHaveLength(2);
  expect(created[0]!.payload).toMatchObject({
    name: "chart.png",
    source: "engine",
    role: "output",
    title: "The chart",
    path: "/workspace/chart.png",
    callId: expect.any(String),
  });
  expect(history.filter((item) => item.type === "file.version_created").map((item) => item.payload.version)).toEqual([2]);
  expect(created[0]!.turnId).toEqual(expect.any(String));
  // The missing file is a failed outcome the model sees, not a failed turn.
  const outcomes = history.filter((item) => item.type === "tool.completed" && item.payload.toolName === "share_file");
  expect(outcomes.map((item) => (item.payload.error ? item.payload.error.code : "ok"))).toEqual([
    "ok",
    "ok",
    "file.not_found",
    "ok",
  ]);
  // Our harness ran them over the artifact seam (protocol 15): kind harness, the call linked.
  expect(outcomes.map((item) => item.payload.kind)).toEqual(["harness", "harness", "harness", "harness"]);
  expect(created.map((item) => item.payload.callId)).toEqual(outcomes.slice(0, 2).map((item) => item.payload.callId));
});

it("mounts the session's inputs read-only at /workspace/inputs, named in the turn's input line (protocol 22)", async () => {
  const seen: unknown[] = [];
  const steps: { name: string; args: Record<string, unknown> }[] = [];
  const runtime = await boot({ modelProvider: scripted(steps, seen) });
  await openSession(runtime, "s1", "ada", "env-s1");
  const { artifact } = await uploaded(await upload(runtime, "name=data.csv&sessionId=s1", "a,b\n1,2\n", auth, "text/csv"));
  // A second input of the same name is mounted beside it, numbered.
  await uploaded(await upload(runtime, "name=data.csv&sessionId=s1", "c\n3\n", auth, "text/csv"));
  steps.push({ name: "bash", args: { command: "cat /workspace/inputs/data.csv '/workspace/inputs/data (2).csv'" } });
  const sent = await fetch(`${runtime.url}/v1/sessions/s1/commands`, {
    method: "POST",
    headers: json,
    body: JSON.stringify({ type: "message", requestId: "m1", idempotencyKey: "m1", content: "Use the data" }),
  });
  expect(sent.status, await sent.clone().text()).toBe(200);
  expect(await settle(runtime, "s1")).toBe("completed");
  const completed = (await items(runtime, "s1")).filter((item) => item.type === "tool.completed");
  expect(completed.map((item) => [item.payload.toolName, item.payload.kind])).toEqual([["bash", "sandbox"]]);
  expect(JSON.stringify(completed[0]!.payload.output)).toContain("1,2");
  expect(JSON.stringify(completed[0]!.payload.output)).toContain("c\\n3");
  const inputs = (await (await fetch(`${runtime.url}/v1/files?sessionId=s1&role=input`, { headers: auth })).json()) as {
    artifacts: { artifactId: string; role: string }[];
  };
  expect(inputs.artifacts.map((item) => item.role)).toEqual(["input", "input"]);
  expect(inputs.artifacts.map((item) => item.artifactId)).toContain(artifact.artifactId);
});

it("makes a Tenant upload given in a message the session's input, mounted at /workspace/inputs (protocol 22)", async () => {
  const seen: unknown[] = [];
  const steps: { name: string; args: Record<string, unknown> }[] = [];
  const runtime = await boot({ modelProvider: scripted(steps, seen) });
  await openSession(runtime, "s1", "ada", "env-s1");
  await openSession(runtime, "s2", "ada", "env-s2");
  // Uploaded with no session: the Tenant's, until a message gives it to one.
  const { artifact } = await uploaded(await upload(runtime, "name=brief.txt", "the brief\n", auth, "text/plain"));
  steps.push({ name: "bash", args: { command: "cat /workspace/inputs/brief.txt" } });
  const send = (session: string, id: string) =>
    fetch(`${runtime.url}/v1/sessions/${session}/commands`, {
      method: "POST",
      headers: json,
      body: JSON.stringify({
        type: "message",
        requestId: id,
        idempotencyKey: id,
        parts: [{ type: "text", text: "Read it" }, { type: "file", artifactId: artifact.artifactId }],
      }),
    });
  const sent = await send("s1", "m1");
  expect(sent.status, await sent.clone().text()).toBe(200);
  expect(await settle(runtime, "s1")).toBe("completed");
  const completed = (await items(runtime, "s1")).filter((item) => item.type === "tool.completed");
  expect(JSON.stringify(completed[0]!.payload.output)).toContain("the brief");
  const listed = async (session: string) =>
    ((await (await fetch(`${runtime.url}/v1/files?sessionId=${session}&role=input`, { headers: auth })).json()) as {
      artifacts: { artifactId: string }[];
    }).artifacts.map((item) => item.artifactId);
  expect(await listed("s1")).toEqual([artifact.artifactId]);
  // The first session to get it keeps it: another session is refused it, as any session's file.
  const other = await send("s2", "m2");
  expect(other.status).toBe(400);
  expect(await other.text()).toContain("belongs to another session");
  expect(await listed("s2")).toEqual([]);
});

it("keeps uploaded text files inline across warm turns and collapses them after cold cache expiry", async () => {
  let virtualNowMs = Date.UTC(2026, 11, 13, 10, 0, 0);
  const prompts: unknown[] = [];
  const runtime = await boot({
    turnClock: () => virtualNowMs,
    modelProvider: async (effect) => {
      const call = effect.input as { prompt?: unknown };
      prompts.push(call.prompt);
      return { output: [{ type: "text", text: "ok" }] };
    },
  });
  await openSession(runtime, "s1", "ada", "env-s1");
  const { artifact } = await uploaded(
    await upload(runtime, "name=notes.txt&sessionId=s1", "COLD_GC_MARKER\n".repeat(40)),
  );
  const send = async (id: string, content: unknown) => {
    const res = await fetch(`${runtime.url}/v1/sessions/s1/commands`, {
      method: "POST",
      headers: json,
      body: JSON.stringify({ type: "message", requestId: id, idempotencyKey: id, ...(typeof content === "string" ? { content } : { parts: content }) }),
    });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await settle(runtime, "s1")).toBe("completed");
  };

  await send("m1", [
    { type: "text", text: "Turn 1: read notes.txt" },
    { type: "file", artifactId: artifact.artifactId },
  ]);
  virtualNowMs += 10_000;
  await send("m2", "Turn 2 warm");
  virtualNowMs += 3_900_000;
  await send("m3", "Turn 3 after idle");

  expect(prompts).toHaveLength(3);
  expect(JSON.stringify(prompts[0])).toContain("COLD_GC_MARKER");
  expect(JSON.stringify(prompts[1])).toContain("COLD_GC_MARKER");
  expect(JSON.stringify(prompts[2])).not.toContain("COLD_GC_MARKER");
  expect(JSON.stringify(prompts[2])).toContain(artifact.artifactId);
});
