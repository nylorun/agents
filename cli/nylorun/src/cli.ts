#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { CliError, HelpRequest } from "./errors.js";
import { usageError, type Terminal } from "./flags.js";

const usage = `nylorun <command>

  init <path> [--description <text>] [--example]
                                      write <path>/AGENT.md, a new agent folder named after the
                                      path's last segment; --example adds an MCP server in
                                      mcp.json, and a README.md
  check [<dir>...] [--fix] [--explain] [--json]
                                      compile each agent folder and print every problem by file,
                                      line and column; --fix makes the edits the fixable ones
                                      name; --explain prints the tools and text each feature adds
  run <agent folder> <instruction>    run an agent once and print its answer; its computer is a
                                      small virtual machine
  serve [<project>]                   run a project's agents behind an HTTP API on 127.0.0.1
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
    case "run":
    case "serve": {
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
