/**
 * The TLS profile every Runtime process (core, loop, the gateway's services, a harness and a pod's
 * engine) sets before it opens a connection: Node's TLS defaults, which every client and server
 * that sets none of its own takes (`fetch`, `https`, Postgres, the gates).
 *
 * `cnsa`, the default, follows the NSA's CNSA suites as far as servers allow today:
 *
 * - key exchange: the hybrid `SecP384r1MLKEM1024` (P-384 and ML-KEM-1024) first; then
 *   `X25519MLKEM768`, the post-quantum group most servers offer now; then plain P-384 for a server
 *   with no post-quantum group;
 * - TLS 1.2 at least; TLS 1.3 with `TLS_AES_256_GCM_SHA384` only, and TLS 1.2 with the ECDHE
 *   AES-256-GCM-SHA384 suites only.
 *
 * A server that offers none of these groups or suites (one that only has X25519 or P-256, or
 * only AES-128) can't be reached under it. The Host tuning's `tls.profile: "default"` keeps
 * Node's own defaults for such a host (`NYLORUN_TUNING='{"tls":{"profile":"default"}}'`).
 */
import tls from "node:tls";

export type TlsProfile = "cnsa" | "default";

/** The `cnsa` profile's settings, as `tls.connect` and `tls.createServer` take them. */
export const CNSA_TLS = {
  ecdhCurve: "SecP384r1MLKEM1024:X25519MLKEM768:P-384",
  minVersion: "TLSv1.2",
  ciphers: "TLS_AES_256_GCM_SHA384:ECDHE-ECDSA-AES256-GCM-SHA384:ECDHE-RSA-AES256-GCM-SHA384",
} as const satisfies tls.SecureContextOptions;

/**
 * Sets Node's TLS defaults to `profile`'s (the Host tuning's `tls.profile`); `default` leaves
 * Node's own. Called once when a process starts, after it reads its tuning.
 */
export function applyTlsProfile(profile: TlsProfile): void {
  if (profile === "default") return;
  tls.DEFAULT_ECDH_CURVE = CNSA_TLS.ecdhCurve;
  tls.DEFAULT_MIN_VERSION = CNSA_TLS.minVersion;
  tls.DEFAULT_CIPHERS = CNSA_TLS.ciphers;
}
