/**
 * The gates service's process: one listener serving the Model Gate's and
 * the Tool Gate's routes (`api/gate/routes.ts`), behind the same `Host` check as the Runtime's
 * listeners.
 * It opens no Tenant runtime, no Restate endpoint and no stream relay, and runs no migration;
 * it needs only the Postgres pool and the Host's tenant directory (read-only). Run tokens
 * verify against the Tenant's public keys and session rows in that database.
 *
 * Nothing is written while a model call runs, so the server's request timeout sits above the
 * gate's longest call. Closing stops accepting calls, lets running ones finish for up to
 * `drainMs`, then aborts them (their providers' requests with them).
 */
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { getRequestListener } from "@hono/node-server";
import { createGatesApp } from "../api/gate/routes.js";
import { createModelCallHandler } from "../gates/handler.js";
import { createInflightCalls, type InflightCallsOptions } from "../gates/inflight.js";
import { createMcpHandler } from "../gates/mcp-handler.js";
import { createToolCalls } from "../gates/tool-calls.js";
import type { openMcpServer } from "../shared/mcp/connect.js";
import type { OutboundPolicy } from "../shared/outbound.js";
import { existsSync } from "node:fs";
import { tenantPaths } from "../tenant/paths.js";
import { staleRun, verifyRunToken, type RunTokenKeyCache } from "../tenant/run-token.js";
import { createFsBlobStore, type BlobStore } from "../blob/index.js";
import { createTenantVaults, GateRefusal, sandboxVaults, type TenantVaults } from "../gates/tenant-vaults.js";
import { tokenTenant } from "../tenant/jwt.js";
import { journalCheck } from "../gates/journal.js";
import { readRuntimeLimits } from "../tenant/runtime-limits.js";
import { probeDatabase } from "../infra/database.js";
import type { PostgresClient } from "../store/postgres/connect.js";
import { postgresSessionAgent } from "../store/postgres/session-agent.js";
import type { Logger } from "../tenant/types.js";
import { bindListener, headerValue, isAllowedRequestHost, sendRejected } from "./http.js";
import type { EgressConfig, GatesConfig } from "./stack-config.js";
import {
  startEgressGate,
  storeEgressRecord,
  storeEgressSandboxes,
  type EgressGate,
  type StartEgressGateOptions,
} from "../gates/egress.js";
import { verifyEgressToken, type EgressTokenKeyCache } from "../sandbox/egress-token.js";
import { leafKeyPair } from "../keys/x509.js";
import {
  createCredentialProvider,
  type CredentialProvider,
  type CredentialProviderSettings,
} from "../gates/credential-provider.js";
import { hostTuning } from "../tuning.js";

export interface StartGatesOptions {
  readonly gates: GatesConfig;
  readonly logger: Logger;
  /** The Host root, for the Tenant's vault key. Required unless `vaults` is given. */
  readonly hostRoot?: string;
  /** The pool for the Tenant's vault and readiness. Required unless `vaults` is given. */
  readonly database?: PostgresClient;
  /** Replaces the Postgres-backed Tenant vault (tests). */
  readonly vaults?: TenantVaults;
  /** How long `close` lets running calls finish. Default `gates.drainMs` (Host tuning, 10 s). */
  readonly drainMs?: number;
  /** How long keyed outcomes are kept, and how many (tests). */
  readonly inflight?: InflightCallsOptions;
  /**
   * How the gate may call MCP servers (`NYLORUN_ENDPOINT_*`).
   * Default: no limits.
   */
  readonly delivery?: OutboundPolicy;
  /** How long an MCP connection may sit unused. Default `gates.mcpIdleMs` (Host tuning, 15 min). */
  readonly mcpIdleMs?: number;
  /** Tests replace how a remote MCP server is opened. */
  readonly openMcp?: typeof openMcpServer;
  /**
   * Serve the keys service too (`--service gates,keys`): vault writes and token signing
   * with the Tenant's vault key. The gateway is then not ready until the key file is there.
   */
  readonly keys?: boolean;
  /**
   * The Object store model-gate reads the files a prompt names from (protocol 6): the stack's
   * `s3` store. Without one, the Tenant's `fs` store under the Host root, when there is one.
   */
  readonly blobs?: BlobStore;
  /**
   * The outside credential provider (`NYLORUN_CREDENTIAL_PROVIDER_*`): with its session calls on,
   * an MCP server's credential the sandbox's vault lacks, and a `provider` model's key, are asked
   * of it per session.
   */
  readonly credentialProvider?: CredentialProvider;
}

export interface GatesServer {
  /** Where the gate listens, e.g. `http://0.0.0.0:4100`. */
  readonly url: string;
  readonly server: Server;
  close(): Promise<void>;
}

