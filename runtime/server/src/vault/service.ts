/**
 * The Runtime vault (docs/design/runtime/vault.md): one vault per Environment, created and
 * deleted with it, holding the Environment's secrets; and the host vault, which holds the model
 * credential. Storage is the async Session Store (`store/types.ts`); this module holds no SQL.
 *
 * ## Public surface
 *
 * ```ts
 * new VaultService({ store: SessionStore, kek: () => Buffer })
 *
 * // An Environment's vault, in the caller's transaction (`tenant/environments.ts`).
 * createEnvironmentVault(t: Tx, environmentId: string, actor: VaultActor, id?: string): Promise<string>
 * deleteEnvironmentVault(t: Tx, environmentId: string, actor: VaultActor): Promise<void>
 *
 * // A fork's secrets: `Keys` seals the copies with the vault key in its own transaction,
 * // before the fork's; the fork's transaction inserts them, so the process that forks never
 * // holds the key.
 * sealEnvironmentSecretCopies(from, vaultId, slots | null): Promise<SealedSecretCopies>
 * insertEnvironmentSecretCopies(t: Tx, vaultId, from, actor, sealed): Promise<{ copied; dropped }>
 *
 * // Its secrets (`/v1/agents/{id}/secrets`): each opens its own transaction and writes its
 * // audit rows in it. A put needs the vault key, so callers reach it through `Keys`.
 * putEnvironmentSecret(environmentId, name, body: PutAgentSecretRequest, actor): Promise<AgentSecretView>
 * listEnvironmentSecrets(environmentId): Promise<AgentSecretView[]>
 * getEnvironmentSecret(environmentId, name): Promise<AgentSecretView>
 * deleteEnvironmentSecret(environmentId, name, actor): Promise<{ id: string }>
 *
 * // A value written before the Environment had secret slots, moved into the slot of its name
 * // once a session binds it to a version: the check in the caller's transaction, the move
 * // (which seals) through `Keys`.
 * hasUnslottedValues(t: Tx, environmentId): Promise<boolean>
 * fillEnvironmentSecretSlots(environmentId, actor): Promise<string[]>
 *
 * // The shell's variables of a session's sandbox, in the caller's transaction.
 * environmentVariables(t: Tx, environmentId: string | undefined): Promise<Record<string, string>>
 *
 * // Use: opens its own transactions; never call it inside one. `sessionCredentials`
 * // (`vault/sources.ts`) calls it for a session's MCP servers; a tool preview
 * // (`mcp/preview.ts`) for no session; egress-gate releases shell secrets.
 * authorize(input: { sessionId?; environmentId?; url }): Promise<AuthorizeResult>
 * releaseEnvironmentSecret(input: { environmentId; host }): Promise<…>
 *
 * // Coverage: what `authorize` would decide for each URL a manifest names, in one transaction,
 * // with no secret read and no audit row.
 * coverage(manifest: AgentManifest | WorkflowManifest, environmentId: string): Promise<Pick<CredentialCoverage, "complete" | "entries">>
 *
 * // Host model credential: each opens its own transaction.
 * getHostModel(choice?: SessionModelChoice): Promise<HostModelView>
 * getSessionModel(choice?: SessionModelChoice): Promise<SessionModelView>
 * listHostProviders(): Promise<{ providers: HostModelProviderInfo[] }>
 * putHostModel(body: PutHostModelRequest, actor?: VaultActor): Promise<HostModelView>
 * selectHostModel(body: SelectHostModelRequest, actor?: VaultActor): Promise<HostModelView>
 * ```
 *
 * Reading the host model's secret and writing back a refreshed one are `HostModelVault`'s
 * (`vault/host-model.ts`), which only the Model Gate uses: this service seals the host model's
 * credential but never reads it back.
 *
 * ## One credential per host and per URL
 *
 * A secret write is refused (`409 credential_conflict`) when another `environment_secret` of the
 * vault is bound to one of its hosts, or another `bearer` or `headers` credential to its URL, so
 * a release or a tool call never has two to choose from. Names are unique per vault: for the
 * shell kinds the name is the variable, so no variable is set twice.
 *
 * ## Transactions and I/O
 *
 * - No network I/O runs inside a transaction. The KEK getter may touch the
 *   filesystem (it creates the key file on first use), so methods that
 *   encrypt or decrypt resolve the KEK before opening their transaction and
 *   do only in-memory crypto inside it.
 * - `authorize` reads the Environment's vault and the credential bound to the URL (ciphertext
 *   only) in one transaction. Decryption happens after it commits, so the plaintext never
 *   enters a transaction. The `use`/`approved` audit row is written in a final transaction
 *   before the header is returned: if that write fails, `authorize` rejects and no header
 *   leaves the vault, so every approved use has an audit row. Unreadable ciphertext is audited
 *   in its own transaction before the refusal is returned.
 *
 * ## Audit
 *
 * Every write and use of a credential writes a `vault_audit` row naming its actor, and, in the
 * same transaction, the Tenant event it is: `credential.created` (also a fork's copy),
 * `.rotated`, `.deleted` or `.used`, with the row's vault, credential, session, target and
 * outcome, never a value. A vault made or deleted with its Agent is on the Agent's stream
 * (`agent.created`, `agent.deleted`) instead. Setting or selecting the host model also records
 * `settings.changed` (`model`). Who the event names comes from the request's credential
 * (`VaultActor`); the Runtime's own writes and every use name `host` or the sweep.
 *
 * ## Credentials
 *
 * A tool credential is bound to the URL a manifest names and sends a `bearer` token or a
 * `headers` map, both sealed. Its `via` (where requests go, such as a gateway) and `identity`
 * (the header that names the session owner) are not secret: they live unsealed in the binding,
 * beside the URL and the header names. The seal's AAD binds the vault, credential id, type and
 * URL only, and matching is by URL only, so `via` never decides which credential is chosen.
 */
import { createHash, randomUUID } from "node:crypto";
import {
  ENVIRONMENT_SECRET_DEFAULT_INJECT,
  ENVIRONMENT_SECRET_SENTINEL,
  environmentSecretNameError,
  injectValueFor,
} from "@nylorun/core/contracts";
import type {
  CoverageCredential,
  CredentialCoverage,
  CredentialCoverageEntry,
  CredentialIdentity,
  EnvironmentSecretInject,
  EnvironmentSecretSlot,
  AgentSecretView,
  HostModelAuthType,
  HostModelProviderInfo,
  HostModelView,
  SessionModelChoice,
  SessionModelView,
  PutAgentSecretRequest,
  PutHostModelRequest,
  CustomModelSettings,
  ModelInput,
  SelectHostModelRequest,
} from "@nylorun/core/contracts";
import type { CredentialMissingReason, TenantEventType } from "@nylorun/core/contracts";
import type { AgentManifest, WorkflowManifest } from "@nylorun/core/define";
import { canonical } from "../store/canonical.js";
import type {
  SessionStore,
  TenantEventActor,
  Tx,
  VaultCredentialRow,
  VaultRow,
} from "../store/types.js";
import { decryptSecret, encryptSecret, VaultCryptoError } from "./crypto.js";
import { VaultError } from "./error.js";
import { credentialNeeds, type CredentialNeed } from "./coverage.js";
import { checkCredentialHeaders, modelHeaderError } from "./headers.js";
import { hostModelCatalog, inputsOfHostModel } from "../model/catalog.js";
import { inputsError } from "../model/capabilities.js";
import { readAddedInputs } from "../tenant/model-setting.js";
import { normalizeVaultUrl } from "./url.js";
import { hostIdentityEnv, hostIdentityRefused } from "./host-identity.js";
import { providerModelRefused } from "./session-credentials.js";

export const HOST_VAULT_ID = "host";
const HOST_MODEL_ID = "host-model";

export type HostModelSecret = {
  provider: string;
  model: string;
  baseUrl?: string;
  /** A custom endpoint's window, output limit, reasoning, inputs and pi-ai compat. */
  settings?: CustomModelSettings;
  /** The inputs the operator added to catalog models, by `<provider>/<model>` (protocol 12). */
  addedInputs?: Readonly<Record<string, readonly ModelInput[]>>;
  authType: HostModelAuthType;
  credential: {
    type: HostModelAuthType;
    key?: string;
    env?: Record<string, string>;
    refresh?: string;
    access?: string;
    expires?: number;
    [key: string]: unknown;
  };
};

type SecretPayload = {
  /** A `bearer` credential's token. */
  token?: string;
  /** An `environment_secret`'s value. */
  value?: string;
  /** A `headers` credential's map, names lower-cased. */
  headers?: Record<string, string>;
};

type UserCredentialRow = VaultCredentialRow & {
  type: "bearer" | "headers" | "workload" | "environment_secret" | "environment_variable";
};

