/**
 * Where the local Runtime keeps things and the limits it runs with. Every limit is a setting:
 * `~/.nylorun/settings.json` changes it, and what it leaves out keeps its default.
 */
import { mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseEnv } from "node:util";
import { z } from "zod";

const positive = z.number().int().positive();
export const SettingsSchema = z.strictObject({
  /** The image of an agent whose environment.json names none. */
  defaultImage: z.string().min(1).default("ghcr.io/nylorun/computer-core:1"),
  /** The size of a computer whose environment.json names none. */
  cpus: positive.default(2),
  memory: z.string().default("2GiB"),
  /** How long starting a computer, its image download included, may take. */
  startTimeoutMs: positive.default(30 * 60_000),
  /** How long environment.json's setup script may take. */
  setupTimeoutMs: positive.default(10 * 60_000),
  /** A computer no turn has used for this long stops; the next turn starts it again. */
  idleStopMs: positive.default(15 * 60_000),
  /** Turns that run at once; others wait. */
  maxRuns: positive.default(8),
  /** The largest file a session keeps, in bytes. */
  fileBytes: positive.default(100 * 1024 * 1024),
});
export type Settings = z.infer<typeof SettingsSchema>;

/** The folder every local Runtime of this person shares: images, downloads and settings. */
export function homeOf(env: NodeJS.ProcessEnv = process.env): string {
  const home = resolve(env.NYLORUN_LOCAL_HOME ?? join(homedir(), ".nylorun"));
  mkdirSync(home, { recursive: true, mode: 0o700 });
  return home;
}

const textOf = (path: string): string | undefined => {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
};

export function readSettings(home: string): Settings {
  const path = join(home, "settings.json");
  const parsed = SettingsSchema.safeParse(JSON.parse(textOf(path) ?? "{}"));
  if (!parsed.success) throw new Error(`${path}: ${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

export type Keys = Readonly<Record<string, string | undefined>>;

/** The keys agents use: the process's variables, then those of each `.env` file, the first found winning. */
export function readKeys(files: readonly string[], env: NodeJS.ProcessEnv = process.env): Keys {
  return Object.assign({}, ...files.toReversed().map((path) => parseEnv(textOf(path) ?? "")), env);
}

/** An error with the HTTP status the API answers it with. */
export class LocalError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}