export async function startGates(options: StartGatesOptions): Promise<GatesServer> {
  const { gates, logger, database } = options;
  let vaults = options.vaults;
  if (!vaults) {
    if (!database || options.hostRoot === undefined)
      throw new Error("startGates needs the Postgres pool and the Host root");
    vaults = createTenantVaults({
      sql: database,
      hostRoot: options.hostRoot,
      logger,
      ...(options.delivery ? { delivery: options.delivery } : {}),
      ...(options.credentialProvider ? { provider: options.credentialProvider } : {}),
    });
  }
  const blobs =
    options.blobs ??
    (options.hostRoot !== undefined
      ? createFsBlobStore({ root: tenantPaths(options.hostRoot).blobs })
      : undefined);
  const tuning = hostTuning().gates;
  const inflight = createInflightCalls(options.inflight);
  const mcpIdleMs = options.mcpIdleMs ?? tuning.mcpIdleMs;
  const mcp = createMcpHandler({
    vaults,
    logger,
    idleMs: mcpIdleMs,
    ...(options.openMcp ? { open: options.openMcp } : {}),
    ...(options.delivery ? { delivery: options.delivery } : {}),
  });
  const toolCalls = createToolCalls({
    vaults,
    logger,
    ...(options.inflight ? { inflight: options.inflight } : {}),
  });
  const sweep = setInterval(
    () => void mcp.sweep(),
    Math.max(tuning.mcpSweepMinMs, Math.min(mcpIdleMs, tuning.mcpSweepMaxMs)),
  );
  sweep.unref();
  const prune = setInterval(() => void toolCalls.prune(), tuning.toolCrossingPruneMs);
  prune.unref();
  // Run tokens verify against the Tenant's public keys and session rows: the same
  // database the ledger and `tool_crossings` use. The token's issuer picks the Tenant, a hosted
  // one's included; its signature is then checked against that Tenant's keys only, so naming
  // another Tenant gains nothing.
  const publicKeys: RunTokenKeyCache = new Map();
  const app = createGatesApp({
    token: gates.token,
    runs: {
      async verify(raw) {
        let vault: Awaited<ReturnType<typeof vaults.open>>;
        try {
          vault = await vaults.open(tokenTenant(raw));
        } catch (error) {
          if (error instanceof GateRefusal) return { ok: false, reason: "run_token_tenant_unknown" };
          throw error;
        }
        return verifyRunToken(vault.store, vault.tenantId, raw, publicKeys);
      },
      stale: async (claims) => staleRun((await vaults.open(claims.tenantId)).store, claims),
    },
    inflight,
    modelGate: createModelCallHandler({
      vaults,
      logger,
      ...(blobs ? { blobs } : {}),
    }),
    ready: async () => {
      // The keys service needs the vault key, which `nylorun start` writes; it never creates one.
      if (options.keys && options.hostRoot !== undefined && !existsSync(tenantPaths(options.hostRoot).kek))
        return false;
      if (!database) return true;
      try {
        await probeDatabase(database, AbortSignal.timeout(tuning.probeTimeoutMs));
        return true;
      } catch {
        return false;
      }
    },
    // The Runtime limits of the request's Tenant, read from its database for each call.
    limits: async (tenantId) => (await vaults.open(tenantId)).store.tx((t) => readRuntimeLimits(t)),
    mcp,
    toolCalls,
    journal: journalCheck(vaults),
    logger,
    // The keys of the Tenant core names: a hosted Tenant signs and writes with its own.
    ...(options.keys ? { keys: async (tenantId) => (await vaults.open(tenantId)).keys() } : {}),
  });
  const listener = getRequestListener(app.fetch);
  const inFlight = new Set<ServerResponse>();
  // The configured Host values, plus the loopback forms of the port actually bound (probes
  // from inside the container; port 0 in tests).
  let allowedHosts = gates.listen.allowedHosts;
  const server = createServer((req, res) => {
    if (
      !isAllowedRequestHost(headerValue(req, "host"), {
        port: gates.listen.port,
        host: gates.listen.host,
        allowedHosts,
      })
    )
      return sendRejected(res, 421, "host_rejected", "Host header is not an allowed address of the gateway");
    inFlight.add(res);
    res.once("close", () => inFlight.delete(res));
    void listener(req, res);
  });
  // Above the gate's 600 s provider request timeout and the loop's client timeout
  // (`gates.clientTimeoutMs`): the tuning refuses one at or below the other.
  server.requestTimeout = tuning.requestTimeoutMs;
  await bindListener(server, gates.listen.port, gates.listen.host, (error) =>
    logger.error("listener_error", { error: error.message }),
  );
  const port = (server.address() as AddressInfo).port;
  allowedHosts = [
    ...new Set([...allowedHosts, `localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`]),
  ];
  const url = `http://${gates.listen.host.includes(":") ? `[${gates.listen.host}]` : gates.listen.host}:${port}`;

  let closing: Promise<void> | undefined;
  return {
    url,
    server,
    close() {
      closing ??= (async () => {
        const closed = new Promise<void>((resolve) => server.close(() => resolve()));
        server.closeIdleConnections();
        const deadline = Date.now() + (options.drainMs ?? tuning.drainMs);
        while (inFlight.size > 0 && Date.now() < deadline)
          await new Promise((resolve) => setTimeout(resolve, tuning.drainPollMs));
        // Closing a running call's connection aborts an unkeyed one; keyed calls stop here.
        server.closeAllConnections();
        inflight.close();
        toolCalls.close();
        clearInterval(sweep);
        clearInterval(prune);
        await mcp.closeAll();
        await closed;
      })();
      return closing;
    },
  };
}

