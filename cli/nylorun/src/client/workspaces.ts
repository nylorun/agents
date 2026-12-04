/**
 * `nylorun workspaces`: the Tenant's workspaces (protocol 19), where sessions run: each one an
 * id, metadata, a vault, a sandbox with its `/workspace` disk, and `keep`, naming no agent. Through
 * the Runtime API of the installation `target.ts` picks: create or find one by id, change its
 * metadata, `keep` or owner, stop, reset or delete it (with every session in it), keep and restore
 * versions of its disk, read its events, and write its secrets. A secret's value comes from a file
 * or standard input, never from the command line, and no command reads one back. None of them
 * starts a local Tenant.
 */
import type { WorkspaceEventType, WorkspaceView } from "@nylorun/agents";
import { HelpRequest, isHelp } from "../errors.js";
import { usageLinesOf, type StackDeps } from "../stack/commands.js";
import { readSecret } from "./io.js";
import {
  integerFlag,
  labelsOf,
  parseFlags,
  positional,
  printCursor,
  printJson,
  printTable,
  readJson,
  runtimeCall,
  runtimeClient,
  runtimeFlagsUsage,
  usageError,
} from "./runtime.js";

export const workspacesUsage = `nylorun workspaces <command>

The Tenant's workspaces (where sessions run: an id, metadata, a vault and a sandbox with its
/workspace disk), through the Runtime API with an application key (or NYLORUN_TOKEN). A session
opened without one gets a workspace of its own (keep false), deleted with its last session.

  list [--metadata <key=value>]... [--keep | --no-keep] [--state <state>]
       [--limit <n>] [--cursor <c>] [--json]
                                      id, keep, kind, the agent version its sandbox runs, state,
                                      sessions, owner and metadata
  get <id>                            the workspace, as JSON
  create [--metadata <key=value>]... [--owner <user>] [--no-keep]
                                      a new workspace with an id the Runtime makes (ws_…)
  put <id> [--metadata <key=value>]... [--owner <user>] [--keep | --no-keep]
                                      create it, or find it and replace its metadata, owner or
                                      keep
  stop <id> | reset <id>              stop its sandbox; reset its disk
  rm <id>                             delete it with every session in it, its sandbox, files and
                                      vault (refused while a turn runs in it)
  snapshot <id>                       keep a version of its disk
  versions <id>                       its disk versions
  restore <id> <version|latest>       put a version of its disk back
  delete-version <id> <version>
  events <id> [--from <n>] [--types <type,…>] [--since <time>] [--until <time>]
                                      its events (lifecycle, and workspace.egress for every
                                      connection, naming the turns running), as JSON
  secrets list <id>                   its secrets' names, types and bindings (never a value)
  secrets get <id> <name>
  secrets put <id> <name>             the value of a slot its agents declare, piped in on
                                      standard input
  secrets put <id> <name> <secret.json|->
                                      create or replace a secret: {"type": "bearer", ...}, or a
                                      slot's {"headers": {...}} or {"value": ...}, read from a file
                                      or standard input
      [--via <url>] [--tool-prefix <prefix>]
                                      a bearer or headers secret's routing: where its requests
                                      go (over the slot's via) and the gateway's tool prefix
  secrets rm <id> <name>

${runtimeFlagsUsage}`;

/** The agent version a workspace's sandbox runs, as the list prints it. */
export function sandboxOf(workspace: Pick<WorkspaceView, "sandboxAgent">): string {
  const agent = workspace.sandboxAgent;
  return agent ? `${agent.name}@${agent.version}` : "-";
}

/** `--keep` or `--no-keep`, when given. */
function keepOf(flags: ReturnType<typeof parseFlags>): boolean | undefined {
  const keep = flags.booleans.has("--keep");
  const drop = flags.booleans.has("--no-keep");
  if (keep && drop) throw usageError("Give --keep or --no-keep, not both.");
  return keep ? true : drop ? false : undefined;
}

