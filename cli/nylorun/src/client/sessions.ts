/**
 * `nylorun sessions`: the Tenant's sessions (`/v1/sessions`, Runtime API): open one on an agent
 * (a session names an agent, `name` or `name@n`, keeps that version for its life, and owns its
 * sandbox (protocol 21); its id is the caller's to choose), send
 * it a message, answer what it waits for, watch its events, read its history, usage, calls and
 * traces, and delete it. `exec` runs a command in the session's sandbox, as an app's own tool
 * would; `sandbox` and `secrets` read and change that sandbox (`./sandboxes.ts`).
 */
import { randomUUID } from "node:crypto";
import type { JsonValue, MessagePart } from "@nylorun/agents";
import { parseAgentManifestRef } from "@nylorun/core/contracts";
import { CliError } from "../errors.js";
import type { StackDeps } from "../stack/commands.js";
import { sandboxCommand, sandboxUsage, secretsCommand, secretsUsage } from "./sandboxes.js";
import {
  integerFlag,
  labelsOf,
  parseFlags,
  parseJsonArgument,
  positional,
  printCursor,
  printJson,
  printTable,
  runtimeCall,
  runtimeClient,
  runtimeFlagsUsage,
  usageError,
} from "./runtime.js";

export const sessionsUsage = `nylorun sessions <command>

The Tenant's sessions, through the Runtime API with an application key (or NYLORUN_TOKEN).

  list [--agent <name>] [--status <status>] [--owner <user>]
       [--metadata <key=value>]... [--limit <n>] [--cursor <c>] [--json]
                                      --agent: of that agent; --metadata: group sessions by it
                                      (per user, per project)
  create --agent <name>[@<n>] [--metadata <key=value>]... [--owner <user>] [--id <id>]
         [--keep] [--from <session>[@<version|latest>]] [--info <json>] [--message <text>]
                                      open a session on an agent (its latest version, or version
                                      n, kept for its life), with a sandbox of its own; --keep
                                      keeps it past the Tenant's retention; --from starts its disk
                                      as a copy of another session's disk version; --message sends
                                      its first message; prints its id
  get <id>                            the session: agent version, status, active turn, what it
                                      waits for
  rm <id> | rm --metadata <key=value>...
                                      delete a session, or every session with that metadata, with
                                      its history, sandbox and secrets (refused while its turn
                                      runs)
  send <id> [<text>] [--data <json>] [--file <artifact>[@<version>]]... [--idempotency-key <k>]
       [--reject-if-busy]             start a turn with text, JSON data or files (artifacts); while
                                      a turn runs the message waits in the session's queue, or is
                                      refused with --reject-if-busy
  approve <id> <interaction> [--deny] approve (or deny) a held tool call
  respond <id> <interaction> <json>   answer a question the agent asked
  cancel <id> [--reason <text>]       cancel the running turn
  watch <id> [--follow] [--cursor <c>]
                                      the session's events as JSON lines until interrupted;
                                      --follow adds the sessions of agents it uses as tools
  history <id> [--agent <a>] [--limit <n>] [--cursor <c>]
  usage <id> [--turn <id>]            tokens and cost
  calls <id> [--tool] [--turn <id>] [--limit <n>] [--cursor <c>]
                                      model calls (--tool: tool calls)
  trace <id> <turn>                   the turn's spans as OTLP JSON
  exec <id> [--timeout <s>] -- <command>...
                                      run a command in the session's sandbox (bash); exits with
                                      its exit code
  sandbox <command>                   the session's sandbox: get | computer | stop | reset |
                                      snapshot | versions | restore | delete-version | events
  secrets <command>                   the session's secrets: list | get | put | rm

${runtimeFlagsUsage}`;

/** What `--environment`, `--workspace` and `--manifest` say now: a session names an agent and owns its sandbox. */
const ENVIRONMENT_REMOVED =
  "--environment was removed: a session names an agent (--agent <name>) and owns its sandbox and secrets.";
const WORKSPACE_REMOVED =
  "--workspace was removed: each session owns its sandbox. Group sessions with --metadata <key=value>, and start a session's disk from another's with --from <session>.";
