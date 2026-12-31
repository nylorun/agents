/** Every computer of the person: those of runs, and those they or a script made. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Computer } from "@nylorun/core/runtime-api";
import type { AgentEnvironment } from "@nylorun/core/folder";
import { openComputer, type ComputerOptions, type Machine, type Machines } from "./computer.js";
import { referenceOf } from "./images.js";
import type { Places } from "./places.js";
import { LocalError, writeWhole, type Keys, type Settings } from "./settings.js";

/** What is kept of a computer between two starts of the Runtime. */
interface Kept {
  readonly name: string;
  readonly by: string;
  readonly run?: number;
  readonly doing?: string;
  readonly environment: AgentEnvironment;
  readonly idleStop: number;
  readonly createdAt: string;
  readonly startedAt?: string;
  readonly problem?: string;
  /** The folder of this computer that is its `/workspace`. */
  readonly folder?: string;
  /** Its machine was made before. */
  readonly known: boolean;
}
export interface MakeComputer {
  readonly name?: string;
  readonly by?: string;
  readonly run?: number;
  readonly doing?: string;
  readonly environment?: AgentEnvironment;
  readonly idleStop?: number;
  /** The folder of this computer that is its `/workspace`. */
  readonly folder?: string;
}

export interface ComputersOptions {
  readonly load: () => Promise<Machines>;
  readonly home: string;
  readonly keys: Keys;
  readonly settings: Settings;
  readonly places: Places;
  readonly open?: (options: ComputerOptions) => Machine;
  /** Deletes a machine's disk. */
  readonly remove?: (name: string) => Promise<void>;
  /** Hears that the state of a run's computer changed. */
  readonly changed?: (run: number) => void;
}

export type Computers = ReturnType<typeof openComputers>;
export function openComputers({ load, home, keys, settings, places, changed, ...options }: ComputersOptions) {
  const path = join(home, "computers.json");
  const kept = new Map<string, Kept>((existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Kept[]) : []).map((each) => [each.name, each]));
  const machines = new Map<string, Machine>();
  const reports = new Map<string, ComputerOptions["report"]>();
  /** Computers that are on, or on their way. The others have stopped. */
  const states = new Map<string, "queued" | "starting" | "running">();
  const open = options.open ?? ((given: ComputerOptions) => openComputer(load, given));
  const remove = options.remove ?? (async (name: string) => (await load()).Sandbox.remove(name));

  const save = () => writeWhole(path, JSON.stringify([...kept.values()]));
  const change = (name: string, changes: Partial<Kept>) => {
    const before = kept.get(name);
    if (!before) return;
    kept.set(name, { ...before, ...changes });
    save();
  };
  const move = (name: string, state?: "queued" | "starting" | "running") => {
    if (state) states.set(name, state);
    else states.delete(name);
    const run = kept.get(name)?.run;
    if (run !== undefined) changed?.(run);
  };
  const find = (name: string): Kept => {
    const computer = kept.get(name);
    if (!computer) throw new LocalError(404, `No computer ${name}`);
    return computer;
  };
  const view = ({ known: _known, folder: _folder, ...computer }: Kept): Computer => ({ ...computer, status: states.get(computer.name) ?? "stopped" });

  const machineOf = (name: string, report?: ComputerOptions["report"]): Machine => {
    if (report) reports.set(name, report);
    const held = machines.get(name);
    if (held) return held;
    const { environment, known, idleStop, run, folder } = find(name);
    const machine = open({
      name,
      environment,
      ...(run === undefined ? {} : { session: String(run) }),
      ...(folder ? { folder } : {}),
      ports: [],
      known,
      keys,
      settings,
      idleMs: idleStop * 1000,
      report(event) {
        if (event.type === "computer.started") {
          change(name, { known: true, startedAt: new Date().toISOString(), problem: undefined });
          move(name, "running");
        }
        reports.get(name)?.(event);
      },
      place() {
        const place = places.ask();
        // Only one that has to wait is queued, so nobody sees the word for a moment.
        move(name, places.waiting() ? "queued" : "starting");
        void place.ready.then(
          () => states.get(name) === "queued" && move(name, "starting"),
          () => undefined,
        );
        return { ready: place.ready, leave: () => (place.leave(), move(name)) };
      },
      stopped: () => move(name),
    });
    machines.set(name, machine);
    return machine;
  };

  return {
    list: (): Computer[] => [...kept.values()].map(view).sort((a, b) => (b.startedAt ?? b.createdAt).localeCompare(a.startedAt ?? a.createdAt)),
    find: (name: string): Computer => view(find(name)),
    has: (name: string) => kept.has(name),
    machineOf,
    make({ name: given, by = "You", run, doing, environment = {}, idleStop, folder }: MakeComputer): Computer {
      if (run === undefined && /^\d+$/.test(given ?? "")) throw new LocalError(400, "A computer's name can't be a number: that is how a run is called");
      let name = given;
      if (name === undefined) for (let n = 1; name === undefined; n += 1) if (!kept.has(`computer-${n}`)) name = `computer-${n}`;
      if (kept.has(name!)) throw new LocalError(409, `There is a computer ${name} already`);
      const { image, ...rest } = environment;
      kept.set(name!, {
        name: name!,
        by,
        ...(run === undefined ? {} : { run }),
        ...(doing ? { doing } : {}),
        environment: { image: referenceOf(image ?? settings.defaultImage), ...rest, resources: { cpus: settings.cpus, memory: settings.memory, ...rest.resources } },
        idleStop: idleStop ?? Math.round((by === "You" ? settings.idleStopMs : settings.agentIdleStopMs) / 1000),
        createdAt: new Date().toISOString(),
        ...(folder ? { folder } : {}),
        known: false,
      });
      save();
      return view(find(name!));
    },
    /** Starts it in the background. What goes wrong shows in the list. */
    start(name: string): Computer {
      void machineOf(name)
        .start()
        .catch((error: Error) => states.has(name) || change(name, { problem: error.message }));
      return view(find(name));
    },
    /** Says on the list what a person or a script does on it. */
    did(name: string, doing: string) {
      if (find(name).run === undefined) change(name, { doing: doing.slice(0, 200) });
    },
    async stop(name: string): Promise<Computer> {
      find(name);
      await machines.get(name)?.stop();
      return view(find(name));
    },
    async delete(name: string): Promise<void> {
      const { known } = find(name);
      await machines.get(name)?.stop();
      if (known) await remove(name);
      machines.delete(name);
      reports.delete(name);
      kept.delete(name);
      save();
    },
    async close(): Promise<void> {
      await Promise.allSettled([...machines.values()].map((machine) => machine.stop()));
    },
  };
}
