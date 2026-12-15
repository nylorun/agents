/**
 * How a Runtime or Management API route is declared: once, with who may call it, for serving and for the
 * OpenAPI document.
 *
 * `RouteAccess` says which credentials a route takes and which subject scopes reach it: the one
 * statement of who may call a route. The document shows it as the operation's `security`, its
 * `Nylorun-*` headers and `x-nylorun-*` fields. Serving runs the Tenant's checks in order: the
 * bearer, the subject's scopes, then the handler, which parses its body. The Runtime sends no
 * CORS headers: a browser reaches it through the operator's proxy, with a trusted issuer's
 * token.
 */
import type { IncomingMessage } from "node:http";
import type { OpenAPIHono, RouteConfig } from "@hono/zod-openapi";
import type { Context, Handler, MiddlewareHandler } from "hono";
import { z } from "zod";
import { PROTOCOL_VERSION } from "@nylorun/core/compatibility";
import type { SubjectScope } from "@nylorun/core/contracts";
import {
  authenticate,
  challengeMetadata,
  requireScopes,
  type KeyAccess,
} from "../../tenant/auth.js";
import type { AuthScope } from "../../tenant/context.js";
import { fail } from "../../tenant/http.js";
import { ProtocolRejected, Rejected } from "../components.js";
import type { TenantEnv } from "./app.js";

/**
 * A route's credentials. `application` and `subject` are an application key, alone or acting
 * for a person; `management` a management key (the Management API, protocol 8); `token` a
 * trusted issuer's JWT.
 */
export type Credential = "application" | "subject" | "management" | "token";

export interface RouteAccess {
  /**
   * The credentials the route takes. None (with `anonymous`): the route takes no credential and
   * ignores one that is sent, as a webhook delivery, whose signature is its grant.
   */
  readonly credentials: readonly Credential[];
  /** The subject scopes that reach the route: any one of them, none (`never`), or all (`any`). */
  readonly scopes: readonly SubjectScope[] | "never" | "any";
  /**
   * Public data: a request with no credential at all (no `Authorization`) is served too. A
   * credential that is sent is still checked, so a wrong one is `401 credential_invalid`.
   */
  readonly anonymous?: boolean;
  /**
   * The body is the bytes of a file, of any media type (an artifact upload): the Host lets it
   * through without `application/json`, and the handler streams it.
   */
  readonly bytes?: boolean;
  /**
   * Served without `Nylorun-Protocol` (a capability link, opened by a browser or an `<img>`):
   * the Host checks the header only when it is sent.
   */
  readonly unversioned?: boolean;
}

const SCHEMES: Record<Credential, string> = {
  application: "applicationKey",
  subject: "applicationKey",
  management: "managementKey",
  token: "issuerToken",
};

const rejected = (description: string) => ({
  description,
  content: { "application/json": { schema: Rejected } },
});

/** The route's path segments, decoded, as the Tenant's checks read them. */
export function pathSegments(incoming: IncomingMessage): string[] {
  return new URL(incoming.url ?? "/", "http://runtime").pathname
    .split("/")
    .filter(Boolean)
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return fail(400, "Malformed path");
      }
    });
}

/** Who is calling: the bearer, as every Tenant request checks it. */
export async function authenticateCaller(
  c: Context<TenantEnv>,
  /** The route serves public data (`RouteAccess.anonymous`): no credential is needed. */
  anonymous = false,
  /** The keys the route takes; a Runtime API route's by default. */
  keys?: KeyAccess,
): Promise<AuthScope> {
  const { tenant, incoming } = c.env;
  if (anonymous && incoming.headers.authorization === undefined) return { kind: "anonymous" };
  return await authenticate(tenant, incoming, keys);
}

/** No route: authenticated first, so only a known credential learns there is no such route. */
export async function routeNotFound(c: Context<TenantEnv>): Promise<Response> {
  // Any known key, of either API, learns only that there is no such route.
  await authenticateCaller(c, false, { application: true, management: true });
  return fail(404, "Route not found");
}

/** Which keys a route's credentials take. */
export function keyAccess(access: RouteAccess): KeyAccess {
  const takes = (credential: Credential) => access.credentials.includes(credential);
  // Only a Management API route turns an application key away for its role; elsewhere the
  // route's own checks answer as they always have.
  return {
    application: takes("application") || takes("subject") || !takes("management"),
    management: takes("management"),
  };
}

/** A declared route: what `findTenantRoute` looks up. */
interface Declared {
  readonly method: string;
  /** The path as declared, `{param}`s and all: a request's `http.route`. */
  readonly path: string;
  readonly segments: readonly string[];
  readonly access: RouteAccess;
}
/** Each app's declared routes: one app per protocol a Host may speak (`app.ts`). */
const declaredOf = new WeakMap<OpenAPIHono<TenantEnv>, Declared[]>();

function declaredIn(api: OpenAPIHono<TenantEnv>): Declared[] {
  let routes = declaredOf.get(api);
  if (!routes) declaredOf.set(api, (routes = []));
  return routes;
}

/** The declared route `method path` is in `api`, if any. `{param}` segments match any one segment. */
function findDeclared(api: OpenAPIHono<TenantEnv>, method: string, segments: readonly string[]): Declared | undefined {
  return declaredIn(api).find(
    (route) =>
      route.method === method.toUpperCase() &&
      route.segments.length === segments.length &&
      route.segments.every(
        (segment, index) =>
          segment === segments[index] ||
          (segment.startsWith("{") && segments[index] !== ""),
      ),
  );
}

