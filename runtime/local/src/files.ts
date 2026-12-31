/**
 * The files sessions keep, on disk: what an agent shares, long tool results, the files of the
 * agent folders, and the parts of a record too large for the log.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, open as openFile, readFile, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import type { ArtifactMeta, ParamsOf, ResultOf } from "@nylorun/core/harness-api";
import { HarnessApiError } from "@nylorun/core/harness-api";
import { LocalError } from "./settings.js";

export const sha256 = (bytes: Uint8Array | string): string => createHash("sha256").update(bytes).digest("hex");
type Begin = Exclude<Extract<ParamsOf<"artifact.write">, { op: "begin" }>, { kind: "folder" }>;

const TYPES: Record<string, string> = {
  csv: "text/csv", html: "text/html", jpeg: "image/jpeg", jpg: "image/jpeg", json: "application/json", md: "text/markdown",
  pdf: "application/pdf", png: "image/png", svg: "image/svg+xml", txt: "text/plain", webp: "image/webp", zip: "application/zip",
};
const typeOf = (name: string) => TYPES[name.slice(name.lastIndexOf(".") + 1).toLowerCase()] ?? "application/octet-stream";

export type Files = Awaited<ReturnType<typeof openFiles>>;

export async function openFiles(dir: string, maxBytes: number) {
  await mkdir(dir, { recursive: true });
  const uploads = new Map<string, { begin: Begin; owner: string; chunks: Buffer[]; received: number }>();

  /** Whole or absent, and on the disk before a record names it. */
  const write = async (name: string, bytes: Uint8Array | string) => {
    const partial = join(dir, `${name}.${randomUUID()}`);
    const file = await openFile(partial, "wx", 0o600);
    try {
      await file.writeFile(bytes);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(partial, join(dir, name));
  };
  const metaOf = async (artifactId: string): Promise<ArtifactMeta & { owner: string } | undefined> => {
    if (!/^[a-f0-9]{32}$/.test(artifactId)) return undefined;
    const text = await readFile(join(dir, `${artifactId}.json`), "utf8").catch(() => undefined);
    return text === undefined ? undefined : JSON.parse(text);
  };
  const strip = ({ owner: _, ...artifact }: ArtifactMeta & { owner: string }): ArtifactMeta => artifact;

  const store = async (owner: string, begin: Begin, bytes: Buffer): Promise<ResultOf<"artifact.write">> => {
    if (bytes.length > maxBytes) throw new HarnessApiError("limit_exceeded", `The file is larger than ${maxBytes} bytes`);
    const artifactId = begin.artifactId ?? sha256(`${owner}\n${begin.key}`).slice(0, 32);
    const before = await metaOf(artifactId);
    if (before && before.owner !== owner) throw new HarnessApiError("not_found", "No such file");
    const hash = sha256(bytes);
    if (before?.sha256 === hash) return { status: "written", artifact: strip(before), created: false };
    const name = begin.name ?? before?.name ?? "file";
    const version = (before?.version ?? 0) + 1;
    const artifact = {
      artifactId, kind: "file" as const, name, version, contentType: begin.contentType ?? typeOf(name),
      size: bytes.length, sha256: hash, tenantWide: false, owner,
    } as ArtifactMeta & { owner: string };
    await write(`${artifactId}.${version}`, bytes);
    await write(`${artifactId}.json`, JSON.stringify(artifact));
    return { status: "written", artifact: strip(artifact), created: true };
  };

  const open = async (artifactId: string, version?: number, owner?: string) => {
    const artifact = await metaOf(artifactId);
    if (!artifact || (owner !== undefined && artifact.owner !== owner)) throw new LocalError(404, "No such file");
    return { artifact: strip(artifact), bytes: await readFile(join(dir, `${artifactId}.${version ?? artifact.version}`)) };
  };

  return {
    open,
    /** Keeps `bytes` by their hash. */
    define: (hash: string, bytes: Uint8Array | string) => write(hash, bytes),
    /** Deletes files a session kept. */
    async remove(ids: readonly string[]): Promise<void> {
      const names = (await readdir(dir)).filter((name) => ids.some((id) => name.startsWith(`${id}.`)));
      await Promise.all(names.map((name) => rm(join(dir, name), { force: true })));
    },
    defined: (hash: string) => readFile(join(dir, hash.replace("sha256:", ""))),
    /** A harness's read of a file of session `owner`. */
    async read(owner: string, { artifactId, version, offset = 0, length }: ParamsOf<"artifact.read">): Promise<ResultOf<"artifact.read">> {
      const { artifact, bytes } = await open(artifactId, version, owner);
      const part = bytes.subarray(offset, length === undefined ? undefined : offset + length);
      return { artifact, offset, base64: part.toString("base64"), eof: offset + part.length >= bytes.length };
    },
    /** A harness's write of a file of session `owner`: whole, or in chunks. */
    async save(owner: string, params: ParamsOf<"artifact.write">): Promise<ResultOf<"artifact.write">> {
      if (params.op === "begin") {
        if ("kind" in params && params.kind === "folder") throw new HarnessApiError("invalid", "This Runtime keeps files, not folders. Share the files, or one archive of them");
        const begin = params as Begin;
        if (begin.base64 !== undefined) return store(owner, begin, Buffer.from(begin.base64, "base64"));
        const uploadId = randomUUID();
        uploads.set(uploadId, { begin, owner, chunks: [], received: 0 });
        return { status: "open", uploadId, maxBytes, received: 0 };
      }
      const upload = uploads.get(params.uploadId);
      if (params.op === "abort") return uploads.delete(params.uploadId), { status: "aborted" };
      if (!upload || upload.owner !== owner) throw new HarnessApiError("not_found", "No such upload");
      if (params.op === "commit") {
        uploads.delete(params.uploadId);
        return store(owner, upload.begin, Buffer.concat(upload.chunks));
      }
      const chunk = Buffer.from((params as { base64: string }).base64, "base64");
      upload.received += chunk.length;
      if (upload.received > maxBytes) throw new HarnessApiError("limit_exceeded", `The file is larger than ${maxBytes} bytes`);
      upload.chunks.push(chunk);
      return { status: "open", uploadId: params.uploadId, maxBytes, received: upload.received };
    },
  };
}
