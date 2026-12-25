/** Credentials as a request gets them. Each Runtime has its own place that keeps them. */
import type { CredentialIdentity, CredentialMissingReason, CustomModelSettings, HostModelAuthType, ModelInput } from "@nylorun/core/contracts";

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
