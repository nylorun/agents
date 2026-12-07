import { ToolCredentialSchema, type ToolCredential } from "@nylorun/core/contracts";
import { VaultError } from "./error.js";

export function normalizeVaultUrl(
  input: string,
  options: { httpsOnly?: boolean } = {},
): string {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new VaultError(400, "Credential url is invalid");
  }
  if (url.username !== "" || url.password !== "")
    throw new VaultError(400, "Credential url must not contain userinfo");
  if (url.hash !== "")
    throw new VaultError(400, "Credential url must not contain a fragment");
  if (url.hostname.includes("*") || url.pathname.includes("*"))
    throw new VaultError(400, "Credential url must not contain a wildcard");
  if (options.httpsOnly) {
    if (url.protocol !== "https:")
      throw new VaultError(400, "Credential url must use https");
  } else if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new VaultError(400, "Credential url must use http or https");
  }
  if (
    (url.protocol === "https:" && url.port === "443") ||
    (url.protocol === "http:" && url.port === "80")
  )
    url.port = "";
  return `${url.origin}${url.pathname}${url.search}`;
}

/**
 * A server URL as a call's credential names it: its origin and path only. A server may carry a
 * token in its URL's query, which must never reach an event.
 */
export function credentialUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return url.replace(/[?#].*$/s, "");
  }
}

/**
 * A credential as a session event records it (`tool.completed` `error.credential`, a server's
 * `mcp.discovered` entry): its named fields alone, its URL by origin and path, whatever the gate
 * or the harness sent. Anything else it carried is dropped, and a malformed one is none.
 */
export function recordedCredential(value: unknown): ToolCredential | undefined {
  const parsed = ToolCredentialSchema.safeParse(value);
  if (!parsed.success) return undefined;
  const { kind, url, sent, reason, vault } = parsed.data;
  return {
    kind,
    url: credentialUrl(url),
    sent,
    ...(reason === undefined ? {} : { reason }),
    ...(vault === undefined ? {} : { vault }),
  };
}
