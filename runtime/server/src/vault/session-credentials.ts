/**
 * Whether this process asks the outside credential provider for sessions' credentials
 * (`NYLORUN_CREDENTIAL_PROVIDER_SESSIONS=on`, Host feature `session-credentials`): set once at
 * startup. A model whose auth is `provider` is accepted only then, since its key is asked of the
 * provider at every call.
 */

let asked = false;

/** Sets whether this process asks the provider for sessions' credentials (at startup). */
export function useSessionCredentials(on: boolean): void {
  asked = on;
}

/** Why a model may not take its key from the credential provider here, or undefined when it may. */
export function providerModelRefused(): string | undefined {
  return asked
    ? undefined
    : "This Host doesn't ask a credential provider for sessions' credentials: its operator sets NYLORUN_CREDENTIAL_PROVIDER_URL, _TOKEN and NYLORUN_CREDENTIAL_PROVIDER_SESSIONS=on.";
}