/**
 * A fork's secrets sealed for its new vault (`sealEnvironmentSecretCopies`): each copy's
 * ciphertext, base64 so it crosses the keys service's JSON, and what about it is not secret.
 */
export interface SealedSecretCopies {
  readonly copies: readonly {
    readonly id: string;
    readonly name: string;
    readonly type: UserCredentialRow["type"];
    readonly bindingJson: string;
    readonly expiresAt: string | null;
    readonly kekId: string;
    readonly nonce: string;
    readonly ciphertext: string;
    readonly wrappedDek: string;
  }[];
  /** Names left behind: no slot of the fork declares them, or their slot cannot take the value. */
  readonly dropped: readonly string[];
}

/** A user credential's `bindingJson`: everything about it that is not secret. */
type CredentialBinding = {
  /** A `bearer` or `headers` credential's server URL; absent for the environment kinds. */
  url?: string;
  /** An `environment_secret`'s variable, hosts and header; sealed into its AAD. */
  secretName?: string;
  allowedHosts?: string[];
  inject?: EnvironmentSecretInject;
  /** An `environment_variable`'s name and plain value: not a secret. */
  variableName?: string;
  variableValue?: string;
  via?: string;
  /**
   * `slot`: `via` is the secret slot's, copied when it was written, not the write's own
   * (`secret-routing`): a request follows the slot of the version the Agent runs (`routingOf`).
   * Absent: `via` is the secret's own (or, written before the marker, the slot's then).
   */
  viaFrom?: "slot";
  /** How the gateway at `via` prefixes tool names (`gateway-credentials`). */
  toolPrefix?: string;
  identity?: CredentialIdentity;
  /** A `headers` credential's names, lower-cased. */
  headerNames?: string[];
};

/** How a secret write was made (`putEnvironmentSecret`); `null` crosses the keys wire as none. */
export interface SecretWriteOptions {
  /** The body's `via` is its secret slot's, not the write's own (`secret-routing`). */
  readonly viaFromSlot?: boolean;
}

export type AuthorizeResult =
  | {
      status: "unauthenticated";
      url: string;
      headers: Record<string, string>;
      /**
       * The credential provider's reason it had none, as its `404 not_found` gave it
       * (`vault/sources.ts`): absent for the sandbox's own vault and a provider that gave none.
       */
      reason?: CredentialMissingReason;
      /** The vault the provider named with `reason`. */
      vault?: string;
    }
  | {
      status: "authorized";
      url: string;
      /** The vault credential's headers: `authorization` for a `bearer`, a `headers` map's. */
      headers: Record<string, string>;
      /** Where the request goes instead of `url` (a gateway), when the credential has one. */
      via?: string;
      /** How the gateway at `via` prefixes the server's tool names, when it does. */
      toolPrefix?: string;
      /**
       * A `workload` credential (#496): `sessionCredentials` adds the Runtime's workload token as
       * the bearer, on the gate side, where `via`'s origin is one the operator lists.
       */
      workload?: true;
      /** The header that names the session owner; `sessionCredentials` adds it. */
      identity?: CredentialIdentity;
      /**
       * Where the credential came from: the sandbox's own vault, or the outside credential
       * provider (`vault/sources.ts`).
       */
      source?: "session" | "provider";
      /** The sandbox credential's name, for the request's `egress.request` event. */
      name?: string;
      /**
       * A provider's credential the server refused: forgets the kept answer, so the next
       * `authorize` asks the provider again.
       */
      reject?: () => void;
    }
  | {
      status: "refused";
      url: string;
      credentialIds: string[];
      reason: string;
    };

/**
 * Who changed a vault: the name its `vault_audit` rows keep (`actor`: the subject a request acted
 * for, else `application`) and the principal the Tenant's stream names, from the request's
 * credential (`principal`): a request's change (source `api`). A bare name is both, for
 * the Runtime's own changes (source `runtime`: `host`, the sweep).
 */
export type VaultActor = string | { readonly actor: string; readonly principal: string };

/** The Tenant event of each audited credential action. */
const CREDENTIAL_EVENTS = {
  create: "credential.created",
  rotate: "credential.rotated",
  delete: "credential.deleted",
  use: "credential.used",
} as const satisfies Record<string, TenantEventType>;

type AuditEntry = {
  actor: VaultActor;
  action: string;
  outcome: string;
  vaultId?: string;
  credentialId?: string;
  sessionId?: string;
  target?: string;
};

export interface VaultServiceOptions {
  store: SessionStore;
  /** The Tenant key-encryption key. May read or create the key file. */
  kek: () => Buffer;
}

export class VaultService {
  private readonly store: SessionStore;
  private readonly kek: () => Buffer;

  constructor(options: VaultServiceOptions) {
    this.store = options.store;
    this.kek = options.kek;
  }

  // --- an Environment's vault (caller's transaction) ------------------------------

  /**
   * Creates Environment `environmentId`'s vault, in the transaction that creates it; answers
   * its id, `id` when given (a fork's, whose secrets were sealed for it first).
   */
  async createEnvironmentVault(t: Tx, environmentId: string, actor: VaultActor, id: string = randomUUID()): Promise<string> {
    const row: VaultRow = {
      id,
      name: environmentId,
      metadataJson: null,
      createdAt: new Date().toISOString(),
      environmentId,
    };
    await t.insertVault(row);
    await this.audit(t, { actor, action: "create", vaultId: row.id, target: environmentId, outcome: "created" });
    return row.id;
  }

  /**
   * Deletes Environment `environmentId`'s vault and its credentials, with their audit rows, in
   * the transaction that deletes the Environment: no release or tool call finds them after it
   * commits.
   */
  async deleteEnvironmentVault(t: Tx, environmentId: string, actor: VaultActor): Promise<void> {
    const vault = await t.vaultOfEnvironment(environmentId);
    if (!vault) return;
    for (const credential of await t.credentialsForVault(vault.id))
      await this.audit(t, {
        actor,
        action: "delete",
        vaultId: vault.id,
        credentialId: credential.id,
        target: environmentId,
        outcome: "deleted",
      });
    await t.deleteVault(vault.id);
    await this.audit(t, { actor, action: "delete", vaultId: vault.id, target: environmentId, outcome: "deleted" });
  }

  /**
   * Seals Environment `from`'s secrets again for vault `vaultId`, a fork's new vault: each
   * value is unsealed and sealed under the new vault's and credential's ids, which its AAD binds.
   * Needs the vault key, so callers reach it through `Keys`; it reads `from` in its own
   * transaction and writes nothing. With `slots` (what the fork runs declares secret slots),
   * only the names it declares are sealed, each with its slot's binding; a value the slot's type
   * cannot take is left behind. The fork's transaction inserts the copies
   * (`insertEnvironmentSecretCopies`).
   */
  async sealEnvironmentSecretCopies(
    from: string,
    vaultId: string,
    slots?: Readonly<Record<string, Record<string, unknown>>> | null,
  ): Promise<SealedSecretCopies> {
    const kek = this.kek();
    const rows = await this.store.tx(async (t) => {
      const source = await t.vaultOfEnvironment(from);
      return source ? (await t.credentialsForVault(source.id)).filter(isUserCredential) : [];
    });
    const sealed: UserCredentialRow[] = [];
    const dropped: string[] = [];
    const now = new Date().toISOString();
    for (const row of rows) {
      const payload = readPayload(kek, row);
      let type = row.type;
      let binding = credentialBinding(row);
      let value = payload;
      if (slots) {
        const slot = slots[row.name];
        const rebound = slot === undefined ? undefined : rebind(row.name, slot, row, payload, binding);
        if (rebound === undefined) {
          dropped.push(row.name);
          continue;
        }
        ({ type, binding, payload: value } = rebound);
        try {
          conflictOf(type, binding, sealed);
        } catch (error) {
          if (!(error instanceof VaultError)) throw error;
          dropped.push(row.name);
          continue;
        }
      }
      const id = randomUUID();
      sealed.push({
        id,
        vaultId,
        name: row.name,
        type,
        bindingJson: JSON.stringify(binding),
        expiresAt: row.expiresAt,
        createdAt: now,
        rotatedAt: null,
        ...encryptSecret(kek, credentialAad(vaultId, id, type, binding), Buffer.from(JSON.stringify(value), "utf8")),
      });
    }
    return {
      copies: sealed.map((row) => ({
        id: row.id,
        name: row.name,
        type: row.type,
        bindingJson: row.bindingJson,
        expiresAt: row.expiresAt,
        kekId: row.kekId,
        nonce: Buffer.from(row.nonce).toString("base64"),
        ciphertext: Buffer.from(row.ciphertext).toString("base64"),
        wrappedDek: Buffer.from(row.wrappedDek).toString("base64"),
      })),
      dropped: dropped.sort(),
    };
  }

