/** What a request that carries a credential records of itself: `egress.request`. */
import type { TLSSocket } from "node:tls";
import type { EventPayload } from "@nylorun/core/contracts";

/** What TLS a request went over: `TLSv1.3`, the key exchange group, the cipher suite. */
export interface TlsFacts {
  readonly version: string;
  readonly group?: string;
  readonly cipher?: string;
}

/** One request's facts: `egress.request`'s payload. */
export type EgressRequestFacts = EventPayload<"egress.request">;

/** The TLS facts of `socket`, or undefined when it is not a TLS socket that finished its handshake. */
export function tlsFactsOf(socket: unknown): TlsFacts | undefined {
  const tls = socket as Partial<TLSSocket> | null | undefined;
  if (!tls || typeof tls.getProtocol !== "function") return undefined;
  const version = tls.getProtocol();
  if (!version) return undefined;
  const cipher = tls.getCipher?.()?.standardName ?? tls.getCipher?.()?.name;
  // Node names a TLS 1.3 group (`X25519MLKEM768`) as `TLSGroup`, a classical one by its curve.
  const group = (tls.getEphemeralKeyInfo?.() as { name?: unknown } | null | undefined)?.name;
  return {
    version,
    ...(typeof group === "string" && group !== "" ? { group } : {}),
    ...(cipher ? { cipher } : {}),
  };
}
