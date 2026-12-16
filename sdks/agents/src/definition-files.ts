/**
 * Definition files: `client.definitionFiles`. A definition names the files it needs by the
 * SHA-256 of their bytes (a skill's folder, `SkillManifest.files`); the Runtime holds each one
 * once, uploaded with `PUT /v1/definition-files/sha256:<hex>`, and refuses a manifest naming a file it
 * does not hold (`400 definition_files_missing`). `agents.publish` uploads them itself.
 */
import {
  isDefinitionFileHash,
  type DefinitionFileView,
} from "@nylorun/core/contracts";
import type { SkillFileSource } from "@nylorun/core/define";
import { RuntimeError, type Transport } from "./http.js";

/** `sha256:<hex>` of `bytes`. */
export async function definitionFileHash(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes as BufferSource));
  return `sha256:${[...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

function pathOf(sha256: string): string {
  if (!isDefinitionFileHash(sha256))
    throw new TypeError(`${sha256} is not a definition file's hash: sha256:<64 lowercase hex>`);
  return `/v1/definition-files/${sha256}`;
}

export class DefinitionFilesClient {
  constructor(private readonly transport: Transport) {}

  /** Whether the Runtime holds the file `sha256` (`sha256:<hex>`) names. */
  async has(sha256: string, options: { signal?: AbortSignal } = {}): Promise<boolean> {
    try {
      await this.transport.request(pathOf(sha256), {
        method: "HEAD",
        ...(options.signal ? { signal: options.signal } : {}),
      });
      return true;
    } catch (error) {
      if (error instanceof RuntimeError && error.status === 404) return false;
      throw error;
    }
  }

  /**
   * Uploads one file, at most the Tenant's skill limit (2 GiB by default). The Runtime checks its
   * bytes hash to `sha256` (default: their hash) and keeps a file it already holds as it is.
   */
  async upload(
    bytes: Uint8Array,
    options: { sha256?: string; signal?: AbortSignal } = {},
  ): Promise<DefinitionFileView> {
    const response = await this.transport.request(pathOf(options.sha256 ?? (await definitionFileHash(bytes))), {
      method: "PUT",
      body: bytes as BodyInit,
      headers: { "content-type": "application/octet-stream" },
      ...(options.signal ? { signal: options.signal } : {}),
    });
    return (await response.json()) as DefinitionFileView;
  }

  /**
   * Uploads one file from a stream, so a large file never sits in memory. `sha256` is
   * required: the bytes aren't read before they are sent. The Runtime refuses a body with another
   * hash and stores nothing.
   */
  async uploadStream(
    stream: ReadableStream<Uint8Array>,
    options: { sha256: string; signal?: AbortSignal },
  ): Promise<DefinitionFileView> {
    const response = await this.transport.request(pathOf(options.sha256), {
      method: "PUT",
      body: stream as BodyInit,
      headers: { "content-type": "application/octet-stream" },
      // Node's fetch sends a stream body only half-duplex.
      duplex: "half",
      ...(options.signal ? { signal: options.signal } : {}),
    } as RequestInit);
    return (await response.json()) as DefinitionFileView;
  }

  /**
   * Uploads each of `files` the Runtime does not hold yet: from its `stream()` when the source has
   * one, else from `read()`.
   */
  async ensure(
    files: ReadonlyMap<string, SkillFileSource>,
    options: { signal?: AbortSignal } = {},
  ): Promise<void> {
    for (const [sha256, source] of files) {
      if (await this.has(sha256, options)) continue;
      if (!source.stream) {
        await this.upload(await source.read(), { sha256, ...options });
        continue;
      }
      try {
        await this.uploadStream(source.stream(), { sha256, ...options });
      } catch (error) {
        // The transport doesn't resend a stream: once more with a new one after an expired token
        // or a protocol check, which the transport has handled for the next request.
        if (!(error instanceof RuntimeError) || (error.status !== 401 && error.status !== 426)) throw error;
        await this.uploadStream(source.stream(), { sha256, ...options });
      }
    }
  }
}