  /**
   * Inserts a fork's sealed copies (`sealEnvironmentSecretCopies`) into vault `vaultId`, in the
   * transaction that creates the fork, with an audit row each naming `from`. Reads no secret.
   */
  async insertEnvironmentSecretCopies(
    t: Tx,
    vaultId: string,
    from: string,
    actor: VaultActor,
    sealed: SealedSecretCopies,
  ): Promise<{ copied: string[]; dropped: string[] }> {
    const now = new Date().toISOString();
    for (const copy of sealed.copies) {
      await t.insertCredential({
        id: copy.id,
        vaultId,
        name: copy.name,
        type: copy.type,
        bindingJson: copy.bindingJson,
        expiresAt: copy.expiresAt,
        createdAt: now,
        rotatedAt: null,
        kekId: copy.kekId,
        nonce: Buffer.from(copy.nonce, "base64"),
        ciphertext: Buffer.from(copy.ciphertext, "base64"),
        wrappedDek: Buffer.from(copy.wrappedDek, "base64"),
      });
      await this.audit(t, { actor, action: "create", vaultId, credentialId: copy.id, target: from, outcome: "copied" });
    }
    return { copied: sealed.copies.map((copy) => copy.name).sort(), dropped: [...sealed.dropped] };
  }

  // --- an Environment's secrets ----------------------------------------------------

  /**
   * `PUT /v1/agents/{id}/secrets/{name}`: creates or replaces one credential. The same
   * name and type keeps the credential's id and re-seals its value and binding; another type
   * replaces it. Refused (`409 credential_conflict`) when another credential of the vault is
   * bound to one of its hosts or to its URL. Runs under the Environment row's lock, which also
   * orders it with session opens and deletes, and counts as the Environment's use.
   */
  async putEnvironmentSecret(
    environmentId: string,
    name: string,
    body: PutAgentSecretRequest,
    actor: VaultActor,
    options?: SecretWriteOptions | null,
  ): Promise<AgentSecretView> {
    const invalid = environmentSecretNameError(body.type, name);
    if (invalid) throw new VaultError(400, invalid);
    let payload: SecretPayload;
    let binding: CredentialBinding;
    if (body.type === "environment_secret" || body.type === "environment_variable")
      ({ payload, binding } = environmentCredential(name, body));
    else {
      const url = normalizeVaultUrl(body.url);
      // A workload credential holds no value: the bearer is the Runtime's workload token (#496).
      payload = body.type === "workload" ? {} : payloadOf(body);
      binding = bindingOf(url, payload, body);
      if (options?.viaFromSlot === true && binding.via !== undefined && body.type !== "workload") binding.viaFrom = "slot";
    }
    const kek = this.kek();
    return this.store.tx(async (t) => {
      const vault = await this.environmentVault(t, environmentId, { lock: true });
      const now = new Date().toISOString();
      const others = (await t.credentialsForVault(vault.id))
        .filter(isUserCredential)
        .filter((row) => row.name !== name);
      conflictOf(body.type, binding, others);
      const existing = await t.credentialByName(vault.id, name);
      let row: UserCredentialRow;
      if (existing && isUserCredential(existing) && existing.type === body.type) {
        row = await this.writePayload(t, kek, existing, payload, binding, now);
        await this.audit(t, { actor, action: "rotate", vaultId: vault.id, credentialId: row.id, outcome: "rotated" });
      } else {
        if (existing) {
          await t.deleteCredential(vault.id, existing.id);
          await this.audit(t, { actor, action: "delete", vaultId: vault.id, credentialId: existing.id, outcome: "deleted" });
        }
        const id = randomUUID();
        const sealed = encryptSecret(
          kek,
          credentialAad(vault.id, id, body.type, binding),
          Buffer.from(JSON.stringify(payload), "utf8"),
        );
        row = {
          id,
          vaultId: vault.id,
          name,
          type: body.type,
          bindingJson: JSON.stringify(binding),
          expiresAt: null,
          createdAt: now,
          rotatedAt: null,
          ...sealed,
        };
        await t.insertCredential(row);
        await this.audit(t, { actor, action: "create", vaultId: vault.id, credentialId: id, outcome: "created" });
      }
      await t.updateEnvironment(environmentId, { lastUsedAt: now }, now);
      return secretViewOf(row, slotOf(await appliedSlots(t, environmentId), row));
    });
  }

  /** The Environment's secrets: names, types, bindings and the routing in force, never values. */
  async listEnvironmentSecrets(environmentId: string): Promise<AgentSecretView[]> {
    return this.store.tx(async (t) => {
      const vault = await this.environmentVault(t, environmentId);
      const slots = await appliedSlots(t, environmentId);
      return (await t.credentialsForVault(vault.id))
        .filter(isUserCredential)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((row) => secretViewOf(row, slotOf(slots, row)));
    });
  }

  async getEnvironmentSecret(environmentId: string, name: string): Promise<AgentSecretView> {
    return this.store.tx(async (t) => {
      const vault = await this.environmentVault(t, environmentId);
      const row = await t.credentialByName(vault.id, name);
      if (!row || !isUserCredential(row)) throw new VaultError(404, "Secret not found");
      return secretViewOf(row, slotOf(await appliedSlots(t, environmentId), row));
    });
  }

  async deleteEnvironmentSecret(
    environmentId: string,
    name: string,
    actor: VaultActor,
  ): Promise<{ id: string }> {
    return this.store.tx(async (t) => {
      const vault = await this.environmentVault(t, environmentId, { lock: true });
      const row = await t.credentialByName(vault.id, name);
      if (!row || !isUserCredential(row)) throw new VaultError(404, "Secret not found");
      await t.deleteCredential(vault.id, row.id);
      await this.audit(t, { actor, action: "delete", vaultId: vault.id, credentialId: row.id, outcome: "deleted" });
      const now = new Date().toISOString();
      await t.updateEnvironment(environmentId, { lastUsedAt: now }, now);
      return { id: name };
    });
  }

  /**
   * Whether Environment `environmentId` holds a plain variable that a secret slot of the version
   * it runs declares with another type (`fillEnvironmentSecretSlots` would move it into the
   * slot). Reads rows only; no plaintext. Run in the caller's transaction.
   */
  async hasUnslottedValues(t: Tx, environmentId: string): Promise<boolean> {
    const slots = await appliedSlots(t, environmentId);
    if (slots === undefined) return false;
    const vault = await t.vaultOfEnvironment(environmentId);
    if (!vault) return false;
    return (await t.credentialsForVault(vault.id)).some((row) => fillsAnotherSlot(slots, row));
  }

  /**
   * Moves Environment `environmentId`'s plain variables into the secret slots of the version it
   * runs: a `{ value }` written while it had no slots (before its first session) is an
   * `environment_variable`, and once a session binds it to a version that declares the name
   * with another type, the value takes that slot's type and binding, sealed. A value the slot's
   * type cannot take (a `headers` slot), or one another credential already holds the slot's host
   * or URL for, stays as it is, dormant. Needs the vault key, so callers reach it through `Keys`.
   * Returns the names it moved.
   */
  async fillEnvironmentSecretSlots(environmentId: string, actor: VaultActor): Promise<string[]> {
    const kek = this.kek();
    return this.store.tx(async (t) => {
      const vault = await this.environmentVault(t, environmentId, { lock: true });
      const slots = await appliedSlots(t, environmentId);
      if (slots === undefined) return [];
      const rows = (await t.credentialsForVault(vault.id)).filter(isUserCredential);
      const now = new Date().toISOString();
      const filled: string[] = [];
      for (const row of rows) {
        if (!fillsAnotherSlot(slots, row)) continue;
        const slot = slots[row.name]!;
        const rebound = rebind(row.name, slot as unknown as Record<string, unknown>, row, {}, credentialBinding(row));
        if (rebound === undefined) continue;
        try {
          conflictOf(rebound.type, rebound.binding, rows.filter((other) => other.name !== row.name));
        } catch (error) {
          if (!(error instanceof VaultError)) throw error;
          continue;
        }
        await t.deleteCredential(vault.id, row.id);
        await this.audit(t, { actor, action: "delete", vaultId: vault.id, credentialId: row.id, outcome: "rebound" });
        const id = randomUUID();
        const moved: UserCredentialRow = {
          id,
          vaultId: vault.id,
          name: row.name,
          type: rebound.type,
          bindingJson: JSON.stringify(rebound.binding),
          expiresAt: row.expiresAt,
          createdAt: now,
          rotatedAt: null,
          ...encryptSecret(
            kek,
            credentialAad(vault.id, id, rebound.type, rebound.binding),
            Buffer.from(JSON.stringify(rebound.payload), "utf8"),
          ),
        };
        await t.insertCredential(moved);
        await this.audit(t, { actor, action: "create", vaultId: vault.id, credentialId: id, outcome: "rebound" });
        rows[rows.indexOf(row)] = moved;
        filled.push(row.name);
      }
      return filled;
    });
  }

