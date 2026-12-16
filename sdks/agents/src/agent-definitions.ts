/**
 * Agents (protocol 19): `client.agents`. An agent is a named, versioned definition, its agent
 * manifest (v8): one document with what runs inside the agent loop (`harness`: the harness's id,
 * instructions, tools, skills, MCP servers, plugins, output schema, the harness's own `loop`
 * settings, memory; or a flow, `kind: "workflow"`) and what the Runtime provides around it
 * (`runtime`: kind, image, network, setup, files, limits, secret slots). The Runtime checks the
 * two against each other when it is published (`422 manifest_inconsistent`). A session
 * (`createSession`) names an agent, `name` (its latest version) or `name@n`, and keeps that
 * version for its life.
 *
 * `publish` also takes an agent manifest v9 document (an agent as an Agent Plugin, `plugin`, with
 * its Runtime Configuration, `runtime`; Host feature `agent-manifest-v9`): the SDK lowers it as the
 * Runtime will (`lowerManifestV9`) to check it, and sends the v9 document, which the version keeps.
 *
 * `publish` takes the document, what `composeManifest` read from a folder, or a built agent or flow
 * with the runtime section to run it in: the SDK makes the harness section from the agent's
 * manifest (`harnessSectionOf`), with its skills' `secrets`, `loop` and `memory`. It first
 * uploads the files the manifest names by hash that the Runtime does not hold (skills, a flow's
 * agents' skills, runtime files), and refuses before sending a tool that runs your code or an
 * `approval`, as the Runtime runs agents from their manifests alone.
 *
 * `publishFolder` and `planFolder` take an agent folder (`packFolder`): they compile it
 * first with the Runtime's compiler and refuse one that does not compile (`FolderInvalidError`),
 * upload its files by hash, and send the folder, which the Runtime compiles again and keeps as the
 * version's source.
 */
import {
  AGENT_FOLDER_MEDIA_TYPE,
  AGENT_MANIFEST_V8_SCHEMA_VERSION,
  AgentManifestV8Schema,
  AgentManifestV9Schema,
  isAgentManifestName,
  type AgentHarnessSection,
  type AgentManifestPlan,
  type AgentManifestSource,
  type AgentManifestSourceDiff,
  type AgentManifestV8,
  type AgentManifestV9,
  type AgentMemorySettings,
  type AgentManifestVersions,
  type AgentManifestView,
  type DeleteAgentManifestResponse,
  type RuntimeSection,
  virtualKindRefusal,
  type SaveAgentManifestResponse,
} from "@nylorun/core/contracts";
import {
  approvalRefusal,
  codeToolRefusal,
  httpToolRefusal,
  delegateOf,
  harnessSectionOf,
  isBuiltWorkflow,
  loopManifestOf,
  lowerManifestV9,
  removedBuiltinRefusal,
  type AgentManifest,
  type BuiltAgent,
  type BuiltWorkflow,
  type JsonObject,
  type SkillFileSource,
  type WorkflowManifest,
} from "@nylorun/core/define";
import { DefinitionFilesClient } from "./definition-files.js";
import { FolderInvalidError, type PackedFolder } from "./folder.js";
import { id, segment, type Transport } from "./http.js";

/** A built agent or flow, or anything with its id and manifest. */
export interface AgentSource {
  readonly id: string;
  readonly manifest: AgentManifest | WorkflowManifest;
  build?(): BuiltAgent | BuiltWorkflow;
  getBinding?: BuiltAgent["getBinding"] | BuiltWorkflow["getBinding"];
}

/**
 * An agent manifest as authored, `$schema` dropped: v8, whose `manifestSchemaVersion` may be left
 * out, or v9, which names it.
 */
export type AgentManifestDocument =
  | (Omit<AgentManifestV8, "manifestSchemaVersion"> & {
      readonly manifestSchemaVersion?: typeof AGENT_MANIFEST_V8_SCHEMA_VERSION;
      readonly $schema?: string;
    })
  | (AgentManifestV9 & { readonly $schema?: string });

