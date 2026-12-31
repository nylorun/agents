/** Runs: one try at a task each, on a fresh computer, with a copy of what it works on. */
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { CHANGES_FILE, type FinishRun, type Need, type Run, type StartRun } from "@nylorun/core/runtime-api";
import { loadAgent, type LocalAgent } from "./agent.js";
import type { Computers } from "./computers.js";
import type { Machine } from "./computer.js";
import type { Files } from "./files.js";
import type { Folders } from "./folders.js";
import { IMAGES, referenceOf, type Images } from "./images.js";
import { answerOf, type SessionLog } from "./log.js";
import { modelOf } from "./model.js";
import { applyChanges, changedFiles, changesOf, clearCopies, copyResources, labelOf, saveChanges } from "./resources.js";
import type { Runtime } from "./runtime.js";
import { LocalError, writeWhole, type Keys, type Settings } from "./settings.js";

const OWN = "Nylorun";
const CLEAR_EVERY_MS = 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
/** A person's own agent reads the task here, with its skills. */
const TASK_COPY = ".task";
/** What a run's record keeps of a command's output, from its end. */
const OUTPUT_CHARS = 64 * 1024;

export interface RunsOptions {
  readonly home: string;
  readonly settings: Settings;
  readonly keys: Keys;
  readonly files: Files;
  readonly images: Pick<Images, "has">;
  readonly computers: Computers;
  readonly folders: Folders;
}

/** Whether the run has ended, so its record isn't read when the Runtime starts. */
export const resting = (home: string) => (id: string): boolean => existsSync(join(home, "runs", id, "run.json"));

