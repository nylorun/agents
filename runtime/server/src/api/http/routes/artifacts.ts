/**
 * Files (`/v1/files/{file}/**`, protocol 22; `/v1/files` before): upload a file in one
 * streamed request (a new file, or a new version of one), list and read them, download a version
 * with HTTP Range through the Runtime, mint a capability link, and delete. A session's files are
 * its inputs (uploads) and outputs (what `share_file` shared). `GET /v1/file-links/{token}`
 * opens a capability link with no other credential and no `Nylorun-Protocol`. The Tenant's
 * limits are `GET`/`PUT /v1/tenant/files`. Definition files are
 * `/v1/definition-files/sha256:{hex}` (`files.ts`).
 *
 * Folders come from turn-end exports: a version's tree, one file by path (with Range), a
 * diff between two versions and a streamed zip. A folder's capability link opens its zip, or
 * one file when minted with `file`.
 *
 * Acting for a person, a caller reaches only the artifacts of that person's sessions, as it
 * reaches only their sessions.
 */
import { posix } from "node:path";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { z } from "zod";
import {
  ArtifactLabelsSchema,
  ArtifactKindSchema,
  CreateArtifactLinkRequestSchema,
  PutTenantArtifactsRequestSchema,
  type FolderManifest,
} from "@nylorun/core/contracts";
import {
  ArtifactDiff,
  ArtifactTree,
  ArtifactLink,
  ArtifactView,
  ArtifactPage,
  CreateArtifactLinkRequest,
  DeleteArtifactResponse,
  ListArtifactsResponse,
  PutTenantArtifactsRequest,
  TenantArtifactsView,
  UploadArtifactResponse,
} from "../../components.js";
import { BlobRangeError } from "../../../blob/index.js";
import {
  effectiveArtifactLimits,
  readArtifactsConfig,
  writeArtifactsConfig,
  ARTIFACTS_CONFIG_SETTING,
} from "../../../artifacts/config.js";
import { contentKey, diffManifests, entryAt, readManifest } from "../../../artifacts/folders.js";
import { mintArtifactLink, verifyArtifactLink } from "../../../artifacts/links.js";
import { apiActor } from "../../../tenant/audit.js";
import { zipStream, zipTooLarge } from "../../../artifacts/zip.js";
import { normalizeContentType } from "@nylorun/core/contracts";
import {
  artifactContent,
  deleteArtifact,
  folderContent,
  getArtifact,
  listArtifacts,
  readableArtifact,
  uploadArtifact,
  versionOf,
} from "../../../artifacts/service.js";
import type { ArtifactRow, ArtifactVersionRow } from "../../../store/types.js";
import { accessOf } from "../../../tenant/auth.js";
import { readAccess, readStoreOf } from "../../../reads/access.js";
import type { TenantContext } from "../../../tenant/context.js";
import { fail } from "../../../tenant/http.js";
import type { TenantEnv } from "../app.js";
import { readJson } from "../body.js";
import { tenantRoute, type RouteAccess } from "../define.js";
import { jsonResponse } from "../respond.js";
import { labelIssues } from "../../../tenant/limits.js";
import { readRuntimeLimits } from "../../../tenant/runtime-limits.js";
import { pageQuery, pageSize, parseQuery } from "./reads.js";

/** Reading and writing artifacts: whoever may use sessions, a person only in their own. */
const OWN: RouteAccess = {
  credentials: ["application", "subject", "token"],
  scopes: ["sessions:own"],
};
/** An upload: the same callers, with the file's bytes as the body. */
const UPLOAD: RouteAccess = { ...OWN, bytes: true };
/** A capability link: no credential, no protocol header; the token in the path is the grant. */
const LINK: RouteAccess = {
  credentials: ["application", "subject", "token"],
  scopes: "any",
  anonymous: true,
  unversioned: true,
};
/** The Tenant's file limits: a Management API route (`/v1/tenant/files`). */
const SETTINGS: RouteAccess = { credentials: ["management"], scopes: "never" };