/** An agent manifest made from a built agent or flow. */
export interface AgentManifestFromAgent {
  readonly agent: AgentSource | BuiltWorkflow;
  /** The manifest's name. Default: the agent's id. */
  readonly name?: string;
  /** Default: the agent's description. */
  readonly description?: string;
  /** Default: the agent's metadata. */
  readonly metadata?: JsonObject;
  /** The harness that runs the loop (`harness.id`). Default ours, `nylorun`. */
  readonly harness?: string;
  /** What the Runtime provides around the loop. Without it, its sessions' sandbox is kind `none`. */
  readonly runtime?: RuntimeSection;
  /** The harness's own settings (`harness.loop`), passed to it in `turn.start`. */
  readonly loop?: JsonObject;
  /**
   * The agent's memory (`harness.memory`): refused at publish (`builtin_unavailable`) until
   * memory comes back.
   */
  readonly memory?: AgentMemorySettings;
}

/** What `composeManifest` read from a folder: the document, the bytes of the files it names, its gaps. */
export interface ComposedManifest {
  readonly manifest: AgentManifestV8;
  /** Each file the manifest names by hash (its skills', its runtime's), by `sha256:<hex>`. */
  readonly files: ReadonlyMap<string, SkillFileSource>;
  /**
   * Why the Runtime would refuse it (`sectionGaps`), and where it misses what the harness file's
   * `requires` asks of its runtime, which only the composer checks.
   */
  readonly gaps: readonly string[];
  /** Skills and servers the folders hold that were skipped, and why. */
  readonly warnings: readonly string[];
}

export type AgentManifestInput = AgentManifestDocument | AgentManifestFromAgent | ComposedManifest;

/** File bytes to upload before a publish, by `sha256:<hex>` (`runtimeFiles(...).bytes`, or sources). */
export type DefinitionFiles = ReadonlyMap<string, SkillFileSource> | Readonly<Record<string, Uint8Array>>;

export interface AgentManifestSaveOptions {
  /** The version you read (`0` for none yet): a publish over a newer one is `412 manifest_changed`. */
  ifMatch?: number;
  requestId?: string;
  /** More files to upload when the Runtime lacks them (a document's runtime files by hash). */
  files?: DefinitionFiles;
  signal?: AbortSignal;
}

/** A manifest the SDK refuses before sending: its sections do not fit, or it misses its `requires`. */
export class ManifestGapsError extends Error {
  constructor(
    /** The manifest's name. */
    readonly manifest: string,
    readonly gaps: readonly string[],
  ) {
    super(`Agent manifest ${manifest} does not fit its runtime:\n${gaps.map((gap) => `  - ${gap}`).join("\n")}`);
    this.name = "ManifestGapsError";
  }
}

/** An agent's binding, with its parts; none for a flow. */
function agentBindingOf(agent: AgentSource) {
  if (isBuiltWorkflow(agent) || (agent.manifest as { kind?: string }).kind === "workflow") return undefined;
  const built = agent.build?.() ?? agent;
  if (isBuiltWorkflow(built)) return undefined;
  const binding = built.getBinding?.();
  return binding && "parts" in binding ? binding : undefined;
}

/** The agent's declarations, then those of each agent it uses as a tool. */
function declarationsOf(agent: AgentSource) {
  const binding = agentBindingOf(agent);
  if (!binding) return [];
  const found = [...(binding.parts ?? [])];
  for (const tool of binding.tools ?? []) {
    const delegate = delegateOf(tool);
    found.push(...(delegate?.agent?.getBinding().parts ?? []));
    // A flow agent used as a tool: its agents' declarations.
    for (const leaf of Object.values(delegate?.workflow?.getBinding().agents ?? {})) found.push(...(leaf.parts ?? []));
  }
  return found;
}