  /**
   * The variables a session's sandbox commands get: each `environment_secret`'s name
   * set to the sentinel, and each `environment_variable`'s value, from the Environment's vault.
   * Reads rows only; no plaintext. Run in the caller's transaction.
   */
  async environmentVariables(
    t: Tx,
    environmentId: string | undefined,
  ): Promise<Record<string, string>> {
    if (environmentId === undefined) return {};
    const vault = await t.vaultOfEnvironment(environmentId);
    if (!vault) return {};
    const environment: Record<string, string> = {};
    const live = await liveFilter(t, environmentId);
    for (const row of await t.credentialsForVault(vault.id)) {
      if (row.type !== "environment_secret" && row.type !== "environment_variable") continue;
      if (!live(row)) continue;
      const binding = JSON.parse(row.bindingJson) as CredentialBinding;
      if (row.type === "environment_secret") environment[binding.secretName!] = ENVIRONMENT_SECRET_SENTINEL;
      else environment[binding.variableName!] = binding.variableValue!;
    }
    return environment;
  }

  /**
   * The header egress-gate sets on a request from Environment `environmentId`'s sandbox to
   * `host`: the `environment_secret` of its vault bound to `host`, its value unsealed
   * and rendered into its format. `none` when no secret is bound to the host; `refused` when the
   * sealed value cannot be read. One query and one unseal per call; nothing is cached.
   * Plaintext exists only in the returned header. `sent`, the request header that carries the
   * secret's stand-in, is the header set, its value made for it (`injectValueFor`); left out, the
   * secret's own header.
   */
  async releaseEnvironmentSecret(input: {
    environmentId: string;
    host: string;
    sent?: string;
  }): Promise<
    | { status: "none" }
    | { status: "released"; header: string; value: string; credentialId: string; name: string; source: "session" }
    | { status: "refused"; reason: "ambiguous" | "unreadable" }
  > {
    const found = await this.store.tx((t) => environmentSecretsFor(t, input.environmentId, input.host));
    if (found.length === 0) return { status: "none" };
    if (found.length > 1) return { status: "refused", reason: "ambiguous" };
    const row = found[0]!;
    let payload: SecretPayload;
    try {
      payload = readPayload(this.kek(), row);
    } catch (error) {
      if (!(error instanceof VaultCryptoError)) throw error;
      return { status: "refused", reason: "unreadable" };
    }
    if (!payload.value) return { status: "refused", reason: "unreadable" };
    const inject = credentialBinding(row).inject ?? ENVIRONMENT_SECRET_DEFAULT_INJECT;
    return {
      status: "released",
      header: input.sent ?? inject.header,
      value: injectValueFor(inject, input.sent, payload.value),
      credentialId: row.id,
      name: row.name,
      source: "session",
    };
  }

  /** Whether an `environment_secret` of Environment `environmentId` is bound to `host`. */
  async environmentSecretBound(environmentId: string, host: string): Promise<boolean> {
    return (await this.store.tx((t) => environmentSecretsFor(t, environmentId, host))).length > 0;
  }

  // --- use ---------------------------------------------------------------------

  /**
   * The headers a request to `url` carries: the credential of the Environment's vault bound to
   * it, or none (`unauthenticated`) without an Environment or such a credential.
   */
  async authorize(input: {
    /** The session the request is made for; absent for a tool preview. */
    sessionId?: string;
    environmentId?: string;
    url: string;
  }): Promise<AuthorizeResult> {
    const url = normalizeVaultUrl(input.url);
    const environmentId = input.environmentId;
    if (environmentId === undefined) return { status: "unauthenticated", url, headers: {} };
    const decided = await this.store.tx(
      async (t): Promise<{ result: AuthorizeResult } | { row: UserCredentialRow; slot?: EnvironmentSecretSlot }> => {
        const vault = await t.vaultOfEnvironment(environmentId);
        if (!vault) {
          await this.audit(t, {
            actor: "host",
            action: "use",
            sessionId: input.sessionId,
            target: url,
            outcome: "refused",
          });
          return { result: { status: "refused", url, credentialIds: [], reason: "vault_missing" } };
        }
        const slots = await appliedSlots(t, environmentId);
        const live = liveFilterOf(slots);
        const matches = (await t.credentialsForVault(vault.id))
          .filter(isUserCredential)
          .filter(live)
          .filter((row) => bindingUrl(row) === url)
          .sort((a, b) => a.id.localeCompare(b.id));
        if (matches.length === 0) return { result: { status: "unauthenticated", url, headers: {} } };
        if (matches.length > 1) {
          // Refused at write; kept as a guard.
          await this.audit(t, {
            actor: "host",
            action: "use",
            vaultId: vault.id,
            sessionId: input.sessionId,
            target: url,
            outcome: "refused",
          });
          return {
            result: { status: "refused", url, credentialIds: matches.map((row) => row.id), reason: "ambiguous" },
          };
        }
        const row = matches[0]!;
        const slot = slotOf(slots, row);
        return slot === undefined ? { row } : { row, slot };
      },
    );
    if ("result" in decided) return decided.result;

    // Committed. Plaintext exists only from here to the return.
    const row = decided.row;
    const kek = this.kek();
    let payload: SecretPayload;
    try {
      payload = readPayload(kek, row);
    } catch (error) {
      if (!(error instanceof VaultCryptoError)) throw error;
      await this.store.tx((t) =>
        this.audit(t, {
          actor: "host",
          action: "use",
          vaultId: row.vaultId,
          credentialId: row.id,
          sessionId: input.sessionId,
          target: url,
          outcome: "refused",
        }),
      );
      return { status: "refused", url, credentialIds: [row.id], reason: "unreadable" };
    }
    const headers = sendHeaders(row, payload);
    if (!headers) return { status: "refused", url, credentialIds: [row.id], reason: "unreadable" };
    await this.store.tx((t) =>
      this.audit(t, {
        actor: "host",
        action: "use",
        vaultId: row.vaultId,
        credentialId: row.id,
        sessionId: input.sessionId,
        target: url,
        outcome: "approved",
      }),
    );
    const binding = credentialBinding(row);
    return {
      status: "authorized",
      url,
      headers,
      // The secret's via, else its slot's; the slot's tool prefix, else the secret's (`secret-routing`).
      ...routingOf(binding, decided.slot),
      ...(row.type === "workload" ? { workload: true as const } : {}),
      ...(binding.identity === undefined ? {} : { identity: binding.identity }),
      source: "session",
      name: row.name,
    };
  }

  // --- coverage --------------------------------------------------------------------

  /**
   * What session `sessionId`, on sandbox `environmentId`, would send for each URL `manifest` (its
   * agent version's loop manifest) names (`credentialNeeds`), decided as `authorize` decides a
   * call: the credential of the sandbox's vault bound to the URL. Reads no secret, writes no audit
   * row.
   */
  async coverage(
    manifest: AgentManifest | WorkflowManifest,
    environmentId: string,
    sessionId: string,
  ): Promise<Pick<CredentialCoverage, "complete" | "entries">> {
    return this.store.tx(async (t) => {
      const credentials: { row: UserCredentialRow; url?: string; slot?: EnvironmentSecretSlot }[] = [];
      {
        const vault = await this.environmentVault(t, environmentId);
        const slots = await appliedSlots(t, environmentId);
        const live = liveFilterOf(slots);
        for (const row of await t.credentialsForVault(vault.id))
          if (isUserCredential(row) && live(row)) {
            const slot = slotOf(slots, row);
            credentials.push({ row, url: bindingUrl(row), ...(slot === undefined ? {} : { slot }) });
          }
      }
      const entries = credentialNeeds(manifest).map((need): CredentialCoverageEntry => {
        let url: string;
        try {
          url = normalizeVaultUrl(need.url);
        } catch (error) {
          if (!(error instanceof VaultError)) throw error;
          return coverageEntry(need, need.url, undefined, error.message);
        }
        const bound = credentials.find((item) => item.url === url);
        return coverageEntry(need, url, bound && coverageCredential(sessionId, bound.row, bound.slot));
      });
      return {
        complete: entries.every((entry) => entry.status === "covered"),
        entries,
      };
    });
  }

  // --- host model ----------------------------------------------------------------