async function list(deps: StackDeps, args: readonly string[]): Promise<number> {
  const usage =
    "nylorun workspaces list [--metadata <key=value>]... [--keep | --no-keep] [--state <state>] [--limit <n>] [--cursor <c>] [--json]";
  const flags = parseFlags(
    args,
    { booleans: ["--json", "--keep", "--no-keep"], values: ["--limit", "--cursor", "--state"], lists: ["--metadata"] },
    usage,
  );
  positional(flags, 0, usage);
  const metadata = labelsOf(flags, "--metadata");
  const state = flags.values.get("--state");
  const keep = keepOf(flags);
  const filter = {
    ...(metadata ? { metadata } : {}),
    ...(keep === undefined ? {} : { keep }),
    ...(state ? { state } : {}),
  };
  const limit = integerFlag(flags, "--limit");
  const cursor = flags.values.get("--cursor");
  const { client, connection } = await runtimeClient(deps, flags);
  const paged = limit !== undefined || cursor !== undefined;
  const page = paged
    ? await runtimeCall(() =>
        client.workspaces.page({
          ...filter,
          ...(limit === undefined ? {} : { limit }),
          ...(cursor ? { cursor } : {}),
        }),
      )
    : { workspaces: await runtimeCall(() => client.workspaces.list(filter)), nextCursor: null };
  const workspaces: WorkspaceView[] = page.workspaces;
  if (flags.booleans.has("--json")) {
    printJson(deps, paged ? page : workspaces);
    return 0;
  }
  if (workspaces.length === 0) deps.out(`No workspaces on ${connection.label}.`);
  else
    printTable(deps, [
      ["ID", "KEEP", "KIND", "SANDBOX", "STATE", "SESSIONS", "OWNER", "METADATA"],
      ...workspaces.map((workspace) => [
        workspace.id,
        workspace.keep ? "yes" : "no",
        workspace.kind,
        sandboxOf(workspace),
        workspace.state,
        String(workspace.sessions.length),
        workspace.owner ?? "-",
        Object.entries(workspace.metadata)
          .map(([key, value]) => `${key}=${value}`)
          .join(",") || "-",
      ]),
    ]);
  printCursor(deps, page.nextCursor);
  return 0;
}

/** A command that takes one workspace id and prints the Runtime's answer. */
function byId(
  name: string,
  call: (client: Awaited<ReturnType<typeof runtimeClient>>["client"], id: string) => Promise<unknown>,
) {
  return async (deps: StackDeps, args: readonly string[]): Promise<number> => {
    const usage = `nylorun workspaces ${name} <id>`;
    const flags = parseFlags(args, {}, usage);
    const [id] = positional(flags, 1, usage);
    const { client } = await runtimeClient(deps, flags);
    printJson(deps, await runtimeCall(() => call(client, id!)));
    return 0;
  };
}

async function create(deps: StackDeps, args: readonly string[]): Promise<number> {
  const usage = "nylorun workspaces create [--metadata <key=value>]... [--owner <user>] [--no-keep]";
  const flags = parseFlags(args, { booleans: ["--no-keep"], values: ["--owner"], lists: ["--metadata"] }, usage);
  positional(flags, 0, usage);
  const owner = flags.values.get("--owner");
  const metadata = labelsOf(flags, "--metadata");
  const { client, connection } = await runtimeClient(deps, flags);
  const workspace = await runtimeCall(() =>
    client.workspaces.create({
      ...(metadata ? { metadata } : {}),
      ...(owner ? { owner } : {}),
      ...(flags.booleans.has("--no-keep") ? { keep: false } : {}),
    }),
  );
  deps.err(`Made workspace ${workspace.id} on ${connection.label}.`);
  printJson(deps, workspace);
  return 0;
}

async function put(deps: StackDeps, args: readonly string[]): Promise<number> {
  const usage = "nylorun workspaces put <id> [--metadata <key=value>]... [--owner <user>] [--keep | --no-keep]";
  if (args.includes("--manifest"))
    throw usageError(
      "--manifest was removed: a workspace names no agent. Open a session on an agent in it with nylorun sessions create --agent <name> --workspace <id>.",
    );
  const flags = parseFlags(args, { booleans: ["--keep", "--no-keep"], values: ["--owner"], lists: ["--metadata"] }, usage);
  const [id] = positional(flags, 1, usage);
  const owner = flags.values.get("--owner");
  const metadata = labelsOf(flags, "--metadata");
  const keep = keepOf(flags);
  const { client, connection } = await runtimeClient(deps, flags);
  const workspace = await runtimeCall(() =>
    client.workspaces.put(id!, {
      ...(metadata ? { metadata } : {}),
      ...(owner ? { owner } : {}),
      ...(keep === undefined ? {} : { keep }),
    }),
  );
  deps.err(`Workspace ${workspace.id} on ${connection.label}.`);
  printJson(deps, workspace);
  return 0;
}