const MANIFEST_REMOVED = "--manifest was removed: agents are definitions now. Pass --agent <name>.";

async function list(deps: StackDeps, args: readonly string[]): Promise<number> {
  const usage =
    "nylorun sessions list [--agent <name>] [--status <s>] [--owner <user>] [--metadata <key=value>]... [--limit <n>] [--cursor <c>] [--json]";
  if (args.includes("--environment")) throw usageError(ENVIRONMENT_REMOVED);
  if (args.includes("--workspace")) throw usageError(WORKSPACE_REMOVED);
  if (args.includes("--manifest")) throw usageError(MANIFEST_REMOVED);
  const flags = parseFlags(
    args,
    {
      booleans: ["--json"],
      values: ["--agent", "--status", "--owner", "--limit", "--cursor"],
      lists: ["--metadata"],
    },
    usage,
  );
  positional(flags, 0, usage);
  const value = (name: string) => flags.values.get(name);
  // Checked before the Tenant is reached, so a malformed flag is a usage error.
  const limit = integerFlag(flags, "--limit");
  const metadata = labelsOf(flags, "--metadata");
  const { client } = await runtimeClient(deps, flags);
  const page = await runtimeCall(() =>
    client.sessions.page({
      ...(value("--agent") ? { agent: value("--agent") } : {}),
      ...(value("--status") ? { status: value("--status") as never } : {}),
      ...(value("--owner") ? { ownerUserId: value("--owner") } : {}),
      ...(metadata ? { metadata } : {}),
      ...(limit === undefined ? {} : { limit }),
      ...(value("--cursor") ? { cursor: value("--cursor") } : {}),
    }),
  );
  if (flags.booleans.has("--json")) {
    printJson(deps, page);
    return 0;
  }
  if (page.sessions.length === 0) deps.out("No sessions.");
  else
    printTable(deps, [
      ["ID", "AGENT", "SANDBOX OF", "OWNER", "STATUS", "LAST EVENT"],
      ...page.sessions.map((session) => [
        session.id,
        session.agent ? `${session.agent.name}@${session.agent.version}` : "-",
        session.sandboxOf,
        session.ownerUserId,
        session.status,
        session.lastEventAt ?? "-",
      ]),
    ]);
  printCursor(deps, page.nextCursor);
  return 0;
}

/** `--from <session>[@<version|latest>]`: the disk version a new session's disk starts from (default latest). */
function fromOf(value: string | undefined): { session: string; version: number | "latest" } | undefined {
  if (value === undefined) return undefined;
  const at = value.lastIndexOf("@");
  const session = at < 0 ? value : value.slice(0, at);
  const version = at < 0 ? "latest" : value.slice(at + 1);
  if (session === "" || (version !== "latest" && !/^[1-9]\d*$/.test(version)))
    throw usageError(`--from is <session>, <session>@<version> or <session>@latest, not ${value}.`);
  return { session, version: version === "latest" ? "latest" : Number(version) };
}

async function create(deps: StackDeps, args: readonly string[]): Promise<number> {
  const usage =
    "nylorun sessions create --agent <name>[@<n>] [--metadata <key=value>]... [--owner <user>] [--id <id>] [--keep] [--from <session>[@<version|latest>]] [--info <json>] [--message <text>]";
  if (args.includes("--environment")) throw usageError(ENVIRONMENT_REMOVED);
  if (args.includes("--workspace")) throw usageError(WORKSPACE_REMOVED);
  const flags = parseFlags(
    args,
    {
      booleans: ["--keep"],
      values: ["--agent", "--owner", "--id", "--info", "--message", "--from"],
      lists: ["--metadata"],
    },
    usage,
  );
  positional(flags, 0, usage);
  const agent = flags.values.get("--agent");
  if (!agent) throw usageError(`Usage: ${usage}`);
  if (parseAgentManifestRef(agent) === undefined)
    throw usageError(`--agent is an agent's name, or name@version such as triage@3, not ${agent}.`);
  const info = flags.values.get("--info");
  const parsedInfo = info === undefined ? undefined : parseJsonArgument(info, "--info");
  if (parsedInfo !== undefined && (!parsedInfo || typeof parsedInfo !== "object" || Array.isArray(parsedInfo)))
    throw usageError("--info must be a JSON object.");
  const id = flags.values.get("--id");
  const from = fromOf(flags.values.get("--from"));
  const ownerUserId = flags.values.get("--owner");
  const message = flags.values.get("--message");
  const metadata = labelsOf(flags, "--metadata");
  const { client } = await runtimeClient(deps, flags);
  const session = await runtimeCall(() =>
    client.createSession({
      agent,
      ...(flags.booleans.has("--keep") ? { keep: true } : {}),
      ...(from ? { from } : {}),
      ...(metadata ? { metadata } : {}),
      ...(ownerUserId ? { ownerUserId } : {}),
      ...(id ? { id } : {}),
      ...(parsedInfo ? { info: parsedInfo as Record<string, unknown> } : {}),
      ...(message === undefined ? {} : { message }),
    }),
  );
  deps.out(session.id);
  return 0;
}

