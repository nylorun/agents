/**
 * The identity file (Host feature `trusted-issuers`): the YAML file
 * `NYLORUN_IDENTITY_FILE` names, listing the issuers whose JWTs the Runtime API accepts as
 * bearers. Read once at boot (`host/main.ts`); a change takes a restart. A malformed file stops
 * the boot with a message naming the issuer and the field. A key the file does not define is
 * ignored with a warning (`maxLifetime`, gone in protocol 9, among them), so an older file
 * still boots.
 *
 * ```yaml
 * issuers:
 *   - name: keycloak
 *     issuer: https://sso.acme.dev/realms/eng
 *     audience: https://agents.acme.dev
 *     jwks: https://sso.acme.dev/realms/eng/protocol/openid-connect/certs  # or keys: [<PEM>]
 *     # Optional, with their defaults:
 *     subject: "{sub}"                           # scalar claims only
 *     scopes: { claim: scope }                   # or { fixed: [sessions:own, agents:read] }
 *     allowedScopes: [agents:read, sessions:own, agents:write]   # add studio to grant it
 *     agents: ["{org_id}/*", support]            # Agent grants; absent reaches no Agent
 *     # Protocol 19 (NYLORUN_RUNTIME_PROTOCOL=19): agents names agents (definitions), and
 *     # workspaces holds what agents held, so a file of protocol 16–18 is refused, never misread:
 *     # agents: [support, "*"]                    # the agents its tokens open sessions on
 *     # workspaces: ["{org_id}/*"]                # the workspaces they reach besides their own
 *     jwksFetch:                                 # how the JWKS is fetched and cached
 *       timeoutMs: 5000                          # one fetch
 *       maxBytes: 262144                         # the largest JWKS read
 *       maxKeys: 64                              # keys read from it, in order
 *       refetchMs: 60000                         # the least time between two fetches for a new kid
 *       maxAgeMs: 600000                         # cached keys' age before a background refresh
 * ```
 */
import { createPublicKey, type KeyObject } from "node:crypto";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import {
  ISSUER_SCOPES,
  ISSUER_SCOPES_19,
  isAgentGrant,
  isAgentNameGrant,
  RENAMED_SCOPES_19,
  TIMER_MAX_MS,
  TOKEN_SCOPES,
  TOKEN_SCOPES_19,
  type IssuerScope,
} from "@nylorun/core/contracts";
import type { RuntimeProtocol } from "./protocol.js";

/** The JWT algorithms an issuer may sign with. */
export const ISSUER_ALGORITHMS = ["RS256", "ES256", "EdDSA"] as const;
export type IssuerAlgorithm = (typeof ISSUER_ALGORITHMS)[number];

/** An entry's defaults: the `sub` claim, the RFC 9068 `scope` claim, every token scope but `studio`. */
const DEFAULT_SUBJECT = "{sub}";
const DEFAULT_SCOPES = { claim: "scope" } as const;
const DEFAULT_ALLOWED_SCOPES: Record<RuntimeProtocol, readonly IssuerScope[]> = { 18: TOKEN_SCOPES, 19: TOKEN_SCOPES_19 };
/**
 * An issuer's name, 1–32 characters as an application key's id: an identifier's grammar is the
 * protocol's (it names the issuer in tokens and principals), so its length is a constant.
 */
const ISSUER_NAME = /^[a-z][a-z0-9-]{0,31}$/;
/** A claim reference in a template: `{claim}`, a top-level claim name without braces. */
const CLAIM_REFERENCE = /\{([^{}]+)\}/g;

/** How an issuer's JWKS is fetched and cached (`jwksFetch`), each setting with its default. */
export interface JwksFetchSettings {
  /** How long one fetch may take. */
  readonly timeoutMs: number;
  /** The largest JWKS read; a larger one is a failed fetch. */
  readonly maxBytes: number;
  /** The keys read from it, in order; the rest are ignored. */
  readonly maxKeys: number;
  /** The least time between two fetches for a `kid` the cache has not seen. */
  readonly refetchMs: number;
  /** How old cached keys get before a background refresh. */
  readonly maxAgeMs: number;
}

/** The `jwksFetch` an entry that sets none fetches with. */
export const JWKS_FETCH_DEFAULTS: JwksFetchSettings = Object.freeze({
  timeoutMs: 5_000,
  maxBytes: 256 * 1024,
  maxKeys: 64,
  refetchMs: 60_000,
  maxAgeMs: 10 * 60_000,
});

/** A public key an issuer signs with, and the one algorithm it verifies. */
export interface IssuerKey {
  readonly key: KeyObject;
  readonly alg: IssuerAlgorithm;
  readonly kid?: string;
}

