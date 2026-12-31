/** Task and plugin folders: listed, read, written and deleted by one piece of code. */
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { unzipSync } from "fflate";
import { parseDocument, isMap, isScalar, isSeq } from "yaml";
import { NameSchema, type FolderFile, type Plugin, type PluginDetail, type SavePlugin, type SaveTask, type Task, type TaskDetail } from "@nylorun/core/runtime-api";

import { loadAgent, readFolder, secretsOf } from "./agent.js";
import { sha256 } from "./files.js";
import { fullPath } from "./resources.js";
import { LocalError, type Keys } from "./settings.js";

const TEXT_BYTES = 1024 * 1024;
const ZIP_BYTES = 100 * 1024 * 1024;

const named = (name: string): string => {
  const parsed = NameSchema.safeParse(name);
  if (!parsed.success) throw new LocalError(400, `${JSON.stringify(name)} can't be a name: it takes lowercase letters, digits, dots and dashes`);
  return parsed.data;
};
/** `path` under `folder`, never outside it, also not through a link. */
const under = (folder: string, path: string): string => {
  const full = resolve(folder, path);
  let real = dirname(full);
  while (!existsSync(real)) real = dirname(real);
  const root = realpathSync(folder);
  if (path === "" || !full.startsWith(resolve(folder) + sep) || !(realpathSync(real) + sep).startsWith(root + sep) || path.split(/[\\/]/).includes(".git")) throw new LocalError(400, `${path} is not a path in the folder`);
  return full;
};

function filesOf(folder: string): FolderFile[] {
  return [...readFolder(folder)]
    .map(([path, bytes]) => ({ path, size: bytes.length, ...(bytes.length <= TEXT_BYTES && !bytes.includes(0) ? { text: bytes.toString("utf8") } : {}) }))
    .sort((a, b) => a.path.localeCompare(b.path));
}
const updatedAt = (folder: string): string => {
  let last = 0;
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      last = Math.max(last, statSync(join(dir, entry.name), { throwIfNoEntry: false })?.mtimeMs ?? 0);
      if (entry.isDirectory()) walk(join(dir, entry.name));
    }
  };
  walk(folder);
  return new Date(last || statSync(folder).mtimeMs).toISOString();
};
const folderHash = (folder: string): string => sha256([...readFolder(folder)].map(([path, bytes]) => `${path}\0${sha256(bytes)}`).sort().join("\n"));

const write = (folder: string, files: Readonly<Record<string, string | null>> = {}) => {
  for (const [path, text] of Object.entries(files)) {
    const full = under(folder, path);
    if (text === null) rmSync(full, { recursive: true, force: true });
    else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, text);
    }
  }
};
const folderNames = (parent: string): string[] =>
  existsSync(parent) ? readdirSync(parent).filter((name) => !name.startsWith(".") && statSync(join(parent, name), { throwIfNoEntry: false })?.isDirectory()) : [];

/** `AGENT.md` with the plugin `name` listed, or not. Everything else stays as it is written. */
export function listPlugin(agent: string, name: string, listed: boolean): string {
  const [whole, front] = /^---\r?\n([\s\S]*?)\r?\n?---(?=\r?\n|$)/.exec(agent) ?? [];
  if (whole === undefined) return agent;
  const document = parseDocument(front!);
  const nameOf = (item: unknown) => (isScalar(item) ? item.value : isMap(item) ? (item.items[0]?.key as { value?: unknown } | undefined)?.value : undefined);
  const list = document.get("plugins");
  const items = isSeq(list) ? list.items : [];
  const has = items.some((item) => nameOf(item) === name);
  if (has === listed) return agent;
  if (listed && isSeq(list)) list.add(name);
  else if (listed) document.set("plugins", [name]);
  else if (items.length === 1) document.delete("plugins");
  else (list as unknown as { items: unknown[] }).items = items.filter((item) => nameOf(item) !== name);
  return agent.replace(whole, () => `---\n${document.toString({ lineWidth: 0 }).trimEnd()}\n---`);
}

