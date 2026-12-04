/**
 * The Host's request pipeline as a Hono app, in the order clients depend on: the request log and
 * the request's telemetry around everything (its `http.server.request.duration` point by
 * declared route and `Nylorun-Client`, and with span export its server span, active while the
 * request runs, so a command's turn is its child and log lines carry its ids), then Origin and
 * `OPTIONS`, Content-Type, `/health`, `/ready`, and Tenant routes, which go to the Host's one
 * Tenant once the request's headers and protocol check out
 * (`/v1/admin/*` too, since the Admin API is gone). Nothing in a request selects the Tenant
 * (protocol 5); a protocol 4 client's `Nylorun-Tenant` naming another Tenant gets the opaque
 * 404, so a client pointed at the wrong installation fails loudly.
 *
 * Browsers (protocol 7): the Runtime sends no CORS headers; the operator's proxy answers
 * preflights and adds them. A request with `Origin` reaches the Tenant routes, where only a
 * trusted issuer's token is accepted from a browser (`tenant/auth.ts`). `/health` and `/ready`
 * refuse `Origin`. An `OPTIONS` request (a preflight that passed the proxy, or none) is `204`
 * with `Allow` and no CORS header, so a browser that reaches the Runtime directly fails its
 * preflight.
 *
 * OAuth (protocol 9, `tenant/resource-server.ts`): `/.well-known/oauth-protected-resource` is
 * public, served before the protocol check and to browsers too. A request to a Tenant route
 * that sends neither a credential nor `Nylorun-Protocol` (a generic OAuth client) gets the
 * route's `401` challenge rather than the `426`, so it learns where to sign in.
 *
 * The `Host` header is checked before this, in the Node listener (`create-host.ts`):
 * `@hono/node-server` builds the request URL from it, and refuses a malformed one itself.
 * For the same reason paths here come from the Node request, never from the URL's host part.
 */
import type { IncomingMessage } from "node:http";
import { Hono, type Context } from "hono";
import { RESPONSE_ALREADY_SENT } from "@hono/node-server/utils/response";
import {
  checkCompatibility,
  PROTOCOL_HEADER,
  TENANT_HEADER,
  type ErrorCode,
  type ProtocolRange,
} from "@nylorun/core/compatibility";
import type { Logger, NodeBindings, TenantModule } from "../tenant/types.js";
import { RUNTIME_VERSION } from "../version.js";
import { hostProtocolOf, type RuntimeProtocol } from "../tenant/protocol.js";
import { context as otelContext } from "@opentelemetry/api";
import { findTenantRoute, findTenantRoutePattern } from "../api/http/app.js";
import { CLIENT_HEADER, clientOf, endRequest, methodOf, OTHER_ROUTE, startServerSpan } from "../telemetry/http.js";
import { instruments } from "../telemetry/telemetry.js";
import { keyAccess } from "../api/http/define.js";
import {
  bearerChallenge,
  PROTECTED_RESOURCE_PATH,
  protectedResourceMetadata,
  protectedResourceMetadataUrl,
  type ResourceServerConfig,
} from "../tenant/resource-server.js";
import { managementDocument, runtimeDocument } from "../api/openapi.js";
import {
  headerValue,
  isJsonContentType,
  jsonResponse,
  opaqueNotFoundResponse,
  protocolRejectedResponse,
  pathnameIsLogged,
  redactRoutePath,
  rejectedResponse,
  requestHasBody,
} from "./http.js";

export type HostEnv = {
  Bindings: NodeBindings;
  Variables: {
    /** The Tenant a request reached, for the request log. */
    tenantId?: string;
    /** The status to log when it is not the answer's (a rejection after a stream started). */
    status?: number;
  };
};

export interface HostAppOptions {
  module: TenantModule;
  logger: Logger;
  hostId: string;
  coreVersion: string;
  pid: number;
  /** The protocol the Host speaks (`NYLORUN_RUNTIME_PROTOCOL`): its routes and its range. Default 18. */
  protocol?: RuntimeProtocol;
  readiness?: () => Promise<{ ok: boolean; checks: Record<string, boolean> }>;
  /** The public URL and trusted issuers the OAuth metadata and challenges name. */
  resourceServer?: ResourceServerConfig;
  /** The listener is listening. */
  listening(): boolean;
  closing(): boolean;
}