const json = (schema: z.ZodType, description: string) => ({
  description,
  content: { "application/json": { schema } },
});
const fileBody = {
  required: true,
  description: "The file's bytes; `Content-Type` is its media type",
  content: { "*/*": { schema: z.string().meta({ format: "binary" }) } },
};
const fileContent = (description: string) => ({
  description,
  headers: z.object({
    "Accept-Ranges": z.string().meta({ description: "`bytes`" }),
    "Content-Range": z
      .string()
      .optional()
      .meta({ description: "The bytes sent, on a `206`: `bytes <start>-<end>/<size>`" }),
    ETag: z.string().meta({ description: "The version's SHA-256, quoted" }),
  }),
  content: { "*/*": { schema: z.string().meta({ format: "binary" }) } },
});
const ranged = {
  206: fileContent("The bytes the `Range` header asked for"),
  416: { description: "The `Range` starts past the end of the file" },
};
const fileParam = z.object({ file: z.string().meta({ description: "The file's id" }) });
const versionParam = z.object({
  file: z.string().meta({ description: "The file's id" }),
  version: z.string().meta({ description: "A version number, or `latest`" }),
});
const a2aVersionParam = z.object({
  artifactId: z.string(),
  version: z.string().meta({ description: "A version number, or `latest`" }),
});
const labelQuery = z
  .union([z.string(), z.array(z.string())])
  .optional()
  .meta({ description: "`key=value`; repeat it for several labels" });
const artifactPageQuery = pageQuery
  .extend({
    sessionId: z.string().optional().meta({
      description: "Only artifacts belonging to this session; excludes Tenant-owned artifacts",
    }),
    kind: ArtifactKindSchema.optional(),
    role: z.enum(["input", "output"]).optional().meta({
      description: "Only the session's inputs (files given to it) or only its outputs (files it shared)",
    }),
    label: labelQuery,
  })
  .strict();

/** `label=k=v`, repeated. */
function labelsOf(values: readonly string[] | undefined): Record<string, string> | undefined {
  if (values === undefined || values.length === 0) return undefined;
  const labels: Record<string, string> = {};
  for (const value of values) {
    const at = value.indexOf("=");
    if (at <= 0) fail(400, `label must be key=value, not ${value}`);
    labels[value.slice(0, at)] = value.slice(at + 1);
  }
  const parsed = ArtifactLabelsSchema.safeParse(labels);
  if (!parsed.success) fail(400, parsed.error.issues[0]?.message ?? "Invalid labels");
  return labels;
}

/** `labels` to set on an artifact, within the Tenant's Runtime limits (read for the request). */
async function settableLabels(
  ctx: TenantContext,
  labels: Record<string, string> | undefined,
): Promise<Record<string, string> | undefined> {
  if (labels === undefined) return undefined;
  const issues = labelIssues(labels, await ctx.store.tx((t) => readRuntimeLimits(t)), "artifactLabels");
  if (issues.length > 0) fail(400, issues.join(" "));
  return labels;
}

function versionNumber(value: string | undefined): number | undefined {
  if (value === "latest") return undefined;
  if (value === undefined || !/^[1-9]\d{0,8}$/.test(value))
    return fail(400, "version must be a version number or latest");
  return Number(value);
}

/** The declared `Content-Length`, when there is one. */
function declaredLength(request: Request): number | undefined {
  const raw = request.headers.get("content-length");
  return raw !== null && /^\d+$/.test(raw) ? Number(raw) : undefined;
}

/** The declared media type: absent, or `application/octet-stream`, means "from the name". */
function declaredType(request: Request): string | undefined {
  const raw = request.headers.get("content-type") ?? undefined;
  if (raw === undefined) return undefined;
  const type = normalizeContentType(raw);
  if (type === undefined) return fail(400, "Content-Type is not a media type");
  return type.toLowerCase().startsWith("application/octet-stream") ? undefined : type;
}

/**
 * One `bytes=` range of a file of `size` bytes: what to send, `"unsatisfiable"`, or undefined
 * to send the whole file (no header, several ranges, or one the Runtime ignores).
 */
export function parseRange(
  header: string | undefined,
  size: number,
): { start: number; end: number } | "unsatisfiable" | undefined {
  if (header === undefined) return undefined;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (match[1] === "" && match[2] === "")) return undefined;
  if (match[1] === "") {
    const suffix = Number(match[2]);
    if (suffix === 0 || size === 0) return "unsatisfiable";
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(match[1]);
  if (match[2] !== "" && Number(match[2]) < start) return undefined;
  if (start >= size) return "unsatisfiable";
  const end = match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1);
  return { start, end };
}

