/**
 * The Tenant's host model credential in plaintext: reading it to call the provider, and
 * writing back a credential the provider adapter refreshed (OAuth). Only the Model Gate holds
 * one (`gates/`; `scripts/check-boundaries.mjs` enforces it), so the loop process never reads a
 * model credential. `VaultService` seals the credential but never reads it back.
 *
 * Decryption runs after the read commits; the key is resolved before the write's transaction.
 */
import { agentModelChoice, type SessionModelChoice } from "@nylorun/core/contracts";
import { delegatesOf, type AgentManifest } from "@nylorun/core/define";
import type { CredentialProvider } from "../gates/credential-provider.js";
import type { SessionStore } from "../store/types.js";
import type { Session } from "../tenant/context.js";
import { readAddedInputs } from "../tenant/model-setting.js";
import { encryptSecret } from "./crypto.js";
import { VaultError } from "../shared/credentials/error.js";
import {
  activeHostCredentialRow,
  hostCredentialRowFor,
  hostCredentialRowOf,
  HOST_VAULT_ID,
  hostModelAad,
  modelBinding,
  readHostPayload,
  type HostModelSecret,
} from "./service.js";

export interface HostModelVaultOptions {
  readonly store: SessionStore;
  /** The Tenant's key-encryption key; may throw when it is missing. */
  readonly kek: () => Buffer;
  /**
   * The outside credential provider, when the Host asks it for sessions' credentials: a model
   * whose auth is `provider` reads its key there, per session.
   */
  readonly provider?: Pick<CredentialProvider, "sessionCredential" | "dropSessionCredential">;
}

/**
 * A model call refused before the provider is called: its key is the credential provider's, and
 * the provider has none for the session (`retryable: false`) or did not answer (`retryable: true`).
 * The gate answers it as an `auth` failure whose message starts with `credential_unavailable`.
 */
export class ModelCredentialUnavailable extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(`credential_unavailable: ${message}`);
    this.name = "ModelCredentialUnavailable";
  }
}

export class HostModelVault {
  private readonly store: SessionStore;
  private readonly kek: () => Buffer;
  private readonly provider: HostModelVaultOptions["provider"];

  constructor(options: HostModelVaultOptions) {
    this.store = options.store;
    this.kek = options.kek;
    this.provider = options.provider;
  }

  /**
   * Reads the host model secret a call uses, with the inputs the operator added to catalog
   * models (protocol 12): the session's own model while its provider is connected (Host feature
   * `session-model`), else the Tenant's active one. Decrypts after the read commits.
   *
   * `requested` is the model the call names (`model.id`): a subagent's own, `<provider>/<model>`
   * (Host feature `subagent-model`). It is taken only when the session's version names it for one
   * of its subagents and its provider is connected; otherwise the call runs as any other.
   */
  async readHostModel(sessionId?: string, requested?: string): Promise<HostModelSecret | undefined> {
    const { found, addedInputs } = await this.store.tx(async (t) => {
      const session = sessionId === undefined ? undefined : await t.get<Session>("sessions", sessionId);
      const subagent = session && requested !== undefined ? subagentChoiceOf(session, requested) : undefined;
      const own = subagent && (await hostCredentialRowFor(t, subagent.provider));
      return {
        found: own
          ? { row: own, binding: { ...modelBinding(own), model: subagent.model } }
          : await hostCredentialRowOf(t, session?.model),
        addedInputs: await readAddedInputs(t),
      };
    });
    if (!found) return undefined;
    if (found.binding.authType === "provider") return this.providerSecret(found.binding, sessionId, addedInputs);
    return this.secretOf(found.row, found.binding, addedInputs);
  }

  /**
   * Forgets the credential provider's kept key of `provider` for the session, so the next call
   * asks again: the model provider refused it.
   */
  dropProviderKey(sessionId: string, provider: string): void {
    this.provider?.dropSessionCredential?.(this.store.tenantId, sessionId, { kind: "model", provider });
  }

