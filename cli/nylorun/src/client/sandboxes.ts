/**
 * `nylorun sessions sandbox` and `nylorun sessions secrets` (protocol 21): each session's own
 * sandbox (a computer with its `/workspace` disk, its disk versions and one vault of secrets),
 * which its subagents and flows share and which is deleted with the session. Through the Runtime
 * API of the installation `target.ts` picks: read it, change its computer, stop or reset it, keep
 * and restore versions of its disk, read its events, and write its secrets. A secret's value comes
 * from a file or standard input, never from the command line, and no command reads one back. None
 * of them starts a local Tenant.
 */
import type { SandboxEventType } from "@nylorun/agents";
import { HelpRequest, isHelp } from "../errors.js";
import type { StackDeps } from "../stack/commands.js";
import { readSecret } from "./io.js";
import {
  integerFlag,
  parseFlags,
  positional,
  printJson,
  readJson,
  runtimeCall,
  runtimeClient,
  usageError,
} from "./runtime.js";

export const sandboxUsage = `nylorun sessions sandbox <command>

A session's own sandbox (its computer, /workspace disk and disk versions; its subagents and
flows run on it too), by session id:
  get <session>                       its settings, state, sessions and disk, as JSON
  computer <session> <computer.json|-> | --clear
                                      change the session's own computer settings (network,
                                      env, setup, packages) from its next start; --clear goes
                                      back to its agent version's
  stop <session>                      stop its computer (the disk is kept)
  reset <session>                     reset its disk to empty
  snapshot <session>                  keep a version of its disk
  versions <session>                  its disk versions
  restore <session> <version|latest>  put a version of its disk back
  delete-version <session> <version>
  events <session> [--from <n>] [--types <type,…>] [--since <time>] [--until <time>]
                                      its events (lifecycle, and sandbox.egress for every
                                      connection, naming the turns running), as JSON`;

export const secretsUsage = `nylorun sessions secrets <command>

A session's secrets, for its shell and MCP servers (never read back):
  list <session>                      their names, types and bindings (never a value)
  get <session> <name>
  put <session> <name>                the value of a slot its agent version declares, piped in
                                      on standard input
  put <session> <name> <secret.json|->
                                      create or replace a secret: {"type": "bearer", ...}, or a
                                      slot's {"headers": {...}} or {"value": ...}, read from a
                                      file or standard input
      [--via <url>] [--tool-prefix <prefix>]
                                      a bearer or headers secret's routing: where its requests
                                      go (over the slot's via) and the gateway's tool prefix
  rm <session> <name>`;

type Client = Awaited<ReturnType<typeof runtimeClient>>["client"];

/** A command that takes one session id and prints the Runtime's answer. */
function byId(name: string, call: (client: Client, sessionId: string) => Promise<unknown>) {
  return async (deps: StackDeps, args: readonly string[]): Promise<number> => {
    const usage = `nylorun sessions sandbox ${name} <session>`;
    const flags = parseFlags(args, {}, usage);
    const [id] = positional(flags, 1, usage);
    const { client } = await runtimeClient(deps, flags);
    printJson(deps, await runtimeCall(() => call(client, id!)));
    return 0;
  };
}

async function computer(deps: StackDeps, args: readonly string[]): Promise<number> {
  const usage = "nylorun sessions sandbox computer <session> <computer.json|-> | --clear";
  const flags = parseFlags(args, { booleans: ["--clear"] }, usage);
  const clear = flags.booleans.has("--clear");
  const [id, path] = flags.rest as [string | undefined, string | undefined];
  if (id === undefined || flags.rest.length > 2 || clear === (path !== undefined)) throw usageError(`Usage: ${usage}`);
  const settings = clear ? null : await readJson(path!, "The computer settings");
  const { client } = await runtimeClient(deps, flags);
  printJson(deps, await runtimeCall(() => client.sandboxes.patch(id, { computer: settings as never })));
  return 0;
}

async function restore(deps: StackDeps, args: readonly string[]): Promise<number> {
  const usage = "nylorun sessions sandbox restore <session> <version|latest>";
  const flags = parseFlags(args, {}, usage);
  const [id, version] = positional(flags, 2, usage);
  if (version !== "latest" && !/^[1-9]\d*$/.test(version!))
    throw usageError("The version is a positive number or latest.");
  const { client } = await runtimeClient(deps, flags);
  printJson(deps, await runtimeCall(() => client.sandboxes.restore(id!, version === "latest" ? "latest" : Number(version))));
  return 0;
}

async function deleteVersion(deps: StackDeps, args: readonly string[]): Promise<number> {
  const usage = "nylorun sessions sandbox delete-version <session> <version>";
  const flags = parseFlags(args, {}, usage);
  const [id, version] = positional(flags, 2, usage);
  if (!/^[1-9]\d*$/.test(version!)) throw usageError("The version is a positive number.");
  const { client } = await runtimeClient(deps, flags);
  printJson(deps, await runtimeCall(() => client.sandboxes.deleteVersion(id!, Number(version))));
  return 0;
}

