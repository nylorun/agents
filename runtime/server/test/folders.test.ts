/**
 * Folder artifacts over HTTP: a version's tree, one file by path with Range, a diff between
 * versions, a zip, capability links, the Tenant total, and delete. The folder versions are written
 * as a harness writes them (`artifact.write` with `kind: "folder"`, the seam a sandbox's disk
 * versions and another harness's folders use); a fake harness holds a real run over the memory
 * channel. Since protocol 22 our engine saves no outputs folder at turn end: a turn that writes
 * `/workspace/outputs` stores nothing.
 */
import { createHash } from "node:crypto";
import { crc32, inflateRawSync } from "node:zlib";
import { afterEach, expect, it } from "vitest";
import { Agent } from "@nylorun/core/define";
import { createClient } from "@nylorun/agents";
import { HARNESS_API_VERSION, memoryChannels, toBase64, type HarnessChannel, type RunGrant } from "@nylorun/core/harness-api";
import type { BlobStore } from "../src/blob/index.js";
import type { ModelProvider } from "../src/core/provider.js";
import { startTestTenant } from "./support/tenant.js";
import { deploy, openSession as open } from "./support/agents.js";
import { boot as bootHeld, openSession as openHeld, server } from "./host/execution-support.js";

const APP = "folders-test-application-key-aaaaaaaa";
const auth = { authorization: `Bearer ${APP}`, "nylorun-protocol": "22" };
const json = { ...auth, "content-type": "application/json" };

const cleanups: (() => Promise<unknown> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type Item = { type: string; turnId: string | null; payload: any };
const bytes = (text: string) => new TextEncoder().encode(text);
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

/** The files of a zip, read from its central directory, each checked against its CRC-32. */
function unzip(zip: Buffer): Map<string, string> {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  expect(end).toBeGreaterThan(0);
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  const files = new Map<string, string>();
  for (let index = 0; index < count; index += 1) {
    expect(zip.readUInt32LE(at)).toBe(0x02014b50);
    const method = zip.readUInt16LE(at + 10);
    const crc = zip.readUInt32LE(at + 16);
    const compressed = zip.readUInt32LE(at + 20);
    const size = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const extra = zip.readUInt16LE(at + 30);
    const comment = zip.readUInt16LE(at + 32);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    expect(zip.readUInt32LE(local)).toBe(0x04034b50);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + compressed);
    const bytes = method === 8 ? inflateRawSync(data) : data;
    expect(bytes.length).toBe(size);
    expect(crc32(bytes)).toBe(crc);
    files.set(name, bytes.toString("utf8"));
    at += 46 + nameLength + extra + comment;
  }
  return files;
}

/** A Runtime with only a fake harness connected, holding session s1's run. */
async function hold() {
  const runtime = await bootHeld({ harness: "remote" });
  cleanups.push(() => runtime.close());
  const channels = memoryChannels({ json: true });
  const detach = runtime.handle.attachHarness!(channels.core, { name: "test" });
  cleanups.push(() => {
    channels.harness.close("test over");
    detach();
  });
  const harness: HarnessChannel = channels.harness;
  await harness.request("hello", { api: HARNESS_API_VERSION, name: "nylorun", version: "0", features: {} });
  await openHeld(runtime, "s1");
  const leased = harness.request("lease", {});
  const sent = await fetch(`${runtime.url}/v1/sessions/s1/commands`, {
    method: "POST",
    headers: server,
    body: JSON.stringify({ type: "message", requestId: "m1", idempotencyKey: "m1", parts: [{ type: "text", text: "go" }] }),
  });
  expect(sent.status).toBe(200);
  const { run } = (await leased) as { run: RunGrant };
  cleanups.unshift(async () => {
    await harness.request("turn.completed", { runId: run.runId, status: "completed", state: {}, output: "done" }).catch(() => undefined);
  });
  /** Writes one version of the session's `site` folder with these files. */
  const version = async (key: string, files: Record<string, string>) => {
    const write = (params: Record<string, unknown>) =>
      harness.request("artifact.write", { runId: run.runId, ...params } as never) as Promise<any>;
    const { uploadId } = await write({ op: "begin", kind: "folder", key, name: "site", sameName: true });
    for (const [path, text] of Object.entries(files))
      await write({ op: "file", uploadId, path, size: bytes(text).byteLength, sha256: sha(text), base64: toBase64(bytes(text)) });
    return write({ op: "commit", uploadId });
  };
  return { runtime, version };
}

