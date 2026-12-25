/**
 * What the gates service opens of the Tenant: its vault's host model, and nothing else. The
 * full Tenant (`TenantRuntime.open`) migrates its database, creates its key file and starts
 * its services; the gate does none of that. The database holds one Tenant:
 * the gate reads which one from it, refuses a database whose Tenant schema isn't at this
 * build's version (the Runtime migrates it when it opens the Tenant) and never creates a vault
 * key. The vault is opened once and kept. A hosted Tenant of the same database (`tenant/hosted.ts`)
 * is opened by its id, from its own directory.
 */
import type { Credential } from "@earendil-works/pi-ai";
import type { ModelFailureOutcome } from "@nylorun/core/define";
import { isTenantId } from "@nylorun/core/compatibility";
import { keyHeadersFor } from "@nylorun/core/contracts";
import { failure } from "../shared/model/classify.js";
import type { PostgresClient } from "../store/postgres/connect.js";
import { database } from "../store/postgres/db.js";
import { expectedSchemaVersion, readSchemaVersion } from "../store/postgres/migrate.js";
import { listTenants, readTenantEnvelope } from "../store/postgres/tenant.js";
import { createPostgresSessionStore } from "../store/postgres/store.js";
import { hostedTenantPaths, tenantPaths } from "../tenant/paths.js";
import { readVaultKek } from "../vault/kek.js";
import { HostModelVault } from "../vault/host-model.js";
import { VaultService, type AuthorizeResult, type HostModelSecret } from "../vault/service.js";
import {
  CREDENTIAL_UNAVAILABLE,
  sessionCredentials,
  type McpCredentialRequest,
  type SessionCredentialSource,
} from "../vault/sources.js";
import type { CredentialProvider, SessionVariable, UnavailableSessionVariable } from "./credential-provider.js";
import { HEADERS_UNSEEN, standInHeader, type EgressCredentialRelease, type EgressReleaseHeaders } from "./egress-credentials.js";
import { egressAllows } from "./egress.js";
import { sessionEgressRecorder, type EgressRequestFacts } from "./egress-request.js";
import {
  credentialMissingRecorder,
  credentialUsedRecorder,
  type CredentialMissingReport,
  type CredentialUsedFacts,
} from "./credential-missing.js";
import type { Logger } from "../tenant/types.js";
import type { SessionStore } from "../store/types.js";
import type { OutboundPolicy } from "../shared/outbound.js";
import type { Session } from "../tenant/context.js";
import { inProcessKeys, type Keys } from "../keys/keys.js";
import { SigningKeys } from "../tenant/signing-keys.js";

/** The Tenant, as a model call needs it. */
export interface TenantVault {
  readonly tenantId: string;
  /** A hosted Tenant of the database, not the Host's own (`tenant/hosted.ts`). */
  readonly hosted: boolean;
  /** The Tenant's store, for the usage ledger. */
  readonly store: SessionStore;
  /** The Tenant's home: secrets found there are redacted from failure messages. */
  readonly root: string;
  /**
   * The host model a call uses: the subagent's own model it names (`requested`, `subagent-model`),
   * else its session's own model (`session-model`), else the Tenant's.
   */
  readHostModel(sessionId?: string, requested?: string): Promise<HostModelSecret | undefined>;
  /** Writes back a credential pi-ai refreshed (OAuth) to `provider`'s, else the active one's. */
  writeHostCredential(credential: Credential, provider?: string): Promise<void>;
  /** A session, for the remote MCP servers its pinned manifest declares. */
  session(sessionId: string): Promise<Session | undefined>;
  /**
   * The authorization of one request to a session's remote MCP server: its
   * credential from the vault of the session's Agent.
   */
  authorizeMcp(sessionId: string, request: McpCredentialRequest): Promise<AuthorizeResult>;
  /** Vault writes and token signing with the Tenant's vault key (the keys service). */
  keys(): Keys;
  /** Whether the Environment's vault has an `environment_secret` bound to `host`. */
  environmentSecretBound(environmentId: string, host: string): Promise<boolean>;
  /**
   * The header set on one request to `host`: an `environment_secret` of the sandbox's vault
   * bound to it, else the variable of a session running there whose value the credential provider
   * may set on `host` (when it answers sessions'). `headers` are the request's own, as the sandbox
   * sent them, or `HEADERS_UNSEEN` (the decide route): a request that sends the stand-in of a
   * variable the sandbox can't use is refused. `sent` is the request header the stand-in travels
   * in (`standInHeader`, or the decide route's reference): the header set, its value made for it.
   */
  releaseEnvironmentSecret(
    environmentId: string,
    host: string,
    headers?: EgressReleaseHeaders,
    sent?: string,
  ): Promise<EgressCredentialRelease>;
  /**
   * Whether a session running on the sandbox has a variable from the credential provider whose
   * value may be set on `host` (`true`: egress-gate lets it through on 443 and sets it), or only one
   * its sandbox can't use (`"unavailable"`: egress-gate reads each request's header, refuses one
   * that sends its stand-in, and sends nothing on unless `host` is allowed otherwise). False
   * without one.
   */
  sessionKeyed?(environmentId: string, host: string): Promise<boolean | "unavailable">;
  /** Forgets the credential provider's kept model key of a session: the model provider refused it. */
  dropProviderKey?(sessionId: string, provider: string): void;
  /**
   * Records one credentialed request egress-gate sent for the sandbox as `egress.request`: on
   * `sessionId`'s record, else on the one session running on the sandbox (none when several are).
   */
  reportEgress?(environmentId: string, sessionId: string | undefined, facts: EgressRequestFacts): void;
  /**
   * Records that a value went out where egress can't report the request (the decide route), as
   * `credential.used`: on `sessionId`'s record, else on the one session running on the sandbox.
   */
  reportUsed?(environmentId: string, sessionId: string | undefined, facts: CredentialUsedFacts): void;
}

