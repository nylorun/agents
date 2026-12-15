/**
 * File artifacts: an opaque id, a name, numbered immutable versions,
 * metadata in Postgres and bytes in the Object store behind the `BlobStore` seam. Folders
 * are written by the turn-end export (`./export.ts`, `./folders.ts`) and read here.
 *
 * - **Uploads stream.** The body goes to the store as it arrives, at a fresh random key, counted
 *   against the per-file cap and what is left of each total it counts towards (`maxBytes`,
 *   `./quota.ts`: the Tenant's, and a session's Environment's when its manifest sets one):
 *   nothing is buffered whole, and a body past a limit stores nothing (`413 limit_exceeded`).
 * - **Postgres is the commit point.** One transaction writes the version row and, for a session's
 *   artifact, its `file.created` or `file.version_created` event through the record
 *   module, after re-checking each total under the quota lock. Until it commits the object
 *   is garbage, and a failed commit deletes it.
 * - **Access mirrors sessions.** An application principal reaches every artifact. A request acting
 *   for a person (a trusted issuer's token or subject headers) reaches only artifacts of that person's
 *   sessions; another person's, or a Tenant-wide one, is the same 404 as a missing artifact.
 *
 * Lock order, the same in every write: the session, then the quota lock, then the artifact row.
 */
import { createHash, randomUUID } from "node:crypto";
import type {
  ArtifactAudience,
  ArtifactSource,
  ArtifactVersionView,
  ArtifactView,
  FileRole,
  FolderManifest,
} from "@nylorun/core/contracts";
import { ARTIFACT_NAME_MAX } from "@nylorun/core/contracts";
import { isArtifactId, newArtifactId } from "@nylorun/core/compatibility";
import { BlobTooLargeError, type BlobBody } from "../blob/index.js";
import type { ArtifactRow, ArtifactVersionRow, Tx } from "../store/types.js";
import {
  lockedSession,
  sessionOf,
  type Session,
  type SessionAccess,
  type TenantContext,
} from "../tenant/context.js";
import { fail } from "../tenant/http.js";
import { discardBlobs, drainDeletions, queueBlobDeletions } from "../tenant/deletions.js";
import {
  artifactQuota,
  artifactUsage,
  environmentOfSession,
  tightest,
  workspaceOfSession,
  totalSubject,
  type ArtifactQuota,
  type ArtifactUsage,
} from "./quota.js";
import { collectContent, readManifest } from "./folders.js";
import { contentTypeFor } from "@nylorun/core/contracts";

/** What the caller may reach: undefined for the whole Tenant (an application principal). */
export type ArtifactAccess = SessionAccess | undefined;

export interface UploadInput {
  /** A new version of this artifact; otherwise a new artifact. */
  readonly artifactId?: string;
  /** The new artifact's name; for a new version, it stays the artifact's. */
  readonly name?: string;
  /** The declared media type; default: what the name's extension implies. */
  readonly contentType?: string;
  /** The session a new artifact belongs to. Required when acting for a person. */
  readonly sessionId?: string;
  readonly labels?: Readonly<Record<string, string>>;
  /** The body's declared length (`Content-Length`): one past the limits is refused unread. */
  readonly declaredBytes?: number;
  readonly source: ArtifactSource;
  /** `model`: a new artifact stored only for the model to see. */
  readonly audience?: ArtifactAudience;
  /** The turn that saved it (a harness's `artifact.write`), for the event. */
  readonly turnId?: string | null;
  /** The tool call that saved it, for the event. */
  readonly callId?: string;
  /**
   * The idempotency key of a harness write (`writeKeyOf`): a version already stored with it is
   * answered instead, and this upload's bytes are dropped. Needs `sessionId` or `artifactId`.
   */
  readonly writeKey?: string;
  /**
   * The sandbox path a shared file came from (`share_file`, protocol 22). A new file of a session
   * shared from a path it shared before is that file's next version; a shared text (no path) is
   * the next version of the session's shared file of the same name that came from no path.
   */
  readonly path?: string;
  /** A short title the user sees beside the name; a new version keeps the last one when absent. */
  readonly title?: string;
  /** `share`: the file is the agent's output, and versions by `path` or name (see `path`). */
  readonly share?: boolean;
}