/** The bytes of every skill file the agent's definition names, by `sha256:<hex>`. */
function skillFilesOf(agent: AgentSource | BuiltWorkflow, into = new Map<string, SkillFileSource>()) {
  if (isBuiltWorkflow(agent)) {
    // A flow agent embeds its agents: one document, carrying their files.
    for (const binding of Object.values(agent.getBinding().agents))
      skillFilesOf({ id: binding.manifest.id, manifest: binding.manifest, getBinding: () => binding }, into);
    return into;
  }
  for (const item of declarationsOf(agent))
    for (const [sha256, source] of Object.entries(item.skillFiles ?? {})) into.set(sha256, source);
  return into;
}

/**
 * The harness section's skills with the secret slots each reads (a SKILL.md's `secrets`, which
 * `.skills()` and `.plugin()` keep on the agent's parts, outside its v7 manifest).
 */
function withSkillSecrets(agent: AgentSource, skills: AgentHarnessSection["skills"]): AgentHarnessSection["skills"] {
  const secrets: Record<string, readonly string[]> = Object.assign(
    {},
    ...(agentBindingOf(agent)?.parts ?? []).map((part) => part.skillSecrets ?? {}),
  );
  if (skills === undefined || Object.keys(secrets).length === 0) return skills;
  return Object.fromEntries(
    Object.entries(skills).map(([key, skill]) => [key, secrets[key] ? { ...skill, secrets: [...secrets[key]] } : skill]),
  );
}

const quoted = (value: string) => JSON.stringify(value);

/**
 * Where a runtime section misses what a harness `requires` (agent manifest v7's, and
 * `harness.manifest.json`'s): `sandbox: "any"` and `"pod"` need kind `pod` (every sandbox is a
 * pod), and each of `secrets` must be a declared slot. The API never sees `requires`, so the SDK
 * and the CLI check it while they compose.
 */
export function requirementGaps(
  requires: AgentManifest["requires"] | undefined,
  runtime: RuntimeSection | undefined,
): string[] {
  const gaps: string[] = [];
  if (!requires) return gaps;
  const kind = runtime?.kind ?? "none";
  const kindText = runtime === undefined ? "the manifest has no runtime section" : `the runtime is ${quoted(kind)}`;
  if (requires.sandbox === "any" && kind !== "pod")
    gaps.push(`requires.sandbox "any" needs runtime.kind "pod"; ${kindText}`);
  if (requires.sandbox === "pod" && kind !== "pod") gaps.push(`requires.sandbox "pod" needs runtime.kind "pod"; ${kindText}`);
  for (const name of requires.secrets ?? [])
    if (runtime?.secrets?.[name] === undefined)
      gaps.push(`requires.secrets ${quoted(name)} is not a secret slot in runtime.secrets`);
  return gaps;
}

/** `value` as agent manifest v8, or a `TypeError` naming every issue. */
function parseManifest(value: unknown): AgentManifestV8 {
  const parsed = AgentManifestV8Schema.safeParse(value);
  if (parsed.success) return parsed.data;
  const name = (value as { name?: unknown } | undefined)?.name;
  const issues = parsed.error.issues.map(
    (issue) => `  ${issue.path.length ? `${issue.path.map(String).join(".")}: ` : ""}${issue.message}`,
  );
  throw new TypeError(`Agent manifest${typeof name === "string" ? ` ${name}` : ""} is not valid:\n${issues.join("\n")}`);
}

function refuse(loop: AgentManifest | WorkflowManifest, runtime?: RuntimeSection): void {
  const refusal =
    httpToolRefusal(loop) ?? codeToolRefusal(loop) ?? approvalRefusal(loop) ?? virtualKindRefusal(runtime?.kind);
  if (refusal) throw new Error(refusal);
}

