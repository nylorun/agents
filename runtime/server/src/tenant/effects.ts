/**
 * Which of a run's calls their gate recovers after a takeover, and vault authorization for MCP
 * servers. The journal of a run's effects is `harness-api/record.ts`; a harness readies the
 * session's MCP servers itself (`session.mcp`).
 */
import type { EffectOutcome } from "@nylorun/core/contracts";
import { flowToolRemoved } from "@nylorun/core/define";
import type { HostEffect } from "@nylorun/harness/run";
import type { AuthorizeResult } from "../vault/service.js";
import { sessionCredentials, type McpCredentialRequest } from "../vault/sources.js";
import { isRemoteMcpCall } from "../harness/calls.js";
import { loadSession, type Session, type TenantContext } from "./context.js";

/**
 * True when this Tenant's remote MCP calls outlive the process that sent them
 * (the gates service): after a takeover or a shutdown, the journaled call is re-sent
 * and joins the running call or gets its answer, instead of becoming `uncertain`.
 */
export function recoversToolCalls(ctx: TenantContext): boolean {
  return ctx.toolGate.recovers === true;
}

/** True when `request` calls a tool of a declared MCP server (every one is remote). */
export function isGateToolEffect(s: Session, request: HostEffect): boolean {
  return isRemoteMcpCall({ rootManifest: s.manifest }, request);
}

/**
 * True when this Tenant's vault-backed model calls outlive the process that sent them (the
 * gates service): after a takeover or a shutdown, the journaled call is re-sent and joins
 * the running call or gets its outcome, instead of becoming `uncertain`.
 */
export function recoversModelCalls(ctx: TenantContext): boolean {
  return ctx.modelGate.recovers === true;
}

/**
 * The credential of an MCP server request made on behalf of a session: from its
 * sandbox's vault, else the outside credential provider when it answers sessions'
 * (`vault/sources.ts`).
 */
export async function authorize(
  ctx: TenantContext,
  sessionId: string,
  request: McpCredentialRequest
): Promise<AuthorizeResult> {
  const s = await loadSession(ctx, sessionId);
  const provider = ctx.credentialProvider;
  return sessionCredentials(
    ctx.vault,
    { ...s, id: sessionId },
    request,
    provider?.sessionCredential ? { tenantId: ctx.store.tenantId, provider } : undefined
  );
}

/** The outcome of a call of a flow, as the model reads it. */
export function flowCallFailed(request: Pick<HostEffect, "input">): EffectOutcome {
  const name = (request.input as { agentId?: unknown } | null | undefined)?.agentId;
  return { value: { kind: "failed", code: "tool.unavailable", message: flowToolRemoved(String(name ?? "")) } };
}
