/** How many computers run at once. The rest wait here, first come, first served. */
import { statfsSync } from "node:fs";
import { ComputerError, type Place } from "./computer.js";
import type { Settings } from "./settings.js";

const SPACE_CHECK_MS = 5_000;

export const freeBytes = (folder: string): number => {
  const { bavail, bsize } = statfsSync(folder);
  return bavail * bsize;
};

/** `most` computers at once, and none new while this computer is low on space. */
export function openPlaces(settings: Settings, left: () => number, changed: () => void = () => undefined) {
  interface Asked {
    go(): void;
    gone(error: Error): void;
  }
  const waiting: Asked[] = [];
  const held = new Set<Asked>();
  let timer: NodeJS.Timeout | undefined;

  const next = () => {
    clearTimeout(timer);
    while (waiting.length > 0 && held.size < settings.computersAtOnce) {
      if (left() < settings.freeBytes) {
        timer = setTimeout(next, SPACE_CHECK_MS).unref();
        return;
      }
      const asked = waiting.shift()!;
      held.add(asked);
      asked.go();
    }
  };

  return {
    waiting: () => waiting.length > 0,
    next,
    ask(): Place {
      let asked!: Asked;
      const ready = new Promise<void>((go, gone) => (asked = { go, gone }));
      waiting.push(asked);
      next();
      if (waiting.includes(asked)) changed();
      return {
        ready,
        leave() {
          const at = waiting.indexOf(asked);
          if (at >= 0) {
            waiting.splice(at, 1);
            asked.gone(new ComputerError("It was stopped before its turn came"));
          } else if (held.delete(asked)) next();
        },
      };
    },
  };
}
export type Places = ReturnType<typeof openPlaces>;