export interface StartEgressOptions {
  readonly egress: EgressConfig;
  readonly logger: Logger;
  /** The pool for the Tenant's keys and sandboxes. Required unless `vaults` is given. */
  readonly database?: PostgresClient;
  /** The Host root. Required unless `vaults` is given. */
  readonly hostRoot?: string;
  /** Replaces the Postgres-backed Tenant (tests). */
  readonly vaults?: TenantVaults;
  /** Replaces how sandboxes are read, and the gate's limits and hooks (tests). */
  readonly gate?: Partial<Omit<StartEgressGateOptions, "listen" | "logger" | "verify">>;
  /**
   * The outside credential provider (`NYLORUN_CREDENTIAL_PROVIDER_*`, Host feature
   * `credential-provider`): the hosts it lists for an Agent's owner are handed to it, and, with
   * its session calls on, the variables of the sessions running on a sandbox are set on the
   * hosts it names for them. Its settings, or a client the process shares.
   */
  readonly credentialProvider?: CredentialProviderSettings | CredentialProvider;
}

/**
 * egress-gate (`--service egress`): pods' CONNECT proxy, verifying egress tokens against the
 * Tenant's public keys and reading its sandboxes from the same database as the gates, where it
 * also records each connection. With a credential provider, the hosts it lists for an
 * Agent's owner are terminated and handed to it.
 */
export async function startEgress(options: StartEgressOptions): Promise<EgressGate> {
  const { database } = options;
  let vaults = options.vaults;
  if (!vaults) {
    if (!database || options.hostRoot === undefined)
      throw new Error("startEgress needs the Postgres pool and the Host root");
  }
  const provider =
    options.credentialProvider === undefined
      ? undefined
      : "forwardUrl" in options.credentialProvider
        ? options.credentialProvider
        : createCredentialProvider(options.credentialProvider, {
            logger: options.logger,
            ...(database ? { sessionAgent: postgresSessionAgent(database) } : {}),
          });
  vaults ??= createTenantVaults({
    sql: database!,
    hostRoot: options.hostRoot!,
    logger: options.logger,
    ...(provider ? { provider } : {}),
  });
  const tenant = vaults;
  // A sandbox's reads and keys are its own Tenant's, which may be a hosted one.
  const vaultOf = sandboxVaults(tenant);
  const publicKeys: EgressTokenKeyCache = new Map();
  return startEgressGate({
    listen: options.egress.listen,
    logger: options.logger,
    async verify(raw) {
      const vault = await tenant.open();
      return verifyEgressToken(vault.store, vault.tenantId, raw, publicKeys);
    },
    sandboxes: { live: async (sandboxId) => storeEgressSandboxes((await vaultOf(sandboxId)).store).live(sandboxId) },
    // Each connection on the Tenant's record: the gates' one write into it.
    record: {
      runningTurns: async (environmentId) => storeEgressRecord((await vaultOf(environmentId)).store).runningTurns(environmentId),
      write: async (connection) => storeEgressRecord((await vaultOf(connection.agentId)).store).write(connection),
    },
    credentials: {
      bound: async (sandboxId, host) => (await vaultOf(sandboxId)).environmentSecretBound(sandboxId, host),
      release: async (sandboxId, host, headers, sent) =>
        (await vaultOf(sandboxId)).releaseEnvironmentSecret(sandboxId, host, headers, sent),
      async keyed(sandboxId, host) {
        const vault = await vaultOf(sandboxId);
        return vault.sessionKeyed ? vault.sessionKeyed(sandboxId, host) : false;
      },
      report(sandboxId, sessionId, facts) {
        void vaultOf(sandboxId)
          .then((vault) => vault.reportEgress?.(sandboxId, sessionId, facts))
          .catch(() => undefined);
      },
      used(sandboxId, sessionId, facts) {
        void vaultOf(sandboxId)
          .then((vault) => vault.reportUsed?.(sandboxId, sessionId, facts))
          .catch(() => undefined);
      },
      // A fresh key per connection, made here: keys signs its public half and never sees it.
      async leaf(host) {
        const pair = leafKeyPair();
        const cert = await (await tenant.open()).keys().signEgressLeaf(host, pair.publicKey);
        return { key: pair.privateKey, cert };
      },
    },
    ...(provider ? { provider } : {}),
    ...(options.egress.keysToken ? { keysToken: options.egress.keysToken } : {}),
    ...options.gate,
  });
}