async function remove(deps: StackDeps, args: readonly string[]): Promise<number> {
  const usage = "nylorun sessions rm <id> | nylorun sessions rm --metadata <key=value>...";
  const flags = parseFlags(args, { lists: ["--metadata"] }, usage);
  const metadata = labelsOf(flags, "--metadata");
  if (metadata) {
    positional(flags, 0, usage);
    const { client } = await runtimeClient(deps, flags);
    const deleted = await runtimeCall(() => client.deleteSessions({ metadata }));
    deps.out(`Deleted ${deleted.deleted.length} ${deleted.deleted.length === 1 ? "session" : "sessions"}.`);
    for (const skipped of deleted.skipped ?? []) deps.err(`  skipped ${skipped.id} (${skipped.code})`);
    return 0;
  }
  const [id] = positional(flags, 1, usage);
  const { client } = await runtimeClient(deps, flags);
  const deleted = await runtimeCall(() => client.session(id!).delete());
  if (!deleted.deleted) {
    deps.err(`No session ${id}.`);
    return 1;
  }
  deps.out(`Deleted session ${id}${deleted.sandboxDeleted ? ", with its sandbox and secrets" : ""}.`);
  return 0;
}

async function get(deps: StackDeps, args: readonly string[]): Promise<number> {
  const usage = "nylorun sessions get <id>";
  const flags = parseFlags(args, {}, usage);
  const [id] = positional(flags, 1, usage);
  const { client } = await runtimeClient(deps, flags);
  printJson(deps, await runtimeCall(() => client.session(id!).inspect()));
  return 0;
}

/** `artifact` or `artifact@version`, as a file part. */
function filePart(value: string): MessagePart {
  const at = value.lastIndexOf("@");
  if (at <= 0) return { type: "file", artifactId: value };
  const version = value.slice(at + 1);
  if (!/^[1-9]\d*$/.test(version)) throw usageError(`--file ${value}: the version must be a positive number.`);
  return { type: "file", artifactId: value.slice(0, at), version: Number(version) };
}

async function send(deps: StackDeps, args: readonly string[]): Promise<number> {
  const usage =
    "nylorun sessions send <id> [<text>] [--data <json>] [--file <artifact>[@<version>]]... [--idempotency-key <k>] [--reject-if-busy]";
  const flags = parseFlags(
    args,
    { values: ["--data", "--idempotency-key"], lists: ["--file"], booleans: ["--reject-if-busy"] },
    usage,
  );
  if (flags.rest.length < 1 || flags.rest.length > 2) throw usageError(`Usage: ${usage}`);
  const [id, text] = flags.rest as [string, string | undefined];
  const data = flags.values.get("--data");
  const files = flags.lists.get("--file") ?? [];
  if (data !== undefined && (text !== undefined || files.length))
    throw usageError("--data is a message of its own: pass it without text or --file.");
  if (data === undefined && text === undefined && files.length === 0)
    throw usageError(`Nothing to send. Usage: ${usage}`);
  const parts = files.map(filePart);
  const options = {
    idempotencyKey: flags.values.get("--idempotency-key") ?? randomUUID(),
    ...(flags.booleans.has("--reject-if-busy") ? { delivery: "reject" as const } : {}),
  };
  const { client } = await runtimeClient(deps, flags);
  const session = client.session(id);
  const accepted = await runtimeCall(() =>
    data !== undefined
      ? session.input(parseJsonArgument(data, "--data") as JsonValue, options)
      : parts.length
        ? session.inputParts([...(text ? [{ type: "text" as const, text }] : []), ...parts], options)
        : session.input(text!, options),
  );
  printJson(deps, accepted);
  return 0;
}

