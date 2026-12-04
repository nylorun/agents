/**
 * Protocol 19 over the Runtime API, for tests: a test Tenant whose Host speaks protocol 19
 * (`NYLORUN_RUNTIME_PROTOCOL=19`), raw calls that send `Nylorun-Protocol: 19`, publishing an
 * agent at `/v1/agents/{name}`, and opening and messaging sessions on it.
 */
import { expect } from "vitest";
import type { AgentManifestV8 } from "@nylorun/core/contracts";
import { startTestTenant, type StartTestTenantOptions } from "./tenant.js";

export type P19Runtime = Awaited<ReturnType<typeof startTestTenant>>;

export interface Reply {
  status: number;
  body: any;
}

/** A test Tenant speaking protocol 19. */
export function startP19Tenant(options: StartTestTenantOptions = {}): Promise<P19Runtime> {
  return startTestTenant({ ...options, protocol: 19 });
}

/** Raw calls to `runtime` with its application key (or `key`) and protocol 19. */
export function p19Client(runtime: () => P19Runtime) {
  const call = async (
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Reply> => {
    const response = await fetch(`${runtime().url}${path}`, {
      method,
      headers: { ...runtime().headers(), ...headers },
      ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });
    const text = await response.text();
    try {
      return { status: response.status, body: JSON.parse(text) };
    } catch {
      return { status: response.status, body: text };
    }
  };
  let messages = 0;
  return {
    call,
    /** `PUT /v1/agents/{name}`: publishes the version; expects it saved. */
    async publish(manifest: AgentManifestV8): Promise<{ version: number; hash: string; body: any }> {
      const saved = await call("PUT", `/v1/agents/${encodeURIComponent(manifest.name)}`, manifest);
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      return { version: saved.body.manifest.version, hash: saved.body.manifest.hash, body: saved.body };
    },
    /** `PUT /v1/sessions/{id}` with `body` (`requestId` added); the reply. */
    open(id: string, body: Record<string, unknown>, headers: Record<string, string> = {}): Promise<Reply> {
      return call("PUT", `/v1/sessions/${encodeURIComponent(id)}`, { requestId: `open-${id}`, ...body }, headers);
    },
    /** Sends a message to session `id`; expects it accepted. */
    async message(id: string, content = "go"): Promise<Reply> {
      messages += 1;
      const sent = await call("POST", `/v1/sessions/${encodeURIComponent(id)}/commands`, {
        type: "message",
        requestId: `p19-m${messages}`,
        idempotencyKey: `p19-m${messages}`,
        content,
      });
      return sent;
    },
    /** Waits until session `id` has no turn running and has run one. */
    async settled(id: string): Promise<any> {
      for (let attempt = 0; attempt < 1600; attempt += 1) {
        const view = await call("GET", `/v1/sessions/${encodeURIComponent(id)}`);
        if (view.body.activeTurnId === null && (view.body.status === "idle" || ["completed", "failed", "cancelled"].includes(view.body.status)))
          return view.body;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error(`session ${id} did not settle`);
    },
  };
}