/** One trusted issuer, as the identity file declares it. */
export interface TrustedIssuerConfig {
  /** Its name: `issuer:<name>` in `GET /v1/me` and the token's role. */
  readonly name: string;
  /** The `iss` its tokens carry, exactly. */
  readonly issuer: string;
  /** The `aud` its tokens must carry. */
  readonly audience: string;
  /** Where its public keys are fetched (a JWKS URL); or `keys`. */
  readonly jwks?: string;
  /** Its public keys, given in the file (PEM); or `jwks`. */
  readonly keys?: readonly IssuerKey[];
  /** The subject template, such as `{sub}` (the default): at least one claim reference. */
  readonly subject: string;
  /** Where its tokens' scopes come from: a claim, or a fixed list. */
  readonly scopes: { readonly claim: string } | { readonly fixed: readonly IssuerScope[] };
  /** The scopes its tokens may carry; others are dropped. */
  readonly allowedScopes: readonly IssuerScope[];
  /**
   * Agent grant templates (protocol 16; `agents` and `environments` before), such as `{org_id}/*`,
   * `support` or `*`: what its tokens reach. Absent reaches no Agent. In protocol 19 the agents
   * its tokens may open sessions on: `*`, or names.
   */
  readonly agents?: readonly string[];
  /**
   * Protocol 19: workspace grant templates (the grammar of protocol 16–18's `agents`), such as
   * `{org_id}/*`: the workspaces its tokens reach besides those whose owner guard is their subject.
   */
  readonly workspaces?: readonly string[];
  /** How its JWKS is fetched; each setting left out is its default (`JWKS_FETCH_DEFAULTS`). */
  readonly jwksFetch?: Partial<JwksFetchSettings>;
}

/** A malformed identity file: the message names the issuer and the field. */
export class IdentityFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IdentityFileError";
  }
}

/** The claim names a template references. */
export function claimReferences(template: string): string[] {
  return [...template.matchAll(CLAIM_REFERENCE)].map((match) => match[1]!);
}

/** `template` with every reference replaced by `value(claim)`; undefined when one has none. */
export function renderTemplate(
  template: string,
  value: (claim: string) => string | undefined,
): string | undefined {
  let missing = false;
  const rendered = template.replace(CLAIM_REFERENCE, (_, claim: string) => {
    const found = value(claim);
    if (found === undefined) missing = true;
    return found ?? "";
  });
  return missing ? undefined : rendered;
}

/** True when every brace in `template` belongs to a `{claim}` reference. */
function bracesBalanced(template: string): boolean {
  return !/[{}]/.test(template.replace(CLAIM_REFERENCE, ""));
}

/** A PEM public key an issuer may sign with, and its algorithm; throws a message otherwise. */
export function issuerKey(key: KeyObject, kid?: string): IssuerKey {
  const details = key.asymmetricKeyDetails ?? {};
  switch (key.asymmetricKeyType) {
    case "rsa":
      if ((details.modulusLength ?? 0) < 2048)
        throw new Error("an RSA key must be at least 2048 bits");
      return { key, alg: "RS256", ...(kid ? { kid } : {}) };
    case "ec":
      if (details.namedCurve !== "prime256v1")
        throw new Error("an EC key must be on P-256 (ES256)");
      return { key, alg: "ES256", ...(kid ? { kid } : {}) };
    case "ed25519":
      return { key, alg: "EdDSA", ...(kid ? { kid } : {}) };
    default:
      throw new Error(
        `a ${key.asymmetricKeyType ?? "secret"} key is not accepted: use RSA (RS256), P-256 (ES256) or Ed25519 (EdDSA)`,
      );
  }
}

// The identity file's author writes every template; nothing a caller sends adds to one.
const template = (what: string) =>
  z
    .string()
    .min(1)
    .refine(bracesBalanced, `${what} may use braces only around a claim name, as {sub}`);

const issuerScopeSchema = (scopes: readonly [IssuerScope, ...IssuerScope[]]) =>
  z.enum(scopes, {
    error: (issue) => `${String(issue.input)} is not a scope an issuer may grant (one of ${scopes.join(", ")})`,
  });

/** A grant template list whose every rendering `valid` accepts (checked with a sample value per claim). */
const grants = (what: string, valid: (value: unknown) => boolean, rule: string) =>
  z.array(template(what).refine((value) => valid(renderTemplate(value, () => "x")), rule)).optional();