export interface Uploaded {
  readonly artifact: ArtifactView;
  readonly version: ArtifactVersionView;
  /** False when `writeKey` named a version an earlier write stored. */
  readonly created: boolean;
}

/** The key a harness write of session `sessionId` is stored by: its key, scoped to the session. */
export function writeKeyOf(sessionId: string, key: string): string {
  return createHash("sha256").update(`${sessionId}\n${key}`).digest("hex");
}

const notFound = (): never => fail(404, "Artifact not found");

function tooLarge(message: string, limit: number): never {
  return fail(413, message, { code: "limit_exceeded", details: { limitBytes: limit } });
}

/** Why a write does not fit: the message, and the limit it passes. */
export interface ArtifactRefusal {
  readonly message: string;
  readonly limitBytes: number;
}

/**
 * What one file may hold now within `quota`: the per-file cap, or what is left of the fullest
 * total (`maxBytes`), and why a file of `size` bytes is refused (`refusal`; with no size, whether
 * any room is left at all).
 */
export function artifactRoom(
  quota: ArtifactQuota,
  usage: readonly ArtifactUsage[],
): { readonly maxBytes: number; refusal(size?: number): ArtifactRefusal | undefined } {
  const fullest = tightest(usage);
  const maxBytes = Math.max(0, Math.min(quota.fileBytes, fullest.roomBytes));
  return {
    maxBytes,
    refusal(size) {
      if (fullest.roomBytes <= 0)
        return {
          message: `${totalSubject(fullest.total)} hold ${fullest.usedBytes} of ${fullest.total.limitBytes} bytes; delete some first`,
          limitBytes: fullest.total.limitBytes,
        };
      if (size === undefined || size <= maxBytes) return undefined;
      if (maxBytes === quota.fileBytes)
        return { message: `A file may hold at most ${quota.fileBytes} bytes`, limitBytes: quota.fileBytes };
      return {
        message: `${totalSubject(fullest.total)} may hold at most ${fullest.total.limitBytes} bytes; this file does not fit`,
        limitBytes: fullest.total.limitBytes,
      };
    },
  };
}

function refused(refusal: ArtifactRefusal | undefined): void {
  if (refusal) tooLarge(refusal.message, refusal.limitBytes);
}

export function versionView(row: ArtifactVersionRow): ArtifactVersionView {
  return {
    version: row.version,
    size: row.size,
    sha256: row.sha256,
    contentType: row.contentType,
    source: row.source,
    createdAt: row.createdAt,
    ...(row.path === null ? {} : { path: row.path }),
    ...(row.turnId === null ? {} : { turnId: row.turnId }),
    ...(row.callId === null ? {} : { callId: row.callId }),
  };
}

/** What a new file is to its session: an upload is an input, a record the model's, else output. */
export function roleOf(source: ArtifactSource, audience: ArtifactAudience | null | undefined): FileRole {
  return audience === "model" ? "record" : source === "upload" ? "input" : "output";
}

export function artifactView(row: ArtifactRow, versions?: ArtifactVersionRow[]): ArtifactView {
  return {
    artifactId: row.id,
    kind: row.kind,
    name: row.name,
    contentType: row.contentType,
    ...(row.sessionId === null ? {} : { sessionId: row.sessionId }),
    ...(row.environmentId === null ? {} : { sandboxId: row.environmentId }),
    latestVersion: row.latestVersion,
    ...(row.labelsJson === null ? {} : { labels: JSON.parse(row.labelsJson) as Record<string, string> }),
    ...(row.audience === null ? {} : { audience: row.audience }),
    ...(row.role === null ? {} : { role: row.role }),
    ...(row.title === null ? {} : { title: row.title }),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    ...(versions === undefined ? {} : { versions: versions.map(versionView) }),
  };
}

