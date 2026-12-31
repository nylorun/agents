/** This computer: its space, its limits and what a person changes of them. */
import { execFile } from "node:child_process";
import { totalmem } from "node:os";
import { join } from "node:path";
import type { Host, HostSettings } from "@nylorun/core/runtime-api";
import { machineProblem } from "./computer.js";
import type { Computers } from "./computers.js";
import type { Images } from "./images.js";
import { freeBytes, type Places } from "./places.js";
import { changeSettings, type Settings } from "./settings.js";

/** The space each path takes. One that isn't there takes none. */
const sizes = (paths: readonly string[]): Promise<number[]> =>
  new Promise((done) => {
    if (paths.length === 0) return done([]);
    execFile("du", ["-sk", ...paths], { maxBuffer: 8 * 1024 * 1024 }, (_error, stdout) => {
      const found = new Map(stdout.split("\n").filter(Boolean).map((line) => [line.slice(line.indexOf("\t") + 1), Number(line.slice(0, line.indexOf("\t"))) * 1024]));
      done(paths.map((path) => found.get(path) ?? 0));
    });
  });

export interface HostOptions {
  readonly version: string;
  readonly home: string;
  readonly settings: Settings;
  readonly computers: Computers;
  readonly images: Images;
  readonly places: Places;
}

export function openHost({ version, home, settings, computers, images, places }: HostOptions) {
  const get = async (): Promise<Host> => {
    const problem = machineProblem();
    const all = computers.list();
    const machines = join(process.env.MSB_HOME ?? join(home, "vm"), "sandboxes");
    const [used = 0, ...rest] = await sizes([home, ...all.flatMap(({ name, run }) => [join(machines, name), ...(run === undefined ? [] : [join(home, "runs", String(run), "work"), join(home, "runs", String(run), "before")])])]);
    const each: Record<string, number> = {};
    for (const { name, run } of all) each[name] = rest.splice(0, run === undefined ? 1 : 3).reduce((sum, size) => sum + size, 0);
    const here = await images.list().catch(() => []);
    const { computersAtOnce, keepDays, defaultModel } = settings;
    return {
      version,
      home,
      memoryBytes: totalmem(),
      settings: { computersAtOnce, keepDays, ...(defaultModel ? { defaultModel } : {}) },
      space: { used, left: freeBytes(home), needed: settings.freeBytes, computers: each, images: Object.fromEntries(here.filter(({ status }) => status === "ready" || status === "update").map(({ name, bytes }) => [name, bytes])) },
      ...(problem ? { problem } : {}),
    };
  };
  return {
    get,
    change(changes: HostSettings): Promise<Host> {
      changeSettings(home, settings, changes);
      places.next();
      return get();
    },
  };
}
export type HostState = ReturnType<typeof openHost>;
