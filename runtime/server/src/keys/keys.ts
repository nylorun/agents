/**
 * The keys seam: everything that needs the vault key. Vault writes that
 * touch a secret (writing an Environment's secret, setting and selecting the host model;
 * rotation and selection decrypt the old secret first; sealing a fork's copies of its source's
 * secrets, which the fork's transaction then inserts) and all token signing (capability
 * links, run and host tokens, signing-key rotation) run here, whole, so the process that calls them never
 * holds the key or a private signing key.
 *
 * A tool preview (`previewMcp`) runs here too: it sends an Environment's credential to
 * the server it lists, so the process that reads the plaintext makes the request.
 *
 * Two implementations: `inProcessKeys` (embedding, the ephemeral Runtime, tests, and the gates
 * service itself, which serves the HTTP routes with it), and `httpKeys` (`client.ts`), the
 * runtime container's client of the `keys` service in the gateway.
 */
import { EgressAuthority } from "./egress-ca.js";
import { SignJWT } from "jose";
import type {
  AgentSecretView,
  HostModelTest,
  HostModelView,
  McpPreview,
  McpPreviewRequest,
  PutAgentSecretRequest,
  PutHostModelRequest,
  SelectHostModelRequest,
  SigningKeyView,
} from "@nylorun/core/contracts";
import { previewMcpServer } from "../mcp/preview.js";
import { testHostModel } from "../gates/model-test.js";
import { readRuntimeLimits } from "../tenant/runtime-limits.js";
import type { SessionStore, TenantEventActor } from "../store/types.js";
import type { OutboundPolicy } from "../tenant/outbound.js";
import { signingKeyView, type SigningKeys } from "../tenant/signing-keys.js";
import type { SealedSecretCopies, SecretWriteOptions, VaultActor, VaultService } from "../vault/service.js";

/** One JWT to sign: its `typ` and every claim, `iss`, `aud`, `sub`, `iat`, `exp` and `jti` included. */
export interface SignRequest {
  readonly typ: string;
  readonly claims: Readonly<Record<string, unknown>>;
}

export interface Signed {
  readonly token: string;
  /** The signing key's id, the token's `kid`. */
  readonly keyId: string;
}

import { makeWebhookSecret, signSealedWebhook, verifyWebhook, type SealedWebhookSecret, type WebhookDelivery } from "./webhooks.js";
import { VaultCryptoError } from "../vault/crypto.js";

export interface Keys {
  /**
   * `PUT /v1/agents/{id}/secrets/{name}` (`VaultService.putEnvironmentSecret`); `options.viaFromSlot`
   * when `body.via` is the slot's, not the write's own (`secret-routing`).
   */
  putEnvironmentSecret(
    environmentId: string,
    name: string,
    body: PutAgentSecretRequest,
    actor: VaultActor,
    options?: SecretWriteOptions | null,
  ): Promise<AgentSecretView>;
  /** `PUT /v1/tenant/model`, as `actor` (the vault's audit and the Tenant's stream). */
  putHostModel(body: PutHostModelRequest, actor: VaultActor): Promise<HostModelView>;
  /** `PUT /v1/tenant/model/selection`, as `actor`. */
  selectHostModel(body: SelectHostModelRequest, actor: VaultActor): Promise<HostModelView>;
  /**
   * Environment `from`'s secrets sealed again for a fork's new vault `vaultId`, limited to
   * `slots` when given (`VaultService.sealEnvironmentSecretCopies`). Writes nothing: the
   * fork's transaction inserts the copies; call it before that transaction opens. `null`, not
   * `undefined`, crosses the wire.
   */
  sealEnvironmentSecretCopies(
    from: string,
    vaultId: string,
    slots: Readonly<Record<string, Record<string, unknown>>> | null,
  ): Promise<SealedSecretCopies>;
  /**
   * Moves Environment `environmentId`'s plain variables into the secret slots of the version it
   * runs, sealed (`VaultService.fillEnvironmentSecretSlots`): a `{ value }` written before its
   * first session. Returns the names it moved.
   */
  fillEnvironmentSecretSlots(environmentId: string, actor: VaultActor): Promise<string[]>;
  /** Signs with the current key, creating the Tenant's keys if it has none. */
  sign(request: SignRequest): Promise<Signed>;
  /**
   * Rotates the signing keys (`SigningKeys.rotate`); 409 while the previous key may verify live
   * tokens. Records `signing_key.rotated` as `by` in the same transaction.
   */
  rotateSigningKeys(request: { maxTtlSeconds: number; force: boolean; by: TenantEventActor }): Promise<SigningKeyView[]>;
  /** Creates the current and standby keys when the Tenant has none. */
  ensureSigningKeys(): Promise<void>;
  /**
   * Lists a remote MCP server's tools with the credential for its URL among sandbox
   * `sandboxId`'s secrets (the session `body.session` names), if given (`mcp/preview.ts`); never
   * calls a tool.
   */
  previewMcp(body: McpPreviewRequest, sandboxId?: string): Promise<McpPreview>;
  /**
   * Tests `provider`'s stored key with one short call to its model (`gates/model-test.ts`): here,
   * where the credential is read. 404 when the provider isn't connected.
   */
  testHostModel(provider: string): Promise<HostModelTest>;
  /** The egress CA's certificate (PEM), creating the CA when the Tenant has none. */
  egressCa(): Promise<string>;
  /**
   * A short-lived leaf for `host` and the caller's P-384 public key (SPKI PEM), signed by the
   * egress CA. The leaf's private key never reaches keys; the CA's never leaves it.
   */
  signEgressLeaf(host: string, publicKey: string): Promise<string>;
  /**
   * A new Standard Webhooks secret for Agent `agentId`'s trigger `triggerId`, and
   * the same sealed with the vault key for the trigger's row. The secret leaves keys this once.
   */
  makeWebhookSecret(agentId: string, triggerId: string): Promise<{ secret: string; sealed: SealedWebhookSecret }>;
  /** Whether a delivery to that trigger carries a signature its sealed secret made. */
  verifyWebhook(agentId: string, triggerId: string, sealed: SealedWebhookSecret, delivery: WebhookDelivery): Promise<boolean>;
  /**
   * The `webhook-signature` of a delivery to Agent `agentId`'s webhook `webhookId`, made with its
   * sealed secret (`makeWebhookSecret` with the webhook's id). The body is base64.
   */
  signWebhook(agentId: string, webhookId: string, sealed: SealedWebhookSecret, delivery: Omit<WebhookDelivery, "signature">): Promise<string>;
}

