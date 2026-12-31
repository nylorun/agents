/** The commands over the Runtime: computers, tasks and runs, for a person, a script or their own agent. */
import { existsSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { RuntimeApiError, type Computer, type Need, type NewComputer, type Resource, type Run, type RuntimeClient } from "@nylorun/core/runtime-api";
import { connect } from "./client.js";
import { CliError } from "./errors.js";
import { copy, execute, terminal as openTerminal } from "./exec.js";
import { parseFlags, usageError, type Terminal } from "./flags.js";

export const GUIDE = `Nylorun runs work on computers on this machine, away from the person's files.

  Task       what to do, and the computer it needs: a folder you can edit
  Run        one try at a task, on a fresh computer
  Computer   where a run works; make one yourself for work without a task

Use it to test, build, browse, or run code that could break something.
Don't use it to read files or for a small edit.

  nylorun tasks                             the tasks here
  nylorun tasks create qa-web-app           make one, then edit the files it names
  nylorun run qa-web-app --add .            start it on a copy of this folder; you do the work
  nylorun exec 12 -- npm test               run a command on the computer of run 12
  nylorun finish 12 --result "..."          end the run, with what you found
  nylorun runs                              every run, and what came out
  nylorun computers create shop             make a computer without a task
  nylorun copy . shop:                      copy files to a computer, or back: shop:out .

Add --help to any command for more, or --json to read its answer in code.
Every answer ends with what you can do next.
Ask the person before you remove anything you didn't make.
Tell the person what you ran. They see it in the Nylorun app.`;

const TASKS = `Usage: nylorun tasks [--json]
       nylorun tasks create <name> [--description <text>] [--image base|swe] [--from <task>]
       nylorun tasks link <folder> [--name <name>]
       nylorun tasks delete <name>

A task is a folder: AGENT.md says what to do, and environment.json which computer it needs.

  --image base|swe      base has Linux, Git, Python and Node; swe adds a browser (default: swe)
  --from <task>         start from a copy of another task
  link                  use a folder where it is, such as one in a repository`;
export const RUN_TASK = `Usage: nylorun run <task> [options]
       nylorun run <agent folder> <instruction | -> [options]

Starts a task on a fresh computer. You do the work there with nylorun exec, and end it with nylorun
finish. --by Nylorun lets Nylorun's own agent do the work instead.

  --add <folder | file | https URL of a Git repository>
                        what the run works on: it gets a copy (repeatable)
  --by <name>           who does the work, such as Codex (default: the agent this runs in)
  --message <text>      something to say about this run
  --model <provider>/<model>   for Nylorun's own agent
  --json                print the run as JSON

With an agent folder and an instruction, Nylorun's own agent runs once and prints its answer, with
the keys in the folder's .env: nylorun run ./my-agent --help.`;
const EXEC = `Usage: nylorun exec <run | computer> [--cwd <folder>] [--] <command> [arguments]
       nylorun exec <run | computer>        opens a terminal

Runs a command on a computer and exits with its exit code. Standard input goes to the command. In a
run it starts in the copy of what the run works on. Use sh -c '...' for a pipe or a variable.
A computer nothing uses stops: its files stay, and programs left running end.`;
const FINISH = `Usage: nylorun finish <run> --result <text> [--file <path>]... [--failed] [--json]

Ends a run you did, with what came out. Say the outcome in the first line.

  --file <path>         a file of the computer the person should get, such as a report (repeatable)
  --failed              the work could not be done, or what you tested doesn't work`;
const RUNS = `Usage: nylorun runs [<run>] [--json]
       nylorun runs stop <run>
       nylorun runs delete <run>

Every run and what came out, newest first; or one, with its files.`;
const COMPUTERS = `Usage: nylorun computers [--json]
       nylorun computers create [<name>] [--image base|swe] [--network off|open|<host>,<host>] [--idle <minutes>]
       nylorun computers stop <name>
       nylorun computers delete <name>

A computer of your own, for work without a task. Its files stay until you delete it.`;
const COPY = `Usage: nylorun copy <folder | file> <run | computer>:[<path>]
       nylorun copy <run | computer>:[<path>] <folder>

Copies files to a computer, or from it. A path on a computer starts in /workspace. node_modules and
.env files stay where they are.`;

/** The agent this command runs in, as it says of itself. */
const CALLERS = { CLAUDECODE: "Claude Code", CODEX_THREAD_ID: "Codex", CODEX_SANDBOX: "Codex", CURSOR_AGENT: "Cursor", GEMINI_CLI: "Gemini CLI" };
const caller = () => Object.entries(CALLERS).find(([name]) => process.env[name])?.[1] ?? (process.stdin.isTTY ? "You" : "Your agent");

function table(head: string[], rows: string[][]): string {
  const widths = head.map((title, at) => Math.max(title.length, ...rows.map((row) => row[at]!.length)));
  return [head, ...rows].map((row) => row.map((cell, at) => (at === row.length - 1 ? cell : cell.padEnd(widths[at]!))).join("  ").trimEnd()).join("\n");
}
const short = (text = "", most = 70) => (text.length > most ? `${text.slice(0, most - 1)}…` : text);
const title = (text: string) => text[0]!.toUpperCase() + text.slice(1);
const numberOf = (text: string | undefined, usage: string): number => {
  if (!/^\d+$/.test(text ?? "")) throw usageError(usage);
  return Number(text);
};

/** What the person has to add, in words an agent can pass on. */
function asking(needs: readonly Need[]): string {
  return needs
    .map((need) =>
      "secret" in need
        ? `- the HTTP secret ${need.secret}, only for ${need.hosts.join(", ")}: in the Nylorun app under Settings, Vault`
        : "model" in need
          ? `- ${need.model ? `a key for ${need.model}` : "a model"}: in the Nylorun app under Settings, Models`
          : `- the ${need.image} image`,
    )
    .join("\n");
}

async function download(client: RuntimeClient, name: string, err: (line: string) => void): Promise<void> {
  err(`Downloading the ${name} image, once`);
  await client.downloadImage(name);
  for (let shown = -1; ; await new Promise((next) => setTimeout(next, 1000))) {
    const image = (await client.images()).find((each) => each.name === name)!;
    if (image.status === "failed" || image.status === "missing") throw new CliError(`The ${name} image did not download: ${image.problem ?? "it was stopped"}`);
    if (image.status !== "downloading") return;
    const tenths = Math.floor((image.done ?? 0) * 10);
    if (tenths > shown) err(`  ${tenths * 10}% of ${Math.round(image.bytes / 1e6)} MB`);
    shown = Math.max(shown, tenths);
  }
}

/** `start`, once the images it needs are here. */
async function ready<T>(client: RuntimeClient, start: () => Promise<T>, err: (line: string) => void): Promise<T> {
  try {
    return await start();
  } catch (error) {
    if (!(error instanceof RuntimeApiError) || !error.needs) throw error;
    const others = error.needs.filter((need) => !("image" in need));
    if (others.length > 0) throw new CliError(`It can't run yet. Ask the person to add:\n${asking(others)}`);
    for (const need of error.needs) if ("image" in need) await download(client, need.image, err);
    return start();
  }
}

/** Waits until a computer is on; answers whether it still waits for its turn. */
async function started(client: RuntimeClient, name: string, failed: () => Promise<string | undefined>): Promise<boolean> {
  for (;;) {
    const computer = (await client.computers()).find((each) => each.name === name);
    if (computer?.status === "running") return false;
    if (computer?.status === "queued") return true;
    const problem = computer?.problem ?? (await failed()) ?? (computer ? undefined : "it was deleted");
    if (problem) throw new CliError(`The computer did not start: ${problem}`);
    await new Promise((next) => setTimeout(next, 300));
  }
}

const resourceOf = (text: string, cwd: string): Resource => {
  if (/^https:\/\//.test(text)) {
    const [git, ref] = text.split("#");
    return { git: git!, ...(ref ? { ref } : {}) };
  }
  const path = resolve(cwd, text);
  if (!existsSync(path)) throw new CliError(`There is no ${text}`);
  return { folder: path };
};

type Command = (terminal: Terminal, args: string[]) => Promise<number>;
/** A command's client, and how it answers: as JSON, or in words. */
const using = ({ out, err }: Terminal, json: boolean) => ({
  client: connect(err),
  answer(value: unknown, words: string): number {
    out(json ? JSON.stringify(value, null, 2) : words);
    return 0;
  },
});

const AGENT = (name: string, description: string) => `---
name: ${name}
description: ${description}
---
Say here what to do, step by step, and what to hand back at the end.
`;

const tasks: Command = async (terminal, args) => {
  const { rest, booleans, values } = parseFlags(args, { booleans: ["--json"], values: ["--description", "--image", "--from", "--name"] }, TASKS);
  const { client, answer } = using(terminal, booleans.has("--json"));
  const [verb, given, ...more] = rest;
  if (more.length > 0) throw usageError(TASKS);
  if (verb === undefined) {
    const all = await client.tasks();
    if (all.length === 0) return answer(all, "There are no tasks yet.\n\nNext: nylorun tasks create <name>");
    return answer(all, `${table(["TASK", "DESCRIPTION"], all.map(({ name, description, problem }) => [name, short(problem ? `Can't run: ${problem.split("\n")[0]}` : description)]))}\n\nNext: nylorun run <task> --add <folder>, or edit a task in its folder, such as ${all[0]!.folder}`);
  }
  if (!given) throw usageError(TASKS);
  if (verb === "create") {
    const from = values.get("--from");
    const image = values.get("--image") ?? "swe";
    if ((await client.tasks()).some(({ name }) => name === given)) throw new CliError(`There is a task ${given} already.`);
    const task = await client.saveTask(given, from ? { from } : { files: { "AGENT.md": AGENT(given, JSON.stringify(values.get("--description") ?? "Say in one line what this task is for")), "environment.json": `${JSON.stringify({ image, network: { access: "open" } }, null, 2)}\n` } });
    return answer(task, `Made the task ${given}.\n\nEdit these files:\n  ${join(task.folder, "AGENT.md")}          what to do\n  ${join(task.folder, "environment.json")}  its computer: image, network, setup, credentials, resources\nSkills go in ${join(task.folder, "skills", "<name>", "SKILL.md")}.\n\nNext: nylorun check ${task.folder}, then nylorun run ${given} --add <folder>`);
  }
  if (verb === "link") {
    const folder = resolve(terminal.cwd, given);
    const name = values.get("--name") ?? basename(folder);
    return answer(await client.saveTask(name, { folder }), `Linked ${folder} as the task ${name}. It stays where it is.\n\nNext: nylorun run ${name} --add <folder>`);
  }
  if (verb === "delete") {
    await client.deleteTask(given);
    return answer({ deleted: given }, `Deleted the task ${given}. Its runs stay.`);
  }
  throw usageError(TASKS);
};

const run: Command = async (terminal, args) => {
  const added: string[] = [];
  // The one option here that may come more than once.
  const others = args.filter((arg, at) => (args[at - 1] === "--add" ? (added.push(arg), false) : arg !== "--add"));
  const { rest, booleans, values } = parseFlags(others, { booleans: ["--json"], values: ["--by", "--message", "--model"] }, RUN_TASK);
  const [task, ...more] = rest;
  if (!task || more.length > 0) throw usageError(RUN_TASK);
  const { client, answer } = using(terminal, booleans.has("--json"));
  const by = values.get("--by") ?? caller();
  const own = by.toLowerCase() === "nylorun";
  const input = {
    task,
    resources: added.map((each) => resourceOf(each, terminal.cwd)),
    ...(own ? {} : { by }),
    ...(values.has("--message") ? { message: values.get("--message")! } : {}),
    ...(values.has("--model") ? { model: values.get("--model")! } : {}),
  };
  const begun = await ready(client, () => client.startRun(input), terminal.err);
  const queued = await started(client, begun.computer, async () => ((await client.run(begun.id)).status === "failed" ? (await client.run(begun.id)).result : undefined));
  const now = await client.run(begun.id);
  const wait = queued ? "\nIt waits for its turn: other computers run now. The first command waits with it." : "";
  if (own) return answer(now, `Run ${now.id} started. Nylorun's own agent does the work.${wait}\n\nNext: nylorun runs ${now.id} to see how it goes`);
  const instructions = (await client.task(task)).files.find(({ path }) => path === "AGENT.md")?.text?.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim();
  const one = now.resources.length === 1 && !("file" in now.resources[0]!);
  const place = now.resources.length > 0 ? `a copy of what you added, in /workspace.${one ? " Commands start in the copy." : ""} The person's own files don't change` : "an empty /workspace";
  return answer(
    now,
    `Run ${now.id} started on the computer ${now.computer}, with ${place}.${wait}\n\nThe task:\n\n${instructions}\n\nThe whole task, with its skills, is in /workspace/.task on the computer.\n\nNext:\n  nylorun exec ${now.id} -- <command>             work on the computer\n  nylorun finish ${now.id} --result "<outcome>"   end the run; --file <path> keeps a file, --failed says it failed`,
  );
};

const exec: Command = async (terminal, args) => {
  const split = args.indexOf("--");
  const head = split < 0 ? args : args.slice(0, split);
  // Without `--` the command starts at the second word, and its options are its own.
  const own = split < 0 ? head.slice(0, head[0] === "--cwd" ? 3 : head[1] === "--cwd" ? 3 : 1) : head;
  const { rest, values } = parseFlags(own, { values: ["--cwd"] }, EXEC);
  const command = split < 0 ? head.slice(own.length) : args.slice(split + 1);
  if (rest.length !== 1) throw usageError(EXEC);
  const client = connect(terminal.err);
  if (command.length === 0) {
    if (!process.stdin.isTTY) throw usageError(EXEC);
    return openTerminal(client, rest[0]!, ["bash", "-l"], terminal.err);
  }
  const cwd = values.get("--cwd");
  return execute(client, rest[0]!, { command, ...(cwd ? { cwd } : {}) }, { ...(process.stdin.isTTY ? {} : { input: process.stdin }), output: process.stdout, error: process.stderr }, terminal.err);
};

const finish: Command = async (terminal, args) => {
  const files: string[] = [];
  const others = args.filter((arg, at) => (args[at - 1] === "--file" ? (files.push(arg), false) : arg !== "--file"));
  const { rest, booleans, values } = parseFlags(others, { booleans: ["--failed", "--json"], values: ["--result"] }, FINISH);
  const id = numberOf(rest[0], FINISH);
  const result = values.get("--result");
  if (!result || rest.length > 1) throw usageError(FINISH);
  const { client, answer } = using(terminal, booleans.has("--json"));
  const run = await client.finishRun(id, { result, ...(booleans.has("--failed") ? { failed: true } : {}), ...(files.length > 0 ? { files } : {}) });
  return answer(run, `Run ${id} ended: ${run.status}. The person sees the result${files.length > 0 ? " and the files" : ""} in the Nylorun app, and can apply what you changed to their own files there.\n\nNext: tell the person what came out`);
};

const describe = (run: Run): string =>
  [
    `Run ${run.id}: ${run.task}, ${run.status}${run.result ? `\n${run.result}` : run.doing ? `\nNow: ${short(run.doing)}` : ""}`,
    `By ${run.by}, on the computer ${run.computer}${run.cleared ? " (deleted)" : ""}`,
    ...(run.changed ? [`Changed ${run.changed} ${run.changed === 1 ? "file" : "files"}${run.appliedAt ? ", applied" : ""}`] : []),
    ...(run.files.length > 0 ? [`Files: ${run.files.map(({ name }) => name).join(", ")}`] : []),
    ...run.asks.map(({ toolName }) => `Waits for the person to allow ${toolName}, in the Nylorun app`),
  ].join("\n");

const runs: Command = async (terminal, args) => {
  const { rest, booleans } = parseFlags(args, { booleans: ["--json"] }, RUNS);
  const { client, answer } = using(terminal, booleans.has("--json"));
  const [verb, given, ...more] = rest;
  if (more.length > 0) throw usageError(RUNS);
  if (verb === "stop") {
    const run = await client.stopRun(numberOf(given, RUNS));
    return answer(run, `Stopped run ${run.id}. Its files stay on its computer.`);
  }
  if (verb === "delete") {
    const id = numberOf(given, RUNS);
    await client.deleteRun(id);
    return answer({ deleted: id }, `Deleted run ${id} and its computer.`);
  }
  if (verb !== undefined) {
    if (given) throw usageError(RUNS);
    const run = await client.run(numberOf(verb, RUNS));
    return answer(run, describe(run));
  }
  const all = await client.runs();
  if (all.length === 0) return answer(all, "There are no runs yet.\n\nNext: nylorun run <task> --add <folder>");
  return answer(all, `${table(["RUN", "TASK", "BY", "STATUS", "RESULT"], all.map((run) => [String(run.id), run.task, run.by, title(run.status), short(run.result ?? run.doing)]))}\n\nNext: nylorun runs <run> for one of them`);
};

const networkOf = (text: string): NonNullable<NewComputer["environment"]>["network"] => (text === "off" || text === "open" ? { access: text } : { access: "limited", allowedHosts: text.split(",").map((host) => host.trim()) });

const computers: Command = async (terminal, args) => {
  const { rest, booleans, values } = parseFlags(args, { booleans: ["--json"], values: ["--image", "--network", "--idle", "--by"] }, COMPUTERS);
  const { client, answer } = using(terminal, booleans.has("--json"));
  const [verb, given, ...more] = rest;
  if (more.length > 0) throw usageError(COMPUTERS);
  if (verb === undefined) {
    const all = await client.computers();
    if (all.length === 0) return answer(all, "There are no computers yet.\n\nNext: nylorun computers create, or nylorun run <task>");
    return answer(all, `${table(["COMPUTER", "WORKING ON", "BY", "STATUS"], all.map((each: Computer) => [each.name, short(each.doing), each.by, title(each.status)]))}\n\nNext: nylorun exec <computer> -- <command>`);
  }
  if (verb === "create") {
    const idle = values.get("--idle");
    if (idle !== undefined && !(Number(idle) > 0)) throw usageError(COMPUTERS);
    const image = values.get("--image") ?? "base";
    const known = (await client.images()).find((each) => each.name === image);
    if (known && known.status !== "ready" && known.status !== "update") await download(client, image, terminal.err);
    const made = await client.createComputer({ ...(given ? { name: given } : {}), by: values.get("--by") ?? caller(), environment: { image, network: networkOf(values.get("--network") ?? "open") }, ...(idle ? { idleStop: Math.round(Number(idle) * 60) } : {}) });
    const queued = await started(client, made.name, async () => undefined);
    return answer(made, `Made the computer ${made.name}.${queued ? " It waits for its turn: other computers run now." : ""}\n\nNext:\n  nylorun copy . ${made.name}:             bring your files\n  nylorun exec ${made.name} -- <command>   work in it\n  nylorun computers delete ${made.name}    when you are done with it`);
  }
  if (!given) throw usageError(COMPUTERS);
  if (verb === "stop") return answer(await client.stopComputer(given), `Stopped ${given}. Its files stay, and the next command starts it again.`);
  if (verb === "delete") {
    await client.deleteComputer(given);
    return answer({ deleted: given }, `Deleted the computer ${given}.`);
  }
  throw usageError(COMPUTERS);
};

const copyFiles: Command = async (terminal, args) => {
  const { rest } = parseFlags(args, {}, COPY);
  const [from, to, ...more] = rest;
  if (!from || !to || more.length > 0) throw usageError(COPY);
  await copy(connect(terminal.err), from, to, terminal);
  terminal.out(`Copied ${from} to ${to}`);
  return 0;
};

const guide: Command = async ({ out }) => (out(GUIDE), 0);

export const commands: Readonly<Record<string, Command>> = { guide, tasks, run, exec, finish, runs, computers, copy: copyFiles };
