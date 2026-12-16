/**
 * The hosts a pod sandbox has a key for, as the sandboxes service renders them on Agent
 * Substrate: an https rule per host whose header Substrate's egress asks the keys provider for.
 * agent-sandbox ignores them (egress-gate adds keys there).
 *
 * The hosts of the Environment's `environment_secret`s and slots (read from the clear binding,
 * no value), then the hosts the outside credential source lists for the Agent's owner, inside the
 * Tenant's egress ceiling; the vault's header wins for a host both name, as on egress-gate. A
 * source that fails names none (it logs once), so its hosts are passed through until the next
 * apply. Values are never read here: the keys provider asks for them per request.
 *
 * With a credential provider that answers sessions' variables, the exact hosts of the variables
 * the sandbox's sessions see come next (the first session's header wins), and the decide
 * route releases each from the session's vaults. A host that only a variable the sandbox can't
 * use lists is keyed too, unless the sandbox's network already allows it: its keys provider call
 * is refused and the variable named (`credential.missing`), as egress-gate refuses its stand-in.
 * Substrate's egress shows the provider no request, so an allowed host stays passed through and
 * unnamed. `*.suffix` hosts can't be keyed one by one and are left out. A vault's or a session's
 * host names `headers` too: its own header and the common key headers (`keyHeadersFor`), each
 * replaced when a request carries it, so a client's own key header gets the value.
 */
import type { TenantContext } from "../../tenant/context.js";
import type { SessionVariable } from "../../gates/credential-provider.js";
import { keyHeadersFor } from "@nylorun/core/contracts";
import { environmentSecretHosts } from "../../vault/service.js";
import { withinCeiling } from "../resolve.js";
import type { ResolvedNetwork } from "../types.js";
import type { PodSpec } from "./client.js";

/** The most keyed hosts one sandbox's policy holds (the sandboxes service's bound). */
export const MAX_KEY_HOSTS = 200;

/** The most sessions of a sandbox whose variables are read: those with a running turn first. */
export const MAX_KEY_SESSIONS = 16;

/** Whether `network` lets `host` through without a key. */
function networkAllows(network: Pick<ResolvedNetwork, "preset" | "hosts" | "suffixes"> | undefined, host: string): boolean {
  if (!network) return false;
  if (network.preset === "open") return true;
  return network.hosts.includes(host) || network.suffixes.some((suffix) => host.endsWith(suffix));
}

export async function podKeysOf(
  ctx: Pick<TenantContext, "store" | "credentialProvider">,
  input: {
    readonly sandboxId: string;
    readonly owner?: string;
    readonly ceiling?: readonly string[];
    /** The sandbox's network: a host it allows is not keyed for a variable the sandbox can't use. */
    readonly network?: Pick<ResolvedNetwork, "preset" | "hosts" | "suffixes">;
  },
): Promise<NonNullable<PodSpec["keys"]>> {
  const hosts = new Map<string, string>();
  for (const entry of await ctx.store.tx((t) => environmentSecretHosts(t, input.sandboxId))) hosts.set(entry.host, entry.header);
  const sessions = ctx.credentialProvider?.sessionCredential ? ctx.credentialProvider : undefined;
  if (sessions?.sessionVariables) {
    const ids = (await ctx.store.tx((t) => t.sessionsOnEnvironment(input.sandboxId)))
      .sort((a, b) => Number(b.activeTurnId != null) - Number(a.activeTurnId != null) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .slice(0, MAX_KEY_SESSIONS)
      .map((session) => session.id);
    const unusable = new Map<string, string>();
    const keyable = (host: string) =>
      !host.startsWith("*.") && !(input.ceiling && !withinCeiling(host, input.ceiling));
    const add = (into: Map<string, string>, variable: SessionVariable) => {
      for (const host of variable.hosts) if (keyable(host) && !into.has(host)) into.set(host, variable.header);
    };
    for (const sessionId of ids) {
      const { variables, unavailable } = await sessions.sessionVariables(ctx.store.tenantId, sessionId);
      for (const variable of variables) add(hosts, variable);
      for (const variable of unavailable) add(unusable, variable);
    }
    for (const [host, header] of unusable)
      if (!hosts.has(host) && !networkAllows(input.network, host))
        hosts.set(host, header);
  }
  // A vault secret's or a session variable's host takes its stand-in in any common key header;
  // an outside source's key goes in its own header only.
  const vaulted = new Set(hosts.keys());
  if (ctx.credentialProvider && input.owner !== undefined) {
    const provider = ctx.credentialProvider;
    const listed = provider.keyedHosts
      ? await provider.keyedHosts(input.sandboxId, input.owner)
      : (await provider.hosts(input.sandboxId, input.owner)).map((host) => ({ host, header: "Authorization" }));
    for (const entry of listed) {
      if (hosts.has(entry.host)) continue;
      if (input.ceiling && !withinCeiling(entry.host, input.ceiling)) continue;
      hosts.set(entry.host, entry.header);
    }
  }
  const list = [...hosts.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, MAX_KEY_HOSTS)
    .map(([host, header]) => ({ host, header, ...(vaulted.has(host) ? { headers: keyHeadersFor(header) } : {}) }));
  return { sandbox: input.sandboxId, hosts: list };
}