/** The operations, by the name the HTTP route carries. */
export const KEYS_OPERATIONS = [
  "putEnvironmentSecret",
  "putHostModel",
  "selectHostModel",
  "sealEnvironmentSecretCopies",
  "fillEnvironmentSecretSlots",
  "sign",
  "rotateSigningKeys",
  "ensureSigningKeys",
  "previewMcp",
  "testHostModel",
  "egressCa",
  "signEgressLeaf",
  "makeWebhookSecret",
  "verifyWebhook",
  "signWebhook",
] as const satisfies readonly (keyof Keys)[];

export type KeysOperation = (typeof KEYS_OPERATIONS)[number];

export interface InProcessKeysOptions {
  readonly store: SessionStore;
  /** Its vault key is `kek`. */
  readonly vault: VaultService;
  readonly signingKeys: SigningKeys;
  /** The vault key. */
  readonly kek: () => Buffer;
  /** How a tool preview reaches the server (`TenantConfig.delivery`). Default: no limits. */
  readonly policy?: OutboundPolicy;
}

export function inProcessKeys(options: InProcessKeysOptions): Keys {
  const { store, vault, signingKeys, kek } = options;
  const egress = new EgressAuthority(store, kek);
  return {
    putEnvironmentSecret: (environmentId, name, body, actor, options) =>
      vault.putEnvironmentSecret(environmentId, name, body, actor, options),
    putHostModel: (body, actor) => vault.putHostModel(body, actor),
    selectHostModel: (body, actor) => vault.selectHostModel(body, actor),
    sealEnvironmentSecretCopies: (from, vaultId, slots) => vault.sealEnvironmentSecretCopies(from, vaultId, slots),
    fillEnvironmentSecretSlots: (environmentId, actor) => vault.fillEnvironmentSecretSlots(environmentId, actor),
    async sign(request) {
      const key = kek();
      const row = await store.tx((t) => signingKeys.ensure(t, key));
      const signer = await signingKeys.privateKey(row, key);
      const token = await new SignJWT({ ...request.claims })
        .setProtectedHeader({ alg: signer.alg, typ: request.typ, kid: signer.id })
        .sign(signer.key);
      return { token, keyId: signer.id };
    },
    async rotateSigningKeys(request) {
      const key = kek();
      const rows = await store.tx(async (t) => {
        // The lock `rotate` takes too, so the previous key read here is the one it revokes.
        await t.lockSigningKeys();
        const [revoked] = await t.signingKeys(["previous"]);
        const after = await signingKeys.rotate(t, key, request.maxTtlSeconds, request.force);
        const id = (state: string) => after.find((row) => row.state === state)?.id;
        const previous = id("previous");
        await t.tenantEvent(
          "signing_key.rotated",
          {
            current: id("current")!,
            standby: id("standby")!,
            ...(previous === undefined ? {} : { previous }),
            ...(revoked === undefined ? {} : { revoked: revoked.id }),
            force: request.force,
          },
          request.by,
        );
        return after;
      });
      return rows.map(signingKeyView);
    },
    async ensureSigningKeys() {
      const key = kek();
      await store.tx((t) => signingKeys.ensure(t, key));
    },
    previewMcp: async (body, sandboxId) =>
      previewMcpServer(body, sandboxId, {
        vault,
        policy: options.policy ?? {},
        limits: await store.tx((t) => readRuntimeLimits(t)),
      }),
    testHostModel: (provider) => testHostModel({ store, kek }, provider),
    egressCa: () => egress.certificate(),
    signEgressLeaf: (host, publicKey) => egress.signLeaf(host, publicKey),
    makeWebhookSecret: async (agentId, triggerId) => makeWebhookSecret(kek(), agentId, triggerId),
    verifyWebhook: async (agentId, triggerId, sealed, delivery) => {
      try {
        return verifyWebhook(kek(), agentId, triggerId, sealed, delivery);
      } catch (error) {
        // A secret sealed with another vault key, or not one: it verifies nothing.
        if (error instanceof VaultCryptoError) return false;
        throw error;
      }
    },
    signWebhook: async (agentId, webhookId, sealed, delivery) => signSealedWebhook(kek(), agentId, webhookId, sealed, delivery),
  };
}