/** `value` as agent manifest v9, or a `TypeError` naming every issue. */
function parseManifestV9(value: unknown): AgentManifestV9 {
  const parsed = AgentManifestV9Schema.safeParse(value);
  if (parsed.success) return parsed.data;
  const name = (value as { name?: unknown } | undefined)?.name;
  const issues = parsed.error.issues.map(
    (issue) => `  ${issue.path.length ? `${issue.path.map(String).join(".")}: ` : ""}${issue.message}`,
  );
  throw new TypeError(`Agent manifest${typeof name === "string" ? ` ${name}` : ""} is not valid:\n${issues.join("\n")}`);
}

/**
 * The agent manifest v8 document `input` describes, checked as the Runtime checks its schema:
 * a document with `manifestSchemaVersion` filled in and `$schema` dropped (an agent manifest v9
 * lowered, as the Runtime runs it), or a built agent's or flow's harness section with the name,
 * runtime section and loop settings given.
 */
export function agentManifest(input: AgentManifestInput): AgentManifestV8 {
  return prepare(input).lowered;
}

interface Prepared {
  /** What is sent: agent manifest v8, or the v9 document as authored. */
  manifest: AgentManifestV8 | AgentManifestV9;
  /** What the Runtime runs. */
  lowered: AgentManifestV8;
  files: Map<string, SkillFileSource>;
  gaps: string[];
}

/**
 * Refuses, before anything is sent, a publish the Runtime would refuse with `builtin_unavailable`:
 * a manifest that uses memory or triggers.
 */
function refuseBuiltins(manifest: AgentManifestV8): void {
  const builtin = removedBuiltinRefusal(manifest);
  if (builtin) throw new Error(`${builtin.message} ${builtin.fix}`);
}

function prepare(input: AgentManifestInput): Prepared {
  if ("agent" in input) {
    const { agent } = input;
    const loop = agent.manifest as AgentManifest | WorkflowManifest;
    refuse(loop);
    // `harnessSectionOf` leaves out the loop manifest's identity and its `requires`, checked here.
    const section = harnessSectionOf(loop, input.harness === undefined ? {} : { harness: input.harness });
    if (input.memory !== undefined && "kind" in section)
      throw new TypeError(`memory turns on an agent's memory; ${agent.id} is a flow, whose harness section has none`);
    const skills = "kind" in section ? undefined : withSkillSecrets(agent as AgentSource, section.skills);
    const harness = {
      ...section,
      ...(skills === undefined ? {} : { skills }),
      ...(input.loop === undefined ? {} : { loop: input.loop }),
      ...(input.memory === undefined ? {} : { memory: input.memory }),
    };
    const description = input.description ?? loop.description;
    const metadata = input.metadata ?? loop.metadata;
    const manifest = parseManifest({
      manifestSchemaVersion: AGENT_MANIFEST_V8_SCHEMA_VERSION,
      name: input.name ?? agent.id,
      ...(description === undefined ? {} : { description }),
      ...(metadata === undefined ? {} : { metadata }),
      harness,
      ...(input.runtime === undefined ? {} : { runtime: input.runtime }),
    });
    refuse(loop, manifest.runtime);
    const requires = "kind" in loop ? undefined : loop.requires;
    return { manifest, lowered: manifest, files: skillFilesOf(agent), gaps: requirementGaps(requires, manifest.runtime) };
  }
  if ("files" in input && "gaps" in input) {
    const manifest = parseManifest(input.manifest);
    refuse(loopManifestOf(manifest), manifest.runtime);
    return { manifest, lowered: manifest, files: new Map(input.files), gaps: [...input.gaps] };
  }
  const { $schema: _, ...document } = input as AgentManifestDocument;
  if (document.manifestSchemaVersion === 9) {
    const manifest = parseManifestV9(document);
    const lowered = lowerManifestV9(manifest);
    refuse(loopManifestOf(lowered), lowered.runtime);
    return { manifest, lowered, files: new Map(), gaps: [] };
  }
  const manifest = parseManifest({ manifestSchemaVersion: AGENT_MANIFEST_V8_SCHEMA_VERSION, ...document });
  refuse(loopManifestOf(manifest), manifest.runtime);
  return { manifest, lowered: manifest, files: new Map(), gaps: [] };
}