export function createHostApp(options: HostAppOptions): Hono<HostEnv> {
  const { module, logger } = options;
  const resourceServer = options.resourceServer ?? {};
  const protocolSpoken = options.protocol ?? 18;
  const range = hostProtocolOf(protocolSpoken);
  const app = new Hono<HostEnv>();

  app.use(async (c, next) => {
    const started = Date.now();
    const clock = performance.now();
    const { incoming } = c.env;
    // Telemetry: the request's server span, active for all it runs, and its duration.
    const route = routeOf(incoming, protocolSpoken);
    const labels = {
      method: methodOf(incoming.method),
      route,
      client: clientOf(headerValue(incoming, CLIENT_HEADER), route),
    };
    const { span, context: active } = startServerSpan(labels, {
      traceparent: headerValue(incoming, "traceparent"),
      tracestate: headerValue(incoming, "tracestate"),
    });
    try {
      await (span ? otelContext.with(active, next) : next());
    } finally {
      const status = statusOf(c);
      endRequest(labels, { status, seconds: (performance.now() - clock) / 1000, span }, (seconds, attributes) =>
        instruments().httpServerDuration.record(seconds, attributes),
      );
      if (pathnameIsLogged(incoming.url))
        otelContext.with(active, () =>
          logger.info("request", {
            status,
            tenantId: c.get("tenantId"),
            durationMs: Date.now() - started,
            path: redactRoutePath(pathnameOf(incoming)),
            method: incoming.method,
          }),
        );
    }
  });

  app.use(async (c, next) => {
    const { incoming } = c.env;
    if (headerValue(incoming, "origin") !== undefined) {
      // Only Tenant routes, where the Tenant then accepts only a trusted issuer's token from a
      // browser, and the public OAuth metadata a browser client reads before it signs in.
      if (
        pathnameOf(incoming).split("/").filter(Boolean)[0] !== "v1" &&
        !isProtectedResourcePath(pathnameOf(incoming))
      )
        return rejectedResponse(
          403,
          "origin_rejected",
          "Browser Origin headers are not accepted",
        );
    }
    // CORS is the operator's proxy's: an OPTIONS request gets no CORS header.
    if (incoming.method === "OPTIONS")
      return new Response(null, { status: 204, headers: { allow: protocolSpoken === 19 ? ALLOWED_METHODS_19 : ALLOWED_METHODS } });
    await next();
  });

  app.use(async (c, next) => {
    const { incoming } = c.env;
    if (
      requestHasBody(incoming) &&
      !isJsonContentType(headerValue(incoming, "content-type")) &&
      // An artifact upload's body is the file itself, of any type.
      tenantRouteOf(incoming, protocolSpoken)?.bytes !== true
    )
      return rejectedResponse(
        415,
        "unsupported_media_type",
        "Request bodies must use application/json",
      );
    await next();
  });

  app.all("*", async (c) => {
    const { incoming, outgoing } = c.env;
    const url = new URL(incoming.url ?? "/", "http://runtime.local");
    const pathname = url.pathname;

    if (pathname === "/health")
      return jsonResponse(200, {
        status: "ok",
        service: "nylorun-runtime",
        version: RUNTIME_VERSION,
        protocol: {
          min: range.min,
          max: range.max,
          features: [...range.features],
        },
        coreVersion: options.coreVersion,
        hostId: options.hostId,
        pid: options.pid,
      });

    if (pathname === "/ready") {
      const listener = options.listening();
      const tenant = module.ready;
      const infra = await options.readiness?.();
      const ready = listener && tenant && !options.closing() && (infra?.ok ?? true);
      const harness = module.harnessStatus();
      return jsonResponse(ready ? 200 : 503, {
        status: ready ? "ready" : "not_ready",
        service: "nylorun-runtime",
        checks: { listener, tenant, ...infra?.checks },
        ...(harness ? { harness: { mode: harness.mode, connected: harness.connected } } : {}),
      });
    }

    // The two APIs' descriptions: public, as the npm package that ships them.
    if ((pathname === "/openapi.json" || pathname === "/openapi/runtime.json") && incoming.method === "GET")
      return jsonResponse(200, runtimeDocument(protocolSpoken), { "cache-control": "no-cache" });
    if (pathname === "/openapi/management.json" && incoming.method === "GET")
      return jsonResponse(200, managementDocument(protocolSpoken), { "cache-control": "no-cache" });

    // RFC 9728: where the Runtime API's tokens come from. None without trusted issuers.
    if (isProtectedResourcePath(pathname) && incoming.method === "GET") {
      const metadata = protectedResourceMetadata(resourceServer, incoming);
      return metadata
        ? jsonResponse(200, metadata, { "cache-control": "no-cache" })
        : rejectedResponse(404, "not_found", "This Runtime trusts no identity provider");
    }

    // Tenant routes: protocol → the Tenant → selection → the Tenant's routes.
    const tenantHeader = headerValue(incoming, TENANT_HEADER);
    const named =
      tenantHeader === undefined || tenantHeader.trim() === "" ? undefined : tenantHeader.trim();

    const protocol = headerValue(incoming, PROTOCOL_HEADER);
    // A generic OAuth client sends neither header: answer it the challenge, not the 426.
    const route = tenantRouteOf(incoming, protocolSpoken);
    if (
      protocol === undefined &&
      headerValue(incoming, "authorization") === undefined &&
      route !== undefined &&
      route.anonymous !== true
    ) {
      const metadata = keyAccess(route).application
        ? protectedResourceMetadataUrl(resourceServer, incoming)
        : undefined;
      return jsonResponse(
        401,
        {
          status: "rejected",
          code: "credential_required",
          message: "A bearer credential is required",
        },
        { "www-authenticate": bearerChallenge({ resourceMetadata: metadata }) },
      );
    }
    // A capability link is opened without the header; when one is sent, it is checked.
    if (
      !protocolAccepted(protocol, range) &&
      !(protocol === undefined && route?.unversioned === true)
    )
      return protocolRejectedResponse(range);

    // A request names its Tenant (`Nylorun-Tenant`); one that names none is for the Host's own.
    // The Tenant then authenticates the credential against its own keys: no key of one Tenant
    // is another's.
    const resolution = await module.resolve(named);
    if (resolution.kind !== "open") {
      if (resolution.cause)
        logger.warn("tenant_unavailable", {
          code: resolution.cause.code,
          repair: resolution.cause.repair,
        });
      return opaqueNotFoundResponse();
    }
    const { handle } = resolution;
    const tenantId = handle.envelope.id;
    c.set("tenantId", tenantId);
    return await handle.fetch(c.req.raw, { incoming, outgoing });
  });

  app.onError((error, c) => {
    const status = (error as { status?: number }).status;
    let rejection: { status: number; code: ErrorCode; message: string };
    if (typeof status === "number" && status >= 400 && status < 600) {
      rejection = {
        status,
        code: status === 400 ? "invalid_request" : "request_rejected",
        message: error.message,
      };
    } else if (error.name === "ZodError") {
      rejection = { status: 400, code: "invalid_request", message: "Invalid request body" };
    } else {
      logger.error("request_failed", { error: error.message });
      rejection = { status: 500, code: "internal_error", message: "Internal error" };
    }
    c.set("status", rejection.status);
    const { outgoing } = c.env;
    // Once a response has started, the rejection can only end it.
    if (outgoing.headersSent) {
      outgoing.end();
      return RESPONSE_ALREADY_SENT;
    }
    return rejectedResponse(rejection.status, rejection.code, rejection.message);
  });

  return app;
}