it("reads a folder's versions: tree, files with Range, diff, zip, links, the Tenant total, delete", async () => {
  const { runtime, version } = await hold();
  const auth = { authorization: server.authorization, "nylorun-protocol": "22" };
  const store = (runtime.handle as unknown as { ctx: { blobs: BlobStore } }).ctx.blobs;
  const first = await version("v1", {
    "README.md": "# Notes",
    "app/index.html": "<h1>v1</h1>",
    "app/src/style.css": "body { color: red }",
  });
  expect(first).toMatchObject({ status: "written", created: true, artifact: { kind: "folder", version: 1 } });
  const id = first.artifact.artifactId as string;
  const base = `${runtime.url}/v1/files/${id}/versions`;

  const tree = (await (await fetch(`${base}/1/tree`, { headers: auth })).json()) as {
    entries: { path: string; size: number; sha256: string; contentType: string }[];
  };
  expect(tree.entries).toEqual([
    { path: "README.md", size: 7, sha256: sha("# Notes"), contentType: "text/markdown" },
    { path: "app/index.html", size: 11, sha256: sha("<h1>v1</h1>"), contentType: "text/html" },
    { path: "app/src/style.css", size: 19, sha256: sha("body { color: red }"), contentType: "text/css" },
  ]);
  const view = (await (await fetch(`${runtime.url}/v1/files/${id}`, { headers: auth })).json()) as Record<string, unknown>;
  expect(view).toMatchObject({ kind: "folder", role: "output", versions: [{ source: "engine" }] });

  // One file by path, whole and with Range; a folder has no content; a missing path is a 404.
  const style = `${base}/latest/files/${encodeURIComponent("app/src/style.css")}`;
  const whole = await fetch(style, { headers: auth });
  expect(whole.status).toBe(200);
  expect(whole.headers.get("content-type")).toBe("text/css");
  expect(await whole.text()).toBe("body { color: red }");
  const ranged = await fetch(style, { headers: { ...auth, range: "bytes=0-3" } });
  expect(ranged.status).toBe(206);
  expect(ranged.headers.get("content-range")).toBe("bytes 0-3/19");
  expect(await ranged.text()).toBe("body");
  expect((await fetch(`${base}/1/content`, { headers: auth })).status).toBe(400);
  expect((await fetch(`${base}/1/files/missing.txt`, { headers: auth })).status).toBe(404);

  // The zip holds every file.
  const zip = await fetch(`${base}/1/zip`, { headers: auth });
  expect(zip.status).toBe(200);
  expect(zip.headers.get("content-type")).toBe("application/zip");
  expect(unzip(Buffer.from(await zip.arrayBuffer()))).toEqual(
    new Map([
      ["README.md", "# Notes"],
      ["app/index.html", "<h1>v1</h1>"],
      ["app/src/style.css", "body { color: red }"],
    ]),
  );

  // Version 2 changes, adds and removes files.
  await version("v2", { "app/index.html": "<h1>v2</h1>", "app/new.js": "run()", "app/src/style.css": "body { color: red }" });
  const diff = (await (await fetch(`${base}/2/diff?from=1`, { headers: auth })).json()) as {
    from: number;
    to: number;
    added: { path: string }[];
    removed: { path: string }[];
    changed: { path: string; from: { sha256: string }; to: { sha256: string } }[];
  };
  expect(diff).toMatchObject({ from: 1, to: 2 });
  expect(diff.added.map((entry) => entry.path)).toEqual(["app/new.js"]);
  expect(diff.removed.map((entry) => entry.path)).toEqual(["README.md"]);
  expect(diff.changed).toEqual([
    expect.objectContaining({
      path: "app/index.html",
      from: expect.objectContaining({ sha256: sha("<h1>v1</h1>") }),
      to: expect.objectContaining({ sha256: sha("<h1>v2</h1>") }),
    }),
  ]);
  // The default `from` is the version before.
  expect(((await (await fetch(`${base}/latest/diff`, { headers: auth })).json()) as { from: number }).from).toBe(1);
  await version("v3", {
    "app/index.html": "<h1>v2</h1>",
    "app/more.txt": "more",
    "app/new.js": "run()",
    "app/src/style.css": "body { color: red }",
  });

  // Capability links: one file of the folder by path, or the whole folder as a zip.
  const client = createClient({ url: runtime.url, key: server.authorization.slice("Bearer ".length) });
  const fileLink = await client.artifacts.link(id, { version: 2, file: "app/new.js" });
  expect(fileLink.file).toBe("app/new.js");
  expect(fileLink.path).toMatch(/^\/v1\/file-links\//);
  const opened = await fetch(fileLink.url);
  expect(opened.status).toBe(200);
  expect(await opened.text()).toBe("run()");
  const zipLink = await client.artifacts.link(id, { version: 1 });
  expect(unzip(Buffer.from(await (await fetch(zipLink.url)).arrayBuffer())).get("README.md")).toBe("# Notes");
  await expect(client.artifacts.link(id, { file: "nope.txt" })).rejects.toMatchObject({ status: 404 });

  // Through the client: tree, file with Range, diff and zip.
  expect((await client.artifacts.tree(id, { version: 3 })).entries.map((entry) => entry.path)).toEqual([
    "app/index.html",
    "app/more.txt",
    "app/new.js",
    "app/src/style.css",
  ]);
  expect(await (await client.artifacts.file(id, "app/index.html", { range: { start: 4, end: 5 } })).text()).toBe("v2");
  expect((await client.artifacts.diff(id, { version: 3, from: 2 })).added.map((entry) => entry.path)).toEqual([
    "app/more.txt",
  ]);
  expect(unzip(Buffer.from(await (await client.artifacts.zip(id)).arrayBuffer())).size).toBe(4);

  // The Tenant total counts each stored file once.
  const usage = (await (await fetch(`${runtime.url}/v1/tenant/files`, { headers: runtime.managementHeaders() })).json()) as {
    usedBytes: number;
  };
  expect(usage.usedBytes).toBe(
    ["# Notes", "<h1>v1</h1>", "body { color: red }", "<h1>v2</h1>", "run()", "more"].reduce(
      (sum, text) => sum + text.length,
      0,
    ),
  );

  // Deleting the folder removes its manifests and the files nothing else names.
  expect((await fetch(`${runtime.url}/v1/files/${id}`, { method: "DELETE", headers: auth })).status).toBe(200);
  expect(await store.head(`blobs/sha256/${sha("body { color: red }")}`)).toBeUndefined();
});

/** A model that plays `turns[k]`'s tool calls in the k-th turn it sees, one per step. */
function turns(script: readonly (readonly { name: string; args: Record<string, unknown> }[])[]): ModelProvider {
  const order = new Map<string, { index: number; baseline: number }>();
  return async (effect) => {
    const prompt = (effect.input as { prompt?: { kind?: string }[] }).prompt ?? [];
    const results = prompt.filter((item) => item.kind === "tool-result").length;
    if (!order.has(effect.turnId)) order.set(effect.turnId, { index: order.size, baseline: results });
    const { index, baseline } = order.get(effect.turnId)!;
    const call = script[index]?.[results - baseline];
    if (!call) return { output: [{ type: "text", text: "done" }] };
    return {
      output: [{ type: "tool-call", id: `call-${index}-${results - baseline}`, name: call.name, args: call.args }],
    };
  };
}

it("saves nothing at turn end, though the turn wrote /workspace/outputs (protocol 22)", async () => {
  const runtime = await startTestTenant({
    applicationKey: APP,
    modelProvider: turns([[{ name: "bash", args: { command: "mkdir -p outputs && printf 'x' > outputs/notes.txt" } }], []]),
  });
  cleanups.push(() => runtime.close());
  const builder = Agent({ id: "builder", name: "Builder" }).instructions("Build.").build();
  await deploy(runtime.url, json, builder, { name: "env-boxed", runtime: { kind: "pod" } });
  const opened = await open(runtime.url, json, "boxed", { agent: "env-boxed", ownerUserId: "ada" });
  expect(opened.ok, await opened.clone().text()).toBe(true);
  for (const key of ["one", "two"]) {
    const sent = await fetch(`${runtime.url}/v1/sessions/boxed/commands`, {
      method: "POST",
      headers: json,
      body: JSON.stringify({ type: "message", requestId: key, idempotencyKey: key, content: key }),
    });
    expect(sent.status, await sent.clone().text()).toBe(200);
  }
  let history: Item[] = [];
  for (let attempt = 0; attempt < 400; attempt += 1) {
    history = ((await (await fetch(`${runtime.url}/v1/sessions/boxed/items`, { headers: auth })).json()) as { items: Item[] }).items;
    if (history.filter((item) => item.type === "turn.completed").length === 2) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  expect(history.filter((item) => item.type === "turn.completed")).toHaveLength(2);
  const listed = (await (await fetch(`${runtime.url}/v1/files?sessionId=boxed`, { headers: auth })).json()) as {
    artifacts: unknown[];
  };
  expect(listed.artifacts).toEqual([]);
  expect(history.filter((item) => item.type.startsWith("file."))).toEqual([]);
});
