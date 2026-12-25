/** Starts `nylorun-log`, the program that keeps the log (s2-lite on a folder). */
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { LOG_PROGRAMS, LOG_VERSION } from "./log-release.js";

/** The program for this computer: `NYLORUN_LOG_PROGRAM`, else the pinned release, downloaded once. */
export async function logProgram(home: string, say: (line: string) => void): Promise<string> {
  if (process.env.NYLORUN_LOG_PROGRAM) return process.env.NYLORUN_LOG_PROGRAM;
  const path = join(home, "bin", `nylorun-log-${LOG_VERSION}`);
  if (existsSync(path)) return path;
  const target = `${process.platform}-${process.arch}`;
  const sha256 = LOG_PROGRAMS[target];
  if (!sha256) throw new Error(`The local Runtime does not run on ${target} yet`);
  say("Downloading the event log (once)");
  const answer = await fetch(`https://github.com/nylorun/agents/releases/download/nylorun-log-${LOG_VERSION}/nylorun-log-${target}`);
  if (!answer.ok) throw new Error(`The event log could not be downloaded: ${answer.status}`);
  const bytes = Buffer.from(await answer.arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) throw new Error("The downloaded event log is not the released one");
  mkdirSync(dirname(path), { recursive: true });
  const partial = `${path}.${randomUUID()}`;
  writeFileSync(partial, bytes);
  chmodSync(partial, 0o755);
  renameSync(partial, path);
  return path;
}

/** Runs the log over `folder`. It ends when this process does. */
export async function startLog(program: string, folder: string) {
  const key = randomBytes(32).toString("hex");
  // In a group of its own: Ctrl-C reaches this process, which saves its last events before the log ends.
  const child = spawn(program, [folder], { env: { NYLORUN_LOG_KEY: key }, detached: true, stdio: ["pipe", "pipe", "pipe"] });
  let errors = "";
  child.stderr.on("data", (chunk) => (errors = (errors + chunk).slice(-4000)));
  const ended = new Promise<number | null>((resolve, reject) => child.on("error", reject).on("close", resolve));
  ended.catch(() => undefined);
  const port = await Promise.race([
    new Promise<number>((resolve) => createInterface({ input: child.stdout }).once("line", (line) => resolve((JSON.parse(line) as { port: number }).port))),
    ended.then((code) => Promise.reject(new Error(`The event log stopped (${code}): ${errors.trim() || "no reason given"}`))),
  ]);
  return {
    url: `http://127.0.0.1:${port}`,
    key,
    ended,
    async stop() {
      child.stdin.end();
      await ended.catch(() => undefined);
    },
  };
}
