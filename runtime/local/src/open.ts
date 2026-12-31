/** The Runtime of one person's computer, whole: what the app starts and `nylorun serve` runs. */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Machines, ComputerOptions, Machine } from "./computer.js";
import { openComputers } from "./computers.js";
import { openFiles } from "./files.js";
import { openFolders } from "./folders.js";
import { openHost } from "./host.js";
import type { Parts } from "./http.js";
import { openImages, type Images } from "./images.js";
import { startLog } from "./log-program.js";
import { openStore, type SessionLog } from "./log.js";
import { freeBytes, openPlaces } from "./places.js";
import { openProviders } from "./providers.js";
import { openRuns, resting, type Runs } from "./runs.js";
import { startRuntime } from "./runtime.js";
import type { Keys, Settings } from "./settings.js";

export interface LocalOptions {
  readonly home: string;
  readonly version: string;
  readonly keys: Keys;
  readonly settings: Settings;
  /** The program that keeps the log. */
  readonly program: string;
  /** The package that starts virtual machines. */
  readonly load: () => Promise<Machines>;
  /** In place of a virtual machine, for tests. */
  readonly machine?: (options: ComputerOptions) => Machine;
  readonly images?: Images;
}

export async function openLocal({ home, version, keys, settings, program, load, machine, images = openImages(load) }: LocalOptions) {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const log = await startLog(program, join(home, "log"));
  try {
    const files = await openFiles(join(home, "files"), settings.fileBytes);
    let runs: Runs | undefined;
    const ended = (session: SessionLog) => void runs?.rest(session).catch((error) => console.error(error));
    /** The computers of finished runs, still on for the person's next message. They give their places up when another has to wait. */
    const spare = new Set<Machine>();
    const makePlace = () => {
      for (const own of spare) own.idle(0);
      spare.clear();
    };
    const places = openPlaces(settings, () => freeBytes(home), makePlace);
    const computers = openComputers({ load, home, keys, settings, places, ...(machine ? { open: machine, remove: async () => undefined } : {}) });
    const runtime = await startRuntime({
      store: await openStore(log.url, log.key, files, ended),
      files,
      keys,
      settings,
      folder: join(home, "workspaces"),
      approvals: "ask",
      resting: resting(home),
      computer({ state, report }) {
        const own = computers.machineOf(state.machine!, report);
        return {
          ...own,
          hold() {
            spare.delete(own);
            own.hold();
          },
          idle() {
            own.idle();
            if (!state.by) spare.add(own);
            if (places.waiting()) makePlace();
          },
        };
      },
    });
    const folders = openFolders(home, keys);
    runs = openRuns(runtime, { home, settings, keys, files, images, computers, folders });
    const parts: Parts = { computers, folders, runs, images, providers: openProviders(keys), host: openHost({ version, home, settings, computers, images, places }) };
    return {
      ...parts,
      runtime,
      /** The log program ended by itself: nothing more can be saved. */
      lost: log.ended,
      async close() {
        await runtime.stop();
        await runs!.close();
        await computers.close();
        await log.stop();
      },
    };
  } catch (error) {
    await log.stop();
    throw error;
  }
}
export type Local = Awaited<ReturnType<typeof openLocal>>;