export type Folders = ReturnType<typeof openFolders>;
export function openFolders(home: string, keys: Keys) {
  const root = { tasks: join(home, "tasks"), plugins: join(home, "plugins") };
  for (const folder of Object.values(root)) mkdirSync(folder, { recursive: true });
  /** The place of `name`, which must hold `file`. */
  const at = (kind: "tasks" | "plugins", name: string, file: string): string => {
    const folder = join(root[kind], named(name));
    if (!existsSync(join(folder, file))) throw new LocalError(404, `There is no ${kind.slice(0, -1)} ${name}`);
    return realpathSync(folder);
  };

  const pluginOf = (name: string): Plugin => {
    const folder = at("plugins", name, "plugin.json");
    let manifest: { description?: string; version?: string } = {};
    try {
      manifest = JSON.parse(readFileSync(join(folder, "plugin.json"), "utf8"));
    } catch {
      // The app shows the file, where a person can repair it.
    }
    const secrets = secretsOf(new Map([...readFolder(folder)].map(([path, bytes]) => [`plugins/${name}/${path}`, bytes])));
    return {
      name,
      ...(manifest.description ? { description: manifest.description } : {}),
      ...(manifest.version ? { version: manifest.version } : {}),
      folder,
      updatedAt: updatedAt(folder),
      secrets: secrets.map(({ secret, hosts, description }) => ({ name: secret, hosts, ...(description ? { description } : {}), ready: Boolean(keys[secret]) })),
    };
  };
  const taskOf = async (name: string): Promise<Task> => {
    const folder = at("tasks", name, "AGENT.md");
    const shared = { name, folder, linked: lstatSync(join(root.tasks, name)).isSymbolicLink(), plugins: folderNames(join(folder, "plugins")), updatedAt: updatedAt(folder) };
    try {
      const { description, model, environment } = await loadAgent(folder);
      return { ...shared, ...(description ? { description } : {}), ...(model ? { model } : {}), environment };
    } catch (error) {
      if (!(error instanceof LocalError)) throw error;
      return { ...shared, problem: error.message };
    }
  };
  const byName = <T extends { name: string }>(items: T[]) => items.sort((a, b) => a.name.localeCompare(b.name));

  const tasks = {
    folder: (name: string) => at("tasks", name, "AGENT.md"),
    pluginsOf: (folder: string) => folderNames(join(folder, "plugins")),
    list: async (): Promise<Task[]> => byName(await Promise.all(folderNames(root.tasks).filter((name) => existsSync(join(root.tasks, name, "AGENT.md"))).map(taskOf))),
    get: taskOf,
    async open(name: string): Promise<Omit<TaskDetail, "needs">> {
      const task = await taskOf(name);
      const newer = task.plugins.filter((plugin) => existsSync(join(root.plugins, plugin, "plugin.json")) && folderHash(join(root.plugins, plugin)) !== folderHash(join(task.folder, "plugins", plugin)));
      return { ...task, files: filesOf(task.folder), newer };
    },
    save(name: string, { files, addPlugins = [], removePlugins = [], folder: linked, from }: SaveTask): void {
      const place = join(root.tasks, named(name));
      const there = existsSync(place);
      if (there && (linked ?? from) !== undefined) throw new LocalError(409, `There is a task ${name} already`);
      if (linked !== undefined) {
        const target = fullPath(linked);
        if (!existsSync(join(target, "AGENT.md"))) throw new LocalError(400, `${linked} is not a task folder: it has no AGENT.md`);
        // A link whose folder has gone still holds the name.
        rmSync(place, { force: true });
        symlinkSync(realpathSync(target), place, "dir");
      } else if (from !== undefined) cpSync(at("tasks", from, "AGENT.md"), place, { recursive: true });
      else if (!there) {
        if (!files?.["AGENT.md"]) throw new LocalError(400, "A new task needs an AGENT.md");
        mkdirSync(place, { recursive: true });
      }
      const folder = realpathSync(place);
      write(folder, files);
      const agent = join(folder, "AGENT.md");
      for (const plugin of addPlugins) {
        const target = join(folder, "plugins", named(plugin));
        const source = at("plugins", plugin, "plugin.json");
        rmSync(target, { recursive: true, force: true });
        cpSync(source, target, { recursive: true });
        writeFileSync(agent, listPlugin(readFileSync(agent, "utf8"), plugin, true));
      }
      for (const plugin of removePlugins) {
        rmSync(join(folder, "plugins", named(plugin)), { recursive: true, force: true });
        writeFileSync(agent, listPlugin(readFileSync(agent, "utf8"), plugin, false));
      }
    },
    /** A linked folder stays where it is. */
    delete(name: string): void {
      const place = join(root.tasks, named(name));
      if (!lstatSync(place, { throwIfNoEntry: false })) throw new LocalError(404, `There is no task ${name}`);
      if (lstatSync(place).isSymbolicLink()) unlinkSync(place);
      else rmSync(place, { recursive: true });
    },
  };

  const plugins = {
    list: (): Plugin[] => byName(folderNames(root.plugins).filter((name) => existsSync(join(root.plugins, name, "plugin.json"))).map(pluginOf)),
    open: (name: string): PluginDetail => ({ ...pluginOf(name), files: filesOf(at("plugins", name, "plugin.json")) }),
    /** Answers its name, which a `.zip` says itself. */
    save(name: string, { files, zip, replace = false }: SavePlugin): string {
      if (zip === undefined) {
        const place = join(root.plugins, named(name));
        if (!existsSync(place) && !files?.["plugin.json"]) throw new LocalError(400, "A new plugin needs a plugin.json");
        mkdirSync(place, { recursive: true });
        write(place, files);
        return name;
      }
      const stage = join(root.plugins, `.new-${process.pid}-${Date.now()}`);
      mkdirSync(stage);
      try {
        const own = unpack(Buffer.from(zip, "base64"), stage);
        const place = join(root.plugins, own);
        if (existsSync(place) && !replace) throw new LocalError(409, `There is a plugin ${own} already`);
        rmSync(place, { recursive: true, force: true });
        renameSync(stage, place);
        return own;
      } finally {
        rmSync(stage, { recursive: true, force: true });
      }
    },
    delete(name: string): void {
      rmSync(at("plugins", name, "plugin.json"), { recursive: true });
    },
  };
  return { tasks, plugins };
}