  /** A `provider` model's secret: its key, asked of the credential provider for the session. */
  private async providerSecret(
    binding: ReturnType<typeof modelBinding>,
    sessionId: string | undefined,
    addedInputs: Awaited<ReturnType<typeof readAddedInputs>>,
  ): Promise<HostModelSecret> {
    const ask = this.provider?.sessionCredential;
    if (!ask)
      throw new ModelCredentialUnavailable(
        `the key of ${binding.provider} is the credential provider's, and this Runtime does not ask it for sessions' credentials (NYLORUN_CREDENTIAL_PROVIDER_SESSIONS)`,
        false,
      );
    if (sessionId === undefined)
      throw new ModelCredentialUnavailable(`the key of ${binding.provider} is asked for a session, and this call has none`, false);
    const answer = await ask(this.store.tenantId, sessionId, { kind: "model", provider: binding.provider });
    if (answer.status === "none")
      throw new ModelCredentialUnavailable(`the credential provider has no key of ${binding.provider} for this session`, false);
    if (answer.status === "unavailable" || answer.apiKey === undefined)
      throw new ModelCredentialUnavailable(`the credential provider did not answer the key of ${binding.provider}`, true);
    return {
      provider: binding.provider,
      model: binding.model,
      ...(binding.baseUrl ? { baseUrl: binding.baseUrl } : {}),
      ...(binding.settings ? { settings: binding.settings } : {}),
      addedInputs,
      authType: "provider",
      credential: { type: "api_key", key: answer.apiKey },
    };
  }

  /**
   * Reads the stored secret of one connected provider, in force or not, with its own model:
   * what a key test calls (`gates/model-test.ts`). Undefined when the provider isn't connected.
   */
  async readProviderModel(provider: string): Promise<HostModelSecret | undefined> {
    const { row, addedInputs } = await this.store.tx(async (t) => ({
      row: await hostCredentialRowFor(t, provider),
      addedInputs: await readAddedInputs(t),
    }));
    if (!row) return undefined;
    return this.secretOf(row, modelBinding(row), addedInputs);
  }

  private secretOf(
    row: Parameters<typeof modelBinding>[0],
    binding: ReturnType<typeof modelBinding>,
    addedInputs: Awaited<ReturnType<typeof readAddedInputs>>,
  ): HostModelSecret {
    // The row's own binding seals its secret; a session's model only changes what is called.
    const payload = readHostPayload(this.kek(), row, modelBinding(row));
    const credential =
      binding.authType === "oauth"
        ? { type: "oauth" as const, ...payload.oauth }
        : binding.authType === "workload"
          ? // The workload token is read from its file at each call (#496), never stored.
            { type: "workload" as const }
          : binding.authType === "host_identity"
            ? // The Host's identity is found at each call: only where the calls go is kept.
              { type: "host_identity" as const, ...(payload.env ? { env: payload.env } : {}) }
            : {
              type: "api_key" as const,
              key: payload.apiKey,
              ...(payload.env ? { env: payload.env } : {}),
            };
    return {
      provider: binding.provider,
      model: binding.model,
      ...(binding.baseUrl ? { baseUrl: binding.baseUrl } : {}),
      ...(binding.settings ? { settings: binding.settings } : {}),
      addedInputs,
      authType: binding.authType,
      credential,
    };
  }

  /**
   * Replaces a host model's secret, keeping its binding: `provider`'s, the one the refreshed
   * credential was read for, else the active one's.
   */
  async updateHostCredential(credential: {
    type: "api_key" | "oauth";
    key?: string;
    env?: Record<string, string>;
    refresh?: string;
    access?: string;
    expires?: number;
  }, provider?: string): Promise<void> {
    const kek = this.kek();
    await this.store.tx(async (t) => {
      const row =
        provider === undefined ? await activeHostCredentialRow(t) : await hostCredentialRowFor(t, provider);
      if (!row) throw new VaultError(404, "Model provider is not configured");
      const binding = modelBinding(row);
      const payload =
        credential.type === "oauth"
          ? { oauth: credential }
          : {
              apiKey: credential.key,
              ...(credential.env ? { env: credential.env } : {}),
            };
      const sealed = encryptSecret(
        kek,
        hostModelAad(binding.provider, binding.model),
        Buffer.from(JSON.stringify(payload), "utf8"),
      );
      await t.updateCredential(HOST_VAULT_ID, row.id, {
        type: "model",
        bindingJson: JSON.stringify({ ...binding, authType: credential.type }),
        ...sealed,
        rotatedAt: new Date().toISOString(),
      });
    });
  }
}

/** `requested` as the model one of session `s`'s subagents names (`model`), else undefined. */
function subagentChoiceOf(s: Session, requested: string): SessionModelChoice | undefined {
  if (!s.manifest || typeof s.manifest !== "object") return undefined;
  const named = delegatesOf(s.manifest as AgentManifest).some(({ manifest }) => manifest.model === requested);
  return named ? agentModelChoice(requested) : undefined;
}