  /**
   * The Tenant's model, or the model a session's turns use (`choice`, its own, while its provider
   * is connected).
   */
  async getHostModel(choice?: SessionModelChoice): Promise<HostModelView> {
    return this.store.tx((t) => this.hostModelView(t, choice));
  }

  /** The model a session's next turn uses, and where it comes from (Host feature `session-model`). */
  async getSessionModel(choice?: SessionModelChoice): Promise<SessionModelView> {
    return this.store.tx(async (t) => {
      const found = await hostCredentialRowOf(t, choice);
      const kept = choice ? { choice } : {};
      if (!found) return { configured: false, ...kept };
      return {
        configured: true,
        source: found.source,
        provider: found.binding.provider,
        model: found.binding.model,
        ...(found.binding.baseUrl ? { baseUrl: found.binding.baseUrl } : {}),
        ...kept,
      };
    });
  }

  async listHostProviders(): Promise<{ providers: HostModelProviderInfo[] }> {
    return this.store.tx(async (t) => {
      const active = await activeProviderId(t);
      const added = await readAddedInputs(t);
      const catalog = new Map(
        hostModelCatalog().providers.map((provider) => [provider.id, provider.name]),
      );
      const providers = (await hostModelRows(t)).map((row) => {
        const binding = modelBinding(row);
        const inputs = inputsOfHostModel({ configured: true, ...binding }, added);
        return {
          id: binding.provider,
          name:
            catalog.get(binding.provider) ??
            (binding.provider === "custom"
              ? "Custom OpenAI-compatible"
              : binding.provider),
          model: binding.model,
          authType: binding.authType,
          ...(binding.baseUrl ? { baseUrl: binding.baseUrl } : {}),
          ...(binding.settings ? { settings: binding.settings } : {}),
          ...(inputs ? { inputs } : {}),
          lastUpdated: row.rotatedAt ?? row.createdAt,
          active: binding.provider === active,
        };
      });
      providers.sort((left, right) => left.name.localeCompare(right.name));
      return { providers };
    });
  }

  async putHostModel(body: PutHostModelRequest, actor: VaultActor = "application"): Promise<HostModelView> {
    const kek = this.kek();
    return this.store.tx((t) =>
      this.replay(t, `host-model:${body.idempotencyKey}`, body, async () => {
        this.validateHostModel(body);
        if (body.auth.type === "workload" && body.provider !== "custom")
          throw new VaultError(400, "The workload token authenticates a custom provider only.");
        if (body.auth.type === "host_identity") {
          const refused = hostIdentityRefused(body.provider);
          if (refused) throw new VaultError(400, refused);
        }
        if (body.auth.type === "provider") {
          const refused = providerModelRefused();
          if (refused) throw new VaultError(400, refused);
        }
        await this.ensureHostVault(t);
        const credentialId = hostModelCredentialId(body.provider);
        await this.deleteHostProviderRows(t, body.provider);
        // The workload token is read on every call and never stored (#496); the Host's identity
        // too, which keeps only where its calls go; a `provider` key is asked of the credential
        // provider at every call.
        const payload: HostSecretPayload =
          body.auth.type === "api_key"
            ? {
                apiKey: body.auth.key,
                ...(body.auth.env ? { env: body.auth.env } : {}),
              }
            : body.auth.type === "oauth"
              ? { oauth: body.auth }
              : body.auth.type === "host_identity"
                ? { env: hostIdentityEnv(body.auth.project, body.auth.location) }
                : {};
        await this.insertHostCredential(t, kek, {
          id: credentialId,
          provider: body.provider,
          model: body.model,
          baseUrl: body.baseUrl,
          settings: body.settings,
          authType: body.auth.type,
          payload,
        });
        await this.setActiveProvider(t, body.provider);
        await this.audit(t, {
          actor,
          action: "rotate",
          vaultId: HOST_VAULT_ID,
          credentialId,
          outcome: "rotated",
        });
        await this.modelChanged(t, actor, body.provider, body.model);
        return this.hostModelView(t);
      }),
    );
  }

  async selectHostModel(body: SelectHostModelRequest, actor: VaultActor = "application"): Promise<HostModelView> {
    const kek = this.kek();
    return this.store.tx((t) =>
      this.replay(t, `host-model-select:${body.idempotencyKey}`, body, async () => {
        this.validateHostModel(body);
        const row = await hostCredentialRowFor(t, body.provider);
        if (!row)
          throw new VaultError(404, "Model provider is not configured");
        const binding = modelBinding(row);
        const payload = readHostPayload(kek, row, binding);
        const credentialId = hostModelCredentialId(body.provider);
        await this.deleteHostProviderRows(t, body.provider);
        await this.insertHostCredential(t, kek, {
          id: credentialId,
          provider: body.provider,
          model: body.model,
          baseUrl: body.baseUrl,
          // Selecting a model keeps the endpoint's settings.
          settings: binding.settings,
          authType: binding.authType,
          payload,
        });
        await this.setActiveProvider(t, body.provider);
        await this.audit(t, {
          actor,
          action: "rotate",
          vaultId: HOST_VAULT_ID,
          credentialId,
          outcome: "rotated",
        });
        await this.modelChanged(t, actor, body.provider, body.model);
        return this.hostModelView(t);
      }),
    );
  }

  /**
   * Removes `provider`'s credentials. When it was the model in force, the Tenant falls back to
   * another connected provider, or has none.
   */
  async deleteHostProvider(provider: string, actor: VaultActor = "application"): Promise<{ providers: HostModelProviderInfo[] }> {
    await this.store.tx(async (t) => {
      const row = await hostCredentialRowFor(t, provider);
      if (!row) throw new VaultError(404, "Model provider is not configured");
      await this.deleteHostProviderRows(t, provider);
      await this.audit(t, { actor, action: "delete", vaultId: HOST_VAULT_ID, credentialId: row.id, outcome: "deleted" });
    });
    return this.listHostProviders();
  }

  // --- internals -----------------------------------------------------------------

  private async replay<T>(
    t: Tx,
    key: string,
    body: unknown,
    create: () => Promise<T>,
  ): Promise<T> {
    const hash = createHash("sha256")
      .update(requestHash(body))
      .digest("hex");
    const existing = await t.getVaultIdempotency(key);
    if (existing) {
      if (existing.bodyHash !== hash)
        throw new VaultError(409, "Idempotency key already binds another request");
      return JSON.parse(existing.response) as T;
    }
    const created = await create();
    await t.insertVaultIdempotency({
      id: key,
      bodyHash: hash,
      response: JSON.stringify(created),
    });
    return created;
  }

  /** Re-seals a user credential's payload with its new binding and returns the updated row. */
  private async writePayload(
    t: Tx,
    kek: Buffer,
    row: UserCredentialRow,
    payload: SecretPayload,
    binding: CredentialBinding,
    rotatedAt: string,
  ): Promise<UserCredentialRow> {
    const sealed = encryptSecret(
      kek,
      credentialAad(row.vaultId, row.id, row.type, binding),
      Buffer.from(JSON.stringify(payload), "utf8"),
    );
    const patch = { rotatedAt, bindingJson: JSON.stringify(binding), ...sealed };
    if (!(await t.updateCredential(row.vaultId, row.id, patch)))
      throw new VaultError(404, "Credential not found");
    return { ...row, ...patch };
  }

  /**
   * The vault of a live Environment (not being deleted), or the 404 of a missing one. With
   * `lock`, the Environment's row is locked until the transaction ends.
   */
  private async environmentVault(
    t: Tx,
    environmentId: string,
    options: { lock?: boolean } = {},
  ): Promise<VaultRow> {
    const environment = await t.environment(environmentId, options);
    const vault =
      environment && environment.pod?.desired !== "deleted"
        ? await t.vaultOfEnvironment(environmentId)
        : undefined;
    if (!vault) throw new VaultError(404, "Agent not found");
    return vault;
  }

  private async ensureHostVault(t: Tx): Promise<void> {
    if (await t.getVault(HOST_VAULT_ID)) return;
    await t.insertVault({
      id: HOST_VAULT_ID,
      name: "Host",
      metadataJson: null,
      createdAt: new Date().toISOString(),
      environmentId: null,
    });
  }

