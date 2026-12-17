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
 * use lists is keyed too, whatever the sandbox's network allows: a request that sends a key header
 * there has its keys provider call refused and the variable named (`credential.missing`), as
 * egress-gate refuses its stand-in, instead of the stand-in going out. Substrate replaces only a
 * header a request carries, so one without a key header passes untouched. Keyed now, a host is
 * also ready for a vault the session is given later: the decide route reads the session's vaults
 * on each request. `*.suffix` hosts can't be keyed one by one and are left out. A vault's or a session's
 * host names `headers` too: its own header and the common key headers (`keyHeadersFor`), each
 * replaced when a request carries it, so a client's own key header gets the value. A host several
 * variables name, usable or not, also replaces each of their own headers (at most
 * `MAX_KEY_HEADERS`): every stand-in is the same, so a variable whose header the rule didn't
 * replace would leave the sandbox unasked, and the header the request carried is what tells the
 * decide route which variable it meant.
 */
import type { TenantContext } from "../../tenant/context.js";
import type { SessionVariable } from "../../gates/credential-provider.js";
import { keyHeadersFor } from "@nylorun/core/contracts";
import { environmentSecretHosts } from "../../vault/service.js";
import { withinCeiling } from "../resolve.js";
import type { PodSpec } from "./client.js";

/** The most keyed hosts one sandbox's policy holds (the sandboxes service's bound). */
export const MAX_KEY_HOSTS = 200;

/** The most sessions of a sandbox whose variables are read: those with a running turn first. */
export const MAX_KEY_SESSIONS = 16;

/** The most headers one keyed host's rule replaces (Substrate's bound, the sandboxes service's). */
export const MAX_KEY_HEADERS = 16;

export async function podKeysOf(
  ctx: Pick<TenantContext, "store" | "credentialProvider">,
  input: {
    readonly sandboxId: string;
    readonly owner?: string;
    readonly ceiling?: readonly string[];
  },
): Promise<NonNullable<PodSpec["keys"]>> {
  const hosts = new Map<string, string>();
  /** Every session variable's own header on a host, after the host's own: replaced there too. */
  const also = new Map<string, Set<string>>();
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
      for (const host of variable.hosts) {
        if (!keyable(host)) continue;
        if (!into.has(host)) into.set(host, variable.header);
        let headers = also.get(host);
        if (!headers) also.set(host, (headers = new Set()));
        headers.add(variable.header.toLowerCase());
      }
    };
    for (const sessionId of ids) {
      const { variables, unavailable } = await sessions.sessionVariables(ctx.store.tenantId, sessionId);
      for (const variable of variables) add(hosts, variable);
      for (const variable of unavailable) add(unusable, variable);
    }
    for (const [host, header] of unusable) if (!hosts.has(host)) hosts.set(host, header);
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
    .map(([host, header]) => ({ host, header, ...(vaulted.has(host) ? { headers: headersOf(header, also.get(host)) } : {}) }));
  return { sandbox: input.sandboxId, hosts: list };
}

/** A vaulted host's replaced headers: its own and the common key headers, then the others' own. */
function headersOf(own: string, others: ReadonlySet<string> | undefined): string[] {
  return [...new Set([...keyHeadersFor(own), ...(others ?? [])])].slice(0, MAX_KEY_HEADERS);
}
