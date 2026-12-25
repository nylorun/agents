/** The files a prompt names, as a model call reads them. Each Runtime resolves them its own way. */
import type { JsonValue } from "@nylorun/core/define";

/** A file a prompt names, with its bytes. */
export interface ResolvedFile {
  readonly name: string;
  /** The version's media type, as stored. */
  readonly mediaType: string;
  readonly bytes: Uint8Array;
}

/** Why a file cannot go to the model: the message is the outcome's, so it names no secret. */
export class FileUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FileUnavailableError";
  }
}

/** Resolves a media part's reference to the file's bytes, or throws `FileUnavailableError`. */
export type FileResolver = (reference: JsonValue) => Promise<ResolvedFile>;