  private validateHostModel(body: {
    provider: string;
    model: string;
    baseUrl?: string;
    settings?: CustomModelSettings;
  }): void {
    if (body.settings && body.provider !== "custom")
      throw new VaultError(
        400,
        "Model settings (context window, output limit, reasoning, inputs, compat) apply only to a custom provider.",
      );
    if (body.provider === "custom") {
      // A custom endpoint is OpenAI-compatible: it reads only what that API carries (protocol 12).
      const inputsRefused =
        body.settings?.inputs &&
        inputsError({ api: "openai-completions", input: ["text", "image"] }, body.settings.inputs);
      if (inputsRefused) throw new VaultError(400, inputsRefused);
      if (!body.baseUrl)
        throw new VaultError(
          400,
          "A base URL is required for a custom provider.",
        );
      let url: URL;
      try {
        url = new URL(body.baseUrl);
      } catch {
        throw new VaultError(400, "Base URL must be an HTTP(S) URL.");
      }
      if (!["http:", "https:"].includes(url.protocol))
        throw new VaultError(400, "Base URL must be an HTTP(S) URL.");
      checkModelHeaders(body.settings);
      return;
    }
    if (body.baseUrl)
      throw new VaultError(
        400,
        "A base URL is only valid for a custom provider.",
      );
    const provider = hostModelCatalog().providers.find(
      (item) => item.id === body.provider,
    );
    if (!provider) throw new VaultError(400, "Unknown model provider.");
    if (!provider.models.some((item) => item.id === body.model))
      throw new VaultError(400, "Unknown model.");
  }

  private async insertHostCredential(
    t: Tx,
    kek: Buffer,
    input: {
      id: string;
      provider: string;
      model: string;
      baseUrl?: string;
      settings?: CustomModelSettings;
      authType: HostModelAuthType;
      payload: HostSecretPayload;
    },
  ): Promise<void> {
    const sealed = encryptSecret(
      kek,
      hostModelAad(input.provider, input.model),
      Buffer.from(JSON.stringify(input.payload), "utf8"),
    );
    await t.insertCredential({
      id: input.id,
      vaultId: HOST_VAULT_ID,
      name: input.provider,
      type: "model",
      bindingJson: JSON.stringify({
        provider: input.provider,
        model: input.model,
        ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
        ...(input.settings && Object.keys(input.settings).length
          ? { settings: input.settings }
          : {}),
        authType: input.authType,
      }),
      expiresAt: null,
      createdAt: new Date().toISOString(),
      rotatedAt: null,
      ...sealed,
    });
  }

  private async hostModelView(t: Tx, choice?: SessionModelChoice): Promise<HostModelView> {
    const found = await hostCredentialRowOf(t, choice);
    if (!found) return { configured: false };
    const { binding } = found;
    return {
      configured: true,
      provider: binding.provider,
      model: binding.model,
      authType: binding.authType,
      ...(binding.baseUrl ? { baseUrl: binding.baseUrl } : {}),
      ...(binding.settings ? { settings: binding.settings } : {}),
    };
  }





  private async setActiveProvider(t: Tx, provider: string): Promise<void> {
    await this.ensureHostVault(t);
    await t.updateVaultMetadata(
      HOST_VAULT_ID,
      JSON.stringify({ activeProvider: provider }),
    );
  }

  private async deleteHostProviderRows(t: Tx, provider: string): Promise<void> {
    const ids = (await hostModelRows(t))
      .filter((row) => modelBinding(row).provider === provider)
      .map((row) => row.id);
    ids.push(hostModelCredentialId(provider));
    for (const id of new Set(ids)) await t.deleteCredential(HOST_VAULT_ID, id);
  }

  private async audit(t: Tx, entry: AuditEntry): Promise<void> {
    const by = actorOf(entry.actor);
    await t.insertVaultAudit({
      id: randomUUID(),
      at: new Date().toISOString(),
      actor: by.actor,
      action: entry.action,
      vaultId: entry.vaultId ?? null,
      credentialId: entry.credentialId ?? null,
      sessionId: entry.sessionId ?? null,
      target: entry.target ?? null,
      outcome: entry.outcome,
    });
    const type = CREDENTIAL_EVENTS[entry.action as keyof typeof CREDENTIAL_EVENTS];
    // A vault made or deleted with its Agent (no credential) is on the Agent's stream.
    if (type === undefined || (entry.credentialId === undefined && entry.action !== "use")) return;
    await t.tenantEvent(
      type,
      {
        ...(entry.vaultId === undefined ? {} : { vaultId: entry.vaultId }),
        ...(entry.credentialId === undefined ? {} : { credentialId: entry.credentialId }),
        ...(entry.sessionId === undefined ? {} : { sessionId: entry.sessionId }),
        ...(entry.target === undefined ? {} : { target: entry.target }),
        outcome: entry.outcome,
      },
      by.event,
    );
  }

  /** `settings.changed` for the host model now in force, in the transaction that changed it. */
  private async modelChanged(t: Tx, actor: VaultActor, provider: string, model: string | undefined): Promise<void> {
    await t.tenantEvent(
      "settings.changed",
      { key: "model", provider, ...(model === undefined ? {} : { model }) },
      actorOf(actor).event,
    );
  }
}

/** A vault actor's audit name and the Tenant event's principal and source. */
function actorOf(actor: VaultActor): { actor: string; event: TenantEventActor } {
  return typeof actor === "string"
    ? { actor, event: { principal: actor, source: "runtime" } }
    : { actor: actor.actor, event: { principal: actor.principal, source: "api" } };
}

function isUserCredential(row: VaultCredentialRow): row is UserCredentialRow {
  return row.type !== "model";
}

function bindingUrl(row: VaultCredentialRow): string | undefined {
  return (JSON.parse(row.bindingJson) as { url?: string }).url;
}

/** Where a credential is, for coverage, with the `via` in force (`routingOf`): never its value. */
function coverageCredential(sessionId: string, row: UserCredentialRow, slot?: EnvironmentSecretSlot): CoverageCredential {
  const { via } = routingOf(credentialBinding(row), slot);
  return { session: sessionId, name: row.name, ...(via === undefined ? {} : { via }) };
}

/** One coverage entry, with the sentence that says what the session would do. */
function coverageEntry(
  need: CredentialNeed,
  url: string,
  credential: CoverageCredential | undefined,
  invalid?: string,
): CredentialCoverageEntry {
  const where = "The session's secrets hold no credential for this URL";
  const message =
    invalid !== undefined
      ? `No credential can be bound to this URL (${invalid}).`
      : credential !== undefined
        ? `Sends '${credential.name}' from session ${credential.session}'s secrets${credential.via ? ` through ${credential.via}` : ""}.`
        : `${where}: the server is called without one, which only a public server accepts.`;
  return {
    kind: need.kind,
    ...(need.agentId === undefined ? {} : { agentId: need.agentId }),
    name: need.name,
    serverName: need.serverName,
    url,
    required: false,
    status: credential === undefined ? "missing" : "covered",
    ...(credential === undefined ? {} : { credential }),
    message,
  };
}

/**
 * Refuses a write that would bind a second credential to a host or a URL: `others` are
 * the vault's other credentials.
 */
function conflictOf(
  type: PutAgentSecretRequest["type"],
  binding: CredentialBinding,
  others: readonly UserCredentialRow[],
): void {
  if (type === "environment_secret") {
    for (const row of others) {
      if (row.type !== "environment_secret") continue;
      const hosts = credentialBinding(row).allowedHosts ?? [];
      const host = (binding.allowedHosts ?? []).find((item) => hosts.includes(item));
      if (host !== undefined)
        throw new VaultError(409, `${row.name} is already bound to ${host}`, {
          code: "credential_conflict",
          details: { host, existing: row.name },
        });
    }
  } else if (type === "bearer" || type === "headers" || type === "workload") {
    const existing = others.find(
      (row) =>
        (row.type === "bearer" || row.type === "headers" || row.type === "workload") &&
        credentialBinding(row).url === binding.url,
    );
    if (existing)
      throw new VaultError(409, `${existing.name} is already bound to ${binding.url}`, {
        code: "credential_conflict",
        details: { url: binding.url, existing: existing.name },
      });
  }
}

function credentialBinding(row: UserCredentialRow): CredentialBinding {
  return JSON.parse(row.bindingJson) as CredentialBinding;
}

/**
 * A secret as `GET .../secrets/{name}` shows it, with the routing in force under `slot`, the
 * slot of the version its Agent runs that it fills (`routingOf`): never its value.
 */
function secretViewOf(row: UserCredentialRow, slot?: EnvironmentSecretSlot): AgentSecretView {
  const binding = credentialBinding(row);
  const routing = routingOf(binding, slot);
  return {
    name: row.name,
    type: row.type,
    binding:
      row.type === "environment_secret"
        ? {
            allowedHosts: binding.allowedHosts!,
            inject: binding.inject ?? { ...ENVIRONMENT_SECRET_DEFAULT_INJECT },
          }
        : row.type === "environment_variable"
          ? {}
          : { url: binding.url! },
    ...(binding.headerNames === undefined ? {} : { headerNames: binding.headerNames }),
    ...routing,
    ...(binding.identity === undefined ? {} : { identity: binding.identity }),
    createdAt: row.createdAt,
    ...(row.rotatedAt ? { rotatedAt: row.rotatedAt } : {}),
  };
}

