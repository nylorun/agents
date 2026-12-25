/**
 * Agent webhooks: an agent's sessions' lifecycle events are POSTed to its webhooks, at least
 * once, signed with Standard Webhooks with each webhook's own secret, and kept in the delivery
 * log. Signatures are verified here with `node:crypto` alone, as a receiver that shares nothing
 * with the Runtime would.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Agent } from "@nylorun/core/define";
import type { ModelProvider } from "../src/core/provider.js";
import { startTestTenant } from "./support/tenant.js";
import { openSession, saveManifest, manifestOf } from "./support/agents.js";
import { withTestSessionStore } from "./support/store.js";
import { DEFAULT_HOST_TUNING, hostTuningOf, useHostTuning } from "../src/tuning.js";
import { ANSWER_BYTES, webhookFailure, webhookRetry } from "../src/tenant/webhooks.js";
import { OutboundFailed, OutboundRefused } from "../src/shared/outbound.js";

const APP = "agent-webhooks-app-key-aaaaaaaaaaaaa";
const headers = { authorization: `Bearer ${APP}`, "content-type": "application/json", "nylorun-protocol": "23" };
const model: ModelProvider = async () => ({ output: [{ type: "text", text: "Done." }] });

interface Received {
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
}

let runtime: Awaited<ReturnType<typeof startTestTenant>>;
let receiver: Server;
let base: string;
const received: Received[] = [];
/** Paths the receiver answers 503 to, this many more times each. */
const failing = new Map<string, number>();

beforeAll(async () => {
  receiver = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const path = new URL(request.url ?? "/", "http://x").pathname;
    received.push({ path, headers: request.headers, body: Buffer.concat(chunks).toString("utf8") });
    const left = failing.get(path) ?? 0;
    if (left > 0) {
      failing.set(path, left - 1);
      return void response.writeHead(503).end();
    }
    if (path === "/down") return void response.writeHead(503, { "content-type": "text/plain" }).end(`Down for maintenance. ${"x".repeat(4000)}`);
    if (path === "/chatty") return void response.writeHead(200, { "content-type": "text/plain" }).end("y".repeat(256 * 1024));
    response.writeHead(204).end();
  });
  await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
  const port = (receiver.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
  // The sweep retries a failed delivery soon, so the test sees it.
  useHostTuning(hostTuningOf({ webhooks: { retry: { minMs: 50, maxMs: 100 } } }));
  runtime = await startTestTenant({
    applicationKey: APP,
    modelProvider: model,
    sweepIntervalMs: 200,
    a2a: { push: { allowHosts: [`127.0.0.1:${port}`] } },
  });
  for (const name of ["hooked", "other"])
    await saveManifest(runtime.url, headers, manifestOf(Agent({ id: name, name }).instructions("Answer.").build(), { name }));
}, 60_000);

afterAll(async () => {
  useHostTuning(DEFAULT_HOST_TUNING);
  receiver?.closeAllConnections();
  await new Promise((resolve) => receiver?.close(resolve));
  await runtime?.close();
});

