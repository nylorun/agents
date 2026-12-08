import { expect, it, vi } from "vitest";
import { PROTOCOL_HEADER, TENANT_HEADER } from "@nylorun/core/compatibility";
import { ProtocolRejectedResponseSchema } from "@nylorun/core/contracts";
import {
  FAKE_TENANT_ID,
  adminHeaders,
  createFakeModule,
  getJson,
  startTestHost,
  tenantHeaders,
} from "./support.js";

it("missing Nylorun-Protocol returns 426 before authentication", async () => {
  const tenantId = FAKE_TENANT_ID;
  const module = createFakeModule();
  const resolve = vi.spyOn(module, "resolve");
  const { url } = await startTestHost({ module });
  const { status, body } = await getJson(`${url}/v1/agents`, {
    headers: { [TENANT_HEADER]: tenantId, authorization: "Bearer x" },
  });
  expect(status).toBe(426);
  expect(ProtocolRejectedResponseSchema.parse(body).code).toBe(
    "protocol_unsupported",
  );
  expect(resolve).not.toHaveBeenCalled();
});

it("unsupported Nylorun-Protocol returns 426 before resolve", async () => {
  const tenantId = FAKE_TENANT_ID;
  const module = createFakeModule();
  const resolve = vi.spyOn(module, "resolve");
  const { url } = await startTestHost({ module });
  const { status, body } = await getJson(`${url}/v1/agents`, {
    headers: {
      [TENANT_HEADER]: tenantId,
      [PROTOCOL_HEADER]: "1",
      authorization: "Bearer x",
    },
  });
  expect(status).toBe(426);
  expect(ProtocolRejectedResponseSchema.parse(body)).toMatchObject({
    status: "rejected",
    code: "protocol_unsupported",
  });
  expect(resolve).not.toHaveBeenCalled();
});

it("the Admin API's old paths require the protocol first, as any route does", async () => {
  const { url } = await startTestHost();
  const missing = await getJson(`${url}/v1/admin/host`, {
    headers: { authorization: `Bearer ${"0".repeat(64)}` },
  });
  expect(missing.status).toBe(426);
  const bad = await getJson(`${url}/v1/admin/host`, {
    headers: {
      [PROTOCOL_HEADER]: "99",
      authorization: adminHeaders().authorization!,
    },
  });
  expect(bad.status).toBe(426);
});

it("the Host serves protocol 19 and 20 clients, and refuses 4 to 18 and 21 with 426", async () => {
  const { url } = await startTestHost({ module: createFakeModule() });
  for (const version of ["4", "8", "11", "15", "16", "17", "18", "21"]) {
    const { status, body } = await getJson(`${url}/v1/agents`, {
      headers: { ...tenantHeaders(), [PROTOCOL_HEADER]: version },
    });
    expect(status, `protocol ${version}`).toBe(426);
    expect(ProtocolRejectedResponseSchema.parse(body).protocol).toMatchObject({ min: 19, max: 20 });
  }
  // Protocol 19 makes agents definitions and Agents workspaces: a fresh start, so 18 is not served.
  const served = await getJson(`${url}/v1/agents`, { headers: { ...tenantHeaders(), [PROTOCOL_HEADER]: "19" } });
  expect(served.status).toBe(200);
  // Protocol 20 renamed session events and changed no route: a protocol 19 client reads the old names.
  const current = await getJson(`${url}/v1/agents`, { headers: { ...tenantHeaders(), [PROTOCOL_HEADER]: "20" } });
  expect(current.status).toBe(200);
  // Only a capability link is served without the header (protocol 6).
  const { [PROTOCOL_HEADER]: _protocol, ...unversioned } = tenantHeaders();
  const link = await getJson(`${url}/v1/artifact-links/not-a-token`, { headers: unversioned });
  expect(link.status).not.toBe(426);
  const noProtocol = await getJson(`${url}/v1/agents`, { headers: unversioned });
  expect(noProtocol.status).toBe(426);
});

it("lets only an artifact upload carry a body that is not JSON", async () => {
  const { url } = await startTestHost({ module: createFakeModule() });
  const send = (path: string) =>
    fetch(`${url}${path}`, {
      method: "POST",
      headers: { ...tenantHeaders(), "content-type": "image/png" },
      body: new Uint8Array([1, 2, 3]),
    });
  expect((await send("/v1/sessions/s1/commands")).status).toBe(415);
  expect((await send("/v1/artifacts?name=a.png")).status).not.toBe(415);
  expect((await send(`/v1/artifacts/af_${"0".repeat(26)}/versions`)).status).not.toBe(415);
});

it("serves protocol 19 and 20 clients only: 16, 17 and 18 clients are answered 426", async () => {
  const { url } = await startTestHost({ module: createFakeModule() });
  for (const version of ["15", "16", "17", "18", "21"]) {
    const { status, body } = await getJson(`${url}/v1/agents`, {
      headers: { ...tenantHeaders(), [PROTOCOL_HEADER]: version },
    });
    expect(status, `protocol ${version}`).toBe(426);
    expect(ProtocolRejectedResponseSchema.parse(body).protocol).toMatchObject({ min: 19, max: 20 });
  }
});
