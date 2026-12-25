/**
 * Runtime Host process entry (`@nylorun/runtime/server`).
 *
 * Reads `NYLORUN_HOME` (falls back to `~/.nylorun`), and hands an environment
 * snapshot and argv to `parseStackConfig` (container listen mode, `--service`,
 * stack endpoints). Absolute Host root is resolved once and passed down.
 *
 * Composition: `createInfra` builds the Postgres pool, Durable Session
 * Execution and Durable Streams from the endpoints; `createHostExecution`
 * builds the process's execution; the Host serves the one Tenant its Postgres
 * database holds (`NYLORUN_DATABASE_URL`, required), and creates it there on
 * first start (`NYLORUN_TENANT_ID`, `NYLORUN_TENANT_NAME`), trusting the issuers of the identity file
 * `NYLORUN_IDENTITY_FILE` names (Host feature `trusted-issuers`); with S2, a process running core
 * runs the stream relay, which feeds the Tenant's streams from the record over
 * logical replication (one process at a time holds the slot); with `OTEL_EXPORTER_OTLP_ENDPOINT`
 * it also runs the trace projector, which posts the record's spans over OTLP from a slot of its
 * own; `/ready` reports
 * the Tenant and the infrastructure checks. With an Object store
 * (`NYLORUN_OBJECT_STORE_*`) the Tenant's blobs go to it through the `s3` BlobStore, and a
 * process running core creates its bucket; without one they stay on disk (`fs`). A process
 * running the gates service (the local stack's `gateway` container) starts only the gate, and egress-gate with `egress` (`runGates`): it needs
 * neither host.json nor host-credentials.json, and reads the files a prompt names from the Object store. A process running the harness service (`--service harness`)
 * starts only the harness (`harness/main.ts`), which connects to core's Harness API. With `NYLORUN_HARNESS=remote`
 * the Tenant runs no harness of its own: core starts the Harness API listener (`NYLORUN_HARNESS_LISTEN_*`) and
 * harnesses that present `NYLORUN_HARNESS_TOKEN` run its segments and hold its workspaces. See the startup order
 * in `main()`. Tests compose a Host without this entry, with `createHost` and an injected Tenant module.
 *
 * Live telemetry starts here and only here, for a process running core, loop or the
 * gateway's services (`startProcessTelemetry`): its metrics on `/metrics` (port 9464 by default)
 * and over OTLP, its spans over OTLP when an endpoint is set. A test Host binds no such port.
 */
