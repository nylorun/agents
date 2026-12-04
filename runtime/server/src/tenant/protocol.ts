/**
 * Which protocol a Host speaks: 18 (Agents made from agent manifests) or 19 (agents as
 * definitions, workspaces where sessions run, sessions pinned to an agent version). The operator
 * picks it with `NYLORUN_RUNTIME_PROTOCOL` (default 19, `host/stack-config.ts`); a Host speaks
 * one at a time, and a client of the other is answered `426`.
 *
 * Protocol 19 changes what some paths mean (`/v1/agents/{name}` is a definition, not an Agent),
 * so the Host serves one route table per protocol (`api/http/app.ts`), and the Tenant's code
 * branches where the two differ (`protocolOf`).
 */
import { HOST_PROTOCOL, HOST_PROTOCOL_18, type ProtocolRange } from "@nylorun/core/compatibility";
import type { TenantContext } from "./context.js";

export type RuntimeProtocol = 18 | 19;

/** The protocol range and features a Host speaking `protocol` serves (`/health`, the `426`). */
export function hostProtocolOf(protocol: RuntimeProtocol | undefined): ProtocolRange {
  return protocol === 18 ? HOST_PROTOCOL_18 : HOST_PROTOCOL;
}

/** The protocol the Tenant's Host speaks. */
export function protocolOf(ctx: Pick<TenantContext, "config">): RuntimeProtocol {
  return ctx.config.protocol ?? 19;
}