async function deleteWorkspace(deps: StackDeps, args: readonly string[]): Promise<number> {
  const usage = "nylorun workspaces rm <id>";
  const flags = parseFlags(args, {}, usage);
  const [id] = positional(flags, 1, usage);
  const { client, connection } = await runtimeClient(deps, flags);
  const deleted = await runtimeCall(async () => {
    try {
      return await client.workspaces.delete(id!);
    } catch (error) {
      if ((error as { status?: number }).status === 404) return undefined;
      throw error;
    }
  });
  if (!deleted || deleted.deleted === false) {
    deps.err(`No workspace ${id} on ${connection.label}.`);
    return 1;
  }
  const sessions = deleted.sessions === 1 ? "1 session" : `${deleted.sessions} sessions`;
  deps.out(`Deleted workspace ${id}: ${sessions}, its sandbox, files and vault.`);
  return 0;
}

async function restore(deps: StackDeps, args: readonly string[]): Promise<number> {
  const usage = "nylorun workspaces restore <id> <version|latest>";
  const flags = parseFlags(args, {}, usage);
  const [id, version] = positional(flags, 2, usage);
  if (version !== "latest" && !/^[1-9]\d*$/.test(version!))
    throw usageError("The version is a positive number or latest.");
  const { client } = await runtimeClient(deps, flags);
  printJson(deps, await runtimeCall(() => client.workspaces.restore(id!, version === "latest" ? "latest" : Number(version))));
  return 0;
}

async function deleteVersion(deps: StackDeps, args: readonly string[]): Promise<number> {
  const usage = "nylorun workspaces delete-version <id> <version>";
  const flags = parseFlags(args, {}, usage);
  const [id, version] = positional(flags, 2, usage);
  if (!/^[1-9]\d*$/.test(version!)) throw usageError("The version is a positive number.");
  const { client } = await runtimeClient(deps, flags);
  printJson(deps, await runtimeCall(() => client.workspaces.deleteVersion(id!, Number(version))));
  return 0;
}

async function events(deps: StackDeps, args: readonly string[]): Promise<number> {
  const usage = "nylorun workspaces events <id> [--from <n>] [--types <type,…>] [--since <time>] [--until <time>]";
  const flags = parseFlags(args, { values: ["--from", "--types", "--since", "--until"] }, usage);
  const [id] = positional(flags, 1, usage);
  const from = integerFlag(flags, "--from");
  const types = flags.values.get("--types")?.split(",").map((type) => type.trim()).filter(Boolean) as
    | WorkspaceEventType[]
    | undefined;
  const since = flags.values.get("--since");
  const until = flags.values.get("--until");
  const { client } = await runtimeClient(deps, flags);
  printJson(
    deps,
    await runtimeCall(() =>
      client.workspaces.events(id!, {
        ...(from === undefined ? {} : { from }),
        ...(types === undefined || types.length === 0 ? {} : { types }),
        ...(since === undefined ? {} : { since }),
        ...(until === undefined ? {} : { until }),
      }),
    ),
  );
  return 0;
}

