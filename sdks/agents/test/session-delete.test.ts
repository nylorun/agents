import { expect, it } from "vitest";
import { HOST_PROTOCOL } from "@nylorun/core/compatibility";
import { AgentsClient } from "../src/client.js";

function runtime(features: readonly string[] = HOST_PROTOCOL.features) {
  const requests: { method: string; path: string }[] = [];
  const client = new AgentsClient({
    url: "http://runtime",
    key: "a".repeat(64),
    fetch: async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === "/health")
        return Response.json({ status: "ok", service: "nylorun-runtime", protocol: { ...HOST_PROTOCOL, features } });
      requests.push({ method: init?.method ?? "GET", path: url.pathname });
      return Response.json({ id: "s 1", deleted: true, workspaceDeleted: false });
    },
  });
  return { client, requests };
}

it("deletes a session", async () => {
  const { client, requests } = runtime();
  expect(await client.session("s 1").delete()).toEqual({ id: "s 1", deleted: true, workspaceDeleted: false });
  expect(requests).toEqual([{ method: "DELETE", path: "/v1/sessions/s%201" }]);
});

it("refuses before sending when the Host lacks session-delete", async () => {
  const { client, requests } = runtime(HOST_PROTOCOL.features.filter((feature) => feature !== "session-delete"));
  await expect(client.session("s").delete()).rejects.toThrow(/session-delete/);
  expect(requests).toEqual([]);
});