/** The Tenant's agents: `client.agents`. */
export class AgentDefinitionsClient {
  constructor(private readonly transport: Transport) {}

  private path(name: string): string {
    if (!isAgentManifestName(name))
      throw new TypeError(`${name} is not an agent's name: 1-64 letters, digits, '.', '_' and '-'`);
    return `/v1/agents/${segment(name)}`;
  }

  private async send<T>(
    prepared: ReturnType<typeof prepare>,
    query: string,
    options: AgentManifestSaveOptions,
  ): Promise<T> {
    const { ifMatch, signal } = options;
    const path = this.path(prepared.manifest.name);
    const files = new Map(prepared.files);
    if (options.files instanceof Map) for (const [sha256, source] of options.files) files.set(sha256, source);
    else
      for (const [sha256, bytes] of Object.entries(options.files ?? {}))
        files.set(sha256, { size: bytes.byteLength, read: async () => bytes });
    // Its files by hash: uploaded first, each only when the Runtime does not hold it.
    await new DefinitionFilesClient(this.transport).ensure(files, signal ? { signal } : {});
    const transport = ifMatch === undefined ? this.transport : this.transport.withHeaders({ "If-Match": String(ifMatch) });
    return transport.json<T>(`${path}${query}`, "PUT", { requestId: options.requestId ?? id(), ...prepared.manifest }, signal);
  }

  /**
   * Publishes the agent's next version (`PUT /v1/agents/{name}`), or answers the latest
   * unchanged. Sessions open on it from now on; a session keeps the version it opened on.
   * Refused before anything is sent when it misses its `requires` or, composed, its sections do
   * not fit (`ManifestGapsError`), and when it uses memory or triggers, which the Runtime does not
   * publish (`builtin_unavailable`).
   */
  async publish(input: AgentManifestInput, options: AgentManifestSaveOptions = {}): Promise<SaveAgentManifestResponse> {
    const prepared = prepare(input);
    if (prepared.gaps.length > 0) throw new ManifestGapsError(prepared.manifest.name, prepared.gaps);
    refuseBuiltins(prepared.lowered);
    return this.send(prepared, "", options);
  }

  /**
   * What publishing the agent would do (`?dryRun=true`): the version it would answer, each change
   * by section and path, warnings and errors. The gaps the SDK
   * finds itself are among `errors`. Its files are uploaded, since they are stored by content.
   */
  async plan(
    input: AgentManifestInput,
    options: Omit<AgentManifestSaveOptions, "requestId"> = {},
  ): Promise<AgentManifestPlan> {
    const prepared = prepare(input);
    const plan = await this.send<AgentManifestPlan>(prepared, "?dryRun=true", options);
    const errors = [...plan.errors, ...prepared.gaps.filter((gap) => !plan.errors.includes(gap))];
    return { ...plan, errors };
  }

  /**
   * Publishes an agent folder (`packFolder`) as its agent's next version, keeping the folder as the
   * version's source; `unchanged` when its manifest is. The folder is compiled first, and one that
   * does not compile is refused before anything is sent (`FolderInvalidError`).
   */
  async publishFolder(folder: PackedFolder, options: Omit<AgentManifestSaveOptions, "files"> = {}): Promise<SaveAgentManifestResponse> {
    return this.sendFolder<SaveAgentManifestResponse>(folder, "", options);
  }

  /** What publishing an agent folder would do (`?dryRun=true`), with the compiled `manifest` and its `diagnostics`. */
  async planFolder(folder: PackedFolder, options: Omit<AgentManifestSaveOptions, "files" | "requestId"> = {}): Promise<AgentManifestPlan> {
    return this.sendFolder<AgentManifestPlan>(folder, "?dryRun=true", options);
  }

