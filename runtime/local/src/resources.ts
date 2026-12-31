/**
 * What a run works on. The agent gets a copy: the committed, changed and new files of a Git
 * repository with its history, without ignored files and `.env`. A Git folder of our own beside the
 * copy remembers how it began, so what the agent changed is a patch, whether it commits or not.
 */
import { execFile } from "node:child_process";
import { appendFileSync, constants, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cp, readdir, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { Resource } from "@nylorun/core/runtime-api";
import { LocalError } from "./settings.js";

/** Never copied from a folder without a `.gitignore` to say so. */
const SKIPPED = [".git", ".DS_Store", "node_modules", ".venv", "venv", "__pycache__", ".next", ".turbo", ".cache"];
const isKeys = (path: string) => /^\.env(\..+)?$/.test(basename(path)) && !/\.(example|sample|template)$/.test(path);

const git = (args: readonly string[], options: { cwd?: string; input?: string; env?: Record<string, string> } = {}): Promise<string> =>
  new Promise((done, fail) => {
    const child = execFile("git", [...args], { ...(options.cwd ? { cwd: options.cwd } : {}), maxBuffer: 512 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_LFS_SKIP_SMUDGE: "1", LC_ALL: "C", ...options.env } }, (error, stdout, stderr) =>
      error ? fail(new Error((error as NodeJS.ErrnoException).code === "ENOENT" ? "Git is not installed on this computer" : stderr.trim() || error.message)) : done(stdout),
    );
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(options.input ?? "");
  });
const paths = (list: string) => list.split("\0").filter(Boolean);
const wide = async <T>(items: readonly T[], work: (item: T) => Promise<unknown>) => {
  const left = [...items];
  await Promise.all(Array.from({ length: 16 }, async () => { for (let item = left.shift(); item !== undefined; item = left.shift()) await work(item); }));
};

export const fullPath = (path: string): string => resolve(path.replace(/^~(?=\/|$)/, homedir()));

/** The name of a resource's copy, and the words a person reads for it. */
export function nameOf(resource: Resource): string {
  const path = "git" in resource ? new URL(resource.git).pathname.replace(/\/+$/, "").replace(/\.git$/, "") : fullPath("folder" in resource ? resource.folder : resource.file);
  return basename(path).replaceAll(/[^A-Za-z0-9._-]/g, "-").replace(/^[-.]+/, "") || "resource";
}
export const labelOf = (resource: Resource): string => ("git" in resource ? resource.git : fullPath("folder" in resource ? resource.folder : resource.file).replace(homedir(), "~"));

const copyFile = (from: string, to: string) => cp(from, to, { recursive: true, force: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });

