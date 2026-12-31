/** Finds the Runtime of this computer: the desktop app's, or `nylorun serve`'s. */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { runtimeClient, type RuntimeAddress } from "@nylorun/core/runtime-api";
import { CliError } from "./errors.js";

const APP = "com.nylorun.app";
const START_MS = 30_000;

const addressFile = () => join(resolve(process.env.NYLORUN_LOCAL_HOME ?? join(homedir(), ".nylorun")), "runtime.json");

function running(): RuntimeAddress | undefined {
  if (!existsSync(addressFile())) return undefined;
  const { url, key, pid } = JSON.parse(readFileSync(addressFile(), "utf8")) as RuntimeAddress & { pid: number };
  try {
    process.kill(pid, 0);
  } catch (error) {
    // Another user's process, or one a sandbox hides, may still answer.
    if ((error as NodeJS.ErrnoException).code !== "EPERM") return undefined;
  }
  return { url, key };
}

async function find(err: (line: string) => void): Promise<RuntimeAddress> {
  const there = running();
  if (there) return there;
  // Only the app can read the secrets of the person, so it starts the Runtime. Its window stays closed.
  if (process.platform === "darwin" && spawnSync("open", ["-g", "-j", "-b", APP], { stdio: "ignore" }).status === 0) {
    err("Starting Nylorun");
    for (const since = Date.now(); Date.now() - since < START_MS; ) {
      const found = running();
      if (found) return found;
      await new Promise((next) => setTimeout(next, 250));
    }
  }
  throw new CliError("Nylorun isn't running. Open the Nylorun app, or run `nylorun serve` in another terminal.");
}

const codeOf = (error: unknown): string | undefined => {
  const { code, cause } = (error ?? {}) as { code?: string; cause?: unknown };
  return code ?? (cause ? codeOf(cause) : undefined);
};

/** The Runtime API, and `address` for a socket. */
export function connect(err: (line: string) => void) {
  let address: Promise<RuntimeAddress> | undefined;
  const client = runtimeClient(
    () => (address ??= find(err)),
    (input, init) =>
      fetch(input, init).catch((error: unknown) => {
        const code = codeOf(error);
        if (code === "EPERM" || code === "EACCES") throw new CliError("A sandbox keeps this command from reaching Nylorun at 127.0.0.1. Run it again with network access; the person may have to allow that.");
        if (code === "ECONNREFUSED") throw new CliError("Nylorun doesn't answer. Open the Nylorun app, or run `nylorun serve` in another terminal.");
        throw error;
      }),
  );
  return client;
}