async function events(deps: StackDeps, args: readonly string[]): Promise<number> {
  const usage =
    "nylorun sessions sandbox events <session> [--from <n>] [--types <type,…>] [--since <time>] [--until <time>]";
  const flags = parseFlags(args, { values: ["--from", "--types", "--since", "--until"] }, usage);
  const [id] = positional(flags, 1, usage);
  const from = integerFlag(flags, "--from");
  const types = flags.values.get("--types")?.split(",").map((type) => type.trim()).filter(Boolean) as
    | SandboxEventType[]
    | undefined;
  const since = flags.values.get("--since");
  const until = flags.values.get("--until");
  const { client } = await runtimeClient(deps, flags);
  printJson(
    deps,
    await runtimeCall(() =>
      client.sandboxes.events(id!, {
        ...(from === undefined ? {} : { from }),
        ...(types === undefined || types.length === 0 ? {} : { types }),
        ...(since === undefined ? {} : { since }),
        ...(until === undefined ? {} : { until }),
      }),
    ),
  );
  return 0;
}

const SANDBOX_COMMANDS: Record<string, (deps: StackDeps, args: readonly string[]) => Promise<number>> = {
  get: byId("get", (client, id) => client.sandboxes.get(id)),
  computer,
  stop: byId("stop", (client, id) => client.sandboxes.stop(id)),
  reset: byId("reset", (client, id) => client.sandboxes.reset(id)),
  snapshot: byId("snapshot", (client, id) => client.sandboxes.snapshot(id)),
  versions: byId("versions", (client, id) => client.sandboxes.versions(id)),
  restore,
  "delete-version": deleteVersion,
  events,
};

/** `nylorun sessions sandbox <command> ...` */
export async function sandboxCommand(deps: StackDeps, args: readonly string[]): Promise<number> {
  const [sub, ...rest] = args;
  if (isHelp(sub)) throw new HelpRequest(sandboxUsage);
  const command = sub !== undefined && Object.hasOwn(SANDBOX_COMMANDS, sub) ? SANDBOX_COMMANDS[sub] : undefined;
  if (!command) throw usageError(sub ? `Unknown sessions sandbox command ${sub}.\n${sandboxUsage}` : sandboxUsage);
  return command(deps, rest);
}

/** `nylorun sessions secrets <command> ...` */
export async function secretsCommand(deps: StackDeps, args: readonly string[]): Promise<number> {
  const [verb, ...rest] = args;
  if (isHelp(verb)) throw new HelpRequest(secretsUsage);
  if (verb === "list" || verb === "ls") {
    const usage = "nylorun sessions secrets list <session>";
    const flags = parseFlags(rest, {}, usage);
    const [id] = positional(flags, 1, usage);
    const { client } = await runtimeClient(deps, flags);
    printJson(deps, await runtimeCall(() => client.secrets.list(id!)));
    return 0;
  }
  if (verb === "get") {
    const usage = "nylorun sessions secrets get <session> <name>";
    const flags = parseFlags(rest, {}, usage);
    const [id, name] = positional(flags, 2, usage);
    const { client } = await runtimeClient(deps, flags);
    printJson(deps, await runtimeCall(() => client.secrets.get(id!, name!)));
    return 0;
  }
  if (verb === "put") {
    const usage =
      "nylorun sessions secrets put <session> <name> [<secret.json|->] [--via <url>] [--tool-prefix <prefix>]";
    const flags = parseFlags(rest, { values: ["--via", "--tool-prefix"] }, usage);
    if (flags.rest.length < 2 || flags.rest.length > 3) throw usageError(`Usage: ${usage}`);
    const [id, name, path] = flags.rest as [string, string, string | undefined];
    // This installation's routing of a bearer or headers secret (`secret-routing`).
    const via = flags.values.get("--via");
    const toolPrefix = flags.values.get("--tool-prefix");
    const routing = { ...(via === undefined ? {} : { via }), ...(toolPrefix === undefined ? {} : { toolPrefix }) };
    if (path === undefined) {
      // A slot its agent version declares: the value only, piped in; the binding is the slot's.
      const value = await readSecret(
        deps,
        `value of ${name}`,
        `printf %s "$TOKEN" | nylorun sessions secrets put ${id} ${name}`,
      );
      const { client } = await runtimeClient(deps, flags);
      printJson(deps, await runtimeCall(() => client.secrets.put(id, name, { value, ...routing })));
      return 0;
    }
    const secret = await readJson(path, "The secret");
    // Without a type, a slot's value: { "value": … } or { "headers": { … } }, with via and toolPrefix.
    if (typeof secret.type !== "string" && secret.value === undefined && secret.headers === undefined)
      throw usageError('The secret needs a "type", or is a slot\'s "value" or "headers".');
    const { client } = await runtimeClient(deps, flags);
    printJson(deps, await runtimeCall(() => client.secrets.put(id, name, { ...secret, ...routing } as never)));
    return 0;
  }
  if (verb === "rm" || verb === "delete") {
    const usage = "nylorun sessions secrets rm <session> <name>";
    const flags = parseFlags(rest, {}, usage);
    const [id, name] = positional(flags, 2, usage);
    const { client } = await runtimeClient(deps, flags);
    await runtimeCall(() => client.secrets.delete(id!, name!));
    deps.out(`Deleted secret ${name} of session ${id}.`);
    return 0;
  }
  throw usageError(`Usage: nylorun sessions secrets <list|get|put|rm> …\n\n${secretsUsage}`);
}