function readPayload(kek: Buffer, row: UserCredentialRow): SecretPayload {
  const aad = credentialAad(row.vaultId, row.id, row.type, credentialBinding(row));
  const plaintext = decryptSecret(
    kek,
    aad,
    Buffer.from(row.nonce),
    Buffer.from(row.ciphertext),
    Buffer.from(row.wrappedDek),
    row.kekId,
  );
  try {
    return JSON.parse(plaintext.toString("utf8")) as SecretPayload;
  } finally {
    plaintext.fill(0);
  }
}

/** The host vault's model credential rows that parse. */
export async function hostModelRows(t: Tx): Promise<VaultCredentialRow[]> {
  return (
    await t.credentialsForVault(HOST_VAULT_ID, { type: "model" })
  ).filter((row) => {
    try {
      modelBinding(row);
      return true;
    } catch {
      return false;
    }
  });
}

/** The host model credential of `provider`. */
export async function hostCredentialRowFor(
  t: Tx,
  provider: string,
): Promise<VaultCredentialRow | undefined> {
  const preferred = hostModelCredentialId(provider);
  const rows = await hostModelRows(t);
  return (
    rows.find((row) => row.id === preferred) ??
    rows.find((row) => modelBinding(row).provider === provider)
  );
}

/** The provider the host model selection names, or the only (or legacy) one configured. */
export async function activeProviderId(t: Tx): Promise<string | undefined> {
  const vault = await t.getVault(HOST_VAULT_ID);
  if (vault?.metadataJson) {
    let activeProvider: unknown;
    try {
      activeProvider = (
        JSON.parse(vault.metadataJson) as { activeProvider?: unknown }
      ).activeProvider;
    } catch {
      /* Fall through to the only configured provider. */
    }
    if (typeof activeProvider === "string" && activeProvider) {
      try {
        if (await hostCredentialRowFor(t, activeProvider))
          return activeProvider;
      } catch {
        /* An invalid provider id falls through, as before. */
      }
    }
  }
  const rows = await hostModelRows(t);
  if (rows.length === 0) return undefined;
  if (rows.length === 1) return modelBinding(rows[0]!).provider;
  const legacy = rows.find((row) => row.id === HOST_MODEL_ID);
  if (legacy) return modelBinding(legacy).provider;
  return modelBinding(rows[0]!).provider;
}

/**
 * The host model credential row a session's calls use (ciphertext), in `t`, with the binding
 * they call: its own model (`choice`) on its provider's row while that provider is connected,
 * else the Tenant's active one. `row`'s own binding seals its secret (`readHostPayload`).
 */
export async function hostCredentialRowOf(
  t: Tx,
  choice: SessionModelChoice | undefined,
): Promise<
  { row: VaultCredentialRow; binding: ModelBinding; source: "session" | "tenant" } | undefined
> {
  const chosen = choice && (await hostCredentialRowFor(t, choice.provider));
  if (chosen) return { row: chosen, binding: { ...modelBinding(chosen), model: choice.model }, source: "session" };
  const row = await activeHostCredentialRow(t);
  return row && { row, binding: modelBinding(row), source: "tenant" };
}

/** The active host model credential row (ciphertext), in `t`. */
export async function activeHostCredentialRow(
  t: Tx,
): Promise<VaultCredentialRow | undefined> {
  const active = await activeProviderId(t);
  if (!active) return undefined;
  return hostCredentialRowFor(t, active);
}

export function readHostPayload(
  kek: Buffer,
  row: VaultCredentialRow,
  binding: ModelBinding,
): HostSecretPayload {
  const plaintext = decryptSecret(
    kek,
    hostModelAad(binding.provider, binding.model),
    Buffer.from(row.nonce),
    Buffer.from(row.ciphertext),
    Buffer.from(row.wrappedDek),
    row.kekId,
  );
  try {
    return JSON.parse(plaintext.toString("utf8")) as HostSecretPayload;
  } finally {
    plaintext.fill(0);
  }
}

/**
 * A custom endpoint's `headers` and `callHeaders` (#493): no name the model's auth or the
 * transport sets, and each name once across both maps, whatever its case.
 */
function checkModelHeaders(settings: CustomModelSettings | undefined): void {
  const names = [...Object.keys(settings?.headers ?? {}), ...Object.keys(settings?.callHeaders ?? {})];
  const seen = new Set<string>();
  for (const name of names) {
    const refused = modelHeaderError(name);
    if (refused) throw new VaultError(400, refused);
    const lower = name.toLowerCase();
    if (seen.has(lower)) throw new VaultError(400, `The model header ${lower} is set twice`);
    seen.add(lower);
  }
}

/** The sealed part of a tool credential: a token, or a header map with lower-cased names. */
function payloadOf(
  auth: { type: "bearer"; value: string } | { type: "headers"; headers: Record<string, string> },
): SecretPayload {
  if (auth.type === "bearer") return { token: auth.value };
  return {
    headers: Object.fromEntries(
      Object.entries(auth.headers).map(([name, value]) => [name.toLowerCase(), value]),
    ),
  };
}

/** The unsealed binding of a credential that sends `payload`; refuses a reserved header name. */
function bindingOf(
  url: string,
  payload: SecretPayload,
  routing: { via?: string | null; toolPrefix?: string | null; identity?: CredentialIdentity | null },
): CredentialBinding {
  const sent = payload.headers ? Object.keys(payload.headers) : ["authorization"];
  checkCredentialHeaders(sent, routing.identity ?? undefined);
  return {
    url,
    ...(routing.via ? { via: routing.via } : {}),
    ...(routing.via && routing.toolPrefix ? { toolPrefix: routing.toolPrefix } : {}),
    ...(routing.identity ? { identity: { header: routing.identity.header.toLowerCase() } } : {}),
    ...(payload.headers ? { headerNames: sent } : {}),
  };
}

/** The headers a credential sends, or undefined when its payload holds none. */
function sendHeaders(
  row: UserCredentialRow,
  payload: SecretPayload,
): Record<string, string> | undefined {
  // Its bearer is the Runtime's workload token, which `sessionCredentials` adds.
  if (row.type === "workload") return {};
  if (row.type === "headers")
    return payload.headers && Object.keys(payload.headers).length > 0
      ? { ...payload.headers }
      : undefined;
  return payload.token ? { authorization: `Bearer ${payload.token}` } : undefined;
}

type ModelBinding = {
  provider: string;
  model: string;
  baseUrl?: string;
  settings?: CustomModelSettings;
  authType: HostModelAuthType;
};

type HostSecretPayload = {
  apiKey?: string;
  env?: Record<string, string>;
  oauth?: HostModelSecret["credential"];
};

export function modelBinding(row: VaultCredentialRow): ModelBinding {
  const binding = JSON.parse(row.bindingJson) as ModelBinding;
  if (!binding.provider || !binding.model || !binding.authType)
    throw new VaultError(500, "Host model credential is unreadable");
  return binding;
}

function hostModelCredentialId(provider: string): string {
  if (!/^[a-zA-Z0-9._-]+$/.test(provider))
    throw new VaultError(400, "Invalid provider id");
  return `${HOST_MODEL_ID}:${provider}`;
}

export function hostModelAad(provider: string, model: string): Buffer {
  return Buffer.from(
    canonical({
      scope: "host",
      vaultId: HOST_VAULT_ID,
      credentialId: HOST_MODEL_ID,
      type: "model",
      provider,
      model,
    }),
    "utf8",
  );
}

/**
 * What a user credential's ciphertext is bound to: its vault, id, type and URL; for an
 * `environment_secret` also its variable, hosts and header, so the value can never be sent
 * anywhere else without a new seal.
 */
function credentialAad(
  vaultId: string,
  credentialId: string,
  type: string,
  binding: CredentialBinding,
): Buffer {
  return Buffer.from(
    canonical(
      type === "environment_secret"
        ? {
            vaultId,
            credentialId,
            type,
            secretName: binding.secretName,
            allowedHosts: binding.allowedHosts,
            inject: binding.inject ?? null,
          }
        : { vaultId, credentialId, type, url: binding.url },
    ),
    "utf8",
  );
}

/**
 * A copied credential's type, binding and payload under a slot of the fork: its value with
 * the slot's binding, or undefined when the slot's type cannot take it.
 */
