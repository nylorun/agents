#!/usr/bin/env node
import "./baseline.js";
import { baselineEnv } from "./baseline.js";
import { refuseNativeWindows, runCommand } from "./command.js";
import { CliError, HelpRequest, isHelp } from "./errors.js";
import { defaultStackDeps, stackCommand, stackUsage, studioCommand } from "./stack/index.js";

const usage = `nylorun <command>

The installation:
${stackUsage}
  doctor [--json]                     check Node, Docker and Compose v2, and the Tenant's health
  doctor sandbox [--tenant <name>] [--json]
                                      the sandbox backend the Tenant's Host offers

On this computer (no Docker, no installation):
  run <agent folder> <instruction>    run an agent once and print its answer; its computer is a
                                      small virtual machine (nylorun run --help)
  serve [<project>]                   run a project's agents behind an HTTP API on 127.0.0.1
                                      (nylorun serve --help)

Agents:
  init <path> [--description <text>] [--example]
                                      write <path>/AGENT.md, a new agent folder named after the
                                      path's last segment; --example adds an MCP server in
                                      mcp.json, and a README.md
  check [<dir>...] [--fix] [--explain] [--json]
                                      compile each agent folder offline and print every problem
                                      by file, line and column (reads no Runtime); --fix makes
                                      the edits the fixable ones name; --explain prints each
                                      engine feature on, and the tools and text it adds
  apply [<dir>...] [--dry-run] [--if-match <n>] [--watch [--save]]
                                      publish the agent each folder describes (its AGENT.md, or
                                      its agent.manifest.json), with its files (Runtime API);
                                      --watch plans again on each change
  chat <agent>[@<n>] [--session <id>] [--message <text>]
                                      talk to an agent: send each line, print each reply
  migrate v8 <agent.json> [--runtime <environment-manifest.json>] [--name <name>] [--out <dir>]
                                      write the three manifest files from an agent manifest v7
                                      and an environment manifest v1 (reads no Runtime)
  migrate folder <dir> [--out <dir>]  write the agent folder of a three-file folder
                                      (agent.manifest.json; reads no Runtime)
  migrate folder <dir> --to 2         make an agent folder agent-folder/2, declaring every
                                      engine feature it gets today, so nothing it gets changes
  migrate folder <dir> --to 3         make an agent-folder/2 folder agent-folder/3, declaring
                                      its Runtime features as plugins (plugins: [nylorun-...])
  migrate folder <dir> --to plugin    make an agent folder an agent plugin (plugin.json, agent
                                      manifest v9), its computer in environment.json
  migrate pod [<dir|file>]            rewrite runtime kind virtual (removed) to pod in the JSON
                                      files under it, naming code to change by hand
  export --folder <name>[@<version>] [--out <dir>]
                                      write the agent folder of a published agent (Runtime API)
  pull <name>[@<version>] [--out <dir>]
                                      write the folder a version was published from (Runtime API)

Groups, each with its own --help:
  agents        list | get | versions | diff | rm
                                      the Tenant's agents: named, versioned definitions
                                      (Runtime API)
  sessions      list | create | get | rm | send | approve | respond | cancel | watch | history
                usage | calls | trace | exec | sandbox | secrets
                                      the Tenant's sessions, each on an agent version with a
                                      sandbox and secrets of its own (Runtime API)
  files         list | get | upload | download | tree | diff | zip | link | rm
                                      sessions' files: inputs given and outputs shared
                                      (Runtime API)
  tenant        reset | keys | signing-keys | models | usage | calls | budgets | tool-policy |
                settings | coverage | mcp
                                      the Tenant's settings (Management API, a management key)
  local         ls | delete | logs | reset | sandbox | telemetry
                                      the Tenants on this machine (Docker and kubectl)

A command acts on the local Tenant --tenant names, else the linked project's, else (outside a
project) the default Tenant; NYLORUN_HOME sets its Host root (default
~/.nylorun/tenants/<name>). Without --tenant, NYLORUN_RUNTIME_URL names a remote installation:
with NYLORUN_MANAGEMENT_KEY for status, doctor sandbox and tenant; with NYLORUN_SERVER_KEY, or an
identity provider's token in NYLORUN_TOKEN, for apply, agents, sessions and
files.
The Runtime API groups act for a person with --as <subject> [--scope <scope>]...`;