/** Who may call the declared route `method path` is in `api`, if it is one. */
export function declaredRoute(
  api: OpenAPIHono<TenantEnv>,
  method: string,
  segments: readonly string[],
): RouteAccess | undefined {
  return findDeclared(api, method, segments)?.access;
}

/**
 * The declared route `method path` is, as declared (`/v1/sessions/{sessionId}/commands`), if it
 * is one: never a path with its ids.
 */
export function declaredRoutePattern(
  api: OpenAPIHono<TenantEnv>,
  method: string,
  segments: readonly string[],
): string | undefined {
  return findDeclared(api, method, segments)?.path;
}

function authenticated(access: RouteAccess): MiddlewareHandler<TenantEnv> {
  if (access.credentials.length === 0)
    return async (c, next) => {
      c.set("scope", { kind: "anonymous" });
      await next();
    };
  return async (c, next) => {
    const keys = keyAccess(access);
    const scope = await authenticateCaller(c, access.anonymous === true, keys);
    requireScopes(scope, access.scopes, challengeMetadata(c.env.tenant, c.env.incoming, keys));
    c.set("scope", scope);
    await next();
  };
}

/** W3C trace context a request may send: the turn it starts joins the caller's trace. */
export const TraceHeaders = z.object({
  traceparent: z
    .string()
    .optional()
    .meta({ description: "W3C trace context: the turn this request starts joins the caller's trace (feature `traces`). A malformed value is ignored" }),
  tracestate: z.string().optional().meta({ description: "W3C trace context, kept with `traceparent`" }),
});

export function tenantRoute(
  api: OpenAPIHono<TenantEnv>,
  access: RouteAccess,
  route: RouteConfig,
  handler: Handler<TenantEnv>,
): void {
  const takes = (credential: Credential) => access.credentials.includes(credential);
  const schemes = [...new Set(access.credentials.map((credential) => SCHEMES[credential]))];
  // A route that takes no credential is called by others than Nylorun's clients: it documents
  // neither a credential nor `Nylorun-*` headers.
  const open = access.credentials.length === 0;
  const protocol = z.string().meta({ description: `The protocol version, \`${PROTOCOL_VERSION}\`` });
  const headers = z.object({
    ...(open ? {} : { "Nylorun-Protocol": access.unversioned ? protocol.optional() : protocol }),
    ...(takes("subject")
      ? {
          "Nylorun-Subject": z
            .string()
            .optional()
            .meta({ description: "The person an application key acts for" }),
          "Nylorun-Scopes": z
            .string()
            .optional()
            .meta({ description: "The subject's space-separated scopes; required with a subject" }),
        }
      : {}),
  });
  api.openAPIRegistry.registerPath({
    ...route,
    // `{}`: no credential needed (OpenAPI's optional security); none at all: `[]`.
    security: open
      ? []
      : [...schemes.map((scheme) => ({ [scheme]: [] })), ...(access.anonymous ? [{}] : [])],
    // A route's own headers (`traceparent`) beside the common ones.
    request: {
      ...route.request,
      headers: route.request?.headers instanceof z.ZodObject ? headers.extend(route.request.headers.shape) : headers,
    },
    responses: {
      400: rejected("Invalid headers, path, body or cursor"),
      401: rejected(
        takes("token")
          ? "No credential (`credential_required`), one the Tenant does not accept (`credential_invalid`), a token that expired (`token_expired`), or a token whose issuer's keys cannot be fetched now (`issuer_unavailable`). `WWW-Authenticate: Bearer` names the protected resource metadata (`resource_metadata`)"
          : "No credential (`credential_required`), or one the Tenant does not accept (`credential_invalid`), with a `WWW-Authenticate: Bearer` challenge",
      ),
      ...(open
        ? {}
        : {
            403: rejected(
              takes("management")
                ? "Not allowed for this credential, a key of the other API (`key_role_mismatch`), a key from a browser (`origin_rejected`) or a management key acting for a subject"
                : "Not allowed for this credential or subject scope (`scope_required`; a token also gets `WWW-Authenticate: Bearer error=\"insufficient_scope\"` and the scope), a key of the other API (`key_role_mismatch`), or an application key from a browser (`origin_rejected`)",
            ),
          }),
      404: rejected("Not found (`not_found`)"),
      426: { description: "`Nylorun-Protocol` missing or unsupported", content: { "application/json": { schema: ProtocolRejected } } },
      503: rejected("The Tenant's storage or streams are unavailable"),
      ...route.responses,
    },
    "x-nylorun-credentials": access.credentials,
    "x-nylorun-scopes": access.scopes,
  } as RouteConfig);
  const method = route.method.toUpperCase();
  declaredIn(api).push({ method, path: route.path, segments: route.path.split("/").filter(Boolean), access });
  const path = route.path.replaceAll(/\/{(.+?)}/g, "/:$1");
  // Hono answers a HEAD request with the GET route: a HEAD route is served there. A GET of its
  // path goes on to the GET route declared at the same path (`/v1/files/{file}`: a definition
  // file's HEAD, a session file's GET), and is no route without one.
  if (method === "HEAD") {
    const declared = declaredIn(api);
    api.on("GET", path, async (c, next) => {
      if (c.req.method !== "HEAD")
        return declared.some((other) => other.method === "GET" && other.path === route.path)
          ? await next()
          : await routeNotFound(c);
      let response: Response | void = undefined;
      await authenticated(access)(c, async () => {
        response = (await handler(c, next)) as Response | void;
      });
      return response;
    });
  }
  else api.on(method, path, authenticated(access), handler);
}