export interface TenantVaults {
  /** Every Tenant's store of the database, the Host's own first: what the gate prunes. */
  all(): Promise<TenantVault[]>;
  /**
   * Opens the Tenant's vault, or rejects with a `GateRefusal`. `tenantId`, when the caller
   * names one, must be the database's Tenant.
   */
  open(tenantId?: string): Promise<TenantVault>;
}

/** A call the gate refuses before the provider is called; it answers with `outcome`. */
export class GateRefusal extends Error {
  constructor(readonly outcome: ModelFailureOutcome) {
    super(outcome.message);
    this.name = "GateRefusal";
  }
}

export interface TenantVaultsOptions {
  readonly sql: PostgresClient;
  /** The Host root; the gate reads `keys/vault-kek` and `tenant/home` under it. */
  readonly hostRoot: string;
  /** How the keys service's tool preview reaches a server (`NYLORUN_ENDPOINT_*`). */
  readonly delivery?: OutboundPolicy;
  /** The outside credential provider: sessions' credentials, when it answers them. */
  readonly provider?: CredentialProvider;
  /** Where a failed `egress.request` write is logged. */
  readonly logger?: Logger;
}

export function createTenantVaults(options: TenantVaultsOptions): TenantVaults {
  const { sql, hostRoot } = options;
  let opened: TenantVault | undefined;

  function build(tenantId: string, hosted = false): TenantVault {
    const paths = hosted ? hostedTenantPaths(hostRoot, tenantId) : tenantPaths(hostRoot);
    const store = createPostgresSessionStore({ sql, tenantId });
    let kek: Buffer | undefined;
    const readKek = () => {
      kek ??= readVaultKek({ vaultKekPath: paths.kek });
      if (!kek)
        throw new GateRefusal(
          failure(
            "auth",
            "The Tenant's vault key is missing on the gateway container; check that it mounts the Host's keys directory, which `nylorun start` creates",
            false,
          ),
        );
      return kek;
    };
    const sessions = options.provider?.sessionCredential ? options.provider : undefined;
    const vault = new HostModelVault({ store, kek: readKek, ...(sessions ? { provider: sessions } : {}) });
    const credentials = new VaultService({ store, kek: readKek });
    const source: SessionCredentialSource | undefined = sessions ? { tenantId, provider: sessions } : undefined;
    const recorder = options.logger ? sessionEgressRecorder(store, options.logger, "egress-gate") : undefined;
    const missing = sessions ? credentialMissingRecorder(store, options.logger) : undefined;
    const used = credentialUsedRecorder(store, options.logger);
    /** The sessions running on the sandbox now, by id: at most 16, as `agent.egress` names them. */
    const running = async (environmentId: string) =>
      (await store.tx((t) => t.sessionsOnEnvironment<Session>(environmentId)))
        .filter((session) => typeof session.activeTurnId === "string")
        .map((session) => session.id)
        .sort()
        .slice(0, 16);

    const keys = inProcessKeys({
      store,
      vault: credentials,
      signingKeys: new SigningKeys({ tenantId, kek: readKek }),
      kek: readKek,
      ...(options.delivery ? { policy: options.delivery } : {}),
    });
    const session = (sessionId: string) =>
      store.tx((t) => t.get<Session>("sessions", sessionId));
    return {
      tenantId,
      hosted,
      store,
      root: paths.home,
      readHostModel: (sessionId, requested) => vault.readHostModel(sessionId, requested),
      writeHostCredential: (credential, provider) => vault.updateHostCredential(credential, provider),
      session,
      authorizeMcp: (sessionId, request) =>
        authorizeSessionMcp(credentials, session, sessionId, request, source),
      keys: () => keys,
      environmentSecretBound: (environmentId, host) => credentials.environmentSecretBound(environmentId, host),
      async releaseEnvironmentSecret(environmentId, host, headers, sent) {
        const own = await credentials.releaseEnvironmentSecret({ environmentId, host, ...(sent ? { sent } : {}) });
        if (own.status !== "none" || !sessions) return own;
        return releaseSessionVariable(sessions, tenantId, await running(environmentId), host, missing, headers, sent);
      },
      ...(sessions
        ? {
            async sessionKeyed(environmentId: string, host: string) {
              const found = await sessionVariableFor(sessions, tenantId, await running(environmentId), host);
              return found === undefined ? false : found.unavailable ? ("unavailable" as const) : true;
            },
          }
        : {}),
      dropProviderKey: (sessionId, provider) => vault.dropProviderKey(sessionId, provider),
      ...(recorder
        ? {
            reportEgress(environmentId: string, sessionId: string | undefined, facts: EgressRequestFacts) {
              if (sessionId !== undefined) return recorder(sessionId, facts);
              void running(environmentId)
                .then((ids) => {
                  if (ids.length === 1) recorder(ids[0]!, facts);
                })
                .catch(() => undefined);
            },
            reportUsed(environmentId: string, sessionId: string | undefined, facts: CredentialUsedFacts) {
              if (sessionId !== undefined) return used(sessionId, facts);
              void running(environmentId)
                .then((ids) => {
                  if (ids.length === 1) used(ids[0]!, facts);
                })
                .catch(() => undefined);
            },
          }
        : {}),
    };
  }

  /** The database's Tenant, once its schema is at this build's version. */
  async function load(): Promise<TenantVault> {
    const version = await readSchemaVersion(database(sql));
    const expected = expectedSchemaVersion();
    if (version === undefined || version === 0)
      throw new GateRefusal(
        failure("transient", "The Tenant's database is not migrated yet; the Runtime does that when it starts", true),
      );
    if (version !== expected)
      throw new GateRefusal(
        failure(
          "transient",
          `The Tenant is at schema version ${version}; the gateway serves version ${expected}`,
          version < expected,
        ),
      );
    const envelope = await readTenantEnvelope(sql).catch(() => undefined);
    if (!envelope)
      throw new GateRefusal(
        failure("transient", "The database holds no Tenant yet; the Runtime creates it when it starts", true),
      );
    return build(envelope.id);
  }

  /** Hosted Tenants' vaults, opened once each. */
  const hosted = new Map<string, Promise<TenantVault>>();
  async function loadHosted(tenantId: string): Promise<TenantVault> {
    const envelope = await readTenantEnvelope(sql, tenantId).catch(() => undefined);
    if (!envelope)
      throw new GateRefusal(failure("invalid_request", `Tenant ${tenantId} is not this installation's Tenant`, false));
    return build(envelope.id, true);
  }

  const vaults: TenantVaults = {
    async all() {
      const own = (opened ??= await load());
      const others = (await listTenants(sql)).filter((tenant) => !tenant.primary);
      return [own, ...(await Promise.all(others.map((tenant) => vaults.open(tenant.id))))];
    },

    async open(tenantId) {
      if (tenantId !== undefined && !isTenantId(tenantId))
        throw new GateRefusal(failure("invalid_request", "Not a Tenant id", false));
      opened ??= await load();
      if (tenantId === undefined || tenantId === opened.tenantId) return opened;
      // Another Tenant of the database: a hosted one (its run token is signed with its own keys).
      let pending = hosted.get(tenantId);
      if (!pending) {
        pending = loadHosted(tenantId);
        hosted.set(tenantId, pending);
        // A Tenant not there (yet) is asked again next time.
        pending.catch(() => hosted.delete(tenantId));
      }
      return pending;
    },
  };
  return vaults;
}