/** An identity file entry as protocol `protocol` reads it. */
const issuerEntrySchema = (protocol: RuntimeProtocol) => {
  const IssuerScopeSchema = issuerScopeSchema(
    (protocol === 19 ? ISSUER_SCOPES_19 : ISSUER_SCOPES) as unknown as readonly [IssuerScope, ...IssuerScope[]],
  );
  return z
  .object({
    name: z.string().regex(ISSUER_NAME, "must match ^[a-z][a-z0-9-]{0,31}$"),
    issuer: z
      .string()
      .min(1)
      .refine((value) => !value.startsWith("urn:nylorun:"), "urn:nylorun: issuers are the Runtime's own"),
    audience: z.string().min(1),
    jwks: z
      .string()
      .refine((value) => {
        try {
          const url = new URL(value);
          return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password;
        } catch {
          return false;
        }
      }, "must be an http(s) URL without credentials")
      .optional(),
    // The file's author writes every key: no count of them is a limit.
    keys: z.array(z.string().min(1)).min(1).optional(),
    subject: template("subject")
      .refine(
        (value) => claimReferences(value).length > 0,
        "must reference a claim, as {sub}: without one every token is the same person",
      )
      .default(DEFAULT_SUBJECT),
    scopes: z
      .union([
        z.object({ claim: z.string().min(1) }).strict(),
        z.object({ fixed: z.array(IssuerScopeSchema) }).strict(),
      ], { error: "must be { claim: <name> } or { fixed: [<scope>, ...] }" })
      .default(DEFAULT_SCOPES),
    allowedScopes: z.array(IssuerScopeSchema).min(1).default([...DEFAULT_ALLOWED_SCOPES[protocol]]),
    // A rendered grant must be a grant: checked here with a sample value per claim.
    agents:
      protocol === 19
        ? grants("an agent grant", isAgentNameGrant, "must render to * or an agent's name, as support")
        : grants("an Agent grant", isAgentGrant, "must render to *, an Agent id or a prefix ending in /*, as {org_id}/*"),
    workspaces: grants(
      "a workspace grant",
      isAgentGrant,
      "must render to *, a workspace id or a prefix ending in /*, as {org_id}/*",
    ),
    jwksFetch: z
      .object({
        // A fetch is timed with a JavaScript timer.
        timeoutMs: z.number().int().positive().max(TIMER_MAX_MS).optional(),
        maxBytes: z.number().int().positive().optional(),
        maxKeys: z.number().int().positive().optional(),
        refetchMs: z.number().int().nonnegative().optional(),
        maxAgeMs: z.number().int().nonnegative().optional(),
      })
      .strict()
      .optional(),
  });
};
const IssuerEntrySchema = issuerEntrySchema(18);

const IdentityFileSchema = z.object({ issuers: z.array(z.unknown()) });

/** The keys an entry and the file define; any other is ignored with a warning. */
const ENTRY_KEYS = new Set(Object.keys(IssuerEntrySchema.shape));
const FILE_KEYS = new Set(Object.keys(IdentityFileSchema.shape));

/** The keys of `value`, an object, that `known` does not define. */
function unknownKeys(value: unknown, known: ReadonlySet<string>): string[] {
  return value && typeof value === "object" && !Array.isArray(value)
    ? Object.keys(value).filter((key) => !known.has(key))
    : [];
}

export interface ParseIdentityFileOptions {
  /** Told of every key the file has but does not define, which is ignored. */
  readonly warn?: (message: string) => void;
  /**
   * The protocol the Host speaks (default 18). Protocol 19 reads `agents` as agent names and
   * `workspaces` as workspace grants, and names scopes otherwise (`ISSUER_SCOPES_19`).
   */
  readonly protocol?: RuntimeProtocol;
}

function issueText(issues: readonly z.core.$ZodIssue[]): string {
  return issues
    .map((issue) => {
      const path = issue.path.map((part) => (typeof part === "number" ? `[${part}]` : `.${String(part)}`)).join("").replace(/^\./, "");
      return `${path || "(entry)"}: ${issue.message}`;
    })
    .join("; ");
}

/**
 * The issuers of an identity file's text. Throws `IdentityFileError` naming the file, the issuer
 * and the field when the file is malformed.
 */
