/**
 * `nylorun agents`: the Tenant's agents (protocol 19), named and versioned definitions (agent
 * manifests, with a harness and a runtime section), through the Runtime API. They are published
 * with `nylorun apply` (`apply.ts`), which composes them from a folder's files; these commands
 * read, compare and delete them. Sessions run them (`nylorun sessions create`, `nylorun chat`),
 * each with a sandbox of its own (`sandboxes.ts`).
 *
 * Before protocol 19, `nylorun agents` was the Tenant's Agents, made from a manifest; their
 * sandboxes are each session's own now, and their verbs here are refused with where they went.
 */
import type { AgentManifestView } from "@nylorun/agents";
import { parseAgentManifestRef } from "@nylorun/core/contracts";
import type { StackDeps } from "../stack/commands.js";
import {
  parseFlags,
  positional,
  printJson,
  printTable,
  runtimeCall,
  runtimeClient,
  runtimeFlagsUsage,
  usageError,
} from "./runtime.js";

export const agentsUsage = `nylorun agents <command>

The Tenant's agents (named, versioned definitions), through the Runtime API with an
application key (or NYLORUN_TOKEN). Publish one with nylorun apply <dir>; run it with
nylorun chat <name> or nylorun sessions create --agent <name>.

  list [--json]                       each agent's latest version: its runtime kind, harness
                                      and the sessions on it
  get <name>[@<n>]                    an agent's latest version (or version n), as JSON
  versions <name>                     its versions, with the sessions on each
  diff <name> <from> <to>             what changed between two versions' sources (files added,
                                      removed and changed)
  rm <name>                           delete every version (refused while a session runs one)

${runtimeFlagsUsage}`;

/** The verbs of the Agents of protocol 16–18, whose sandboxes are each session's own now. */
const SANDBOX_VERBS = new Set([
  "put",
  "stop",
  "reset",
  "snapshot",
  "restore",
  "secrets",
  "events",
  "delete-version",
  "pin",
  "track",
  "fork",
  "restart",
  "triggers",
  "runs",
  "memories",
]);

/** What an Agent verb of protocol 16–18 says now. */
function sandboxVerbMoved(verb: string): string {
  if (verb === "pin" || verb === "track")
    return `nylorun agents ${verb} was removed: a session keeps the version it opened on. Open one on a version with nylorun sessions create --agent <name>@<n>.`;
  if (verb === "fork" || verb === "restart")
    return `nylorun agents ${verb} was removed: a session's sandbox follows the version the session runs.`;
  if (verb === "triggers" || verb === "runs" || verb === "memories")
    return `nylorun agents ${verb} was removed: memory and triggers are not served.`;
  if (verb === "secrets") return "Agents are definitions now; this is nylorun sessions secrets, by session.";
  if (verb === "put") return "Agents are definitions now: publish one with nylorun apply <dir>, and open a session on it with nylorun sessions create.";
  return `Agents are definitions now; this is nylorun sessions sandbox ${verb}, by session.`;
}

/** The harness that runs a manifest's loop, as the list prints it. */
function harnessOf(view: AgentManifestView): string {
  const { harness } = view.manifest;
  const id = harness.id ?? "nylorun";
  return "kind" in harness && harness.kind === "workflow" ? `${id} (flow)` : id;
}

async function list(deps: StackDeps, args: readonly string[]): Promise<number> {
  const usage = "nylorun agents list [--json]";
  const flags = parseFlags(args, { booleans: ["--json"] }, usage);
  positional(flags, 0, usage);
  const { client, connection } = await runtimeClient(deps, flags);
  const manifests = await runtimeCall(() => client.agents.list());
  if (flags.booleans.has("--json")) {
    printJson(deps, manifests);
    return 0;
  }
  if (manifests.length === 0) deps.out(`No agents on ${connection.label}. Publish one with nylorun apply <dir>.`);
  else
    printTable(deps, [
      ["NAME", "VERSION", "KIND", "HARNESS", "SESSIONS"],
      ...manifests.map((view) => [
        view.name,
        String(view.version),
        view.manifest.runtime?.kind ?? "none",
        harnessOf(view),
        String(view.agents),
      ]),
    ]);
  return 0;
}

async function get(deps: StackDeps, args: readonly string[]): Promise<number> {
  const usage = "nylorun agents get <name>[@<n>]";
  const flags = parseFlags(args, {}, usage);
  const [ref] = positional(flags, 1, usage);
  const parsed = parseAgentManifestRef(ref!);
  if (!parsed) throw usageError(`${ref} is not an agent's name, or name@version such as triage@3.`);
  const { client } = await runtimeClient(deps, flags);
  printJson(deps, await runtimeCall(() => client.agents.get(parsed.name, parsed.version)));
  return 0;
}

async function versions(deps: StackDeps, args: readonly string[]): Promise<number> {
  const usage = "nylorun agents versions <name>";
  const flags = parseFlags(args, {}, usage);
  const [name] = positional(flags, 1, usage);
  const { client } = await runtimeClient(deps, flags);
  printJson(deps, await runtimeCall(() => client.agents.versions(name!)));
  return 0;
}

async function diff(deps: StackDeps, args: readonly string[]): Promise<number> {
  const usage = "nylorun agents diff <name> <from> <to>";
  const flags = parseFlags(args, {}, usage);
  const [name, from, to] = positional(flags, 3, usage);
  if (!/^[1-9]\d*$/.test(from!) || !/^[1-9]\d*$/.test(to!)) throw usageError("The versions are positive numbers.");
  const { client } = await runtimeClient(deps, flags);
  printJson(deps, await runtimeCall(() => client.agents.sourceDiff(name!, Number(from), Number(to))));
  return 0;
}

async function remove(deps: StackDeps, args: readonly string[]): Promise<number> {
  const usage = "nylorun agents rm <name>";
  const flags = parseFlags(args, {}, usage);
  const [name] = positional(flags, 1, usage);
  const { client, connection } = await runtimeClient(deps, flags);
  const deleted = await runtimeCall(() => client.agents.delete(name!));
  if (!deleted.deleted) {
    deps.err(`No agent ${name} on ${connection.label}.`);
    return 1;
  }
  deps.out(`Deleted agent ${name}: every version.`);
  return 0;
}

const COMMANDS: Record<string, (deps: StackDeps, args: readonly string[]) => Promise<number>> = {
  list,
  ls: list,
  get,
  versions,
  diff,
  rm: remove,
  delete: remove,
};

/** `nylorun agents <command> ...` */
export async function agentsCommand(deps: StackDeps, args: readonly string[]): Promise<number> {
  const [sub, ...rest] = args;
  if (sub === "--help" || sub === "-h") {
    deps.out(agentsUsage);
    return 0;
  }
  if (sub === "save" || sub === "publish")
    throw usageError("Publish an agent with nylorun apply <dir>: it composes the folder and the files it names.");
  if (sub !== undefined && SANDBOX_VERBS.has(sub)) throw usageError(sandboxVerbMoved(sub));
  const command = sub !== undefined && Object.hasOwn(COMMANDS, sub) ? COMMANDS[sub] : undefined;
  if (!command) throw usageError(sub ? `Unknown agents command ${sub}.\n${agentsUsage}` : agentsUsage);
  return command(deps, rest);
}