/** A session's variable that may be set on a host, or one its sandbox can't use there. */
export type SessionVariableMatch =
  | { readonly sessionId: string; readonly variable: SessionVariable; readonly unavailable?: undefined }
  | { readonly sessionId: string; readonly variable: UnavailableSessionVariable; readonly unavailable: true };

/**
 * The first of `sessionIds` (the sessions running on a sandbox, by id) with a variable from the
 * credential provider that may be set on `host`: one whose hosts hold it, exactly or by
 * `*.suffix`. When none has one, the first with such a variable its sandbox can't use
 * (`unavailable`). A variable with no hosts is never released.
 *
 * `sent`, the header the request carried a stand-in in, picks among several: a variable whose own
 * header it is comes first, usable or not, then one it is a common key header of (`keyHeadersFor`),
 * then any. Every stand-in is the same, so on the decide route (no header values) that header is
 * what says which variable the request meant: two variables on one host each keep their own.
 */
export async function sessionVariableFor(
  provider: Pick<CredentialProvider, "sessionVariables">,
  tenantId: string,
  sessionIds: readonly string[],
  host: string,
  sent?: string,
): Promise<SessionVariableMatch | undefined> {
  if (!provider.sessionVariables) return undefined;
  const on = (entry: SessionVariable) => entry.hosts.length > 0 && egressAllows(host, entry.hosts);
  const header = sent?.toLowerCase();
  const fit = (variable: SessionVariable) =>
    header === undefined || variable.header.toLowerCase() === header ? 0 : keyHeadersFor(variable.header).includes(header) ? 1 : 2;
  let best: { match: SessionVariableMatch; rank: number } | undefined;
  const consider = (match: SessionVariableMatch) => {
    // Own header, then common key header, then any; at each, usable before not, sessions in order.
    const rank = fit(match.variable) * 2 + (match.unavailable ? 1 : 0);
    if (!best || rank < best.rank) best = { match, rank };
  };
  for (const sessionId of sessionIds) {
    const { variables, unavailable } = await provider.sessionVariables(tenantId, sessionId);
    for (const variable of variables) if (on(variable)) consider({ sessionId, variable });
    for (const variable of unavailable) if (on(variable)) consider({ sessionId, variable, unavailable: true });
    if (best?.rank === 0) break;
  }
  return best?.match;
}

