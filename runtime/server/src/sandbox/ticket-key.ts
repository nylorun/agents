/**
 * The computer ticket key's algorithm, which follows the key: an RSA key (at least 3072 bits;
 * the Helm chart makes 4096) signs RS384, RSASSA-PKCS1-v1_5 with SHA-384, and an Ed25519 key,
 * which installations made before RSA keep until their secret is made again, signs EdDSA. Core
 * signs with the private half (`sandbox/computer.ts`); the sandboxes service and the computer
 * check with the public half (`harness/computer.ts`, `sandboxes/internal/ticket`).
 */
import type { KeyObject } from "node:crypto";

export type TicketAlgorithm = "RS384" | "EdDSA";

/** The smallest RSA key a ticket may be signed with. */
export const MIN_TICKET_RSA_BITS = 3072;

/** The algorithm tickets of `key` (either half) are signed with; throws for any other key. */
export function ticketAlgorithm(key: KeyObject): TicketAlgorithm {
  switch (key.asymmetricKeyType) {
    case "rsa": {
      const bits = key.asymmetricKeyDetails?.modulusLength ?? 0;
      if (bits < MIN_TICKET_RSA_BITS)
        throw new Error(`The computer ticket key is RSA-${bits}: it must be at least ${MIN_TICKET_RSA_BITS} bits`);
      return "RS384";
    }
    case "ed25519":
      return "EdDSA";
    default:
      throw new Error(`The computer ticket key must be RSA or Ed25519, not ${key.asymmetricKeyType ?? "a secret key"}`);
  }
}

/** The digest `crypto.sign` and `crypto.verify` take for `algorithm`: none for EdDSA. */
export function ticketDigest(algorithm: TicketAlgorithm): string | null {
  return algorithm === "RS384" ? "sha384" : null;
}
