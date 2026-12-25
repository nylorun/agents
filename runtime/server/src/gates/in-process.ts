/**
 * The Model Gate in the caller's own process: `piModel` with the Tenant's host model. Used
 * when nothing separates the loop from the credential anyway (the ephemeral Runtime,
 * embedding, tests), and by the gates service itself to serve each call.
 */
import type { Credential } from "@earendil-works/pi-ai";
import { modelCallSettingsOf, piModel, type ModelCallSettings } from "../shared/model/pi-model.js";
import { readRuntimeLimits } from "../tenant/runtime-limits.js";
import type { SessionStore } from "../store/types.js";
import type { Logger } from "../tenant/types.js";
import { HostModelVault, ModelCredentialUnavailable, type HostModelVaultOptions } from "../vault/host-model.js";
import { failure } from "../shared/model/classify.js";
import { fetchTls, sessionEgressRecorder, type EgressRequestFacts, type EgressRequestReport } from "./egress-request.js";
import type { HostModelSecret } from "../vault/service.js";
import { createMeter } from "./meter.js";
import type { ModelGate, ModelGateOutcome, ModelGateRequest } from "./model-gate.js";
import { artifactFiles, type FileResolver } from "../artifacts/files.js";
import { usesFixtureModel } from "../tenant/model-setting.js";
import { fixtureAnswer } from "./fixture-model.js";
import type { BlobStore } from "../blob/index.js";
import { isSubject } from "@nylorun/core/contracts";
import type { ModelCaller } from "../shared/model/call-headers.js";
import type { ModelRetry } from "../shared/model/retry.js";
import type { Session } from "../tenant/context.js";

export interface InProcessModelGateOptions {
  /** The Tenant's home: `piModel` redacts secrets it finds there from failure messages. */
  readonly root?: string;
  /** The host model a call uses: its session's own model (`session-model`), else the Tenant's. */
  readonly readHostModel: (request: ModelGateRequest) => Promise<HostModelSecret | undefined>;
  /** Writes back a credential pi-ai refreshed (OAuth) to `provider`'s, the one the call read. */
  readonly writeHostCredential: (credential: Credential, provider: string) => Promise<void>;
  readonly settings?: ModelCallSettings;
  /** Reads the files a call's prompt names (protocol 6): artifacts, for model-gate. */
  readonly files?: (request: ModelGateRequest) => FileResolver;
  /** Reads who makes a call, for a custom endpoint's per-call headers (#493). */
  readonly caller?: (request: ModelGateRequest) => Promise<ModelCaller | undefined>;
  /** Hears each retry of a call (`piModel`'s `onRetry`): the gates service logs it. */
  readonly onRetry?: (request: ModelGateRequest, retry: ModelRetry) => void;
  /**
   * Forgets the credential provider's kept key of `provider` for the call's session: the model
   * provider refused it, and the call is made once more with a key asked again.
   */
  readonly dropProviderKey?: (request: ModelGateRequest, provider: string) => void;
  /** Records each call that reached a provider as `egress.request` on its session. */
  readonly report?: EgressRequestReport;
}

/**
 * The files a call names, from the Tenant's artifacts, limited to the call's session: in
 * process, the loop's own request; over HTTP, the session of the run token's claims, which the
 * gate's route puts on the request. A request without a session reads no file at all.
 */
export function callFiles(
  store: SessionStore,
  blobs: BlobStore,
): (request: Pick<ModelGateRequest, "sessionId">) => FileResolver {
  return (request) => artifactFiles({ store, blobs, sessionId: request.sessionId });
}

/**
 * Who makes a call, from the Tenant's store: the session that owns the sandbox its session runs
 * on (itself, or a subagent's root), with its metadata, and its owner when it is a person. The
 * session is the loop's own in process, and the run token's over HTTP.
 */
export function callCaller(
  store: SessionStore,
): (request: Pick<ModelGateRequest, "sessionId">) => Promise<ModelCaller | undefined> {
  return (request) =>
    store.tx(async (t) => {
      const session = await t.get<Session>("sessions", request.sessionId);
      if (!session) return undefined;
      const owner = session.sandboxOf === undefined ? session : await t.get<Session>("sessions", session.sandboxOf);
      if (!owner) return undefined;
      return {
        sessionId: owner.id,
        metadata: owner.metadata ?? {},
        ...(isSubject(owner.ownerUserId) ? { owner: owner.ownerUserId } : {}),
      };
    });
}

/**
 * The in-process gate of an open Tenant: reads its host model from its own vault and records
 * each call in its usage ledger. Only a Runtime without the gates service (embedding, the
 * ephemeral Runtime, tests) builds one.
 */
