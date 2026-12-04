/**
 * `GET /v1/me` (Host feature `trusted-issuers`): who the Runtime takes the caller to be, for any
 * credential that acts on the Tenant. It shows what a trusted issuer's token renders to (its
 * subject, scopes and Agent grants), so an operator can check an identity file, and
 * Studio can check a forwarded token for the `studio` scope.
 */
import type { OpenAPIHono } from "@hono/zod-openapi";
import {
  CALLER_SCOPES,
  CALLER_SCOPES_19,
  SUBJECT_SCOPES,
  SUBJECT_SCOPES_19,
  type CallerScope,
  type MeResponse as MeBody,
  type MeResponseV19 as MeBodyV19,
} from "@nylorun/core/contracts";
import { MeResponse, MeResponseV19 } from "../../components.js";
import type { AuthScope } from "../../../tenant/context.js";
import { fail } from "../../../tenant/http.js";
import type { RuntimeProtocol } from "../../../tenant/protocol.js";
import type { TenantEnv } from "../app.js";
import { tenantRoute } from "../define.js";
import { jsonResponse } from "../respond.js";

function ordered<T extends CallerScope>(all: readonly T[], scopes: Iterable<CallerScope>): T[] {
  const held = new Set(scopes);
  return all.filter((scope) => held.has(scope));
}

const grantsOf = (grants: readonly string[] | "*"): string[] | "*" => (grants === "*" ? "*" : [...grants].sort());

/** The caller as `GET /v1/me` reports it. */
export function describeCaller(scope: AuthScope): MeBody {
  switch (scope.kind) {
    case "application":
      return { scopes: [...SUBJECT_SCOPES], agents: "*", via: `application:${scope.principalId}` };
    case "subject":
      return { subject: scope.subject, scopes: ordered(CALLER_SCOPES, scope.scopes), agents: "*", via: "subject" };
    case "token":
      return {
        subject: scope.subject,
        scopes: ordered(CALLER_SCOPES, scope.scopes),
        agents: grantsOf(scope.agents),
        via: `issuer:${scope.issuer}`,
      };
    case "management":
      return { scopes: [], agents: [], via: `management:${scope.principalId}` };
    default:
      return fail(403, "This credential acts on no Tenant resource");
  }
}

/**
 * The caller as protocol 19's `GET /v1/me` reports it: the agents it may open sessions on, and
 * the workspaces its grants reach (a token caller also reaches those whose owner guard is its
 * subject).
 */
export function describeCallerV19(scope: AuthScope): MeBodyV19 {
  switch (scope.kind) {
    case "application":
      return { scopes: [...SUBJECT_SCOPES_19], agents: "*", workspaces: "*", via: `application:${scope.principalId}` };
    case "subject":
      return {
        subject: scope.subject,
        scopes: ordered(CALLER_SCOPES_19, scope.scopes),
        agents: "*",
        workspaces: "*",
        via: "subject",
      };
    case "token":
      return {
        subject: scope.subject,
        scopes: ordered(CALLER_SCOPES_19, scope.scopes),
        agents: grantsOf(scope.agents),
        workspaces: grantsOf(scope.workspaces ?? []),
        via: `issuer:${scope.issuer}`,
      };
    case "management":
      return { scopes: [], agents: [], workspaces: [], via: `management:${scope.principalId}` };
    default:
      return fail(403, "This credential acts on no Tenant resource");
  }
}

export function meRoutes(api: OpenAPIHono<TenantEnv>, protocol: RuntimeProtocol = 19): void {
  const v19 = protocol === 19;
  tenantRoute(
    api,
    { credentials: ["application", "subject", "management", "token"], scopes: "any" },
    {
      method: "get",
      path: "/v1/me",
      tags: ["Access"],
      summary: "Get who the caller is",
      description: v19
        ? "The subject, scopes and grants of the credential that sends it: the agents it may open sessions on " +
          "(`agents`: `*` or names) and the workspaces it reaches (`workspaces`: `*`, ids or `p/*` prefixes; a " +
          "token caller also reaches every workspace whose owner guard is its subject). An application key " +
          "(alone or acting for a subject), a management key (`via: management:<principalId>`, no scopes, no " +
          "grants), or a trusted issuer's token (`via: issuer:<name>`)."
        : "The subject, scopes and Agent grants of the credential that sends it: an " +
          "application key (alone or acting for a subject), a management key " +
          "(`via: management:<principalId>`, no scopes, no agents), or a trusted issuer's token " +
          "(`via: issuer:<name>`).",
      responses: {
        200: {
          description: "The caller",
          content: { "application/json": { schema: v19 ? MeResponseV19 : MeResponse } },
        },
      },
    },
    (c) => jsonResponse(200, v19 ? describeCallerV19(c.get("scope")) : describeCaller(c.get("scope"))),
  );
}