/** Unpacks a plugin's `.zip`, also one that holds its folder, and answers the name its plugin.json gives. */
function unpack(zip: Uint8Array, stage: string): string {
  let total = 0;
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(zip, {
      filter({ name, originalSize }) {
        if (name.endsWith("/") || /(^|\/)(__MACOSX|\.git|\.DS_Store)(\/|$)/.test(name)) return false;
        if ((total += originalSize) > ZIP_BYTES) throw new LocalError(400, "The .zip unpacks to more than 100 MB");
        return true;
      },
    });
  } catch (error) {
    if (error instanceof LocalError) throw error;
    throw new LocalError(400, "This is not a .zip that can be read");
  }
  const manifest = Object.keys(entries).filter((path) => basename(path) === "plugin.json").sort((a, b) => a.length - b.length)[0];
  if (manifest === undefined) throw new LocalError(400, "The .zip has no plugin.json");
  const prefix = manifest.slice(0, -"plugin.json".length);
  for (const [path, bytes] of Object.entries(entries)) {
    if (!path.startsWith(prefix)) continue;
    const full = under(stage, path.slice(prefix.length));
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, bytes);
  }
  try {
    return named((JSON.parse(readFileSync(join(stage, "plugin.json"), "utf8")) as { name: string }).name);
  } catch (error) {
    if (error instanceof LocalError) throw error;
    throw new LocalError(400, "The plugin.json in the .zip is not JSON with a name");
  }
}