/** An artifact name: 1–255 characters, no path separators or control characters. */
export function checkArtifactName(name: string | undefined): string {
  if (
    name === undefined ||
    name.trim() === "" ||
    name.length > ARTIFACT_NAME_MAX ||
    /[/\\\u0000-\u001f\u007f]/u.test(name) ||
    name === "." ||
    name === ".."
  )
    return fail(
      400,
      `An artifact name is 1 to ${ARTIFACT_NAME_MAX} characters, without '/', '\\' or control characters`,
    );
  return name;
}

/**
 * The artifact if the caller may reach it, else the 404 of a missing one. Reads its session
 * (without locking) to check whose it is.
 */
export async function readableArtifact(
  t: Tx,
  id: string,
  access: ArtifactAccess,
  options: { lock?: boolean } = {},
): Promise<ArtifactRow> {
  if (!isArtifactId(id)) return notFound();
  const row = await t.artifact(id, options);
  if (!row) return notFound();
  await checkReach(t, row, access);
  return row;
}

async function checkReach(t: Tx, row: ArtifactRow, access: ArtifactAccess): Promise<void> {
  if (access === undefined) return;
  if (row.sessionId === null) notFound();
  try {
    await sessionOf(t, row.sessionId!, access);
  } catch {
    notFound();
  }
}

/** `version`, or the latest when it is undefined; a missing one is a 404. */
export async function versionOf(
  t: Tx,
  row: ArtifactRow,
  version: number | undefined,
): Promise<ArtifactVersionRow> {
  const found = await t.artifactVersion(row.id, version ?? row.latestVersion);
  return found ?? fail(404, "Artifact version not found");
}

/**
 * Stores `body` as a new artifact, or a new version of one, within the Tenant's limits. See the
 * module comment for how it streams and commits.
 */