export function tenantModelGate(options: {
  readonly store: SessionStore;
  readonly kek: () => Buffer;
  readonly root: string;
  readonly logger: Logger;
  /** The Tenant's Object store, for the files a prompt names. */
  readonly blobs?: BlobStore;
  /** The outside credential provider, for a model whose key it keeps per session. */
  readonly provider?: HostModelVaultOptions["provider"];
}): ModelGate {
  const vault = new HostModelVault({
    store: options.store,
    kek: options.kek,
    ...(options.provider ? { provider: options.provider } : {}),
  });
  const meter = createMeter({ logger: options.logger });
  const report = sessionEgressRecorder(options.store, options.logger, "model-gate");
  return {
    call: (request, signal) =>
      meter.call(options.store, request, async () => {
        // The Tenant's Runtime limits `model*`, read for this call.
        const gate = inProcessModelGate({
          root: options.root,
          readHostModel: (request) => vault.readHostModel(request.sessionId, request.call.model?.id),
          writeHostCredential: (credential, provider) => vault.updateHostCredential(credential, provider),
          settings: await modelCallSettings(options.store),
          ...(options.blobs ? { files: callFiles(options.store, options.blobs) } : {}),
          caller: callCaller(options.store),
          dropProviderKey: (request, provider) => vault.dropProviderKey(request.sessionId, provider),
          report,
        });
        return serve(options.store, gate, request, signal);
      }),
  };
}

/** The Tenant's model call settings: its Runtime limits `model*`, read now. */
export async function modelCallSettings(store: SessionStore): Promise<Required<ModelCallSettings>> {
  return modelCallSettingsOf(await store.tx((t) => readRuntimeLimits(t)));
}

/**
 * Serves one call: from the fixture model while the Tenant's `model.fixture` setting is on,
 * else from `gate`. Read per call, so a seed applies to the next call.
 */
export async function serve(
  store: SessionStore,
  gate: ModelGate,
  request: ModelGateRequest,
  signal: AbortSignal,
): ReturnType<ModelGate["call"]> {
  if (await store.tx((t) => usesFixtureModel(t))) return fixtureAnswer(request.call, signal);
  return gate.call(request, signal);
}

export function inProcessModelGate(options: InProcessModelGateOptions): ModelGate {
  /** One attempt: what it answered, the model it read and where the call went. */
  async function attempt(request: ModelGateRequest, signal: AbortSignal) {
    // One adapter per call, as before the gate: it reads the host model when invoked, and a
    // refreshed credential goes back to the provider it read.
    let stored: HostModelSecret | undefined;
    let endpoint: string | undefined;
    const adapter = piModel({
      ...(options.root !== undefined ? { root: options.root } : {}),
      readHostModel: async () => {
        stored = await options.readHostModel(request);
        return stored;
      },
      writeHostCredential: (credential) => options.writeHostCredential(credential, stored!.provider),
      ...(options.settings ? { settings: options.settings } : {}),
      ...(options.files ? { files: options.files(request) } : {}),
      ...(options.caller ? { caller: () => options.caller!(request) } : {}),
      ...(options.onRetry ? { onRetry: (retry: ModelRetry) => options.onRetry!(request, retry) } : {}),
      onEndpoint: (baseUrl) => {
        endpoint = baseUrl;
      },
    });
    const started = Date.now();
    try {
      const outcome = await adapter(request.call, {
        // The Runtime never journals the provider request (harness `durable.ts`), and
        // `piModel` doesn't read it.
        request: undefined as never,
        invocationId: request.invocationId,
        signal,
        reportPreparedCall() {},
      });
      return { outcome, stored, endpoint, durationMs: Date.now() - started };
    } catch (error) {
      // The credential provider has no key for the session, or did not answer: nothing was sent.
      if (error instanceof ModelCredentialUnavailable)
        return { outcome: failure("auth", error.message, error.retryable) as ModelGateOutcome, stored: undefined, endpoint: undefined, durationMs: 0 };
      throw error;
    }
  }

  return {
    async call(request, signal) {
      let answer = await attempt(request, signal);
      // A key from the credential provider that the model provider refused: asked again, once.
      if (answer.stored?.authType === "provider" && options.dropProviderKey && refused(answer.outcome)) {
        report(request, answer);
        options.dropProviderKey(request, answer.stored.provider);
        answer = await attempt(request, signal);
      }
      report(request, answer);
      return answer.outcome;
    },
  };

  function report(
    request: ModelGateRequest,
    answer: { readonly stored?: HostModelSecret; readonly endpoint?: string; readonly durationMs: number },
  ): void {
    if (!options.report || !answer.stored || answer.endpoint === undefined) return;
    let host: string;
    try {
      host = new URL(answer.endpoint).hostname.toLowerCase();
    } catch {
      return;
    }
    const tls = fetchTls(host);
    const { authType, provider } = answer.stored;
    const credential: EgressRequestFacts["credential"] =
      authType === "provider"
        ? { source: "provider", name: provider }
        : authType === "api_key" || authType === "oauth"
          ? { source: "session", name: provider }
          : undefined;
    options.report(
      request.sessionId,
      {
        kind: "model",
        host,
        method: "POST",
        durationMs: answer.durationMs,
        ...(credential ? { credential } : {}),
        ...(tls ? { tls } : {}),
      },
      request.turnId,
    );
  }
}

/** Whether a call's outcome is the model provider refusing its credential (`401`, `403`). */
function refused(outcome: ModelGateOutcome): boolean {
  return (
    typeof outcome === "object" &&
    outcome !== null &&
    "kind" in outcome &&
    outcome.kind === "failed" &&
    outcome.code === "auth" &&
    !outcome.message.startsWith("credential_unavailable")
  );
}
