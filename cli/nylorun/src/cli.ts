#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CliError, HelpRequest } from "./errors.js";
import { usageError, type Terminal } from "./flags.js";

const usage = `nylorun <command>

Work on computers of their own, with your own agent or Nylorun's:
  guide                               what an agent needs to know to use the commands below
  tasks                               the tasks here; create, link or delete one
  run <task> [--add <folder>]         start a task on a fresh computer
  exec <run | computer> -- <command>  run a command on a computer, or open a terminal
  finish <run> --result <text>        end a run you did, with what came out
  runs                                every run and what came out; stop or delete one
  computers                           the computers here; create, stop or delete one
  copy <from> <to>                    copy files to a computer (<computer>:<path>) or from it
  serve                               run Nylorun here without the desktop app

Write agents and tasks as folders:
  init <path> [--description <text>] [--example]
                                      write <path>/AGENT.md, a new agent folder named after the
                                      path's last segment; --example adds an MCP server in
                                      mcp.json, and a README.md
  check [<dir>...] [--fix] [--explain] [--json]
                                      compile each agent folder and print every problem by file,
                                      line and column; --fix makes the edits the fixable ones
                                      name; --explain prints the tools and text each feature adds
  run <agent folder> <instruction>    run an agent once and print its answer
  migrate folder <dir> --to 2|3|4|plugin
                                      move an agent folder to a newer format

Each command takes --help.`;

/** Native Windows has no sandbox to run an agent's commands in; WSL2 runs them. */
function refuseNativeWindows(): void {
  if (process.platform === "win32")
    throw new CliError(
      "Nylorun does not run on native Windows. Use WSL2: install Node 24 inside your WSL distribution and run nylorun there (https://learn.microsoft.com/windows/wsl/install).",
      1,
    );
}

/** Whether `nylorun run` was given an agent folder, and not the name of a task. */
function isFolderRun(args: string[]): boolean {
  const [folder] = args;
  if (folder === undefined || folder.startsWith("-")) return false;
  return /[\\/]/.test(folder) || (args.length > 1 && !args.some((arg) => arg === "--add" || arg === "--by") && existsSync(join(folder, "AGENT.md")));
}

async function main(): Promise<number> {
  const [command, ...args] = process.argv.slice(2);
  const terminal: Terminal = { out: (line) => console.log(line), err: (line) => console.error(line), cwd: process.cwd() };
  switch (command) {
    case undefined:
    case "--help":
    case "-h":
      terminal.out(usage);
      return 0;
    case "--version":
    case "-v":
    case "version":
      terminal.out((JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version);
      return 0;
    case "init":
      return (await import("./init.js")).initCommand(terminal, args);
    case "check":
      return (await import("./folder.js")).checkCommand(terminal, args);
    case "migrate":
      return (await import("./migrate.js")).migrateCommand(terminal, args);
    case "guide":
    case "tasks":
    case "exec":
    case "finish":
    case "runs":
    case "computers":
    case "copy":
      return (await import("./commands.js")).commands[command]!(terminal, args);
    case "run":
    case "serve": {
      // One word is a task of the Runtime that runs here; a folder and an instruction are one run without it.
      if (command === "run" && !isFolderRun(args)) return (await import("./commands.js")).commands.run!(terminal, args);
      refuseNativeWindows();
      // The local Runtime, bundled beside this file (runtime/local).
      const bundle = new URL("./local/index.js", import.meta.url).href;
      const local = (await import(bundle)) as Record<"runCommand" | "serveCommand", (args: string[]) => Promise<number>>;
      return command === "run" ? local.runCommand(args) : local.serveCommand(args);
    }
    default:
      throw usageError(`Unknown command ${command}.\n\n${usage}`);
  }
}

/** Exits once stdout and stderr are flushed. */
async function finish(code: number): Promise<never> {
  process.exitCode = code;
  for (const stream of [process.stdout, process.stderr])
    await new Promise<void>((resolve) => stream.write("", () => resolve()));
  process.exit(code);
}

void main().then(finish, (error: unknown) => {
  if (error instanceof HelpRequest) {
    console.log(error.message);
    return finish(0);
  }
  console.error(error instanceof Error ? error.message : String(error));
  return finish(error instanceof CliError ? error.exitCode : 1);
});
