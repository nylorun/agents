/**
 * Where the local Runtime keeps things, the keys it was given and the limits it runs with. Every
 * limit is a setting: `~/.nylorun/settings.json` changes it, and what it leaves out keeps its default.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { parseEnv } from "node:util";
import { z } from "zod";
import type { Need } from "@nylorun/core/runtime-api";

const positive = z.number().int().positive();
const GIB = 1024 ** 3;
/** A computer gets 4 GB by default, and this one keeps 4 GB for itself: 3 of them on 16 GB. */
const computersFor = (memory: number): number => Math.min(8, Math.max(1, Math.round((memory / GIB - 4) / 4)));

export const SettingsSchema = z.strictObject({
  /** The image of an agent whose environment.json names none. */
  defaultImage: z.string().min(1).default("ghcr.io/nylorun/computer-core:1"),
  /** The size of a computer whose environment.json names none. */
  cpus: positive.default(2),
  memory: z.string().default("4GiB"),
  /** How long starting a computer, its image download included, may take. */
  startTimeoutMs: positive.default(30 * 60_000),
  /** How long environment.json's setup script may take. */
  setupTimeoutMs: positive.default(10 * 60_000),
  /** A computer nothing has used for this long stops; the next command starts it again. */
  idleStopMs: positive.default(60_000),
  /** The same while a person's own agent does the work: it thinks between commands, and a stop ends its programs. */
  agentIdleStopMs: positive.default(10 * 60_000),
  /** Computers that run at once; others wait in the queue. */
  computersAtOnce: positive.default(computersFor(totalmem())),
  /** Days to keep the computer of a run that has ended. Its result, files and changes stay. */
  keepDays: positive.default(7),
  /** The model of a task that names none, as `<provider>/<model>`. */
  defaultModel: z.string().min(1).optional(),
  /** The free space this computer keeps: with less, new computers wait. */
  freeBytes: z.number().int().nonnegative().default(5 * GIB),
  /** Turns that run at once; others wait. */
  maxRuns: positive.default(8),
  /** The largest file a session keeps, in bytes. */
  fileBytes: positive.default(100 * 1024 * 1024),
});
/** One object for as long as the Runtime runs, so a change reaches everyone who holds it. */
export type Settings = z.infer<typeof SettingsSchema> & { /** The sites a person allows each secret, by its name. */ secretHosts?: Readonly<Record<string, readonly string[]>> };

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

/** Saves `changes` over what the file has, and in `settings`. */
export function changeSettings(home: string, settings: Settings, changes: Partial<z.infer<typeof SettingsSchema>>): void {
  const path = join(home, "settings.json");
  const next = { ...JSON.parse(textOf(path) ?? "{}"), ...changes };
  SettingsSchema.parse(next);
  writeWhole(path, `${JSON.stringify(next, null, 2)}\n`);
  Object.assign(settings, changes);
}

/** Replaces a file whole, readable by this person alone. */
export function writeWhole(path: string, text: string): void {
  const partial = `${path}.${process.pid}`;
  writeFileSync(partial, text, { mode: 0o600 });
  renameSync(partial, path);
}

/** The keys by variable name. One object for as long as the Runtime runs: a changed key is the next call's. */
export type Keys = Readonly<Record<string, string | undefined>>;

/** Secrets as the app hands them over: a value, and the sites it may go to. */
export const SecretsSchema = z.record(z.string(), z.strictObject({ value: z.string(), hosts: z.array(z.string().min(1)).optional() }));

/** Puts `secrets` in place of those that `keys` and `settings` hold. */
export function handOver(secrets: z.infer<typeof SecretsSchema>, keys: Keys, settings: Settings): void {
  const held = keys as Record<string, string | undefined>;
  for (const name of Object.keys(held)) if (!(name in secrets)) delete held[name];
  for (const [name, { value }] of Object.entries(secrets)) held[name] = value;
  settings.secretHosts = Object.fromEntries(Object.entries(secrets).flatMap(([name, { hosts }]) => (hosts?.length ? [[name, hosts]] : [])));
}

/** Where secret `name` may go: where the person said, whatever the folder that uses it asks. */
export const hostsOf = (settings: Settings, name: string, asked: readonly string[]): readonly string[] => settings.secretHosts?.[name] ?? asked;

/** The keys agents use: the process's variables, then those of each `.env` file, the first found winning. */
export function readKeys(files: readonly string[], env: NodeJS.ProcessEnv = process.env): Keys {
  return Object.assign({}, ...files.toReversed().map((path) => parseEnv(textOf(path) ?? "")), env);
}

/** An error with the HTTP status the API answers it with. */
export class LocalError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    message: string,
    readonly needs?: readonly Need[],
  ) {
    super(message);
  }
}