/** A copy of a repository: its history, then the files as they are on the disk now. */
async function copyRepository(from: string, to: string): Promise<void> {
  // Its objects are copied, not linked: the agent's computer can write to them.
  await git(["clone", "--quiet", "--no-hardlinks", "--single-branch", "--no-checkout", "--", from, to]);
  const origin = await git(["config", "--get", "remote.origin.url"], { cwd: from }).catch(() => "");
  if (origin.trim()) await git(["remote", "set-url", "origin", origin.trim().replace(/^(https?:\/\/)[^@/]*@/, "$1")], { cwd: to });
  else await git(["remote", "remove", "origin"], { cwd: to }).catch(() => undefined);
  const gone = new Set(paths(await git(["ls-files", "--deleted", "-z"], { cwd: from })));
  const present = new Set(paths(await git(["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { cwd: from })));
  await wide([...present].filter((path) => !isKeys(path) && !gone.has(path)), (path) => copyFile(join(from, path), join(to, path)));
  // Git in the copy then sees the same changes as in the original. One without a commit has none.
  await git(["reset", "--quiet"], { cwd: to }).catch(() => undefined);
}

async function copyFolder(from: string, to: string): Promise<void> {
  mkdirSync(to, { recursive: true });
  await wide((await readdir(from)).filter((name) => !SKIPPED.includes(name) && !isKeys(name)), (name) =>
    cp(join(from, name), join(to, name), { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE, filter: (path) => !SKIPPED.includes(basename(path)) && !isKeys(path) }),
  );
}

/** Copies each resource into `<run>/work`, and remembers how it began in `<run>/before`. Answers their names there. */
export async function copyResources(resources: readonly Resource[], run: string): Promise<string[]> {
  const names: string[] = [];
  mkdirSync(join(run, "work"), { recursive: true });
  for (const resource of resources) {
    let name = nameOf(resource);
    for (let n = 2; names.includes(name); n += 1) name = `${nameOf(resource)}-${n}`;
    names.push(name);
    const to = join(run, "work", name);
    if ("file" in resource) {
      const from = fullPath(resource.file);
      if (!(await stat(from).catch(() => undefined))?.isFile()) throw new LocalError(400, `There is no file ${resource.file}`);
      await copyFile(from, to);
      continue;
    }
    try {
      if ("git" in resource) await git(["clone", "--quiet", ...(resource.ref ? ["--branch", resource.ref] : []), "--", resource.git, to]);
      else {
        const from = fullPath(resource.folder);
        if (!(await stat(from).catch(() => undefined))?.isDirectory()) throw new LocalError(400, `There is no folder ${resource.folder}`);
        if (from === homedir() || dirname(from) === from) throw new LocalError(400, `${resource.folder} is too much to copy: choose the folder of one project`);
        // Only a repository's top folder has its history. A folder inside one is copied as files.
        const top = await git(["rev-parse", "--show-prefix"], { cwd: from }).then((prefix) => prefix.trim() === "", () => false);
        if (top) await copyRepository(from, to);
        else await copyFolder(from, to);
      }
    } catch (error) {
      if (error instanceof LocalError) throw error;
      throw new LocalError(400, `${labelOf(resource)} could not be copied: ${(error as Error).message}`);
    }
    const before = join(run, "before", name);
    mkdirSync(dirname(before), { recursive: true });
    await git(["init", "--quiet", "--bare", before]);
    appendFileSync(join(before, "info", "exclude"), `${SKIPPED.join("\n")}\n.env\n.env.*\n!.env.example\n`);
    await inside(run, name, ["add", "--all"]);
    await inside(run, name, ["-c", "user.name=Nylorun", "-c", "user.email=agents@noreply.nylorun.com", "commit", "--quiet", "--allow-empty", "--no-verify", "-m", "Before the run"]);
  }
  return names;
}

const inside = (run: string, name: string, args: readonly string[]) =>
  git(["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "core.autocrlf=false", "-c", "core.quotePath=false", `--git-dir=${join(run, "before", name)}`, `--work-tree=${join(run, "work", name)}`, ...args]);

const patchFile = (run: string, name: string) => join(run, "changes", `${name}.patch`);

/** The patch of each copy that is still there, saved beside the run. */
export async function saveChanges(run: string, names: readonly string[]): Promise<void> {
  mkdirSync(join(run, "changes"), { recursive: true });
  for (const name of names) {
    if (!existsSync(join(run, "before", name)) || !existsSync(join(run, "work", name))) continue;
    await inside(run, name, ["add", "--all"]);
    writeFileSync(patchFile(run, name), await inside(run, name, ["diff", "--cached", "--binary", "--no-color", "--no-ext-diff", "HEAD"]));
  }
}

const patchOf = (run: string, name: string) => (existsSync(patchFile(run, name)) ? readFileSync(patchFile(run, name), "utf8") : "");
/** What a run changed, as one patch. With several copies, a comment names each. */
export const changesOf = (run: string, names: readonly string[]): string =>
  names.map((name) => [name, patchOf(run, name)] as const).filter(([, patch]) => patch).map(([name, patch]) => (names.length > 1 ? `# ${name}\n${patch}` : patch)).join("");
export const changedFiles = (patch: string): string[] => [...patch.matchAll(/^diff --git a\/.+ b\/(.+)$/gm)].map(([, path]) => path!);

/** Writes the changes into the person's folders: all of them, or none. */
export async function applyChanges(run: string, resources: readonly Resource[], names: readonly string[]): Promise<string[]> {
  const parts = resources.flatMap((resource, at) => {
    const patch = patchOf(run, names[at]!);
    return "folder" in resource && patch ? [{ folder: fullPath(resource.folder), patch }] : [];
  });
  if (parts.length === 0) throw new LocalError(409, "This run changed no file of a folder on this computer");
  // Patches name files from the folder itself, also when it is part of a larger repository.
  const apply = (folder: string, patch: string, args: readonly string[]) => git(["apply", "--whitespace=nowarn", ...args], { cwd: folder, input: patch, env: { GIT_CEILING_DIRECTORIES: dirname(folder) } });
  for (const { folder, patch } of parts)
    await apply(folder, patch, ["--check"]).catch((error: Error) => {
      const inTheWay = [...new Set([...error.message.matchAll(/^error: (?:patch failed: )?(.+?)(?::\d+|: .+)$/gm)].map(([, path]) => path!))];
      throw new LocalError(409, `Nothing was changed. These files are not as they were when the run began: ${inTheWay.join(", ") || error.message}`);
    });
  for (const { folder, patch } of parts) await apply(folder, patch, []);
  return parts.flatMap(({ patch }) => changedFiles(patch));
}

/** Deletes the copies. The patches stay. */
export const clearCopies = (run: string): Promise<unknown> => Promise.all(["work", "before"].map((part) => rm(join(run, part), { recursive: true, force: true })));