async function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const response = await fetch(`${runtime.url}${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json().catch(() => undefined) };
}

async function until<T>(read: () => T | Promise<T>, done: (value: T) => boolean, ms = 10_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error(`timed out; last: ${JSON.stringify(value).slice(0, 800)}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Verifies a delivery as Standard Webhooks says, with nothing but the secret. */
function verify(delivery: Received, secret: string): any {
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const id = String(delivery.headers["webhook-id"]);
  const timestamp = String(delivery.headers["webhook-timestamp"]);
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${delivery.body}`).digest();
  const ok = String(delivery.headers["webhook-signature"])
    .split(" ")
    .some((entry) => {
      const [version, value] = entry.split(",", 2);
      const given = Buffer.from(value ?? "", "base64");
      return version === "v1" && given.length === expected.length && timingSafeEqual(given, expected);
    });
  expect(ok, "signature verifies").toBe(true);
  return JSON.parse(delivery.body);
}

const at = (path: string) => received.filter((delivery) => delivery.path === path);

/** Starts a session of `agent` and sends one message. */
async function runTurn(agent: string, id: string): Promise<void> {
  const opened = await openSession(runtime.url, headers, id, { agent, ownerUserId: "ada", metadata: { customer: "c-1" } });
  expect(opened.status, await opened.clone().text()).toBe(200);
  const sent = await call("POST", `/v1/sessions/${id}/commands`, { type: "message", requestId: `r-${id}`, idempotencyKey: `k-${id}`, content: "Hi." });
  expect(sent.status, JSON.stringify(sent.body)).toBeLessThan(300);
}

describe("agent webhooks", () => {
  it("manages an agent's webhooks and shows the secret once", async () => {
    const created = await call("POST", "/v1/agents/hooked/webhooks", { url: `${base}/manage`, events: ["turn.completed"] });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body).toMatchObject({ id: expect.stringMatching(/^whk_/), agentId: "hooked", events: ["turn.completed"] });
    expect(created.body.secret).toMatch(/^whsec_/);
    const listed = await call("GET", "/v1/agents/hooked/webhooks");
    expect(listed.body.webhooks).toHaveLength(1);
    expect(listed.body.webhooks[0].secret).toBeUndefined();
    expect((await call("DELETE", `/v1/agents/hooked/webhooks/${created.body.id}`)).status).toBe(200);
    expect((await call("DELETE", `/v1/agents/hooked/webhooks/${created.body.id}`)).status).toBe(404);
    expect((await call("GET", "/v1/agents/hooked/webhooks")).body.webhooks).toHaveLength(0);
  });

  it("refuses an unknown agent, event or URL", async () => {
    expect((await call("POST", "/v1/agents/nobody/webhooks", { url: `${base}/x` })).status).toBe(404);
    expect((await call("POST", "/v1/agents/hooked/webhooks", { url: `${base}/x`, events: ["message.user"] })).status).toBe(400);
    expect((await call("POST", "/v1/agents/hooked/webhooks", { url: "ftp://example.com/x" })).status).toBe(400);
    // A private address the Host's allow list doesn't name.
    const refused = await call("POST", "/v1/agents/hooked/webhooks", { url: "http://10.0.0.1/x" });
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({ code: "webhook_url_refused" });
  });

  it("delivers a turn's lifecycle events, signed, to its agent's webhooks only", async () => {
    const created = await call("POST", "/v1/agents/hooked/webhooks", { url: `${base}/lifecycle` });
    const secret = created.body.secret as string;
    await runTurn("other", "s-other");
    await runTurn("hooked", "s-hooked");
    const deliveries = await until(
      () => at("/lifecycle"),
      (list) => list.some((d) => JSON.parse(d.body).type === "turn.completed"),
    );
    const bodies = deliveries.map((d) => verify(d, secret));
    expect(bodies.map((b) => b.type)).toEqual(["turn.started", "turn.completed"]);
    for (const body of bodies) {
      expect(body.data).toMatchObject({ sessionId: "s-hooked", agentId: "hooked", turnId: expect.any(String) });
    }
    // A completed turn carries its answer.
    expect(bodies[1]!.data.output).toBeTruthy();
    expect(JSON.stringify(bodies[1]!.data.output)).toContain("Done.");
    expect(deliveries[0]!.headers["webhook-id"]).not.toBe(deliveries[1]!.headers["webhook-id"]);
    expect(deliveries[0]!.headers["content-type"]).toBe("application/json");

    const log = await until(
      () => call("GET", "/v1/agents/hooked/webhooks/deliveries"),
      (read) => read.body.deliveries.filter((d: any) => d.status === "delivered").length === 2,
    );
    expect(log.body.deliveries[0]).toMatchObject({ webhookId: created.body.id, sessionId: "s-hooked", lastStatus: 204, attempts: 0 });
    await call("DELETE", `/v1/agents/hooked/webhooks/${created.body.id}`);
  });

  it("retries a delivery the receiver did not take, with the same webhook-id", async () => {
    const created = await call("POST", "/v1/agents/hooked/webhooks", { url: `${base}/flaky` });
    failing.set("/flaky", 2);
    const queued = await call("POST", `/v1/agents/hooked/webhooks/${created.body.id}/test`);
    expect(queued.status).toBe(202);
    const deliveries = await until(() => at("/flaky"), (list) => list.length >= 3);
    expect(new Set(deliveries.map((d) => d.headers["webhook-id"]))).toEqual(new Set([queued.body.deliveryId]));
    expect(verify(deliveries[2]!, created.body.secret)).toMatchObject({ type: "webhook.test", data: { webhookId: created.body.id } });
    const log = await until(
      () => call("GET", `/v1/agents/hooked/webhooks/deliveries?webhook=${created.body.id}`),
      (read) => read.body.deliveries[0]?.status === "delivered",
    );
    expect(log.body.deliveries[0]).toMatchObject({ lastStatus: 204, lastError: null });
    await call("DELETE", `/v1/agents/hooked/webhooks/${created.body.id}`);
  });

  it("records why an attempt failed, the start of the answer and when it is sent again", async () => {
    const created = await call("POST", "/v1/agents/hooked/webhooks", { url: `${base}/down` });
    const queued = await call("POST", `/v1/agents/hooked/webhooks/${created.body.id}/test`);
    const log = await until(
      () => call("GET", `/v1/agents/hooked/webhooks/deliveries?webhook=${created.body.id}`),
      (read) => read.body.deliveries[0]?.lastAttemptAt !== null && read.body.deliveries[0]?.nextAttemptAt !== null,
    );
    const delivery = log.body.deliveries[0];
    expect(delivery).toMatchObject({ status: "pending", lastStatus: 503, errorCode: "http_status", lastError: `127.0.0.1:${new URL(base).port} answered HTTP 503` });
    expect(delivery.answer.startsWith("Down for maintenance.")).toBe(true);
    expect(delivery.answer.length).toBeLessThanOrEqual(ANSWER_BYTES);
    const one = await call("GET", `/v1/agents/hooked/webhooks/deliveries/${queued.body.deliveryId}`);
    expect(one.status).toBe(200);
    expect(one.body).toMatchObject({ id: queued.body.deliveryId, errorCode: "http_status", body: { type: "webhook.test" } });
    expect((await call("GET", "/v1/agents/hooked/webhooks/deliveries/whd_none")).status).toBe(404);
    expect((await call("GET", `/v1/agents/other/webhooks/deliveries/${queued.body.deliveryId}`)).status).toBe(404);
    await call("DELETE", `/v1/agents/hooked/webhooks/${created.body.id}`);
  });

  it("delivers to a receiver whose answer is large", async () => {
    const created = await call("POST", "/v1/agents/hooked/webhooks", { url: `${base}/chatty` });
    await call("POST", `/v1/agents/hooked/webhooks/${created.body.id}/test`);
    const log = await until(
      () => call("GET", `/v1/agents/hooked/webhooks/deliveries?webhook=${created.body.id}`),
      (read) => read.body.deliveries[0]?.status === "delivered",
    );
    expect(log.body.deliveries[0]).toMatchObject({ lastStatus: 200, errorCode: null, answer: null, attempts: 0 });
    await call("DELETE", `/v1/agents/hooked/webhooks/${created.body.id}`);
  });

  it("names each kind of failure in one line", () => {
    const tls = Object.assign(
      new OutboundFailed(
        "write EPROTO 40C7:error:0A000410:SSL routines:ssl3_read_bytes:ssl/tls alert handshake failure:../deps/openssl/ssl/record/rec_layer_s3.c:918:SSL alert number 40\n",
        "EPROTO",
      ),
    );
    expect(webhookFailure("httpbin.org", tls)).toEqual({
      code: "tls_handshake",
      message: "httpbin.org refused the TLS handshake (alert 40): it accepts none of the TLS versions, key exchanges or ciphers this Runtime offers",
    });
    const cases: [unknown, string][] = [
      [new OutboundFailed("self-signed certificate", "DEPTH_ZERO_SELF_SIGNED_CERT"), "certificate"],
      [new OutboundFailed("Hostname/IP does not match certificate's altnames", "ERR_TLS_CERT_ALTNAME_INVALID"), "certificate"],
      [new OutboundFailed("getaddrinfo ENOTFOUND hooks.example", "ENOTFOUND"), "dns"],
      [new OutboundFailed("connect ECONNREFUSED 1.2.3.4:443", "ECONNREFUSED"), "connect"],
      [new OutboundFailed("The request to a was aborted or timed out", "ABORTED"), "timeout"],
      [new OutboundFailed("a answered a redirect", "REDIRECT", true), "redirect"],
      [new OutboundRefused("private addresses are refused"), "refused"],
    ];
    for (const [error, code] of cases) {
      const failure = webhookFailure("hooks.example", error);
      expect(failure.code, String(error)).toBe(code);
      expect(failure.message).not.toMatch(/\n|\.c:\d/);
    }
  });

  it("writes no delivery when the event's transaction rolls back", async () => {
    const created = await call("POST", "/v1/agents/hooked/webhooks", { url: `${base}/rollback` });
    await runTurn("hooked", "s-rollback");
    await until(() => at("/rollback"), (list) => list.length >= 2);
    const before = (await call("GET", "/v1/agents/hooked/webhooks/deliveries?limit=200")).body.deliveries.length;
    await expect(
      withTestSessionStore(runtime, (store) =>
        store.tx(async (t) => {
          await t.event("s-rollback", null, "turn.started" as never, {} as never);
          throw new Error("roll back");
        }),
      ),
    ).rejects.toThrow("roll back");
    const after = (await call("GET", "/v1/agents/hooked/webhooks/deliveries?limit=200")).body.deliveries.length;
    expect(after).toBe(before);
    await call("DELETE", `/v1/agents/hooked/webhooks/${created.body.id}`);
  });

  it("gives up on a delivery once it is too old to retry", () => {
    const now = Date.parse("2026-01-02T00:00:00Z");
    expect(webhookRetry(1, "2026-01-01T23:59:00Z", now)).toEqual({ retryInMs: 50 });
    expect(webhookRetry(3, "2025-12-31T00:00:00Z", now)).toBe("park");
  });
});