const localUsage = `nylorun local <command>

The Tenants on this machine (Docker Compose), one per project:
  ls [--json]                         the Tenants on this machine, with their memory in use
  delete <tenant> --yes               remove a Tenant: containers, volumes and its Host root, with
                                      the vault key (KEK)
  logs [service] [--tenant <name>] [-f] [--tail <n>]
                                      container logs
  reset [--tenant <name>] [--yes]     delete the Tenant's data (volumes, tenant/ and vault key); the
                                      next start creates it anew
  sandbox enable | disable | status   run the Tenant's sandboxes as pods on a Kubernetes cluster
                                      (nylorun local sandbox --help)
  telemetry [status|enable|disable]   Studio's anonymous usage analytics (on unless disabled,
                                      NYLORUN_TELEMETRY_DISABLED=1, DO_NOT_TRACK=1 or CI)`;

/** Commands that moved into a group, or were removed. */
const MOVED: Record<string, string> = {
  logs: "nylorun logs moved: nylorun local logs",
  ls: "nylorun ls moved: nylorun local ls",
  delete: "nylorun delete moved: nylorun local delete",
  telemetry: "nylorun telemetry moved: nylorun local telemetry",
  reset:
    "nylorun reset moved: nylorun local reset deletes a local Tenant's volumes; nylorun tenant reset clears its sessions through the Management API",
  environments:
    "nylorun environments was removed: each session owns its sandbox (nylorun sessions sandbox, nylorun sessions secrets). Environment manifests are the runtime section of an agent (nylorun migrate v8).",
  workspaces:
    "nylorun workspaces was removed: each session owns its sandbox and secrets. Use nylorun sessions sandbox <command> <session> and nylorun sessions secrets <command> <session>, and group sessions with --metadata <key=value>.",
  "agent-manifests": "nylorun agent-manifests is nylorun agents: agents are the named, versioned definitions (list, get, versions, diff, rm).",
  artifacts: "nylorun artifacts is nylorun files: a session's inputs and outputs (list, get, upload, download, tree, diff, zip, link, rm).",
  key: "nylorun key moved: nylorun tenant keys put|list|rm",
  keys: "nylorun keys is nylorun tenant keys put|list|rm",
  mcp: "nylorun mcp moved: nylorun tenant mcp inspect <url>",
  configure: "nylorun configure is nylorun tenant models set",
  access: "nylorun access is nylorun tenant signing-keys list|rotate|revoke",
  env: 'nylorun env was removed: the SDKs read the Project link themselves. For a process outside the project, give it a key of its own (nylorun tenant keys put <id>) and the Runtime URL "nylorun status" prints.',
  dev: "nylorun dev was removed: run `npx nylorun start` in your project (it creates the project's Tenant and the Project link), then your project's `npm run dev`.",
  runtime: "nylorun runtime was removed: nylorun serve runs a project's agents on this computer, and nylorun up|down|status an installation in Docker Compose.",
};

const SANDBOX_MOVED: Record<string, string> = {
  ls: "nylorun sandbox ls moved: nylorun sessions list (each session owns its sandbox)",
  list: "nylorun sandbox ls moved: nylorun sessions list (each session owns its sandbox)",
  rm: "nylorun sandbox rm moved: nylorun sessions rm <session> (its sandbox goes with it)",
  delete: "nylorun sandbox rm moved: nylorun sessions rm <session> (its sandbox goes with it)",
};

const LOCAL_UI_REMOVED =
  "--local-ui was removed: Studio runs in its own container. Run nylorun studio.";

const usageError = (message: string) => new CliError(message, 2);