async function secrets(deps: StackDeps, args: readonly string[]): Promise<number> {
  const [verb, ...rest] = args;
  if (isHelp(verb)) throw new HelpRequest(usageLinesOf(workspacesUsage, "secrets"));
  if (verb === "list" || verb === "ls") {
    const usage = "nylorun workspaces secrets list <id>";
    const flags = parseFlags(rest, {}, usage);
    const [id] = positional(flags, 1, usage);
    const { client } = await runtimeClient(deps, flags);
    printJson(deps, await runtimeCall(() => client.workspaces.secrets.list(id!)));
    return 0;
  }
  if (verb === "get") {
    const usage = "nylorun workspaces secrets get <id> <name>";
    const flags = parseFlags(rest, {}, usage);
    const [id, name] = positional(flags, 2, usage);
    const { client } = await runtimeClient(deps, flags);
    printJson(deps, await runtimeCall(() => client.workspaces.secrets.get(id!, name!)));
    return 0;
  }
  if (verb === "put") {
    const usage = "nylorun workspaces secrets put <id> <name> [<secret.json|->] [--via <url>] [--tool-prefix <prefix>]";
    const flags = parseFlags(rest, { values: ["--via", "--tool-prefix"] }, usage);
    if (flags.rest.length < 2 || flags.rest.length > 3) throw usageError(`Usage: ${usage}`);
    const [id, name, path] = flags.rest as [string, string, string | undefined];
    // This installation's routing of a bearer or headers secret (`secret-routing`).
    const via = flags.values.get("--via");
    const toolPrefix = flags.values.get("--tool-prefix");
    const routing = { ...(via === undefined ? {} : { via }), ...(toolPrefix === undefined ? {} : { toolPrefix }) };
    if (path === undefined) {
      // A slot its agents declare: the value only, piped in; the binding is the slot's.
      const value = await readSecret(deps, `value of ${name}`, `printf %s "$TOKEN" | nylorun workspaces secrets put ${id} ${name}`);
      const { client } = await runtimeClient(deps, flags);
      printJson(deps, await runtimeCall(() => client.workspaces.secrets.put(id, name, { value, ...routing })));
      return 0;
    }
    const secret = await readJson(path, "The secret");
    // Without a type, a slot's value: { "value": … } or { "headers": { … } }, with via and toolPrefix.
    if (typeof secret.type !== "string" && secret.value === undefined && secret.headers === undefined)
      throw usageError('The secret needs a "type", or is a slot\'s "value" or "headers".');
    const { client } = await runtimeClient(deps, flags);
    printJson(deps, await runtimeCall(() => client.workspaces.secrets.put(id, name, { ...secret, ...routing } as never)));
    return 0;
  }
  if (verb === "rm" || verb === "delete") {
    const usage = "nylorun workspaces secrets rm <id> <name>";
    const flags = parseFlags(rest, {}, usage);
    const [id, name] = positional(flags, 2, usage);
    const { client } = await runtimeClient(deps, flags);
    await runtimeCall(() => client.workspaces.secrets.delete(id!, name!));
    deps.out(`Deleted secret ${name} of workspace ${id}.`);
    return 0;
  }
  throw usageError(`Usage: nylorun workspaces secrets <list|get|put|rm> …\n\n${workspacesUsage}`);
}

const COMMANDS: Record<string, (deps: StackDeps, args: readonly string[]) => Promise<number>> = {
  list,
  ls: list,
  get: byId("get", (client, id) => client.workspaces.get(id)),
  create,
  put,
  stop: byId("stop", (client, id) => client.workspaces.stop(id)),
  reset: byId("reset", (client, id) => client.workspaces.reset(id)),
  rm: deleteWorkspace,
  delete: deleteWorkspace,
  snapshot: byId("snapshot", (client, id) => client.workspaces.snapshot(id)),
  versions: byId("versions", (client, id) => client.workspaces.versions(id)),
  restore,
  "delete-version": deleteVersion,
  events,
  secrets,
};

/** The verbs of protocol 16–18's Agents that have no workspace counterpart. */
const REMOVED: Record<string, string> = {
  pin: "a session keeps the version it opened on: open one on a version with nylorun sessions create --agent <name>@<n>",
  track: "a session keeps the version it opened on: open one on a version with nylorun sessions create --agent <name>@<n>",
  fork: "a workspace's sandbox follows the version of the session that runs in it",
  restart: "a workspace's sandbox follows the version of the session that runs in it",
  triggers: "memory and triggers are not served",
  runs: "memory and triggers are not served",
  memories: "memory and triggers are not served",
};

/** `nylorun workspaces <command> ...` */
export async function workspacesCommand(deps: StackDeps, args: readonly string[]): Promise<number> {
  const [sub, ...rest] = args;
  if (sub === "--help" || sub === "-h") {
    deps.out(workspacesUsage);
    return 0;
  }
  if (sub !== undefined && Object.hasOwn(REMOVED, sub)) throw usageError(`nylorun workspaces ${sub} was removed: ${REMOVED[sub]}.`);
  const command = sub !== undefined && Object.hasOwn(COMMANDS, sub) ? COMMANDS[sub] : undefined;
  if (!command) throw usageError(sub ? `Unknown workspaces command ${sub}.\n${workspacesUsage}` : workspacesUsage);
  return command(deps, rest);
}
