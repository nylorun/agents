/**
 * A model provider's key, tested on request (`POST /v1/tenant/providers/{provider}/test`): one
 * short call to the provider's own model with its stored credential, once, without retries. A
 * convenience for the operator; saving a key never waits on it. Runs where the credential is read
 * (the keys service in the gateway container, or the Tenant's own process without one), and
 * answers only whether the call worked and why not, never the reply or the key.
 */
import type { HostModelTest } from "@nylorun/core/contracts";
import type { SessionStore } from "../store/types.js";
import { HostModelVault } from "../vault/host-model.js";
import { VaultError } from "../shared/credentials/error.js";
import { inProcessModelGate, modelCallSettings } from "./in-process.js";

export interface ModelTestOptions {
  readonly store: SessionStore;
  readonly kek: () => Buffer;
  /** The Tenant's home: secrets found there are redacted from failure messages. */
  readonly root?: string;
  /** Default 20 s: inside the keys service's 30 s (`keys.timeoutMs`), so a slow provider still gets an answer. */
  readonly timeoutMs?: number;
}

const PROMPT = "Reply with the word OK.";

export async function testHostModel(options: ModelTestOptions, provider: string): Promise<HostModelTest> {
  const vault = new HostModelVault({ store: options.store, kek: options.kek });
  const secret = await vault.readProviderModel(provider);
  if (!secret) throw new VaultError(404, "Model provider is not configured");
  // Its key is asked of the credential provider per session: there is none to test here.
  if (secret.authType === "provider")
    throw new VaultError(409, "This model provider's key is kept by the credential provider; test it there");
  const timeoutMs = options.timeoutMs ?? 20_000;
  // One attempt and no provider retries: a test answers quickly, and a rejected key isn't retried.
  // The provider's own timeouts stay inside the test's, so a hanging provider fails the test.
  const limits = await modelCallSettings(options.store);
  const settings = {
    ...limits,
    attempts: 1,
    providerRetries: 0,
    idleTimeoutMs: Math.min(limits.idleTimeoutMs, timeoutMs - 2_000),
    requestTimeoutMs: Math.min(limits.requestTimeoutMs, timeoutMs - 2_000),
  };
  const gate = inProcessModelGate({
    ...(options.root !== undefined ? { root: options.root } : {}),
    readHostModel: async () => secret,
    // A provider that refreshes an OAuth credential during the test keeps the fresh one.
    writeHostCredential: (credential) => vault.updateHostCredential(credential, provider),
    settings,
  });
  const started = Date.now();
  const id = `model-test-${started.toString(36)}`;
  let outcome: Awaited<ReturnType<typeof gate.call>>;
  try {
    outcome = await gate.call(
    {
      tenantId: "",
      sessionId: id,
      turnId: id,
      agentId: id,
      effectId: id,
      invocationId: id,
      call: {
        executionId: id,
        tools: [],
        prompt: [{ kind: "message", role: "user", content: [{ type: "text", text: PROMPT }] }],
      },
    } as Parameters<typeof gate.call>[0],
    AbortSignal.timeout(timeoutMs),
    );
  } catch {
    // Only the test's own deadline aborts the call.
    return { provider: secret.provider, model: secret.model, ms: Date.now() - started, ok: false, code: "timeout", message: `The provider did not answer within ${timeoutMs / 1000} s.` };
  }
  const ms = Date.now() - started;
  const base = { provider: secret.provider, model: secret.model, ms };
  if (typeof outcome === "object" && outcome !== null && "kind" in outcome && outcome.kind === "failed") {
    return { ...base, ok: false, code: outcome.code, message: outcome.message.slice(0, 500) };
  }
  return { ...base, ok: true };
}