export async function uploadArtifact(
  ctx: TenantContext,
  input: UploadInput,
  body: BlobBody,
  access: ArtifactAccess,
  signal?: AbortSignal,
): Promise<Uploaded> {
  const name = input.artifactId === undefined ? checkArtifactName(input.name) : undefined;
  // Where it goes and how much room is left, before a byte is stored.
  const { quota, usage, sessionId, workspaceId, fileName } = await ctx.store.tx(async (t) => {
    let sessionId: string | null;
    let workspaceId: string | null = null;
    let fileName = name;
    if (input.artifactId !== undefined) {
      const prior = await readableArtifact(t, input.artifactId, access);
      if (prior.kind !== "file")
        fail(400, `Artifact ${prior.id} is a folder; its versions come from turn-end exports`);
      sessionId = prior.sessionId;
      fileName = prior.name;
    } else {
      if (input.sessionId === undefined && access !== undefined)
        fail(400, "Acting for a person, an artifact belongs to one of their sessions: name sessionId");
      if (input.sessionId !== undefined) await sessionOf(t, input.sessionId, access);
      sessionId = input.sessionId ?? null;
      // A session's artifact is kept with its sandbox (the store's `workspaceId`).
      workspaceId = await workspaceOfSession(t, sessionId);
    }
    const quota = await artifactQuota(t, workspaceId ?? (await environmentOfSession(t, sessionId)));
    return { quota, usage: await artifactUsage(t, quota), sessionId, workspaceId, fileName };
  });
  const contentType = input.contentType ?? contentTypeFor(fileName!);
  const room = artifactRoom(quota, usage);
  refused(room.refusal());
  const { maxBytes } = room;
  if (input.declaredBytes !== undefined) refused(room.refusal(input.declaredBytes));
  const artifactId = input.artifactId ?? newArtifactId();
  const key = `artifacts/${artifactId}/${randomUUID()}`;
  let stored;
  try {
    stored = await ctx.blobs.put(key, body, {
      contentType,
      maxBytes,
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    if (error instanceof BlobTooLargeError) refused(room.refusal(maxBytes + 1));
    throw error;
  }
  const createdAt = new Date().toISOString();
  let uploaded: Uploaded;
  try {
    uploaded = await ctx.store.tx(async (t): Promise<Uploaded> => {
      // The session first, then the quota, then the artifact (the module's lock order).
      let session: Session | undefined;
      if (sessionId !== null) session = await lockedSession(t, sessionId, access);
      // A harness's write repeated: the session's lock orders it after the first, whose version
      // it answers.
      const known = input.writeKey === undefined ? undefined : await t.artifactVersionByWriteKey(input.writeKey);
      if (known) {
        const row = await t.artifact(known.artifactId);
        if (row) return { artifact: artifactView(row), version: versionView(known), created: false };
      }
      // A shared file versions by its path (or, for text, its name): under the session's lock, so
      // two shares of one path make two versions of one file.
      const sharedAs =
        input.share === true && input.artifactId === undefined && sessionId !== null && input.audience === undefined
          ? await t.sharedArtifact(sessionId, input.path === undefined ? { name: name! } : { path: input.path })
          : undefined;
      const priorId = input.artifactId ?? sharedAs?.id;
      await t.lockArtifactQuota();
      for (const { total, usedBytes } of await artifactUsage(t, quota))
        if (usedBytes + stored.size > total.limitBytes)
          tooLarge(
            `${totalSubject(total)} may hold at most ${total.limitBytes} bytes; this file does not fit`,
            total.limitBytes,
          );
      let row: ArtifactRow;
      let version: ArtifactVersionRow;
      const provenance = {
        writeKey: input.writeKey ?? null,
        path: input.path ?? null,
        turnId: input.turnId ?? null,
        callId: input.callId ?? null,
      };
      if (priorId !== undefined) {
        const prior = await readableArtifact(t, priorId, access, { lock: true });
        version = {
          artifactId: prior.id,
          version: prior.latestVersion + 1,
          blobKey: key,
          size: stored.size,
          sha256: stored.sha256,
          contentType,
          source: input.source,
          createdAt,
          ...provenance,
        };
        await t.insertArtifactVersion(version, input.title);
        row = {
          ...prior,
          latestVersion: version.version,
          contentType: version.contentType,
          updatedAt: createdAt,
          ...(input.title === undefined ? {} : { title: input.title }),
        };
      } else {
        row = {
          id: artifactId,
          kind: "file",
          name: name!,
          contentType,
          sessionId,
          latestVersion: 1,
          labelsJson:
            input.labels === undefined || Object.keys(input.labels).length === 0
              ? null
              : JSON.stringify(input.labels),
          createdAt,
          updatedAt: createdAt,
          environmentId: null,
          workspaceId,
          audience: input.audience ?? null,
          title: input.title ?? null,
          role: roleOf(input.source, input.audience),
        };
        version = {
          artifactId,
          version: 1,
          blobKey: key,
          size: stored.size,
          sha256: stored.sha256,
          contentType,
          source: input.source,
          createdAt,
          ...provenance,
        };
        await t.insertArtifact(row, version);
      }
      if (session)
        await t.event(
          session.id,
          input.turnId ?? null,
          version.version === 1 ? "file.created" : "file.version_created",
          {
            artifactId: row.id,
            kind: "file",
            name: row.name,
            contentType: version.contentType,
            version: version.version,
            size: version.size,
            sha256: version.sha256,
            source: version.source,
            ...(row.audience === null ? {} : { audience: row.audience }),
            ...(row.role === null ? {} : { role: row.role }),
            ...(row.title === null ? {} : { title: row.title }),
            ...(version.path === null ? {} : { path: version.path }),
            ...(input.callId === undefined ? {} : { callId: input.callId }),
          },
        );
      return { artifact: artifactView(row), version: versionView(version), created: true };
    });
  } catch (error) {
    // Nothing references the object: it was garbage from the start.
    await discardBlobs(ctx, [key]);
    throw error;
  }
  // A repeated write stored nothing of its own: its object is garbage too.
  if (!uploaded.created) await discardBlobs(ctx, [key]);
  return uploaded;
}

/** The caller's artifacts: of one session, or of every session it reaches. */
export async function listArtifacts(
  ctx: TenantContext,
  filter: { sessionId?: string; role?: "input" | "output" },
  access: ArtifactAccess,
): Promise<{ artifacts: ArtifactView[] }> {
  return ctx.store.tx(async (t) => {
    if (filter.sessionId !== undefined) {
      await sessionOf(t, filter.sessionId, access);
      return { artifacts: (await t.listArtifacts({ sessionId: filter.sessionId, ...(filter.role === undefined ? {} : { role: filter.role }) })).map((row) => artifactView(row)) };
    }
    const rows = await t.listArtifacts(filter.role === undefined ? {} : { role: filter.role });
    if (access === undefined) return { artifacts: rows.map((row) => artifactView(row)) };
    const owned = new Map<string, boolean>();
    const reachable: ArtifactRow[] = [];
    for (const row of rows) {
      if (row.sessionId === null) continue;
      let ok = owned.get(row.sessionId);
      if (ok === undefined) {
        ok = await sessionOf(t, row.sessionId, access).then(
          () => true,
          () => false,
        );
        owned.set(row.sessionId, ok);
      }
      if (ok) reachable.push(row);
    }
    return { artifacts: reachable.map((row) => artifactView(row)) };
  });
}

/** One artifact with every version. */
export async function getArtifact(
  ctx: TenantContext,
  id: string,
  access: ArtifactAccess,
): Promise<ArtifactView> {
  return ctx.store.tx(async (t) => {
    const row = await readableArtifact(t, id, access);
    return artifactView(row, await t.artifactVersions(row.id));
  });
}

/** One version's row, for a download. */
export async function artifactContent(
  ctx: TenantContext,
  id: string,
  version: number | undefined,
  access: ArtifactAccess,
): Promise<{ artifact: ArtifactRow; version: ArtifactVersionRow }> {
  return ctx.store.tx(async (t) => {
    const artifact = await readableArtifact(t, id, access);
    return { artifact, version: await versionOf(t, artifact, version) };
  });
}

/** One version's row, its artifact and, for a folder, its manifest; a file is a 400. */
export async function folderContent(
  ctx: TenantContext,
  id: string,
  version: number | undefined,
  access: ArtifactAccess,
): Promise<{ artifact: ArtifactRow; version: ArtifactVersionRow; manifest: FolderManifest }> {
  const found = await artifactContent(ctx, id, version, access);
  if (found.artifact.kind !== "folder")
    fail(400, `Artifact ${found.artifact.id} is a file; download its content`);
  return { ...found, manifest: await readManifest(ctx.blobs, found.version) };
}

/**
 * Deletes the artifact and every version: its rows and, for a session's artifact, its
 * `file.deleted` event in one transaction, then its bytes. A folder's content-addressed
 * files go too, those no other version names, under the quota lock (`folders.ts`). An
 * Environment's disk artifact is refused: its own routes delete its versions.
 */
export async function deleteArtifact(
  ctx: TenantContext,
  id: string,
  access: ArtifactAccess,
): Promise<{ artifactId: string; deleted: true }> {
  const keys = await ctx.store.tx(async (t) => {
    const found = await readableArtifact(t, id, access);
    if (found.environmentId !== null)
      fail(409, `Artifact ${id} holds sandbox ${found.environmentId}'s disk versions: delete them with DELETE /v1/sessions/{id}/sandbox/versions/{version}, or delete the session.`);
    if (found.sessionId !== null) await lockedSession(t, found.sessionId, access);
    if (found.kind === "folder") await t.lockArtifactQuota();
    const row = await readableArtifact(t, id, access, { lock: true });
    const content = row.kind === "folder" ? await t.artifactContentShas({ artifactId: row.id }) : [];
    const keys = await queueBlobDeletions(t, await t.deleteArtifact(row.id));
    await collectContent(ctx.blobs, t, content);
    if (row.sessionId !== null)
      await t.event(row.sessionId, null, "file.deleted", { artifactId: row.id, name: row.name });
    return keys;
  });
  await drainDeletions(ctx, { keys });
  return { artifactId: id, deleted: true };
}
