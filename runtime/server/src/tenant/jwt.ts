/**
 * What the Runtime's own tokens share (capability links, run and host tokens):
 * the Tenant's ES384 JWTs (ES256 from keys made before ES384), recognised by shape, told apart by
 * their `typ`, and refused before any key is read when the header is not one the Runtime issues.
 */
import { maxHeaderSize } from "node:http";
import { decodeJwt, decodeProtectedHeader } from "jose";
import { SIGNING_KEY_ID_PATTERN } from "@nylorun/core/compatibility";
import { tenantTokenIssuer } from "@nylorun/core/contracts";
import { hostTuning } from "../tuning.js";

/**
 * The longest token read: a token arrives in a request's headers (a bearer) or its URL (a
 * capability link), which Node refuses past `http.maxHeaderSize` (16 KiB unless
 * `--max-http-header-size` says otherwise). A dependency's constant, not a limit.
 */
export const MAX_TOKEN_BYTES = maxHeaderSize;
/** The clock skew accepted when a token's times are checked (`keys.clockToleranceSeconds`). */
export const clockToleranceSeconds = (): number => hostTuning().keys.clockToleranceSeconds;
/** The algorithm the Tenant's new signing keys sign with. */
export const SIGNING_ALG = "ES384";
/**
 * The algorithms the Tenant's signing keys may have: ES256 for keys made before ES384, which
 * still verify what they signed. Each token is verified with its own key's algorithm.
 */
export const SIGNING_ALGORITHMS = ["ES384", "ES256"] as const;
export type SigningAlgorithm = (typeof SIGNING_ALGORITHMS)[number];
const JWT_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const FORBIDDEN_HEADERS = ["jku", "jwk", "x5u", "x5c", "x5t", "crit"];

/** True when `bearer` has the shape of a JWT; application keys never do. */
export function looksLikeToken(bearer: string): boolean {
  return JWT_SHAPE.test(bearer);
}

/** The `typ` of a JWT-shaped bearer, or `undefined` when its header cannot be read. */
export function tokenType(raw: string): string | undefined {
  if (Buffer.byteLength(raw) > MAX_TOKEN_BYTES || !JWT_SHAPE.test(raw)) return undefined;
  try {
    const typ = decodeProtectedHeader(raw).typ;
    return typeof typ === "string" ? typ : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The Tenant a Runtime-signed token names in its `iss` (`urn:nylorun:tenant:<id>`), read without
 * verifying it: only to choose which Tenant's keys verify it, which then refuse one that lies.
 */
export function tokenTenant(raw: string): string | undefined {
  if (Buffer.byteLength(raw) > MAX_TOKEN_BYTES || !JWT_SHAPE.test(raw)) return undefined;
  try {
    const { iss } = decodeJwt(raw);
    const prefix = tenantTokenIssuer("");
    return typeof iss === "string" && iss.startsWith(prefix) ? iss.slice(prefix.length) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Why the header of a token of type `typ` is refused before any key is read, or its key id
 * when it is not: `malformed` (size, shape, undecodable) or `header` (algorithm, type, key id,
 * or a header that could name another key).
 */
export function tokenKeyId(
  raw: string,
  typ: string,
): { kid: string } | { refused: "malformed" | "header" } {
  if (Buffer.byteLength(raw) > MAX_TOKEN_BYTES || !JWT_SHAPE.test(raw))
    return { refused: "malformed" };
  let header: ReturnType<typeof decodeProtectedHeader>;
  try {
    header = decodeProtectedHeader(raw);
  } catch {
    return { refused: "malformed" };
  }
  if (
    !(SIGNING_ALGORITHMS as readonly unknown[]).includes(header.alg) ||
    header.typ !== typ ||
    typeof header.kid !== "string" ||
    !SIGNING_KEY_ID_PATTERN.test(header.kid) ||
    FORBIDDEN_HEADERS.some((name) => name in header)
  )
    return { refused: "header" };
  return { kid: header.kid };
}
