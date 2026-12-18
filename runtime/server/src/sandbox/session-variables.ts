/**
 * A session's vault variables in its sandbox's environment: each variable the credential
 * provider names for the session (when it answers sessions'), and each it names as unavailable,
 * set to the stand-in `nylorun_managed` under the variables already set. Egress sets their values
 * on the hosts the provider names, or refuses a request that sends an unavailable one and names
 * it. A turn's commands and the sandbox's setup commands get them the same way.
 */
import { ENVIRONMENT_SECRET_SENTINEL } from "@nylorun/core/contracts";
import type { TenantContext } from "../tenant/context.js";

export async function withSessionStandIns(
  ctx: Pick<TenantContext, "credentialProvider" | "store">,
  sessionId: string | undefined,
  set: Readonly<Record<string, string>>,
): Promise<Readonly<Record<string, string>>> {
  const ask = ctx.credentialProvider?.sessionVariables;
  if (sessionId === undefined || !ask) return set;
  const { variables, unavailable } = await ask(ctx.store.tenantId, sessionId);
  const added = [...variables, ...unavailable].filter(({ name }) => !Object.hasOwn(set, name));
  if (added.length === 0) return set;
  return { ...Object.fromEntries(added.map(({ name }) => [name, ENVIRONMENT_SECRET_SENTINEL])), ...set };
}