/**
 * Whether a request sends the stand-in a provider variable is set to, in `header` or any other
 * header, as a whole value or a part of one (`Bearer nylorun_managed`).
 */
function sendsStandIn(headers: EgressReleaseHeaders | undefined, header: string): boolean {
  if (headers === HEADERS_UNSEEN) return true;
  return standInHeader(headers ?? {}, header) !== undefined;
}

/** The refusal's message for a variable the session's sandbox can't use: its name, never a value. */
function unavailableVariableMessage(name: string, host: string): string {
  return `${name} is not available for ${host.toLowerCase()}: no vault of this session's sandbox has a value for it`;
}

/**
 * The header egress-gate sets on a request to `host` from a provider variable of one of
 * `sessionIds` (`sessionVariableFor`): its whole value, asked of the provider for that session,
 * name and host, in the header the provider named. `none` when no session's variable may be set
 * on `host`; refused (`credential_unavailable`) when the provider has no value or does not answer.
 * A provider with no value for it (`404 not_found`) is reported to `missing`, with the reason and
 * vault it gave: the session's `credential.missing`.
 *
 * When no session's variable may be set on `host` but one its sandbox can't use may, a request
 * whose `headers` send that variable's stand-in in its header is refused (`credential_unavailable`,
 * with a message naming the variable) and reported to `missing` with the provider's reason and
 * vault; one that doesn't is `none`, sent on as it is.
 */