export function parseIdentityFile(
  text: string,
  source = "identity file",
  options: ParseIdentityFileOptions = {},
): TrustedIssuerConfig[] {
  const ignored = (where: string, keys: readonly string[]) => {
    if (keys.length > 0)
      options.warn?.(
        `${source}: ${where}: ignored ${keys.map((key) => `\`${key}\``).join(", ")}, which the identity file does not define`,
      );
  };
  const fail = (message: string): never => {
    throw new IdentityFileError(`${source}: ${message}`);
  };
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (error) {
    return fail(`not YAML: ${error instanceof Error ? error.message : String(error)}`);
  }
  const file = IdentityFileSchema.safeParse(raw ?? {});
  if (!file.success) return fail(issueText(file.error.issues));
  ignored("the file", unknownKeys(raw, FILE_KEYS));
  const issuers: TrustedIssuerConfig[] = [];
  file.data.issuers.forEach((entry, index) => {
    const named =
      entry && typeof entry === "object" && typeof (entry as { name?: unknown }).name === "string"
        ? (entry as { name: string }).name
        : `#${index + 1}`;
    const where = `issuer ${named}`;
    // Protocol 11 renamed these: refused, never read as no grants.
    if (entry && typeof entry === "object" && "sandboxes" in entry)
      return fail(`${where}: sandboxes: renamed environments in protocol 11`);
    const scopesNamed = JSON.stringify([
      (entry as { allowedScopes?: unknown } | null)?.allowedScopes,
      (entry as { scopes?: unknown } | null)?.scopes,
    ]);
    if (scopesNamed.includes('"sandboxes:write"'))
      return fail(`${where}: sandboxes:write: renamed agents:write (environments:write in protocol 11)`);
    // Protocol 16 renamed these: refused, never read as no grants.
    if (entry && typeof entry === "object" && "environments" in entry)
      return fail(`${where}: environments: Environments are Agents in protocol 16: move the grants to agents`);
    if (scopesNamed.includes('"environments:write"'))
      return fail(`${where}: environments:write: renamed agents:write in protocol 16`);
    const protocol = options.protocol ?? 18;
    const has = (key: string) => !!entry && typeof entry === "object" && key in entry;
    if (protocol === 18 && has("workspaces"))
      return fail(`${where}: workspaces: workspace grants are protocol 19's (NYLORUN_RUNTIME_PROTOCOL=19); in protocol 16–18 agents holds them`);
    if (protocol === 19) {
      for (const [old, now] of Object.entries(RENAMED_SCOPES_19))
        if (scopesNamed.includes(`"${old}"`))
          return fail(`${where}: ${old}: renamed ${now} in protocol 19, where agents:* scopes name agents (definitions)`);
      const agents = (entry as { agents?: unknown }).agents;
      if (has("agents") && !has("workspaces"))
        return fail(
          `${where}: agents: in protocol 19 agents names the agents its tokens open sessions on, and workspaces the workspaces they reach: move the grants of protocol 16–18 (ids, p/*) to workspaces, and set agents to agent names or *`,
        );
      if (Array.isArray(agents) && agents.some((grant) => typeof grant === "string" && grant.includes("/")))
        return fail(
          `${where}: agents: an agent's name has no /: in protocol 19 the grants of protocol 16–18 (ids, p/*) go in workspaces`,
        );
    }
    const parsed = (protocol === 19 ? issuerEntrySchema(19) : IssuerEntrySchema).safeParse(entry);
    if (!parsed.success) return fail(`${where}: ${issueText(parsed.error.issues)}`);
    ignored(where, unknownKeys(entry, ENTRY_KEYS));
    const value = parsed.data;
    if ((value.jwks === undefined) === (value.keys === undefined))
      return fail(`${where}: jwks or keys: give exactly one of them`);
    if ("fixed" in value.scopes) {
      const outside = value.scopes.fixed.filter((scope) => !value.allowedScopes.includes(scope));
      if (outside.length > 0)
        return fail(`${where}: scopes.fixed: ${outside.join(", ")} not in allowedScopes`);
    }
    const keys = value.keys?.map((pem, keyIndex) => {
      try {
        return issuerKey(createPublicKey(pem));
      } catch (error) {
        return fail(
          `${where}: keys[${keyIndex}]: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    });
    if (issuers.some((other) => other.name === value.name))
      return fail(`${where}: name: another issuer has this name`);
    if (issuers.some((other) => other.issuer === value.issuer))
      return fail(`${where}: issuer: another issuer has ${value.issuer}`);
    issuers.push({
      name: value.name,
      issuer: value.issuer,
      audience: value.audience,
      ...(value.jwks ? { jwks: value.jwks } : {}),
      ...(value.jwksFetch ? { jwksFetch: value.jwksFetch } : {}),
      ...(keys ? { keys } : {}),
      subject: value.subject,
      scopes: value.scopes,
      allowedScopes: [...new Set(value.allowedScopes)],
      ...(value.agents ? { agents: [...new Set(value.agents)] } : {}),
      ...(protocol === 19 ? { workspaces: [...new Set(value.workspaces ?? [])] } : {}),
    });
  });
  return issuers;
}