import { readFileSync, mkdirSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { hostPaths } from "../tenant/paths.js";
import { createTenantModule } from "../tenant/module.js";
import { parseIdentityFile } from "../tenant/identity-file.js";
import { createTrustedIssuers, type TrustedIssuers } from "../tenant/issuers.js";
import { hostPrincipals } from "../tenant/principals.js";
import { createPostgresTenantOpener } from "../tenant/store-pg.js";
import { openTenantRuntime } from "../tenant/runtime.js";
import { createPgoutputSource } from "../adapters/replication/pgoutput.js";
import { assertLogicalReplication } from "../store/postgres/connect.js";
import { createStreamRelay, type StreamRelay } from "../streams/relay/core.js";
import { createPostgresRecordReader, createPostgresTurnMessages } from "../store/postgres/record.js";
import { postgresSessionAgent } from "../store/postgres/session-agent.js";
import { createPostgresSessionStore } from "../store/postgres/store.js";
import { createTraceProjector, TRACE_SLOT, type TraceProjector } from "../traces/projector.js";
import { createOtlpPoster } from "../traces/otlp.js";
import { traceKey } from "../traces/key.js";
import { readRuntimeLimits } from "../tenant/runtime-limits.js";
import type { HostConfigFile, HostCredentialsFile } from "./config.js";
import { configForFactory } from "./config-for.js";
import { createHostedTenants } from "../tenant/hosted.js";
import { hostedBlobPrefix, prefixedBlobStore } from "../blob/prefixed.js";
import { createHost, type CreateHostOptions } from "./create-host.js";
import { createHostExecution } from "./execution.js";
import { baselineEnvironment } from "./environment.js";
import {
  HostListenError,
  EXIT_PORT_IN_USE,
  EXIT_NON_LOOPBACK,
} from "./http.js";
import { createHostLogger } from "./logger.js";
import type { Logger, OpenTenantRuntime } from "../tenant/types.js";
import {
  describeEndpoints,
  describeServices,
  parseStackConfig,
} from "./stack-config.js";
import { createExecution, createInfra } from "../infra/index.js";
import { createDatabase } from "../infra/database.js";
import { startEgress, startGates } from "./gates.js";
import { httpToolGate } from "../gates/tool-client.js";
import { httpKeys } from "../keys/client.js";
import { httpModelGate } from "../gates/http-client.js";
import type { ObjectStoreConfig, StackConfig } from "./stack-config.js";
import { createS3BlobStore, type S3BlobStore } from "../blob/index.js";
import { createRunGrants } from "../tenant/run-grants.js";
import { runHarness } from "../harness/main.js";
import { runComputer } from "../harness/computer.js";
import { loadTicketKey, TICKET_TTL_MS } from "../sandbox/computer.js";
import { startHarnessListener, type HarnessListener } from "../harness-api/ws-server.js";
import { httpSandboxesClient } from "../sandbox/pods/client.js";
import { createCredentialProvider } from "../gates/credential-provider.js";
import { retry } from "../retry.js";
import { hostTuning, useHostTuning } from "../tuning.js";
import { applyTlsProfile } from "../shared/tls-profile.js";
import { useHostIdentity } from "../shared/credentials/host-identity.js";
import { useSessionCredentials } from "../vault/session-credentials.js";
import { useWorkloadToken } from "../shared/credentials/workload-token.js";
import { startTelemetry, type StartedTelemetry } from "../telemetry/setup.js";

const nodeRequire = createRequire(import.meta.url);

function coreVersion(): string {
  try {
    return nodeRequire("@nylorun/core/package.json").version as string;
  } catch {
    return "unknown";
  }
}

function loadJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

/**
 * The trusted issuers of the identity file (`NYLORUN_IDENTITY_FILE`, Host feature
 * `trusted-issuers`). A missing or malformed file stops the boot, naming the issuer and field;
 * a key the file does not define is logged and ignored. An issuer's JWKS is fetched only when a
 * token needs it, so one that is down does not stop the boot.
 */
function loadIssuers(path: string, logger: Logger): TrustedIssuers {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new Error(
      `NYLORUN_IDENTITY_FILE names ${path}, which cannot be read: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return createTrustedIssuers(
    parseIdentityFile(text, path, {
      warn: (message) => logger.warn("identity_file_key_ignored", { message }),
    }),
  );
}

/** The bootstrap management key: 64 hex characters, surrounding whitespace ignored. */
function loadManagementKey(path: string): string {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new Error(
      `NYLORUN_MANAGEMENT_KEY_FILE names ${path}, which cannot be read: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const key = text.trim();
  if (!/^[0-9a-f]{64}$/.test(key))
    throw new Error(
      `NYLORUN_MANAGEMENT_KEY_FILE (${path}) must hold one key of 64 lowercase hex characters, such as \`openssl rand -hex 32\``,
    );
  return key;
}

function resolveHostRoot(): string {
  const fromEnv = process.env.NYLORUN_HOME;
  const root =
    fromEnv && fromEnv.length > 0 ? fromEnv : resolve(homedir(), ".nylorun");
  return resolve(root);
}

/** The Object store's `s3` BlobStore, from `StackConfig.objectStore`. */
function objectStore(config: ObjectStoreConfig): S3BlobStore {
  return createS3BlobStore({
    endpoint: config.endpoint,
    bucket: config.bucket,
    region: config.region,
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
  });
}

/**
 * Creates the Object store's bucket unless it exists, retrying while the store starts. In the
 * background: only artifacts use the store, so a store that stays down is logged (artifact
 * uploads and downloads fail meanwhile) and does not hold up the Host.
 */
async function ensureBucket(
  store: S3BlobStore,
  bucket: string,
  logger: ReturnType<typeof createHostLogger>,
): Promise<void> {
  try {
    const { bucketRetry, bucketAttempts } = hostTuning().objectStore;
    await retry(() => store.ensureBucket(), { ...bucketRetry, attempts: bucketAttempts });
    logger.info("object_store_ready", { bucket });
  } catch (error) {
    logger.error("object_store_unavailable", {
      bucket,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Settings of a removed feature that are still set: logged, never fatal. The credential
 * resolver (`NYLORUN_RESOLVER_*`) is gone in protocol 10. Never logs the values.
 */
function warnRemovedSettings(stack: StackConfig, logger: Logger): void {
  if (stack.removedResolverVariables)
    logger.warn("resolver_removed", {
      variables: stack.removedResolverVariables,
      message:
        "The credential resolver is gone (protocol 10) and these variables are ignored: keep a person's keys in their Environment's vault, or reach their accounts through a gateway",
    });
}

/**
 * Starts the process's telemetry (`telemetry/setup.ts`) after logging, once, each setting read
 * with a warning. Never stops the start: `/metrics` that cannot listen is logged.
 */
async function startProcessTelemetry(stack: StackConfig, logger: Logger): Promise<StartedTelemetry | undefined> {
  for (const warning of stack.warnings ?? [])
    logger.warn(warning.event, { variable: warning.variable, message: warning.message });
  if (!stack.telemetry) return undefined;
  const started = await startTelemetry(stack.telemetry, { logger });
  logger.info("telemetry_config", {
    serviceName: stack.telemetry.resource.serviceName,
    metrics: [
      ...(stack.telemetry.metrics.prometheus ? ["prometheus"] : []),
      ...(stack.telemetry.metrics.otlp ? ["otlp"] : []),
    ],
    spans: stack.telemetry.traces ? "otlp" : "off",
    ...(stack.telemetry.traces ? { sampler: stack.telemetry.traces.sampler.name } : {}),
  });
  return started;
}

/**
 * The gateway's services: the Model Gate's listener (gates, keys) and egress-gate's (egress), over
 * the Postgres pool and the Host's tenant directory. Writes nothing to the Host root (the local
 * stack mounts it read-only).
 */
async function runGates(stack: StackConfig): Promise<void> {
  if (!stack.endpoints.databaseUrl)
    throw new Error(
      `NYLORUN_DATABASE_URL is required for --service ${describeServices(stack.services)}: the gateway reads the Tenant from Postgres (\`nylorun start\` sets it)`,
    );
  const logger = createHostLogger();
  logger.info("host_stack_config", {
    services: [...stack.services],
    ...(stack.packing ? { packing: stack.packing } : {}),
    endpoints: describeEndpoints(stack.endpoints),
    objectStore: stack.objectStore ? "s3" : "none",
    ...(stack.credentialProvider
      ? { credentialProvider: stack.credentialProvider.url, sessionCredentials: stack.credentialProvider.sessions === true }
      : {}),
  });
  warnRemovedSettings(stack, logger);
  const telemetry = await startProcessTelemetry(stack, logger);
  const database = createDatabase(stack);
  const servers: { close(): Promise<void> }[] = [];
  // One client for the gates and egress-gate: they share its kept answers.
  const credentialProvider = stack.credentialProvider
    ? createCredentialProvider(stack.credentialProvider, { logger, sessionAgent: postgresSessionAgent(database) })
    : undefined;
  try {
    if (stack.gates) {
      const server = await startGates({
        gates: stack.gates,
        database,
        hostRoot: resolveHostRoot(),
        logger,
        ...(stack.delivery ? { delivery: stack.delivery } : {}),
        ...(stack.services.has("keys") ? { keys: true } : {}),
        // Model-gate reads the files a prompt names from the Object store (protocol 6).
        ...(stack.objectStore ? { blobs: objectStore(stack.objectStore) } : {}),
        ...(credentialProvider ? { credentialProvider } : {}),
      });
      servers.push(server);
      logger.info("gates_ready", { url: server.url });
    }
    if (stack.egress) {
      const egress = await startEgress({
        egress: stack.egress,
        database,
        hostRoot: resolveHostRoot(),
        logger,
        ...(credentialProvider ? { credentialProvider } : {}),
      });
      servers.push(egress);
      logger.info("egress_ready", { url: egress.url });
    }
  } catch (error) {
    await Promise.all(servers.map((server) => server.close()));
    await database.end({ timeout: hostTuning().postgres.closeTimeoutSeconds });
    await telemetry?.shutdown();
    if (error instanceof HostListenError) {
      logger.error("listen_failed", { message: error.message, exitCode: error.exitCode });
      process.exitCode = error.exitCode;
      return;
    }
    throw error;
  }
  let stopping = false;
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      void Promise.all(servers.map((server) => server.close()))
        .then(() => database.end({ timeout: hostTuning().postgres.closeTimeoutSeconds }))
        .then(() => telemetry?.shutdown())
        .finally(() => process.exit(0));
    });
}

export async function main(): Promise<void> {
  const stack = parseStackConfig(process.env, process.argv.slice(2));
  // Read once, before any service starts: each reads the parts it uses where it uses them.
  if (stack.tuning) useHostTuning(stack.tuning.values, stack.tuning.overrides);
  // Before any connection: every client and server without TLS settings of its own takes these.
  applyTlsProfile(hostTuning().tls.profile);
  useWorkloadToken(stack.workloadToken ?? {});
  useHostIdentity(stack.modelHostIdentity ?? []);
  useSessionCredentials(stack.credentialProvider?.sessions === true);
  if (stack.services.has("gates") || stack.services.has("keys") || stack.services.has("egress"))
    return runGates(stack);
  if (stack.services.has("harness")) return runHarness(stack, baselineEnvironment(process.env));
  if (stack.computer) return runComputer(stack.computer, baselineEnvironment(process.env));
  const hostRoot = resolveHostRoot();
  const paths = hostPaths(hostRoot);
  mkdirSync(paths.home, { recursive: true });
  mkdirSync(paths.tmp, { recursive: true });

  if (!existsSync(paths.config)) {
    throw new Error(
      `Missing host.json at ${paths.config}; run \`nylorun start\` first`,
    );
  }
  if (!existsSync(paths.credentials)) {
    throw new Error(
      `Missing host-credentials.json at ${paths.credentials}; run \`nylorun start\` first`,
    );
  }

  // The Tenant is a Postgres database. Only a Host outside a container (a local
  // development Host) may run without S2, on in-process streams.
  if (!stack.endpoints.databaseUrl) {
    throw new Error(
      "NYLORUN_DATABASE_URL is required: the Postgres URL of the Session Store (`nylorun start` sets it)",
    );
  }
  if (stack.listen && !stack.endpoints.s2Endpoint) {
    throw new Error(
      "NYLORUN_S2_ENDPOINT is required in container mode: the S2 endpoint of Durable Streams (`nylorun start` sets it)",
    );
  }

  const config = loadJson<HostConfigFile>(paths.config);
  const credentials = loadJson<HostCredentialsFile>(paths.credentials);
  const identityFile = stack.tenant?.identityFile;
  const logger = createHostLogger();
  const issuers = identityFile ? loadIssuers(identityFile, logger) : undefined;
  if (issuers)
    logger.info("trusted_issuers", {
      file: identityFile,
      issuers: issuers.issuers.map((issuer) => issuer.config.name),
    });
  warnRemovedSettings(stack, logger);
  const telemetry = await startProcessTelemetry(stack, logger);
  if (stack.deprecatedRole)
    logger.warn("deprecated_flag", {
      flag: "--role",
      use: `--service ${describeServices(stack.services)}`,
    });
  logger.info("host_stack_config", {
    services: [...stack.services],
    ...(stack.packing ? { packing: stack.packing } : {}),
    ...(stack.services.has("loop")
      ? { modelGate: stack.modelGate ? stack.modelGate.url : "in-process" }
      : {}),
    harness: stack.harnessMode ?? "in-process",
    mode: stack.listen ? "container" : "local",
    endpoints: describeEndpoints(stack.endpoints),
    objectStore: stack.objectStore ? "s3" : "fs",
    traces: stack.traces?.export ? "otlp" : "off",
    ...(stack.credentialProvider ? { credentialProvider: stack.credentialProvider.url } : {}),
  });
  const infra = createInfra(stack, { logger });
  const database = infra.database;
  if (!database) throw new Error("NYLORUN_DATABASE_URL did not yield a Postgres pool");

  // A Tenant that should answer with the fixture model carries the Tenant
  // setting (`tenant/model-setting.ts`); the Host has no fixture mode.
  const configOptions = {
    hostRoot,
    logger,
    ...(stack.delivery ? { delivery: stack.delivery } : {}),
    ...(issuers ? { issuers } : {}),
    ...(stack.publicUrl ? { publicUrl: stack.publicUrl } : {}),
    ...(stack.a2a ? { a2a: stack.a2a } : {}),
  };

  // The process's Durable Session Execution: Restate when its endpoints are set, else the
  // in-process memory execution. An invocation that arrives while the Tenant opens waits for it.
  const hostExecution = createHostExecution({
    execution: infra.execution ?? createExecution(stack),
    services: stack.services,
    resolve: (tenantId) => module.worker(tenantId),
    logger,
  });
  // Durable Streams: S2 when configured (always in container mode). Without
  // them (a local Host only) the Tenant keeps in-process streams, whose history
  // does not survive a restart.
  const streams = infra.streams;
  // With S2, the stream relay feeds the Tenant's streams from the record. Every process
  // running core runs one, once the Tenant is open (the relay reads its id); the replication
  // slot lets exactly one be active. Without S2, the Tenant relays its own commits.
  let relay: StreamRelay | undefined;
  // With an OTLP endpoint, the trace projector reads the record on its own slot: one
  // process running core at a time, as for the relay. Without one there is no slot.
  const traceExport = stack.services.has("core") ? stack.traces?.export : undefined;
  let projector: TraceProjector | undefined;
  if ((streams || traceExport) && stack.services.has("core")) await assertLogicalReplication(database);
  const startRelay = (tenantId: string) => {
    if (!streams || !stack.services.has("core") || relay) return;
    const source = createPgoutputSource({
      connectionString: stack.endpoints.databaseUrl!,
      tenantId,
      log: (message, fields) => logger.info(message, fields),
    });
    relay = createStreamRelay({
      source,
      // Every Tenant's record: the relay feeds each Tenant's streams from one slot.
      record: createPostgresRecordReader(database),
      streams,
      log: (message, fields) => logger.info(message, fields),
    });
    relay.start();
  };
  const startProjector = (tenantId: string) => {
    if (!traceExport || projector) return;
    const store = createPostgresSessionStore({ sql: database, tenantId });
    const log = (message: string, fields?: Record<string, unknown>) => logger.info(message, fields);
    const turnMessages = createPostgresTurnMessages(database);
    projector = createTraceProjector({
      source: createPgoutputSource({
        connectionString: stack.endpoints.databaseUrl!,
        tenantId,
        slot: TRACE_SLOT,
        applicationName: "nylorun-trace-export",
        log,
      }),
      post: createOtlpPoster({
        url: traceExport.url,
        headers: traceExport.headers,
        resource: stack.traces!.resource,
        log: (message, fields) => logger.warn(message, fields),
      }),
      key: () => traceKey(store),
      contentBytes: async () => (await store.tx((t) => readRuntimeLimits(t))).traceContentBytes,
      tenantId,
      turnMessage: (sessionId, turnId) => turnMessages(tenantId, sessionId, turnId),
      content: new Set(stack.traces!.content),
      log,
    });
    projector.start();
  };
  // With the gates service the Tenant's vault-backed model calls, remote MCP calls and HTTP
  // tool calls cross it, and this process never reads a model or MCP credential.
  // Their credentials: each advance's run token for its session's model and tool calls,
  // core's credential (NYLORUN_GATES_TOKEN) for MCP requests outside a run.
  const runGrants = stack.modelGate ? createRunGrants() : undefined;
  const modelGate =
    stack.modelGate && runGrants
      ? httpModelGate({ url: stack.modelGate.url, runTokens: runGrants })
      : undefined;
  const toolGate =
    stack.modelGate && runGrants
      ? httpToolGate({ url: stack.modelGate.url, token: stack.modelGate.token, runTokens: runGrants })
      : undefined;
  // With the keys service, vault writes and token signing cross it, and this process never
  // reads the vault key.
  // A hosted Tenant names itself to the keys service, which then uses that Tenant's keys and vault.
  const keysFor = (tenantId?: string) =>
    stack.keys
      ? httpKeys({ url: stack.keys.url, token: stack.keys.token, ...(tenantId === undefined ? {} : { tenantId }) })
      : undefined;
  const keys = keysFor();
  // The Object store: the stack's S3 server through the BlobStore seam, handed to the
  // Tenant (`TenantContext.blobs`). Without one the Tenant keeps blobs on disk. core creates
  // the bucket.
  const blobs = stack.objectStore ? objectStore(stack.objectStore) : undefined;
  if (blobs && stack.services.has("core"))
    void ensureBucket(blobs, stack.objectStore!.bucket, logger);
  // Sandbox pods: the sandboxes service, which alone holds the cluster's credentials.
  const pods = stack.sandboxes
    ? {
        client: httpSandboxesClient({ url: stack.sandboxes.url, token: stack.sandboxes.token }),
        harnessImage: stack.sandboxes.harnessImage,
        ...(stack.sandboxes.images ? { images: stack.sandboxes.images } : {}),
        ...(stack.sandboxes.computer
          ? {
              computer: {
                gatewayUrl: stack.sandboxes.computer.gatewayUrl,
                ticketKey: loadTicketKey(stack.sandboxes.computer.ticketKeyFile),
                ttlMs: TICKET_TTL_MS,
              },
            }
          : {}),
      }
    : undefined;
  // The outside credential provider: each pod Agent segment's variables it names.
  const credentialProvider = stack.credentialProvider
    ? createCredentialProvider(stack.credentialProvider, { logger, sessionAgent: postgresSessionAgent(database) })
    : undefined;
  const tenantSettings = stack.tenant ?? { name: "default" };
  const openRuntime = (hosted: boolean): OpenTenantRuntime => (tenantConfig, opened) =>
    openTenantRuntime(tenantConfig, {
      execution: hostExecution.tenantExecution,
      ...(modelGate ? { modelGate } : {}),
      ...(toolGate ? { toolGate } : {}),
      ...(runGrants ? { runGrants } : {}),
      ...(keys ? { keys: hosted ? keysFor(tenantConfig.tenantId)! : keys } : {}),
      ...(streams ? { streams, hostRelay: true } : {}),
      // A hosted Tenant's objects are under its own prefix of the Host's Object store.
      ...(blobs ? { blobs: hosted ? prefixedBlobStore(blobs, hostedBlobPrefix(tenantConfig.tenantId)) : blobs } : {}),
      ...(stack.harnessMode === "remote" ? { harness: "remote" as const } : {}),
      ...(pods ? { pods } : {}),
      ...(credentialProvider ? { credentialProvider } : {}),
      // The operator's collector receives the Host's own Tenant's turns only.
      ...(stack.traces && !hosted
        ? { traces: { resource: stack.traces.resource, content: new Set(stack.traces.content) } }
        : {}),
      ...opened,
    });
  // The database's other Tenants: served whether or not new ones may be created.
  const hosted = createHostedTenants({
    hostRoot,
    sql: database,
    openRuntime: openRuntime(true),
    configFor: configForFactory({ ...configOptions, hosted: true }),
    logger,
  });
  const configFor = configForFactory({
    ...configOptions,
    ...(tenantSettings.creation ? { tenants: hosted } : {}),
    hostedTenantIds: () => hosted.open(),
  });
  const module = createTenantModule({
    open: createPostgresTenantOpener({
      hostRoot,
      sql: database,
      create: {
        ...(tenantSettings.id ? { tenantId: tenantSettings.id } : {}),
        name: tenantSettings.name,
        principals: hostPrincipals({
          adminKey: credentials.adminKey,
          ...(stack.tenant?.managementKeyFile
            ? { bootstrapKey: loadManagementKey(stack.tenant.managementKeyFile) }
            : {}),
        }),
      },
      configFor,
      logger,
      openRuntime: openRuntime(false),
    }),
    hosted,
    logger,
    onOpen: (handle) => {
      startRelay(handle.envelope.id);
      startProjector(handle.envelope.id);
    },
  });

  const options: CreateHostOptions = {
    hostRoot,
    module,
    config,
    logger,
    coreVersion: coreVersion(),
    ...(stack.listen ? { listen: stack.listen } : {}),
    ...(infra.readiness ? { readiness: infra.readiness } : {}),
    resourceServer: {
      ...(issuers ? { issuers } : {}),
      ...(stack.publicUrl ? { publicUrl: stack.publicUrl } : {}),
    },
    // SIGTERM closes the Host this way: stop the Worker and the relay, close the Tenant, then end the infrastructure clients.
    shutdown: {
      beforeTenants: async () => {
        await hostExecution.stop();
        await relay?.stop();
        await projector?.stop();
        // The harnesses' runs stop with the Tenant's advances; their connections close after.
      },
      afterTenants: async () => {
        await harnessListener?.close();
        await infra.close();
        // Last, so what the shutdown measured is flushed.
        await telemetry?.shutdown();
      },
    },
  };
  const host = createHost(options);

  // Startup order. The Worker starts first: opening the Tenant arms its sweep
  // through Restate's ingress, which answers 404 until a Worker has registered
  // the services, so the Tenant may not open before `start`. A core-only
  // process serves no Worker endpoint, so it can open the Tenant only once some
  // Worker process has registered (until then the open is retried). Container
  // mode runs one `--service core,loop` process, which registers here. Then the
  // listener starts and opens the Tenant (migrating its database, creating it on
  // first start); opening arms its sweep, which recovers wakes lost with
  // Restate's state, and starts the stream relay. A Tenant that cannot
  // be opened leaves the Host listening but not ready; `nylorun-operate status` names the
  // cause.
  // The Harness API listener (NYLORUN_HARNESS=remote): only harnesses connect here, with the
  // harness credential, and only while the Tenant is open.
  let harnessListener: HarnessListener | undefined;
  try {
    await hostExecution.start();
    if (stack.harnessListener)
      harnessListener = await startHarnessListener({
        ...stack.harnessListener.listen,
        ...(stack.harnessListener.token ? { token: stack.harnessListener.token } : {}),
        // Sandbox pods join here and connect with host tokens.
        ...(pods
          ? {
              hosts: async (tenantId) => {
                const resolved = await module.resolve(tenantId);
                return resolved.kind === "open" ? resolved.handle.hostAuthority?.() : undefined;
              },
            }
          : {}),
        attach: async (tenantId) => {
          const resolved = await module.resolve(tenantId);
          const handle = resolved.kind === "open" ? resolved.handle : undefined;
          return handle?.attachHarness ? (channel, peer) => handle.attachHarness!(channel, peer) : undefined;
        },
        // Custom harnesses connect with their own tokens, which are their Tenant's.
        harnessOfToken: async (token, tenantId) => {
          const resolved = await module.resolve(tenantId);
          return resolved.kind === "open" ? resolved.handle.harnessOfToken?.(token) : undefined;
        },
        logger,
      });
    await host.listen();
  } catch (error) {
    await harnessListener?.close().catch(() => undefined);
    await hostExecution.stop().catch(() => undefined);
    await module.close().catch(() => undefined);
    await relay?.stop().catch(() => undefined);
    await infra.close();
    await telemetry?.shutdown();
    if (error instanceof HostListenError) {
      logger.error("listen_failed", {
        message: error.message,
        exitCode: error.exitCode,
      });
      process.exitCode = error.exitCode;
      return;
    }
    throw error;
  }

  const tenant = module.tenant();
  logger.info("host_ready", {
    url: host.url,
    ...(harnessListener ? { harness: harnessListener.url } : {}),
    hostId: config.hostId,
    tenantId: tenant.id,
    tenant: tenant.state,
    ...(tenant.cause ? { cause: tenant.cause.code } : {}),
  });

  void host.closed.then(() => process.exit(0));
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => void host.close());
  }
}


void main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`${message}\n`);
  if (error instanceof HostListenError) {
    process.exit(error.exitCode);
  }
  process.exit(1);
});

export { EXIT_PORT_IN_USE, EXIT_NON_LOOPBACK };