/** `inline; filename=…` (or `attachment`), with an ASCII fallback and the UTF-8 name. */
function disposition(name: string, type: "inline" | "attachment" = "inline"): string {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/** One file to serve: a file artifact's version, or a file of a folder version. */
interface ServedFile {
  /** The download's file name. */
  readonly name: string;
  readonly blobKey: string;
  readonly size: number;
  readonly sha256: string;
  readonly contentType: string;
}

/** A file artifact's version, to serve; a folder is a 400 (its files, tree and zip serve it). */
function fileOf(artifact: ArtifactRow, version: ArtifactVersionRow): ServedFile {
  if (artifact.kind !== "file")
    fail(400, `Artifact ${artifact.id} is a folder; read its tree, its files or its zip`);
  return { ...version, name: artifact.name };
}

/** A folder's file at `path`, to serve. */
function folderFile(manifest: FolderManifest, path: string): ServedFile {
  const entry = entryAt(manifest, path);
  return {
    name: posix.basename(entry.path),
    blobKey: contentKey(entry.sha256),
    size: entry.size,
    sha256: entry.sha256,
    contentType: entry.contentType,
  };
}

/**
 * The file's bytes, streamed from the Object store: the whole file, or the one range asked
 * for (`206`, `Content-Range`), or `416` when it starts past the end. Served so a browser never
 * runs it as a page of the Runtime's origin.
 */
async function contentResponse(
  ctx: TenantContext,
  version: ServedFile,
  request: Request,
): Promise<Response> {
  const range = parseRange(request.headers.get("range") ?? undefined, version.size);
  const headers: Record<string, string> = {
    "accept-ranges": "bytes",
    etag: `"${version.sha256}"`,
    "cache-control": "private, max-age=0",
    "content-disposition": disposition(version.name),
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
  };
  if (range === "unsatisfiable")
    return new Response(null, {
      status: 416,
      headers: { ...headers, "content-range": `bytes */${version.size}` },
    });
  let got;
  try {
    got = await ctx.blobs.get(version.blobKey, {
      ...(range ? { range } : {}),
      signal: request.signal,
    });
  } catch (error) {
    if (error instanceof BlobRangeError)
      return new Response(null, {
        status: 416,
        headers: { ...headers, "content-range": `bytes */${version.size}` },
      });
    throw error;
  }
  if (!got) return fail(404, "Artifact bytes not found");
  const sent = got.range ?? (range ? range : undefined);
  const length = sent ? sent.end - sent.start + 1 : got.size;
  return new Response(got.body, {
    status: sent ? 206 : 200,
    headers: {
      ...headers,
      "content-type": version.contentType,
      "content-length": String(length),
      ...(sent ? { "content-range": `bytes ${sent.start}-${sent.end}/${got.size}` } : {}),
    },
  });
}

/** A folder version as a zip, streamed: each file read from the Object store as it is reached. */
function zipResponse(
  ctx: TenantContext,
  artifact: ArtifactRow,
  version: ArtifactVersionRow,
  manifest: FolderManifest,
  request: Request,
): Response {
  const refused = zipTooLarge(manifest.entries.length, version.size);
  if (refused) fail(400, refused);
  const iterator = zipStream(
    // A v2 manifest's links and empty directories are not files: the zip holds the files.
    manifest.entries.filter((entry) => entry.type === undefined).map((entry) => ({
      name: entry.path,
      open: async () => {
        const got = await ctx.blobs.get(contentKey(entry.sha256), { signal: request.signal });
        if (!got) throw new Error(`The bytes of ${entry.path} are missing from the Object store`);
        return got.body as unknown as AsyncIterable<Uint8Array>;
      },
    })),
    new Date(version.createdAt),
  );
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await iterator.next();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    async cancel() {
      await iterator.return(undefined);
    },
  });
  return new Response(body, {
    status: 200,
    headers: {
      "content-type": "application/zip",
      "content-disposition": disposition(`${artifact.name}-v${version.version}.zip`, "attachment"),
      "cache-control": "private, max-age=0",
      etag: `"${version.sha256}"`,
      "x-content-type-options": "nosniff",
    },
  });
}

