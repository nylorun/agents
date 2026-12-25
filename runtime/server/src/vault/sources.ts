/**
 * Where a session's MCP credential comes from: the vault of the sandbox the session runs on,
 * and, for a URL that vault has no credential for, the outside credential provider when the Host
 * asks it for sessions' credentials (`NYLORUN_CREDENTIAL_PROVIDER_SESSIONS=on`, Host feature
 * `session-credentials`). The sandbox's own credential always wins. The provider's `none` sends
 * the request without one; a provider that fails refuses it (`credential_unavailable`). OSS holds
 * no OAuth client: a person's own keys live in a sandbox's vault or with the provider.
 *
 * Both authorize sites call this: the gateway (`gates/tenant-vaults.ts`, remote MCP servers in
 * the gates service) and the Tenant (`tenant/effects.ts`, the in-process MCP pool
 * and Tool Gate). The session comes from its row, never from the harness.
 */
import { isSubject } from "@nylorun/core/contracts";
import type { CredentialProvider } from "../gates/credential-provider.js";
import type { AuthorizeResult, VaultService } from "./service.js";
import { workloadOriginRefused, workloadToken, WorkloadTokenUnavailable } from "../shared/credentials/workload-token.js";

/** The session a request is made for: its row, as stored. */
export interface CredentialSession {
  readonly id: string;
  readonly ownerUserId: string;
  readonly environmentId?: string;
}

/** One MCP request: its URL, and the server's name. */
export interface McpCredentialRequest {
  readonly url: string;
  /** The server's name, for audit and messages. */
  readonly serverName?: string;
}

/** The outside credential provider a session's credentials are asked of, and the Tenant asking. */
export interface SessionCredentialSource {
  readonly tenantId: string;
  readonly provider: Pick<CredentialProvider, "sessionCredential" | "dropSessionCredential">;
}

/** Why a request is refused when the provider did not answer its credential. */
export const CREDENTIAL_UNAVAILABLE = "credential_unavailable";

/**
 * The credential of one request made for `session`: the answer of its sandbox's vault
 * (`VaultService.authorize`), else the provider's (`source`), when it asks sessions'. A credential
 * with an identity header gets the session owner's subject in it, from the session row: the run
 * token names no owner, so neither the model nor the manifest can change it. A session whose owner
 * is no person (the reserved `installation`) sends none.
 */
export async function sessionCredentials(
  vault: Pick<VaultService, "authorize">,
  session: CredentialSession,
  request: McpCredentialRequest,
  source?: SessionCredentialSource,
): Promise<AuthorizeResult> {
  const own = await vault.authorize({
    sessionId: session.id,
    ...(session.environmentId === undefined ? {} : { environmentId: session.environmentId }),
    url: request.url,
  });
  const authorized =
    own.status === "unauthenticated" && source?.provider.sessionCredential
      ? await providerCredential(source, session.id, own.url)
      : own;
  const result =
    authorized.status === "authorized" && authorized.workload ? await withWorkloadToken(authorized) : authorized;
  if (result.status !== "authorized" || !result.identity || !isSubject(session.ownerUserId))
    return result;
  return {
    ...result,
    headers: { ...result.headers, [result.identity.header]: session.ownerUserId },
  };
}

/**
 * The provider's credential for `url` (already normalized): its headers, with a way to drop it once
 * the server refuses it; none (the request goes without), with the reason and vault the provider
 * gave; or refused, when the provider failed.
 */
async function providerCredential(source: SessionCredentialSource, sessionId: string, url: string): Promise<AuthorizeResult> {
  const { provider, tenantId } = source;
  const target = { kind: "mcp", url } as const;
  const answer = await provider.sessionCredential!(tenantId, sessionId, target);
  // The provider's reason and vault go on with it, for the call's error to name.
  if (answer.status === "none")
    return {
      status: "unauthenticated",
      url,
      headers: {},
      ...(answer.reason === undefined ? {} : { reason: answer.reason }),
      ...(answer.vault === undefined ? {} : { vault: answer.vault }),
    };
  if (answer.status === "unavailable" || !answer.headers)
    return { status: "refused", url, credentialIds: [], reason: CREDENTIAL_UNAVAILABLE };
  return {
    status: "authorized",
    url,
    headers: { ...answer.headers },
    source: "provider",
    reject: () => provider.dropSessionCredential?.(tenantId, sessionId, target),
  };
}

/**
 * A `workload` credential's request with the Runtime's workload token as its bearer, read now
 * (#496), or refused: when `via`'s origin is not one the operator lists, or the token cannot be
 * read. Never sent without it.
 */
async function withWorkloadToken(result: Extract<AuthorizeResult, { status: "authorized" }>): Promise<AuthorizeResult> {
  const refused = (reason: string): AuthorizeResult => ({ status: "refused", url: result.url, credentialIds: [], reason });
  const origin = result.via === undefined ? "a workload credential needs via" : workloadOriginRefused(result.via);
  if (origin !== undefined) return refused(origin);
  try {
    return { ...result, headers: { ...result.headers, authorization: `Bearer ${await workloadToken()}` } };
  } catch (error) {
    if (error instanceof WorkloadTokenUnavailable) return refused(error.message);
    throw error;
  }
}
