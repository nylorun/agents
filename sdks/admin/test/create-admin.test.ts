/**
 * `createAdmin()`: the Management API client for the installation (`/v1/tenant/*`), with a
 * management key. The Admin API is gone (protocol 8): no `status()`, no `adminUrl`, no Admin
 * API keys.
 */
import { describe, expect, it } from "vitest";
import * as sdk from "../src/index.js";
import { createAdmin, deriveStudioToken, ManagementClient } from "../src/index.js";
import { PROTOCOL_VERSION } from "@nylorun/core/compatibility";
import {
  ADMIN_KEY,
  MANAGEMENT_KEY,
  healthBody,
  sampleTenantStatus,
  startStubServer,
} from "./helpers.js";

function sendJson(response: import("node:http").ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

describe("the Management API client", () => {
  it("reads the Tenant with the management key and the protocol, naming no Tenant", async () => {
    const server = await startStubServer((request, response) => {
      if (request.url === "/health") return sendJson(response, 200, healthBody());
      expect(request.headers.authorization).toBe(`Bearer ${MANAGEMENT_KEY}`);
      expect(request.headers["nylorun-protocol"]).toBe(String(PROTOCOL_VERSION));
      expect(request.headers["nylorun-tenant"]).toBeUndefined();
      if (request.url === "/v1/tenant" && request.method === "GET")
        return sendJson(response, 200, sampleTenantStatus());
      sendJson(response, 404, { status: "rejected", code: "not_found", message: `unexpected ${request.url}` });
    });
    try {
      const admin = createAdmin({ url: server.url, key: MANAGEMENT_KEY });
      expect(admin).toBeInstanceOf(ManagementClient);
      await expect(admin.tenant.status()).resolves.toEqual(sampleTenantStatus());
    } finally {
      await server.close();
    }
  });

  it("has no Admin API: no status(), adminUrl, operator keys feature or Tenant routes", () => {
    const admin = createAdmin({ url: "http://127.0.0.1:1", key: MANAGEMENT_KEY });
    for (const name of ["status", "adminUrl", "listTenants", "getTenant", "deleteTenant", "createTenant"])
      expect(name in admin, name).toBe(false);
    expect("OPERATOR_KEYS_FEATURE" in sdk).toBe(false);
    for (const group of ["tenant", "keys", "models", "coverage", "mcp", "signingKeys", "settings"] as const)
      expect(admin[group], group).toBeDefined();
    // An Agent's secrets are written on the Runtime API (protocol 16); no vault routes here.
    expect("vaults" in admin).toBe(false);
  });

  it("previews an MCP server's tools, and rejects a failed preview with its failure code", async () => {
    const preview = {
      name: "linear",
      url: "https://mcp.linear.app/mcp",
      type: "streamable-http",
      credentialSent: true,
      tools: [{ serverToolName: "search", modelName: "linear__search", schemaBytes: 42 }],
      renamed: [],
    };
    const bodies: unknown[] = [];
    const server = await startStubServer((request, response, text) => {
      if (request.url === "/health") return sendJson(response, 200, healthBody());
      expect(request.headers.authorization).toBe(`Bearer ${MANAGEMENT_KEY}`);
      expect(request.url).toBe("/v1/tenant/mcp/preview");
      expect(request.method).toBe("POST");
      const body = JSON.parse(text) as { url: string };
      bodies.push(body);
      if (body.url.includes("down"))
        return sendJson(response, 502, {
          status: "rejected",
          code: "mcp_preview_failed",
          message: "The MCP server 'down' could not be listed",
          details: { failure: "mcp.unreachable" },
        });
      sendJson(response, 200, preview);
    });
    try {
      const admin = createAdmin({ url: server.url, key: MANAGEMENT_KEY });
      await expect(admin.mcp.preview({ url: preview.url, workspace: "users/ada/triage" })).resolves.toEqual(preview);
      expect(bodies).toEqual([{ url: preview.url, workspace: "users/ada/triage" }]);
      await expect(admin.mcp.preview({ url: "https://down.test/mcp" })).rejects.toMatchObject({
        name: "AdminError",
        code: "mcp_preview_failed",
        status: 502,
        details: { failure: "mcp.unreachable" },
      });
    } finally {
      await server.close();
    }
  });

  it("checks an agent's credential coverage in a workspace, with a request id", async () => {
    const coverage = {
      agent: { name: "triage", version: 2 },
      workspace: "users/ada/triage",
      complete: true,
      entries: [
        {
          kind: "mcp",
          name: "linear",
          serverName: "linear",
          url: "https://mcp.linear.app/mcp",
          required: false,
          status: "covered",
          credential: { workspace: "users/ada/triage", name: "linear" },
          message: "Sends 'linear' from workspace users/ada/triage.",
        },
      ],
    };
    const bodies: Record<string, unknown>[] = [];
    const server = await startStubServer((request, response, text) => {
      if (request.url === "/health") return sendJson(response, 200, healthBody());
      expect(request.headers.authorization).toBe(`Bearer ${MANAGEMENT_KEY}`);
      expect(request.url).toBe("/v1/tenant/credential-coverage");
      expect(request.method).toBe("POST");
      bodies.push(JSON.parse(text) as Record<string, unknown>);
      sendJson(response, 200, coverage);
    });
    try {
      const admin = createAdmin({ url: server.url, key: MANAGEMENT_KEY });
      await expect(admin.coverage({ agent: "triage", workspace: "users/ada/triage" })).resolves.toEqual(coverage);
      expect(bodies).toEqual([{ requestId: expect.any(String), agent: "triage", workspace: "users/ada/triage" }]);
    } finally {
      await server.close();
    }
  });

  it("throws AdminError with a registry code on rejected responses", async () => {
    const server = await startStubServer((request, response) => {
      if (request.url === "/health") return sendJson(response, 200, healthBody());
      sendJson(response, 403, {
        status: "rejected",
        code: "key_role_mismatch",
        message: "This is the Management API: use a management key",
      });
    });
    try {
      const admin = createAdmin({ url: server.url, key: MANAGEMENT_KEY });
      await expect(admin.tenant.status()).rejects.toMatchObject({
        name: "AdminError",
        code: "key_role_mismatch",
        status: 403,
      });
    } finally {
      await server.close();
    }
  });

  it("puts, lists and deletes application keys on /v1/tenant/keys", async () => {
    const KEY = "c".repeat(64);
    const server = await startStubServer((request, response) => {
      if (request.url === "/health") return sendJson(response, 200, healthBody());
      const route = `${request.method} ${request.url}`;
      if (route === "PUT /v1/tenant/keys/backend")
        return sendJson(response, 200, {
          id: "backend",
          role: "application",
          createdAt: "2026-10-04T00:00:00.000Z",
          key: KEY,
          rotated: false,
        });
      if (route === "GET /v1/tenant/keys")
        return sendJson(response, 200, {
          keys: [{ id: "backend", role: "application", createdAt: "2026-10-04T00:00:00.000Z" }],
        });
      if (route === "DELETE /v1/tenant/keys/backend") return sendJson(response, 200, { id: "backend", deleted: true });
      if (route === "DELETE /v1/tenant/keys/ghost")
        return sendJson(response, 404, { status: "rejected", code: "not_found", message: "No key ghost" });
      sendJson(response, 404, { status: "rejected", code: "not_found", message: "Not found" });
    });
    try {
      const admin = createAdmin({ url: server.url, key: MANAGEMENT_KEY });
      await expect(admin.keys.put("backend")).resolves.toMatchObject({ id: "backend", key: KEY });
      expect((await admin.keys.list()).map((key) => key.id)).toEqual(["backend"]);
      await expect(admin.keys.delete("backend")).resolves.toBe(true);
      await expect(admin.keys.delete("ghost")).resolves.toBe(false);
      // The opaque 404 (an unknown key) is an error, not a missing key.
      await expect(admin.keys.delete("other")).rejects.toMatchObject({ code: "not_found", status: 404 });
      expect(server.recorded.filter((r) => r.url === "/health")).toHaveLength(1);
    } finally {
      await server.close();
    }
  });
});

describe("derived keys", () => {
  it("derives only Studio's key, from the admin key", () => {
    const admin = createAdmin({ url: "http://127.0.0.1:1", key: MANAGEMENT_KEY });
    expect("deriveTenantKey" in admin).toBe(false);
    expect(deriveStudioToken(ADMIN_KEY)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("package isolation", () => {
  it("does not import @nylorun/runtime from admin sources", async () => {
    const { readFile, readdir } = await import("node:fs/promises");
    const { join } = await import("node:path");
    async function walk(dir: string): Promise<string[]> {
      const entries = await readdir(dir, { withFileTypes: true });
      const files: string[] = [];
      for (const entry of entries) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) files.push(...(await walk(path)));
        else if (entry.name.endsWith(".ts")) files.push(path);
      }
      return files;
    }
    for (const file of await walk(join(process.cwd(), "src")))
      expect(await readFile(file, "utf8")).not.toMatch(/@nylorun\/runtime/);
  });
});