export async function releaseSessionVariable(
  provider: Pick<CredentialProvider, "sessionVariables" | "sessionCredential">,
  tenantId: string,
  sessionIds: readonly string[],
  host: string,
  missing?: CredentialMissingReport,
  headers?: EgressReleaseHeaders,
  sent?: string,
): Promise<EgressCredentialRelease> {
  const found = provider.sessionCredential ? await sessionVariableFor(provider, tenantId, sessionIds, host, sent) : undefined;
  if (!found) return { status: "none" };
  if (found.unavailable) {
    const { sessionId, variable } = found;
    if (!sendsStandIn(headers, variable.header)) return { status: "none" };
    missing?.(sessionId, {
      kind: "variable",
      name: variable.name,
      host: host.toLowerCase(),
      reason: variable.reason,
      ...(variable.vault === undefined ? {} : { vault: variable.vault }),
    });
    return { status: "refused", reason: CREDENTIAL_UNAVAILABLE, message: unavailableVariableMessage(variable.name, host) };
  }
  const { sessionId, variable } = found;
  // The header the value goes in, when it isn't the variable's own: the provider makes the value
  // for it (`injectValueFor`), so a stand-in in `x-goog-api-key` gets the bare key.
  const into = sent !== undefined && sent !== variable.header.toLowerCase() ? sent : undefined;
  const answer = await provider.sessionCredential!(tenantId, sessionId, {
    kind: "variable",
    name: variable.name,
    host,
    ...(into ? { header: into } : {}),
  });
  if (answer.status === "none")
    missing?.(sessionId, {
      kind: "variable",
      name: variable.name,
      host: host.toLowerCase(),
      ...(answer.reason === undefined ? {} : { reason: answer.reason }),
      ...(answer.vault === undefined ? {} : { vault: answer.vault }),
    });
  if (answer.status !== "found" || answer.value === undefined) return { status: "refused", reason: CREDENTIAL_UNAVAILABLE };
  return {
    status: "released",
    header: into ?? variable.header,
    value: answer.value,
    credentialId: `provider:${variable.name}`,
    name: variable.name,
    source: "provider",
    sessionId,
  };
}

/**
 * A request to a session's remote MCP server, authorized from its sandbox's vault, else the
 * credential provider (`source`): what the loop does in its own process (`tenant/effects.ts`
 * `authorize`). The sandbox comes from the session row.
 */
export async function authorizeSessionMcp(
  vault: Pick<VaultService, "authorize">,
  session: (sessionId: string) => Promise<Session | undefined>,
  sessionId: string,
  request: McpCredentialRequest,
  source?: SessionCredentialSource,
): Promise<AuthorizeResult> {
  const found = await session(sessionId);
  if (!found) throw new Error(`Session ${sessionId} not found`);
  return sessionCredentials(vault, { ...found, id: sessionId }, request, source);
}

/** How many sandboxes `sandboxVaults` remembers the Tenant of. */
export const SANDBOX_TENANTS_MAX = 4096;

/**
 * The vault of the Tenant whose store holds Environment `sandboxId`: the Host's own, else the
 * hosted Tenant that has it. One installation's Runtime serves several Tenants, and a keyed request
 * at Substrate's egress names only its sandbox. A sandbox never changes Tenant, so the answer is
 * remembered (the most recent `max`); one no Tenant holds gets the Host's own, which answers it as
 * missing, and is asked again next time.
 */
export function sandboxVaults(
  vaults: TenantVaults,
  max: number = SANDBOX_TENANTS_MAX,
): (sandboxId: string) => Promise<TenantVault> {
  const owners = new Map<string, string>();
  const holds = async (vault: TenantVault, sandboxId: string) =>
    Boolean(await vault.store.tx((t) => t.environment(sandboxId)));
  const remember = (sandboxId: string, vault: TenantVault) => {
    owners.delete(sandboxId);
    owners.set(sandboxId, vault.tenantId);
    if (owners.size > max) owners.delete(owners.keys().next().value!);
    return vault;
  };
  return async (sandboxId) => {
    const own = await vaults.open();
    const known = owners.get(sandboxId);
    if (known !== undefined) return known === own.tenantId ? own : vaults.open(known);
    if (await holds(own, sandboxId)) return remember(sandboxId, own);
    for (const vault of await vaults.all()) {
      if (vault.tenantId !== own.tenantId && (await holds(vault, sandboxId))) return remember(sandboxId, vault);
    }
    return own;
  };
}