/** The first line of an answer, or what an answer in JSON says of itself. */
export function resultOf(answer: string | undefined): string | undefined {
  if (!answer) return undefined;
  let words = answer;
  try {
    const { summary, result, verdict } = JSON.parse(answer) as Record<string, unknown>;
    words = String(summary ?? result ?? verdict ?? answer);
  } catch {
    // Most answers are not JSON.
  }
  const line = words.split("\n").map((each) => each.replaceAll(/^[#>\s*-]+|[*_`]/g, "").trim()).find(Boolean);
  return line && line.length > 200 ? `${line.slice(0, 199)}…` : line;
}

export type Runs = ReturnType<typeof openRuns>;
export function openRuns(runtime: Runtime, { home, settings, keys, files, images, computers, folders }: RunsOptions) {
  const root = join(home, "runs");
  mkdirSync(root, { recursive: true });
  const folderOf = (id: string) => join(root, id);
  /** Runs that have ended, as the list shows them. */
  const ended = new Map<string, Run>();
  for (const id of runtime.ids()) if (resting(home)(id)) ended.set(id, JSON.parse(readFileSync(join(folderOf(id), "run.json"), "utf8")));
  /** Work on the files of one run, one after the other. */
  const work = new Map<string, Promise<unknown>>();
  const inTurn = <T>(id: string, next: () => Promise<T>): Promise<T> => {
    const mine = (work.get(id) ?? Promise.resolve()).then(next, next);
    const settled: Promise<void> = mine.then(() => undefined, () => undefined).then(() => void (work.get(id) === settled && work.delete(id)));
    work.set(id, settled);
    return mine;
  };

  const view = (log: SessionLog): Run => {
    const { state: s, id } = log;
    const computer = s.machine!;
    const open = runtime.running(log) || s.turn !== undefined;
    const status = s.asks.length > 0 ? "waiting" : open ? (computers.has(computer) && computers.find(computer).status === "queued" ? "queued" : "running") : s.last?.status === "completed" ? "completed" : "failed";
    const result = open ? undefined : s.last?.status === "cancelled" ? "Stopped" : (resultOf(s.last?.error) ?? resultOf(s.by ? s.said : answerOf(log)));
    return {
      id: Number(id),
      task: s.task!,
      ...(s.description ? { description: s.description } : {}),
      by: s.by ?? OWN,
      status,
      ...(result ? { result } : {}),
      ...(open && s.doing ? { doing: s.doing } : {}),
      resources: s.resources ?? [],
      computer,
      ...(s.cleared ? { cleared: true } : {}),
      environment: s.environment,
      plugins: s.plugins ?? [],
      ...(s.by ? {} : { model: s.model }),
      asks: s.asks,
      files: s.files,
      ...(s.changed === undefined ? {} : { changed: s.changed }),
      ...(s.appliedAt ? { appliedAt: s.appliedAt } : {}),
      createdAt: s.createdAt,
      ...(open || !s.last ? {} : { endedAt: s.last.at }),
    };
  };
  const idle = (log: SessionLog) => !runtime.running(log) && !log.state.turn;
  const copiesOf = ({ state: s }: SessionLog) => s.copies ?? [];

  /** Once a turn has ended: what it changed is kept, and then the run rests. */
  const rest = (log: SessionLog) =>
    inTurn(log.id, async () => {
      if (!log.state.cleared) {
        await saveChanges(folderOf(log.id), copiesOf(log));
        const count = changedFiles(changesOf(folderOf(log.id), copiesOf(log))).length;
        if (count !== (log.state.changed ?? -1)) await log.append({ type: "changes.saved", files: count });
      }
      if (!idle(log) || !runtime.ids().includes(log.id)) return;
      const run = view(log);
      ended.set(log.id, run);
      writeWhole(join(folderOf(log.id), "run.json"), JSON.stringify(run));
    });

  const needsOf = async ({ environment, secrets, model: own }: LocalAgent, { by, model }: Pick<StartRun, "by" | "model"> = {}): Promise<Need[]> => {
    const needs: Need[] = [];
    const reference = referenceOf(environment.image ?? settings.defaultImage);
    const image = IMAGES.find((each) => each.reference === reference);
    if (image && !(await images.has(reference))) needs.push({ image: image.name, bytes: image.bytes });
    // The headers of MCP servers are for Nylorun's agent: another brings its own tools.
    for (const { secret, hosts, plugin, onComputer } of secrets) if (!keys[secret] && (onComputer || !by)) needs.push({ secret, hosts, ...(plugin ? { plugin } : {}) });
    if (!by) {
      const name = model ?? own ?? settings.defaultModel ?? keys.NYLORUN_MODEL;
      try {
        modelOf(name ?? "", keys);
      } catch (error) {
        if (!(error instanceof LocalError)) throw error;
        needs.push({ model: name ?? null });
      }
    }
    return needs;
  };
  const wordsFor = (need: Need) => ("image" in need ? `the ${need.image} image` : "secret" in need ? `the secret ${need.secret}` : need.model ? `a key for ${need.model}` : "a model");

  const next = (): string => {
    const last = join(root, "last");
    const id = Math.max(existsSync(last) ? Number(readFileSync(last, "utf8")) : 0, ...readdirSync(root).map(Number).filter(Number.isInteger)) + 1;
    writeWhole(last, String(id));
    return String(id);
  };
  const open = (id: string | number) => {
    if (!/^\d+$/.test(String(id)) || !runtime.ids().includes(String(id))) throw new LocalError(404, `There is no run ${id}`);
    return runtime.open(String(id));
  };
  const working = (log: SessionLog) => {
    if (!log.state.by) throw new LocalError(409, "Nylorun's own agent does this run");
    if (!log.state.turn) throw new LocalError(409, `Run ${log.id} has ended. Start a new one: nylorun run ${log.state.task}`);
  };

  const runs = {
    needsOf,
    async needsOfTask(name: string): Promise<Need[]> {
      return loadAgent(folders.tasks.folder(name)).then((agent) => needsOf(agent), (error) => (error instanceof LocalError ? [] : Promise.reject(error)));
    },
    list: (): Run[] =>
      runtime.ids()
        .flatMap((id) => {
          const log = runtime.held(id);
          return log ? [view(log)] : ended.has(id) ? [ended.get(id)!] : [];
        })
        .sort((a, b) => b.id - a.id),
    get: async (id: string | number) => view(await open(id)),
    open,

    async start({ task, resources = [], by, message, model }: StartRun): Promise<Run> {
      const source = folders.tasks.folder(task);
      const agent = await loadAgent(source);
      const needs = await needsOf(agent, { ...(by ? { by } : {}), ...(model ? { model } : {}) });
      if (needs.length > 0) throw new LocalError(409, `${task} can't run yet. It needs ${needs.map(wordsFor).join(", ")}`, needs);
      const id = next();
      const folder = folderOf(id);
      let machine = `${task.slice(0, 50)}-${id}`;
      while (computers.has(machine)) machine += "-run";
      try {
        const copies = await copyResources(resources, folder);
        const workspace = join(folder, "work");
        if (by) cpSync(source, join(workspace, TASK_COPY), { recursive: true, filter: (path) => !/[\\/](\.git|node_modules|\.env[^\\/]*)$/.test(path) });
        computers.make({ name: machine, by: by ?? OWN, run: Number(id), ...(agent.description ? { doing: agent.description } : {}), environment: agent.environment, idleStop: Math.round((by ? settings.agentIdleStopMs : settings.idleStopMs) / 1000), folder: workspace });
        const places = copies.map((name) => `/workspace/${name}`);
        const log = await runtime.create({
          id,
          folder: source,
          workspace,
          message: `Run ${task}${resources.length > 0 ? ` on ${resources.map(labelOf).join(" and ")}` : ""}.${message ? `\n\n${message}` : ""}`,
          ...(places.length > 0 ? { note: `You work on a copy, in ${places.join(" and ")}. The person sees what you change there and decides whether to keep it.` } : {}),
          ...(model ? { model } : {}),
          run: { task, ...(agent.description ? { description: agent.description } : {}), ...(by ? { by } : {}), plugins: folders.tasks.pluginsOf(source), resources, copies, machine },
        });
        return view(log);
      } catch (error) {
        if (computers.has(machine)) await computers.delete(machine).catch(() => undefined);
        rmSync(folder, { recursive: true, force: true });
        throw error;
      }
    },
    async message(id: string, text: string): Promise<Run> {
      const log = await open(id);
      if (log.state.by) throw new LocalError(409, `This run's chat is in ${log.state.by}`);
      if (log.state.cleared) throw new LocalError(409, "The computer of this run was deleted. Run the task again");
      await runtime.message(log, text);
      // Its record is read again when the Runtime starts.
      await inTurn(id, async () => idle(log) || rmSync(join(folderOf(id), "run.json"), { force: true }));
      return view(log);
    },
    async answer(id: string, effectId: string, approved: boolean, always?: boolean): Promise<Run> {
      const log = await open(id);
      await runtime.answer(log, effectId, approved, always);
      return view(log);
    },
    async stop(id: string | number): Promise<Run> {
      const log = await open(id);
      await runtime.cancel(log);
      return view(log);
    },
    /** The end of a run a person's own agent did. */
    async finish(id: string, { result, failed = false, files: kept = [] }: FinishRun): Promise<Run> {
      const log = await open(id);
      working(log);
      const machine = runtime.computerOf(id);
      const shared = [];
      for (const path of kept) {
        const bytes = await machine.readBytes(path, settings.fileBytes);
        if (!bytes) throw new LocalError(400, `There is no file ${path} on the computer of run ${id}`);
        const { artifact } = (await files.save(id, { op: "begin", key: path, name: path.split("/").at(-1)!, base64: Buffer.from(bytes).toString("base64") } as never)) as { artifact: { artifactId: string; name: string; contentType: string; size: number } };
        shared.push({ fileId: artifact.artifactId, name: artifact.name, contentType: artifact.contentType, size: artifact.size });
      }
      if (shared.length > 0) await (await call(log, "share_file", { paths: kept }))({ files: shared });
      working(log);
      const turnId = log.state.turn!.id;
      await log.append({ type: "agent.message", text: result }, failed ? { type: "turn.failed", turnId, status: "failed", message: resultOf(result) } : { type: "turn.completed", turnId });
      await computers.stop(log.state.machine!);
      return view(log);
    },
    /** The computer of a run, and what records a command on it when a person's own agent runs one. */
    async machine(id: string): Promise<{ machine: Machine; record?: (command: string) => Promise<(output: { exitCode: number; stdout: string; stderr: string }) => Promise<unknown>> }> {
      const log = await open(id);
      if (log.state.cleared) throw new LocalError(409, `The computer of run ${id} was deleted`);
      return {
        machine: runtime.computerOf(id) as Machine,
        ...(log.state.by && log.state.turn
          ? {
              async record(command: string) {
                const done = await call(log, "bash", { command });
                return ({ exitCode, stdout, stderr }) => done({ exitCode, stdout: stdout.slice(-OUTPUT_CHARS), stderr: stderr.slice(-OUTPUT_CHARS) });
              },
            }
          : {}),
      };
    },
    /** The folder a command on it starts in: the copy, when there is one. */
    async place(id: string): Promise<string> {
      const copies = copiesOf(await open(id));
      return copies.length === 1 && existsSync(join(folderOf(id), "before", copies[0]!)) ? `/workspace/${copies[0]}` : "/workspace";
    },
    async file(id: string, file: string) {
      const log = await open(id);
      if (file !== CHANGES_FILE) return files.open(file, undefined, id);
      if (!idle(log)) await inTurn(id, () => saveChanges(folderOf(id), copiesOf(log)));
      return { artifact: { name: CHANGES_FILE, contentType: "text/x-diff; charset=utf-8" }, bytes: Buffer.from(changesOf(folderOf(id), copiesOf(log))) };
    },
    async apply(id: string): Promise<string[]> {
      const log = await open(id);
      if (!idle(log)) throw new LocalError(409, "The run is still working");
      if (log.state.appliedAt) throw new LocalError(409, "These changes are in your files already");
      return inTurn(id, async () => {
        const applied = await applyChanges(folderOf(id), log.state.resources ?? [], copiesOf(log));
        await log.append({ type: "changes.applied", files: applied });
        return applied;
      }).finally(() => void rest(log));
    },
    /** Deletes the computer and the copies. The result, the files and the changes stay. */
    async clear(id: string | number): Promise<void> {
      const log = await open(id);
      if (!idle(log)) throw new LocalError(409, "A run works on this computer: stop it first");
      await rest(log);
      if (computers.has(log.state.machine!)) await computers.delete(log.state.machine!);
      await inTurn(log.id, () => clearCopies(folderOf(log.id)));
      if (!log.state.cleared) await log.append({ type: "computer.deleted" });
      await rest(log);
    },
    async delete(id: string): Promise<void> {
      const log = await open(id);
      if (!idle(log)) throw new LocalError(409, "The run is still working: stop it first");
      await runtime.remove(log);
      ended.delete(id);
      if (computers.has(log.state.machine!)) await computers.delete(log.state.machine!);
      await inTurn(id, async () => rmSync(folderOf(id), { recursive: true, force: true }));
    },
    rest,
  };

  /** Records a call a person's own agent made, and answers what records its end. */
  async function call(log: SessionLog, toolName: string, input: unknown) {
    const effectId = randomUUID();
    await log.append({ type: "effect.intent", effectId, requestHash: "", kind: "tool", toolName }, { type: "tool.started", effectId, toolName, input });
    return (output: unknown) => log.append({ type: "effect.outcome", effectId, outcome: { value: { kind: "completed", output } } });
  }

  const clearOld = async () => {
    const before = Date.now() - settings.keepDays * DAY_MS;
    for (const { id, cleared, endedAt } of runs.list())
      if (!cleared && endedAt && Date.parse(endedAt) < before) await runs.clear(id).catch((error) => console.error(`Run ${id}: ${(error as Error).message}`));
  };
  // One that ended just before the Runtime stopped was not put to rest.
  for (const id of runtime.ids()) {
    const log = runtime.held(id);
    if (log?.state.last && idle(log)) void rest(log).catch((error) => console.error(error));
  }
  void clearOld();
  const timer = setInterval(() => void clearOld(), CLEAR_EVERY_MS).unref();
  return Object.assign(runs, { close: async () => (clearInterval(timer), void (await Promise.allSettled(work.values()))) });
}