/** The methods the Runtime serves, for an `OPTIONS` answer's `Allow`. */
const ALLOWED_METHODS = "GET, POST, PUT, DELETE, OPTIONS";
/** Protocol 19 adds `PATCH` (`PATCH /v1/workspaces/{id}`). */
const ALLOWED_METHODS_19 = "GET, POST, PUT, PATCH, DELETE, OPTIONS";

function isProtectedResourcePath(pathname: string): boolean {
  return pathname === PROTECTED_RESOURCE_PATH || pathname.startsWith(`${PROTECTED_RESOURCE_PATH}/`);
}

/** A request's path segments, decoded; undefined for a malformed path. */
function segmentsOf(incoming: IncomingMessage): string[] | undefined {
  const segments: string[] = [];
  for (const segment of pathnameOf(incoming).split("/").filter(Boolean)) {
    try {
      segments.push(decodeURIComponent(segment));
    } catch {
      return undefined;
    }
  }
  return segments;
}

/** The Tenant route a request names, if any; a malformed path names none. */
function tenantRouteOf(incoming: IncomingMessage, protocol: RuntimeProtocol) {
  const segments = segmentsOf(incoming);
  if (segments?.[0] !== "v1") return undefined;
  return findTenantRoute(incoming.method ?? "GET", segments, protocol);
}

/** The Host's own routes, as `http.route` names them. */
const HOST_ROUTES: ReadonlySet<string> = new Set([
  "/health",
  "/ready",
  "/openapi.json",
  "/openapi/runtime.json",
  "/openapi/management.json",
  PROTECTED_RESOURCE_PATH,
]);

/**
 * A request's `http.route`: the Host's own route, or the Tenant route's declared pattern; `other`
 * for anything else, so an id never becomes a label.
 */
function routeOf(incoming: IncomingMessage, protocol: RuntimeProtocol): string {
  const pathname = pathnameOf(incoming);
  if (HOST_ROUTES.has(pathname)) return pathname;
  if (isProtectedResourcePath(pathname)) return PROTECTED_RESOURCE_PATH;
  const segments = segmentsOf(incoming);
  if (segments?.[0] !== "v1") return OTHER_ROUTE;
  const method = (incoming.method ?? "GET").toUpperCase();
  return (
    findTenantRoutePattern(method, segments, protocol) ??
    // Hono answers a HEAD request with the GET route.
    (method === "HEAD" ? findTenantRoutePattern("GET", segments, protocol) : undefined) ??
    OTHER_ROUTE
  );
}

/** The answer's status: a Response's, or the Node response's when it was written there. */
function statusOf(c: Context<HostEnv>): number {
  const logged = c.get("status");
  if (logged !== undefined) return logged;
  if (c.res.headers.has(ALREADY_SENT)) return c.env.outgoing.statusCode || 200;
  return c.res.status;
}

const ALREADY_SENT = "x-hono-already-sent";

function pathnameOf(incoming: IncomingMessage): string {
  return new URL(incoming.url ?? "/", "http://runtime.local").pathname;
}


function parseProtocolVersion(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  return Number(trimmed);
}

function protocolAccepted(raw: string | undefined, range: ProtocolRange): boolean {
  const version = parseProtocolVersion(raw);
  if (version === undefined) return false;
  return checkCompatibility({ version, required: [] }, range).ok;
}