async function approve(deps: StackDeps, args: readonly string[]): Promise<number> {
  const usage = "nylorun sessions approve <id> <interaction> [--deny]";
  const flags = parseFlags(args, { booleans: ["--deny"] }, usage);
  const [id, interaction] = positional(flags, 2, usage);
  const { client } = await runtimeClient(deps, flags);
  printJson(
    deps,
    await runtimeCall(() =>
      client.session(id!).approve(interaction!, !flags.booleans.has("--deny"), { idempotencyKey: randomUUID() }),
    ),
  );
  return 0;
}

async function respond(deps: StackDeps, args: readonly string[]): Promise<number> {
  const usage = "nylorun sessions respond <id> <interaction> <json>";
  const flags = parseFlags(args, {}, usage);
  const [id, interaction, value] = positional(flags, 3, usage);
  const answer = parseJsonArgument(value!, "The answer") as JsonValue;
  const { client } = await runtimeClient(deps, flags);
  printJson(
    deps,
    await runtimeCall(() => client.session(id!).respond(interaction!, answer, { idempotencyKey: randomUUID() })),
  );
  return 0;
}

async function cancel(deps: StackDeps, args: readonly string[]): Promise<number> {
  const usage = "nylorun sessions cancel <id> [--reason <text>]";
  const flags = parseFlags(args, { values: ["--reason"] }, usage);
  const [id] = positional(flags, 1, usage);
  const reason = flags.values.get("--reason");
  const { client } = await runtimeClient(deps, flags);
  printJson(
    deps,
    await runtimeCall(() =>
      client.session(id!).cancel({ idempotencyKey: randomUUID(), ...(reason ? { reason } : {}) }),
    ),
  );
  return 0;
}

async function watch(deps: StackDeps, args: readonly string[]): Promise<number> {
  const usage = "nylorun sessions watch <id> [--follow] [--cursor <c>]";
  const flags = parseFlags(args, { booleans: ["--follow"], values: ["--cursor"] }, usage);
  const [id] = positional(flags, 1, usage);
  const cursor = flags.values.get("--cursor");
  const { client } = await runtimeClient(deps, flags);
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    await runtimeCall(async () => {
      for await (const event of client.session(id!).observe({
        follow: flags.booleans.has("--follow"),
        signal: controller.signal,
        ...(cursor ? { cursor } : {}),
      }))
        deps.out(JSON.stringify(event));
    });
  } catch (error) {
    if (!controller.signal.aborted) throw error;
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
  return 0;
}

async function history(deps: StackDeps, args: readonly string[]): Promise<number> {
  const usage = "nylorun sessions history <id> [--agent <a>] [--limit <n>] [--cursor <c>]";
  const flags = parseFlags(args, { values: ["--agent", "--limit", "--cursor"] }, usage);
  const [id] = positional(flags, 1, usage);
  const limit = integerFlag(flags, "--limit");
  const agent = flags.values.get("--agent");
  const cursor = flags.values.get("--cursor");
  const { client } = await runtimeClient(deps, flags);
  printJson(
    deps,
    await runtimeCall(() =>
      client.session(id!).history({
        ...(agent ? { agent } : {}),
        ...(cursor ? { cursor } : {}),
        ...(limit === undefined ? {} : { limit }),
      }),
    ),
  );
  return 0;
}

async function usageOf(deps: StackDeps, args: readonly string[]): Promise<number> {
  const usage = "nylorun sessions usage <id> [--turn <id>]";
  const flags = parseFlags(args, { values: ["--turn"] }, usage);
  const [id] = positional(flags, 1, usage);
  const turnId = flags.values.get("--turn");
  const { client } = await runtimeClient(deps, flags);
  printJson(deps, await runtimeCall(() => client.session(id!).usage(turnId ? { turnId } : {})));
  return 0;
}