export function artifactRoutes(api: OpenAPIHono<TenantEnv>): void {
  const pageQueryOf = artifactPageQuery.strict();
  tenantRoute(
    api,
    UPLOAD,
    {
      method: "post",
      path: "/v1/files",
      tags: ["Files"],
      summary: "Upload a file",
      description:
        "Streams the body to the Object store in one request, up to the Tenant's per-file limit and within its total; a body past either stores nothing (`413 limit_exceeded`). Its `Content-Type` is the file's media type (default: from the name). A file always belongs to a session: the upload is that session's input (`role: input`), mounted read-only in its sandbox at `/workspace/inputs/<name>`, and appears in its history as `file.created`. To give the same file to another session, upload it into that one too; acting for a person, the session is one of theirs.",
      request: {
        query: z.object({
          name: z.string().meta({ description: "The file's name, e.g. `brief.pdf`" }),
          sessionId: z.string().min(1).meta({ description: "The session it belongs to, as its input" }),
          label: labelQuery,
        }),
        body: fileBody,
      },
      responses: {
        201: json(UploadArtifactResponse, "The artifact and its first version"),
        413: { description: "Larger than the per-file limit, or past the Tenant's total (`limit_exceeded`)" },
      },
    },
    async (c) => {
      const scope = c.get("scope");
      const request = c.req.raw;
      const name = c.req.query("name");
      const sessionId = c.req.query("sessionId");
      // Every file is one session's (protocol 23): an upload names it.
      if (!sessionId) fail(400, "A file belongs to a session: name sessionId, the session it is the input of");
      const labels = await settableLabels(c.env.tenant, labelsOf(c.req.queries("label")));
      const contentType = declaredType(request);
      const uploaded = await uploadArtifact(
        c.env.tenant,
        {
          ...(name === undefined ? {} : { name }),
          ...(contentType === undefined ? {} : { contentType }),
          sessionId: sessionId!,
          ...(labels === undefined ? {} : { labels }),
          ...(declaredLength(request) === undefined ? {} : { declaredBytes: declaredLength(request)! }),
          source: "upload",
        },
        request.body ?? new Uint8Array(),
        accessOf(scope),
        request.signal,
      );
      return jsonResponse(201, uploaded);
    },
  );

  tenantRoute(
    api,
    UPLOAD,
    {
      method: "post",
      path: "/v1/files/{file}/versions",
      tags: ["Files"],
      summary: "Upload a new version of a file",
      description:
        "Streams the body as the artifact's next version, with the same limits as a new artifact. A session's artifact gets `file.version_created` in its history.",
      request: { params: fileParam, body: fileBody },
      responses: {
        201: json(UploadArtifactResponse, "The artifact and the version the upload created"),
        413: { description: "Larger than the per-file limit, or past the Tenant's total (`limit_exceeded`)" },
      },
    },
    async (c) => {
      const request = c.req.raw;
      const contentType = declaredType(request);
      const uploaded = await uploadArtifact(
        c.env.tenant,
        {
          artifactId: c.req.param("file")!,
          ...(contentType === undefined ? {} : { contentType }),
          ...(declaredLength(request) === undefined ? {} : { declaredBytes: declaredLength(request)! }),
          source: "upload",
        },
        request.body ?? new Uint8Array(),
        accessOf(c.get("scope")),
        request.signal,
      );
      return jsonResponse(201, uploaded);
    },
  );

  tenantRoute(
    api,
    OWN,
    {
      method: "get",
      path: "/v1/files",
      tags: ["Files"],
      summary: "List files",
      description:
        "Inputs and outputs, newest first by their last version. Without limit, one list; an explicit limit (1–200) opts into pages ordered by last update and file ID descending, with an opaque nextCursor bound to the Tenant and filters. " +
        "sessionId selects only that session's files, excluding Tenant-owned files. role selects only inputs or only outputs. Paged reads also support kind and repeated label=key=value equality filters. Files stored only for the model (records) are never listed. " +
        "An application key as itself sees all artifacts, including Tenant-owned; a caller acting for a person sees only their sessions' artifacts of allowed agents. Authorization is checked on every page. " +
        "Newer inserts appear on a fresh traversal, not in pages already passed.",
      request: {
        query: pageQueryOf,
      },
      responses: {
        200: json(z.union([ListArtifactsResponse, ArtifactPage]), "The artifacts; explicit limit opts into pagination"),
      },
    },
    async (c) => {
      const sessionId = c.req.query("sessionId");
      const role = c.req.query("role");
      if (role !== undefined && role !== "input" && role !== "output") return fail(400, "role must be input or output");
      if (c.req.query("limit") !== undefined) {
        const { limit: asked, cursor, kind } = parseQuery(pageQueryOf, c.req.query());
        if (asked === undefined) return fail(400, "Pagination requires limit");
        const limit = await pageSize(c.env.tenant, asked);
        return jsonResponse(
          200,
          await readStoreOf(c.env.tenant).artifacts(
            {
              sessionId,
              kind,
              ...(role === undefined ? {} : { role }),
              labels: labelsOf(c.req.queries("label")) ?? {},
            },
            { limit, cursor },
            readAccess(c.get("scope")),
          ),
        );
      }
      return jsonResponse(
        200,
        await listArtifacts(
          c.env.tenant,
          { ...(sessionId === undefined ? {} : { sessionId }), ...(role === undefined ? {} : { role }) },
          accessOf(c.get("scope")),
        ),
      );
    },
  );

  tenantRoute(
    api,
    OWN,
    {
      method: "get",
      path: "/v1/files/{file}",
      tags: ["Files"],
      summary: "Get a file",
      description: "Its metadata and every version, oldest first.",
      request: { params: fileParam },
      responses: { 200: json(ArtifactView, "The artifact") },
    },
    async (c) =>
      jsonResponse(
        200,
        await getArtifact(c.env.tenant, c.req.param("file")!, accessOf(c.get("scope"))),
      ),
  );

  tenantRoute(
    api,
    OWN,
    {
      method: "get",
      path: "/v1/files/{file}/versions/{version}/content",
      tags: ["Files"],
      summary: "Download a version of a file",
      description:
        "Streams the bytes through the Runtime. One `Range: bytes=…` gives `206` with `Content-Range`; several ranges give the whole file. A folder is a `400`: read its tree, its files or its zip.",
      request: { params: versionParam },
      responses: { 200: fileContent("The file"), ...ranged },
    },
    async (c) => {
      const ctx = c.env.tenant;
      const { artifact, version } = await artifactContent(
        ctx,
        c.req.param("file")!,
        versionNumber(c.req.param("version")),
        accessOf(c.get("scope")),
      );
      return contentResponse(ctx, fileOf(artifact, version), c.req.raw);
    },
  );

  tenantRoute(
    api,
    OWN,
    {
      method: "get",
      path: "/v1/files/{file}/versions/{version}/tree",
      tags: ["Files"],
      summary: "List a folder version's files",
      description:
        "The folder version's manifest: every file's path, size, SHA-256 and media type, sorted by path. A file artifact is a `400`.",
      request: { params: versionParam },
      responses: { 200: json(ArtifactTree, "The files") },
    },
    async (c) => {
      const { artifact, version, manifest } = await folderContent(
        c.env.tenant,
        c.req.param("file")!,
        versionNumber(c.req.param("version")),
        accessOf(c.get("scope")),
      );
      return jsonResponse(200, {
        artifactId: artifact.id,
        version: version.version,
        entries: manifest.entries,
      });
    },
  );

  tenantRoute(
    api,
    OWN,
    {
      method: "get",
      path: "/v1/files/{file}/versions/{version}/files/{path}",
      tags: ["Files"],
      summary: "Download one file of a folder version",
      description:
        "Streams the file at `path` (its path in the folder, with `/` percent-encoded as `%2F`) through the Runtime, with Range as for a file artifact.",
      request: {
        params: versionParam.extend({
          path: z.string().meta({ description: "The file's path in the folder, percent-encoded" }),
        }),
      },
      responses: { 200: fileContent("The file"), ...ranged },
    },
    async (c) => {
      const ctx = c.env.tenant;
      const { manifest } = await folderContent(
        ctx,
        c.req.param("file")!,
        versionNumber(c.req.param("version")),
        accessOf(c.get("scope")),
      );
      return contentResponse(ctx, folderFile(manifest, c.req.param("path")!), c.req.raw);
    },
  );

  tenantRoute(
    api,
    OWN,
    {
      method: "get",
      path: "/v1/files/{file}/versions/{version}/diff",
      tags: ["Files"],
      summary: "Compare two folder versions",
      description:
        "The files added, removed and changed from version `from` (default: the one before) to this one. Version 1 without `from` lists every file as added.",
      request: {
        params: versionParam,
        query: z.object({
          from: z.string().optional().meta({ description: "The version to compare against" }),
        }),
      },
      responses: { 200: json(ArtifactDiff, "What changed") },
    },
    async (c) => {
      const ctx = c.env.tenant;
      const access = accessOf(c.get("scope"));
      const id = c.req.param("file")!;
      const to = await folderContent(ctx, id, versionNumber(c.req.param("version")), access);
      const query = c.req.query("from");
      const fromVersion =
        query === undefined
          ? to.version.version > 1
            ? to.version.version - 1
            : undefined
          : versionNumber(query);
      const from =
        fromVersion === undefined ? undefined : await folderContent(ctx, id, fromVersion, access);
      return jsonResponse(
        200,
        diffManifests(
          to.artifact.id,
          from && { version: from.version.version, manifest: from.manifest },
          { version: to.version.version, manifest: to.manifest },
        ),
      );
    },
  );

  tenantRoute(
    api,
    OWN,
    {
      method: "get",
      path: "/v1/files/{file}/versions/{version}/zip",
      tags: ["Files"],
      summary: "Download a folder version as a zip",
      description:
        "Streams the folder's files as one zip archive (deflated, UTF-8 names), read from the Object store as it goes. A file artifact is a `400`.",
      request: { params: versionParam },
      responses: {
        200: {
          description: "The zip archive",
          content: { "application/zip": { schema: z.string().meta({ format: "binary" }) } },
        },
      },
    },
    async (c) => {
      const ctx = c.env.tenant;
      const { artifact, version, manifest } = await folderContent(
        ctx,
        c.req.param("file")!,
        versionNumber(c.req.param("version")),
        accessOf(c.get("scope")),
      );
      return zipResponse(ctx, artifact, version, manifest, c.req.raw);
    },
  );

  tenantRoute(
    api,
    { credentials: ["subject", "token"], scopes: ["sessions:own"] },
    {
      method: "get",
      path: "/v1/a2a/files/{artifactId}/versions/{version}",
      tags: ["A2A"],
      summary: "Download a file an A2A task wrote",
      description:
        "Where the `url` parts of an A2A task's file artifacts point (Host feature `a2a-profile-v2`, `files/v1`): a file version's bytes, with Range, or a folder version as a zip. Served only to the subject whose session wrote it, as the A2A endpoint is: send the same credential, `Nylorun-Subject` and `Nylorun-Scopes`. Another subject's artifact is a `404`.",
      request: { params: a2aVersionParam },
      responses: { 200: fileContent("The file, or the folder's zip"), ...ranged },
    },
    async (c) => {
      const ctx = c.env.tenant;
      const access =
        accessOf(c.get("scope")) ??
        fail(400, "Acting for a subject is required: send Nylorun-Subject and Nylorun-Scopes", {
          code: "subject_required",
        });
      const { artifact, version } = await artifactContent(
        ctx,
        c.req.param("artifactId")!,
        versionNumber(c.req.param("version")),
        access,
      );
      if (artifact.kind === "file") return contentResponse(ctx, fileOf(artifact, version), c.req.raw);
      return zipResponse(ctx, artifact, version, await readManifest(ctx.blobs, version), c.req.raw);
    },
  );

  tenantRoute(
    api,
    OWN,
    {
      method: "post",
      path: "/v1/files/{file}/links",
      tags: ["Files"],
      summary: "Mint a capability link",
      description:
        "A short-lived path that downloads one version, with Range, with no other credential: for `<img>` tags, UIs and sharing. Signed by the Runtime with the Tenant's signing key; at most 15 minutes; it opens nothing once the artifact is deleted. A folder's link opens its zip, or with `file` that one file.",
      request: {
        params: fileParam,
        body: { required: true, content: { "application/json": { schema: CreateArtifactLinkRequest } } },
      },
      responses: { 200: json(ArtifactLink, "The link") },
    },
    async (c) => {
      const ctx = c.env.tenant;
      const request = CreateArtifactLinkRequestSchema.parse(await readJson(c));
      const id = c.req.param("file")!;
      const { artifact, version } = await ctx.store.tx(async (t) => {
        const artifact = await readableArtifact(t, id, accessOf(c.get("scope")));
        return { artifact, version: await versionOf(t, artifact, request.version) };
      });
      if (request.file !== undefined) {
        if (artifact.kind !== "folder") fail(400, "file names a file of a folder artifact");
        entryAt(await readManifest(ctx.blobs, version), request.file);
      }
      return jsonResponse(
        200,
        await mintArtifactLink(ctx, {
          artifactId: id,
          version: version.version,
          ...(request.expiresIn === undefined ? {} : { expiresIn: request.expiresIn }),
          ...(request.file === undefined ? {} : { file: request.file }),
        }),
      );
    },
  );

  tenantRoute(
    api,
    OWN,
    {
      method: "delete",
      path: "/v1/files/{file}",
      tags: ["Files"],
      summary: "Delete a file",
      description:
        "Deletes every version and its bytes; its links stop working. A session's artifact gets `file.deleted` in its history. An Agent's disk versions are deleted through `/v1/agents/{agentId}/versions/{version}` (`409` here).",
      request: { params: fileParam },
      responses: {
        200: json(DeleteArtifactResponse, "Deleted"),
        409: { description: "The artifact holds an Agent's disk versions" },
      },
    },
    async (c) =>
      jsonResponse(
        200,
        await deleteArtifact(c.env.tenant, c.req.param("file")!, accessOf(c.get("scope"))),
      ),
  );

  tenantRoute(
    api,
    LINK,
    {
      method: "get",
      path: "/v1/file-links/{token}",
      tags: ["Files"],
      summary: "Open a capability link",
      description:
        "Downloads the version the link names, with Range, until it expires (`401 token_expired`): a file, a folder's file, or a folder's zip. Needs no credential and no `Nylorun-Protocol`.",
      request: { params: z.object({ token: z.string() }) },
      responses: { 200: fileContent("The file"), ...ranged },
    },
    async (c) => {
      const ctx = c.env.tenant;
      const { artifactId: id, version, file } = await verifyArtifactLink(ctx, c.req.param("token")!);
      const opened = await artifactContent(ctx, id, version, undefined).catch(() => fail(404, "Not found"));
      if (opened.artifact.kind === "file") {
        if (file !== undefined) fail(404, "Not found");
        return contentResponse(ctx, fileOf(opened.artifact, opened.version), c.req.raw);
      }
      const manifest = await readManifest(ctx.blobs, opened.version);
      return file === undefined
        ? zipResponse(ctx, opened.artifact, opened.version, manifest, c.req.raw)
        : contentResponse(ctx, folderFile(manifest, file), c.req.raw);
    },
  );

  tenantRoute(
    api,
    SETTINGS,
    {
      method: "get",
      path: "/v1/tenant/files",
      tags: ["Tenant"],
      summary: "Get the Tenant's file limits",
      responses: { 200: json(TenantArtifactsView, "The limits in force and the bytes used") },
    },
    async (c) => jsonResponse(200, await artifactsView(c.env.tenant)),
  );

  tenantRoute(
    api,
    SETTINGS,
    {
      method: "put",
      path: "/v1/tenant/files",
      tags: ["Tenant"],
      summary: "Set the Tenant's file limits",
      description: "The largest file one upload may store, and the most bytes all artifacts may hold. Unset limits take the defaults (100 MiB and 10 GiB).",
      request: {
        body: { required: true, content: { "application/json": { schema: PutTenantArtifactsRequest } } },
      },
      responses: { 200: json(TenantArtifactsView, "The limits now in force") },
    },
    async (c) => {
      const ctx = c.env.tenant;
      const { requestId: _requestId, ...config } = PutTenantArtifactsRequestSchema.parse(
        await readJson(c),
      );
      await ctx.store.tx(async (t) => {
        await writeArtifactsConfig(t, config);
        await t.tenantEvent("settings.changed", { key: ARTIFACTS_CONFIG_SETTING }, apiActor(c.get("scope")));
      });
      return jsonResponse(200, await artifactsView(ctx));
    },
  );
}

async function artifactsView(ctx: TenantContext) {
  return ctx.store.tx(async (t) => ({
    limits: effectiveArtifactLimits(await readArtifactsConfig(t)),
    usedBytes: await t.artifactBytes(),
  }));
}