function rebind(
  name: string,
  slot: Record<string, unknown>,
  row: UserCredentialRow,
  payload: SecretPayload,
  binding: CredentialBinding,
): { type: UserCredentialRow["type"]; binding: CredentialBinding; payload: SecretPayload } | undefined {
  const type = slot.type as UserCredentialRow["type"];
  const value =
    row.type === "environment_variable" ? binding.variableValue : row.type === "bearer" ? payload.token : payload.value;
  try {
    if (type === "environment_secret" || type === "environment_variable") {
      if (value === undefined) return undefined;
      const made = environmentCredential(name, { ...slot, type, value } as Parameters<typeof environmentCredential>[1]);
      return { type, ...made };
    }
    const auth =
      type === "headers"
        ? payload.headers === undefined
          ? undefined
          : ({ type, headers: payload.headers } as const)
        : value === undefined
          ? undefined
          : ({ type: "bearer", value } as const);
    if (auth === undefined) return undefined;
    const sealed = payloadOf(auth);
    const routing = slot as { url: string; via?: string | null; identity?: CredentialIdentity | null };
    // The secret's own via goes with it (`secret-routing`); else the fork's slot's, which its
    // sessions then follow. The gateway's tool prefix is the vault's; the slot's is read at use.
    const own = binding.via !== undefined && binding.viaFrom !== "slot" ? binding.via : undefined;
    const via = own ?? routing.via ?? null;
    const rebound = bindingOf(normalizeVaultUrl(routing.url), sealed, { ...routing, via, toolPrefix: binding.toolPrefix ?? null });
    return {
      type,
      payload: sealed,
      binding: own === undefined && rebound.via !== undefined ? { ...rebound, viaFrom: "slot" } : rebound,
    };
  } catch (error) {
    if (error instanceof VaultError) return undefined;
    throw error;
  }
}

/** The sealed payload and unsealed binding of a shell credential named `name`. */
function environmentCredential(
  name: string,
  body:
    | { type: "environment_secret"; value: string; allowedHosts: string[]; inject?: EnvironmentSecretInject }
    | { type: "environment_variable"; value: string },
): { payload: SecretPayload; binding: CredentialBinding } {
  if (body.type === "environment_variable")
    return { payload: {}, binding: { variableName: name, variableValue: body.value } };
  if (body.inject) checkCredentialHeaders([body.inject.header.toLowerCase()], undefined);
  return {
    payload: { value: body.value },
    binding: {
      secretName: name,
      allowedHosts: body.allowedHosts.map((host) => host.toLowerCase()),
      ...(body.inject ? { inject: { header: body.inject.header, format: body.inject.format } } : {}),
    },
  };
}

function requestHash(body: unknown): string {
  const { requestId: _requestId, ...rest } = body as { requestId?: string };
  return canonical(rest);
}

/** The `environment_secret` credentials of Environment `environmentId` bound to `host`. */
async function environmentSecretsFor(t: Tx, environmentId: string, host: string): Promise<UserCredentialRow[]> {
  const lower = host.toLowerCase();
  const vault = await t.vaultOfEnvironment(environmentId);
  if (!vault) return [];
  const live = await liveFilter(t, environmentId);
  return (await t.credentialsForVault(vault.id)).filter(
    (row): row is UserCredentialRow =>
      row.type === "environment_secret" &&
      live(row) &&
      (credentialBinding(row as UserCredentialRow).allowedHosts ?? []).includes(lower),
  );
}

/**
 * Whether the credential in `row` fills secret slot `slot`: of the slot's type, with its
 * binding (the hosts and header of an `environment_secret`, the URL of a `bearer` or `headers`).
 */
export function slotHolds(slot: EnvironmentSecretSlot, row: Pick<VaultCredentialRow, "type" | "bindingJson">): boolean {
  if (row.type !== slot.type) return false;
  const binding = JSON.parse(row.bindingJson) as CredentialBinding;
  if (slot.type === "environment_variable") return true;
  if (slot.type === "environment_secret") {
    const hosts = (list: readonly string[] | undefined) => canonical([...(list ?? [])].map((host) => host.toLowerCase()).sort());
    const inject = slot.inject ? { header: slot.inject.header, format: slot.inject.format } : null;
    return hosts(slot.allowedHosts) === hosts(binding.allowedHosts) && canonical(inject) === canonical(binding.inject ?? null);
  }
  try {
    return normalizeVaultUrl(slot.url) === binding.url;
  } catch {
    return false;
  }
}

/**
 * Which of Agent `environmentId`'s credentials are live: with secret slots in the
 * runtime it applies, only those that fill a slot of the name (`slotHolds`). Another stays in the
 * vault, dormant: a slot the version dropped, or one whose binding changed until it gets a value
 * again. Without slots, every one.
 */
async function liveFilter(t: Tx, environmentId: string): Promise<(row: VaultCredentialRow) => boolean> {
  return liveFilterOf(await appliedSlots(t, environmentId));
}

/** `liveFilter` under `slots`, the secret slots of the runtime an Agent applies. */
/**
 * Whether `row` is a plain variable whose name `slots` declares with another type: a value
 * written before the Environment had slots (`fillEnvironmentSecretSlots`).
 */
function fillsAnotherSlot(
  slots: Readonly<Record<string, EnvironmentSecretSlot>>,
  row: Pick<VaultCredentialRow, "name" | "type">,
): boolean {
  const slot = slots[row.name];
  return row.type === "environment_variable" && slot !== undefined && slot.type !== "environment_variable";
}

function liveFilterOf(slots: Readonly<Record<string, EnvironmentSecretSlot>> | undefined): (row: VaultCredentialRow) => boolean {
  if (slots === undefined) return () => true;
  return (row) => slotOf(slots, row) !== undefined;
}

/** The secret slots of the runtime Agent `environmentId` applies; undefined when it declares none. */
async function appliedSlots(t: Tx, environmentId: string): Promise<Readonly<Record<string, EnvironmentSecretSlot>> | undefined> {
  return (await t.environment(environmentId))?.applied.secrets;
}

/** The slot of `slots` that the credential in `row` fills (`slotHolds`), if any. */
function slotOf(
  slots: Readonly<Record<string, EnvironmentSecretSlot>> | undefined,
  row: Pick<VaultCredentialRow, "name" | "type" | "bindingJson">,
): EnvironmentSecretSlot | undefined {
  const slot = slots?.[row.name];
  return slot !== undefined && slotHolds(slot, row) ? slot : undefined;
}

/**
 * Where a `bearer` or `headers` credential's requests go, and how the gateway there names tools,
 * at the time of the request (Host feature `secret-routing`), under `slot`, the slot it fills of
 * the version its Agent runs: `via` is the secret's own (written with it), else the slot's, else
 * none (the request goes to the URL); a `via` copied from the slot (`viaFrom: "slot"`) follows the
 * slot. `toolPrefix` is the slot's, else the secret's, and only with a `via`. The credential is
 * chosen by the URL either way.
 */
export function routingOf(
  binding: Pick<CredentialBinding, "via" | "viaFrom" | "toolPrefix">,
  slot?: EnvironmentSecretSlot,
): { via?: string; toolPrefix?: string } {
  const routed = slot?.type === "bearer" || slot?.type === "headers" ? slot : undefined;
  const via = binding.viaFrom === "slot" && routed !== undefined ? routed.via : (binding.via ?? routed?.via);
  if (via === undefined) return {};
  const toolPrefix = routed?.toolPrefix ?? binding.toolPrefix;
  return toolPrefix === undefined ? { via } : { via, toolPrefix };
}

/**
 * The hosts Environment `environmentId`'s sandbox has a key for, each with the header
 * the key goes in: the hosts of its live `environment_secret`s and of its applied
 * `environment_secret` slots, filled or not, so a slot whose value is removed still has its rule
 * and fails closed. Read in `t` from the clear binding: no value is read and no key is needed.
 */
export async function environmentSecretHosts(t: Tx, environmentId: string): Promise<{ host: string; header: string }[]> {
  const hosts = new Map<string, string>();
  const add = (list: readonly string[] | undefined, header: string | undefined) => {
    for (const host of list ?? []) {
      const name = host.toLowerCase();
      if (!hosts.has(name)) hosts.set(name, header ?? ENVIRONMENT_SECRET_DEFAULT_INJECT.header);
    }
  };
  const slots = await appliedSlots(t, environmentId);
  const vault = await t.vaultOfEnvironment(environmentId);
  if (vault) {
    const live = liveFilterOf(slots);
    for (const row of await t.credentialsForVault(vault.id)) {
      if (row.type !== "environment_secret" || !live(row)) continue;
      const binding = credentialBinding(row as UserCredentialRow);
      add(binding.allowedHosts, binding.inject?.header);
    }
  }
  for (const slot of Object.values(slots ?? {})) {
    if (slot.type === "environment_secret") add(slot.allowedHosts, slot.inject?.header);
  }
  return [...hosts.entries()].map(([host, header]) => ({ host, header }));
}