async function calls(deps: StackDeps, args: readonly string[]): Promise<number> {
  const usage = "nylorun sessions calls <id> [--tool] [--turn <id>] [--limit <n>] [--cursor <c>]";
  const flags = parseFlags(args, { booleans: ["--tool"], values: ["--turn", "--limit", "--cursor"] }, usage);
  const [id] = positional(flags, 1, usage);
  const turnId = flags.values.get("--turn");
  const cursor = flags.values.get("--cursor");
  const limit = integerFlag(flags, "--limit");
  const options = {
    ...(turnId ? { turnId } : {}),
    ...(cursor ? { cursor } : {}),
    ...(limit === undefined ? {} : { limit }),
  };
  const { client } = await runtimeClient(deps, flags);
  const session = client.session(id!);
  const page = flags.booleans.has("--tool")
    ? await runtimeCall(() => session.toolCalls(options))
    : await runtimeCall(() => session.modelCalls(options));
  printJson(deps, page);
  return 0;
}

async function trace(deps: StackDeps, args: readonly string[]): Promise<number> {
  const usage = "nylorun sessions trace <id> <turn>";
  const flags = parseFlags(args, {}, usage);
  const [id, turn] = positional(flags, 2, usage);
  const { client } = await runtimeClient(deps, flags);
  printJson(deps, await runtimeCall(() => client.session(id!).trace(turn!)));
  return 0;
}

async function exec(deps: StackDeps, args: readonly string[]): Promise<number> {
  const usage = "nylorun sessions exec <id> [--timeout <s>] -- <command>...";
  const split = args.indexOf("--");
  const flags = parseFlags(split < 0 ? args : args.slice(0, split), { values: ["--timeout"] }, usage);
  if (split < 0 || split === args.length - 1) throw usageError(`Usage: ${usage}`);
  const [id] = positional(flags, 1, usage);
  const timeout = integerFlag(flags, "--timeout");
  const command = args.slice(split + 1).join(" ");
  const { client } = await runtimeClient(deps, flags);
  // The Runtime answers the tool's outcome: `completed` with its output, or why it did not run.
  const outcome = (await runtimeCall(() =>
    client.session(id!).sandbox.bash({ command, ...(timeout === undefined ? {} : { timeout }) }),
  )) as { kind?: string; output?: unknown; error?: { message?: string } };
  if (outcome.kind !== "completed")
    throw new CliError(
      `The command did not run (${outcome.kind ?? "no outcome"}): ${outcome.error?.message ?? JSON.stringify(outcome)}`,
      1,
    );
  const result = outcome.output as { exitCode?: number; stdout?: string; stderr?: string };
  if (result.stdout) deps.out(result.stdout.replace(/\n$/, ""));
  if (result.stderr) deps.err(result.stderr.replace(/\n$/, ""));
  return typeof result.exitCode === "number" ? result.exitCode : 0;
}

const COMMANDS: Record<string, (deps: StackDeps, args: readonly string[]) => Promise<number>> = {
  list,
  ls: list,
  create,
  get,
  rm: remove,
  delete: remove,
  send,
  approve,
  respond,
  cancel,
  watch,
  history,
  usage: usageOf,
  calls,
  trace,
  exec,
  sandbox: sandboxCommand,
  secrets: secretsCommand,
};

export { sandboxUsage, secretsUsage };

/** `nylorun sessions <command> ...` */
export async function sessionsCommand(deps: StackDeps, args: readonly string[]): Promise<number> {
  const [sub, ...rest] = args;
  if (sub === "--help" || sub === "-h") {
    deps.out(sessionsUsage);
    return 0;
  }
  const command = sub !== undefined && Object.hasOwn(COMMANDS, sub) ? COMMANDS[sub] : undefined;
  if (!command) throw usageError(sub ? `Unknown sessions command ${sub}.\n${sessionsUsage}` : sessionsUsage);
  return command(deps, rest);
}