/** `nylorun local <command>`: the Docker and kubectl commands of this machine's Tenants. */
async function local(args: readonly string[]): Promise<number> {
  const [command, ...rest] = args;
  if (command === "--help" || command === "-h") {
    console.log(localUsage);
    return 0;
  }
  if (command === "ls" || command === "delete" || command === "logs" || command === "reset")
    return stackCommand(command, rest, baselineEnv());
  if (command === "sandbox") {
    const [sub] = rest;
    if (sub && SANDBOX_MOVED[sub]) throw usageError(SANDBOX_MOVED[sub]);
    const { runSandboxCommand, sandboxUsage } = await import("./sandbox/commands.js");
    if (sub === "--help" || sub === "-h") {
      console.log(`nylorun local sandbox <enable|disable|status>\n\n${sandboxUsage}`);
      return 0;
    }
    const { spawnKubectl } = await import("./sandbox/kubectl.js");
    const deps = defaultStackDeps(baselineEnv());
    return runSandboxCommand(rest, { stack: deps, kubectl: spawnKubectl(deps.env) });
  }
  if (command === "telemetry") {
    const { telemetryCommand } = await import("./telemetry.js");
    const { defaultNylorunRoot } = await import("./stack/stacks.js");
    return telemetryCommand(rest, {
      nylorunRoot: defaultNylorunRoot(),
      env: baselineEnv(),
      out: (line) => console.log(line),
    });
  }
  throw usageError(command ? `Unknown local command ${command}.\n${localUsage}` : localUsage);
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === "--help" || command === "-h")
    return void console.log(usage);
  if (command === "--version" || command === "-v" || command === "version") {
    const { cliVersion } = await import("./stack/versions.js");
    return void console.log(cliVersion());
  }
  refuseNativeWindows();

  if (command === "sandbox") {
    const sub = args[0];
    throw usageError(
      (sub && SANDBOX_MOVED[sub]) ??
        `nylorun sandbox moved: nylorun local sandbox ${sub && !sub.startsWith("-") ? sub : "enable|disable|status"}`,
    );
  }
  const moved = MOVED[command];
  if (moved) throw usageError(moved);
  if (command === "status" && args.includes("--env")) throw usageError(MOVED.env!);

  if (command === "run" || command === "serve") {
    // The local Runtime, bundled beside this file (runtime/local).
    const bundle = new URL("./local/index.js", import.meta.url).href;
    const { runCommand: run, serveCommand: serve } = (await import(bundle)) as Record<"runCommand" | "serveCommand", (args: string[]) => Promise<number>>;
    process.exitCode = await (command === "run" ? run! : serve!)(args);
    return;
  }

  const env = baselineEnv();
  if (command === "studio") {
    if (args.includes("--local-ui")) throw usageError(LOCAL_UI_REMOVED);
    process.exitCode = await studioCommand(args, env);
    return;
  }
  if (command === "status" && !args.includes("--tenant")) {
    // An installation the environment names answers through the Management API.
    const { remoteConnection } = await import("./client/target.js");
    if (remoteConnection(env, "management")) {
      const { remoteStatus } = await import("./client/tenant.js");
      process.exitCode = await remoteStatus(defaultStackDeps(env), args);
      return;
    }
  }
  if (["up", "start", "down", "stop", "status"].includes(command)) {
    process.exitCode = await stackCommand(command, args, env);
    return;
  }
  if (command === "local") {
    process.exitCode = await local(args);
    return;
  }
  if (command === "tenant") {
    const { tenantCommand } = await import("./client/tenant.js");
    process.exitCode = await tenantCommand(defaultStackDeps(env), args);
    return;
  }
  if (
    command === "apply" ||
    command === "check" ||
    command === "init" ||
    command === "migrate" ||
    command === "export" ||
    command === "pull" ||
    command === "chat" ||
    command === "agents" ||
    command === "sessions" ||
    command === "files"
  ) {
    const group = {
      apply: async () => (await import("./client/apply.js")).applyCommand,
      check: async () => (await import("./client/folder.js")).checkCommand,
      init: async () => (await import("./client/folder.js")).initCommand,
      migrate: async () => (await import("./client/migrate.js")).migrateCommand,
      export: async () => (await import("./client/convert.js")).exportCommand,
      pull: async () => (await import("./client/convert.js")).pullCommand,
      chat: async () => (await import("./client/chat.js")).chatCommand,
      agents: async () => (await import("./client/agents.js")).agentsCommand,
      sessions: async () => (await import("./client/sessions.js")).sessionsCommand,
      files: async () => (await import("./client/artifacts.js")).filesCommand,
    }[command];
    process.exitCode = await (await group())(defaultStackDeps(env), args);
    return;
  }
  if (command === "doctor") {
    const [topic, ...options] = args;
    if (topic === "sandbox") {
      const usage = "Usage: nylorun doctor sandbox [--tenant <name>] [--json]";
      if (options.some(isHelp)) throw new HelpRequest(usage);
      const tenantAt = options.indexOf("--tenant");
      const tenant = tenantAt < 0 ? undefined : options[tenantAt + 1];
      const rest = options.filter((_, index) => index !== tenantAt && index !== tenantAt + 1);
      if ((tenantAt >= 0 && (!tenant || tenant.startsWith("-"))) || rest.some((option) => option !== "--json"))
        throw usageError(usage);
      const { doctorSandbox } = await import("./client/doctor.js");
      await doctorSandbox(defaultStackDeps(env), {
        json: rest.includes("--json"),
        ...(tenant ? { tenant } : {}),
      });
      return;
    }
    const usage = "Usage: nylorun doctor [--json] | nylorun doctor sandbox [--tenant <name>] [--json]";
    if (args.some(isHelp)) throw new HelpRequest(usage);
    if (args.some((option) => option !== "--json")) throw usageError(usage);
    const { doctorStack } = await import("./doctor.js");
    process.exitCode = await doctorStack({ json: args.includes("--json"), env });
    return;
  }

  throw usageError(usage);
}

runCommand(main);