  private async sendFolder<T>(
    folder: PackedFolder,
    query: string,
    options: Omit<AgentManifestSaveOptions, "files">,
  ): Promise<T> {
    const { ifMatch, signal } = options;
    // Loaded only now: the compiler's YAML parser needs Node.
    const { checkFolder } = await import("./folder-check.js");
    const compiled = await checkFolder(folder);
    if (!compiled.manifest) throw new FolderInvalidError(folder.dir, compiled.diagnostics);
    // A dry run sends it: the Runtime lists the refusal among the plan's errors.
    if (query === "") refuseBuiltins(compiled.manifest);
    const path = this.path(compiled.manifest.name);
    const files = new Map(folder.entries.map((entry) => [`sha256:${entry.sha256}`, folder.files.get(entry.path)!]));
    await new DefinitionFilesClient(this.transport).ensure(files, signal ? { signal } : {});
    const transport = ifMatch === undefined ? this.transport : this.transport.withHeaders({ "If-Match": String(ifMatch) });
    const response = await transport.request(`${path}${query}`, {
      method: "PUT",
      headers: { "content-type": AGENT_FOLDER_MEDIA_TYPE },
      body: JSON.stringify({
        requestId: options.requestId ?? id(),
        format: "nylorun.folder.v2",
        entries: folder.entries.map(({ path, size, sha256 }) => ({ path, size, sha256 })),
      }),
      ...(signal ? { signal } : {}),
    });
    return (await response.json()) as T;
  }

  /** The folder version `version` of agent `name` was published from; a version published as JSON has none (`404`). */
  async source(name: string, version: number, options: { signal?: AbortSignal } = {}): Promise<AgentManifestSource> {
    return this.transport.json(`${this.path(name)}/versions/${version}/source`, "GET", undefined, options.signal);
  }

  /** The bytes of file `path` in the folder version `version` of agent `name` was published from. */
  async sourceFile(name: string, version: number, path: string, options: { signal?: AbortSignal } = {}): Promise<Uint8Array> {
    const response = await this.transport.request(`${this.path(name)}/versions/${version}/source/files/${segment(path)}`, {
      method: "GET",
      ...(options.signal ? { signal: options.signal } : {}),
    });
    return new Uint8Array(await response.arrayBuffer());
  }

  /**
   * What changed from version `from`'s source to version `to`'s: the files added, removed and
   * changed by path and hash. A version published as JSON has no source (`404`).
   */
  async sourceDiff(name: string, from: number, to: number, options: { signal?: AbortSignal } = {}): Promise<AgentManifestSourceDiff> {
    const query = new URLSearchParams({ from: String(from), to: String(to) });
    return this.transport.json(`${this.path(name)}/source/diff?${query}`, "GET", undefined, options.signal);
  }

  /** The latest version of agent `name`, or version `version`. */
  async get(name: string, version?: number, options: { signal?: AbortSignal } = {}): Promise<AgentManifestView> {
    return this.transport.json(
      `${this.path(name)}${version === undefined ? "" : `/versions/${version}`}`,
      "GET",
      undefined,
      options.signal,
    );
  }

  /** Each agent's latest version. */
  async list(options: { signal?: AbortSignal } = {}): Promise<AgentManifestView[]> {
    const reply = await this.transport.json<{ manifests: AgentManifestView[] }>(
      "/v1/agents",
      "GET",
      undefined,
      options.signal,
    );
    return reply.manifests;
  }

  /** Every version of agent `name`, newest first, with how many sessions pinned each (`agents`). */
  async versions(name: string, options: { signal?: AbortSignal } = {}): Promise<AgentManifestVersions> {
    return this.transport.json(`${this.path(name)}/versions`, "GET", undefined, options.signal);
  }

  /** Deletes every version; refused while a session pins one (`409 agent_in_use`). */
  async delete(name: string, options: { signal?: AbortSignal } = {}): Promise<DeleteAgentManifestResponse> {
    return this.transport.json(this.path(name), "DELETE", undefined, options.signal);
  }
}
