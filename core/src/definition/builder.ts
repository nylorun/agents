import type { DefinitionPart } from "./bound.js";
import type { PartDeclaration } from "../types/part.js";
import type { BuildDiagnostic, JsonObject } from "../types/shared.js";
import { HarnessError } from "../errors.js";
import type {
  ToolDefinition,
  ToolSchemaSource,
  SchemaOutput,
} from "../types/tool.js";
import type { AgentTool, BuiltAgent } from "../types/agent.js";
import type { AgentManifest, AgentRequirements, McpServerManifest } from "../types/manifest.js";
import type { Implementations } from "./implementations.js";
import { assembleAgent } from "./assemble.js";
import { compileDeclaration } from "./declaration.js";
import { agentFrom } from "./from.js";
import { isAgentItem } from "./delegate.js";
import { normalizeMcpServers, type McpServerSpec } from "./mcp.js";
import { deprecate } from "../utils/deprecate.js";
import { FLOW_REMOVED, isWorkflowManifest } from "./flow-removed.js";

export interface AgentOptions<
  Schema extends ToolSchemaSource | undefined = undefined
> {
  /** @deprecated Use `.output(schema)`. */
  readonly outputSchema?: Schema;
  readonly id: string;
  readonly name?: string;
  readonly description?: string;
  readonly metadata?: JsonObject;
  /** @deprecated Use `.instructions(...)`. */
  readonly instructions?: string | readonly string[];
  /** @deprecated Use `.tools(...)` and `.subagents(...)`. */
  readonly tools?: readonly (ToolDefinition<any, any, any> | AgentTool)[];
  // The model is set with `.model()`: it asks for one, and the Runtime still resolves it.
}

interface BuilderSnapshot {
  readonly id: string;
  readonly name?: string;
  readonly description?: string;
  readonly metadata?: JsonObject;
  readonly outputSchema?: ToolSchemaSource;
  /** What the agent needs of its session's Environment. */
  readonly requires?: AgentRequirements;
  /** The model it runs on, `<provider>/<model>` (`.model()`). */
  readonly model?: string;
  readonly entries: readonly DefinitionPart[];
  /** Builder-level problems, reported with the assembly diagnostics. */
  readonly diagnostics?: readonly BuildDiagnostic[];
  /** Raw items of the `"agent"` part, so later calls can add to it. */
  readonly agentPart?: {
    readonly instructions?: readonly string[];
    readonly tools?: readonly (ToolDefinition<any, any, any> | AgentTool)[];
  };
  readonly mcpServers?: Readonly<Record<string, McpServerManifest>>;
}

export class AgentBuildError extends HarnessError {
  constructor(readonly diagnostics: readonly BuildDiagnostic[]) {
    super(
      "agent.build-failed",
      diagnostics.map((item) => item.message).join("; ") || "Agent build failed"
    );
    this.name = "AgentBuildError";
  }
}

export class AgentLifecycleError extends HarnessError {
  constructor(message: string) {
    super("agent.lifecycle-sealed", message);
    this.name = "AgentLifecycleError";
  }
}

export function Agent<
  Info = unknown,
  Schema extends ToolSchemaSource | undefined = undefined,
  const Id extends string = string,
>(options: AgentOptions<Schema> & { readonly id: Id }): AgentBuilder<Info, Schema, Id> {
  return AgentBuilder.create(options);
}

export namespace Agent {
  /** Rebuild an agent from its manifest and the code of its tools, by name. */
  export function from<Info = unknown>(
    json: AgentManifest | import("../types/shared.js").JsonObject,
    implementations: Implementations<Info>
  ): BuiltAgent<Info>;
  export function from(json: unknown, implementations: Implementations<any> = {}): BuiltAgent<any> {
    if (isWorkflowManifest(json)) throw new HarnessError("configuration.invalid", `'${json.id}' is a flow, and ${FLOW_REMOVED}`);
    return agentFrom(json as AgentManifest, implementations);
  }
}

const SNAPSHOT = Symbol("AgentBuilder.snapshot");

type ReactOutput<Schema> = Schema extends ToolSchemaSource ? SchemaOutput<Schema> : string;
export class AgentBuilder<
  Info = unknown,
  Schema extends ToolSchemaSource | undefined = undefined,
  Id extends string = string,
> {
  /** Phantom carriers for typing (never set at runtime). */
  declare readonly __output?: ReactOutput<Schema>;
  declare readonly __id?: Id;

  readonly #snapshot: BuilderSnapshot;
  #agent?: BuiltAgent<Info, ReactOutput<Schema>>;
  #error?: AgentBuildError;

  getBinding() {
    return this.build().getBinding();
  }

  constructor(options: AgentOptions<Schema>);
  /** @internal */
  constructor(snapshot: BuilderSnapshot, brand: typeof SNAPSHOT);
  constructor(
    optionsOrSnapshot: AgentOptions<Schema> | BuilderSnapshot,
    brand?: typeof SNAPSHOT
  ) {
    this.#snapshot =
      brand === SNAPSHOT
        ? (optionsOrSnapshot as BuilderSnapshot)
        : createSnapshot(optionsOrSnapshot as AgentOptions<Schema>);
  }

  static create<Info, Schema extends ToolSchemaSource | undefined, Id extends string = string>(
    options: AgentOptions<Schema>
  ): AgentBuilder<Info, Schema, Id> {
    return new AgentBuilder(options) as AgentBuilder<Info, Schema, Id>;
  }

  /** A new builder of the same class (subclasses survive chaining). */
  protected spawn(snapshot: BuilderSnapshot): this {
    const Ctor = this.constructor as new (s: BuilderSnapshot, b: typeof SNAPSHOT) => this;
    return new Ctor(snapshot, SNAPSHOT);
  }

  /** Compose-time identity — available before `.build()`. */
  get id(): Id {
    return this.#snapshot.id as Id;
  }

  get name(): string | undefined {
    return this.#snapshot.name;
  }

  get manifest(): AgentManifest {
    return this.ensure().manifest;
  }

  toJSON(): AgentManifest {
    return this.ensure().toJSON();
  }

  /** Add instructions. Repeated calls add more. */
  instructions(...text: readonly string[]): this {
    for (const item of text)
      if (typeof item !== "string")
        throw new HarnessError("configuration.invalid", ".instructions() takes strings");
    return this.withAgentItems({ instructions: text });
  }

  /** Add tools. Repeated calls add more. Agents belong in `.subagents()`. */
  tools(...tools: readonly (ToolDefinition<any, any, any> | AgentTool)[]): this {
    return this.withAgentItems({ tools });
  }

  /** Add agents the model may delegate a self-contained task to. */
  subagents(...agents: readonly AgentTool[]): this {
    for (const agent of agents)
      if (!isAgentItem(agent))
        throw new HarnessError("configuration.invalid", ".subagents() takes agents; tools belong in .tools()");
    return this.withAgentItems({ tools: agents });
  }

  /** Declare MCP servers. A server's `name` defaults to its key; calls merge. */
  mcp(servers: Readonly<Record<string, McpServerSpec>>): this {
    const snapshot = this.#snapshot;
    const added = normalizeMcpServers(servers, ".mcp()");
    const merged: Record<string, McpServerManifest> = { ...(snapshot.mcpServers ?? {}) };
    const diagnostics: BuildDiagnostic[] = [];
    for (const [key, server] of Object.entries(added)) {
      if (merged[key] !== undefined)
        diagnostics.push(
          Object.freeze({
            code: "mcp.duplicate-server",
            message: `MCP server '${key}' is declared twice on '${snapshot.id}'`,
          })
        );
      merged[key] = server;
    }
    const part = compileDeclaration({ id: "mcp", mcpServers: Object.freeze(merged) });
    return this.spawn({
      ...snapshot,
      mcpServers: Object.freeze(merged),
      entries: replaceOrAppend(snapshot.entries, part),
      diagnostics: addDiagnostics(snapshot.diagnostics, diagnostics),
    });
  }

  /** @internal Add a part (the SDK's `.skills()` and `.plugin()` use it). */
  protected withPart(declaration: PartDeclaration<Info>): this {
    const snapshot = this.#snapshot;
    return this.spawn({
      ...snapshot,
      entries: Object.freeze([...snapshot.entries, compileDeclaration(declaration)]),
    });
  }

  /** The structured output. Set once. */
  output<S extends ToolSchemaSource>(schema: S): AgentBuilder<Info, S, Id> {
    const snapshot = this.#snapshot;
    if (snapshot.outputSchema !== undefined)
      return this.spawn({
        ...snapshot,
        diagnostics: addDiagnostics(snapshot.diagnostics, [singleValue(snapshot.id, "output schema")]),
      }) as unknown as AgentBuilder<Info, S, Id>;
    return this.spawn({ ...snapshot, outputSchema: schema }) as unknown as AgentBuilder<Info, S, Id>;
  }

  /**
   * What the agent needs of the Environment its session opens on (protocol 14): a sandbox
   * (`any` or `pod`) and secret names its skills' scripts read. A session whose Environment lacks
   * them is refused when it opens. The agent still names no Environment. Set once.
   */
  requires(requirements: AgentRequirements): AgentBuilder<Info, Schema, Id> {
    const snapshot = this.#snapshot;
    if (snapshot.requires !== undefined)
      return this.spawn({
        ...snapshot,
        diagnostics: addDiagnostics(snapshot.diagnostics, [singleValue(snapshot.id, "requires")]),
      }) as unknown as AgentBuilder<Info, Schema, Id>;
    return this.spawn({ ...snapshot, requires: requirements }) as unknown as AgentBuilder<Info, Schema, Id>;
  }

  /**
   * The model the agent runs on, `<provider>/<model>` such as `anthropic/claude-sonnet-5-5`: the
   * root agent's is its harness section's `model` (Host feature `agent-model`), a subagent's its
   * own (Host feature `subagent-model`). Left out, the Tenant's model applies, and a subagent runs
   * on its parent's. A model the Tenant cannot use falls back the same way. Set once.
   */
  model(id: string): this {
    const snapshot = this.#snapshot;
    if (typeof id !== "string" || id.length > 200 || !/^[A-Za-z0-9._-]+\/\S+$/.test(id))
      throw new HarnessError("configuration.invalid", ".model() takes <provider>/<model>, such as anthropic/claude-sonnet-5-5");
    if (snapshot.model !== undefined)
      return this.spawn({ ...snapshot, diagnostics: addDiagnostics(snapshot.diagnostics, [singleValue(snapshot.id, "model")]) });
    return this.spawn({ ...snapshot, model: id });
  }

  // ── Build ─────────────────────────────────────────────────────────────────

  /** Optional no-op: returns the assembled agent facade. */
  build(): BuiltAgent<Info, ReactOutput<Schema>> {
    return this.ensure();
  }

  private ensure(): BuiltAgent<Info, ReactOutput<Schema>> {
    if (this.#agent) return this.#agent;
    if (this.#error) throw this.#error;
    const snapshot = this.#snapshot;
    if (snapshot.diagnostics?.length) {
      this.#error = new AgentBuildError(snapshot.diagnostics);
      throw this.#error;
    }
    const result = assembleAgent(snapshot.entries, {
      id: snapshot.id,
      name: snapshot.name,
      description: snapshot.description,
      metadata: snapshot.metadata,
      outputSchema: snapshot.outputSchema,
      requires: snapshot.requires,
      model: snapshot.model,
    });
    if (!result.ok) {
      this.#error = new AgentBuildError(result.diagnostics);
      throw this.#error;
    }
    this.#agent = result.agent as BuiltAgent<Info, ReactOutput<Schema>>;
    return this.#agent;
  }

  // ── Internals ─────────────────────────────────────────────────────────────

  private withAgentItems(
    items: { instructions?: readonly string[]; tools?: readonly (ToolDefinition<any, any, any> | AgentTool)[] }
  ): this {
    const snapshot = this.#snapshot;
    const part = {
      ...(snapshot.agentPart?.instructions !== undefined || items.instructions !== undefined
        ? { instructions: Object.freeze([...(snapshot.agentPart?.instructions ?? []), ...(items.instructions ?? [])]) }
        : {}),
      ...(snapshot.agentPart?.tools !== undefined || items.tools !== undefined
        ? { tools: Object.freeze([...(snapshot.agentPart?.tools ?? []), ...(items.tools ?? [])]) }
        : {}),
    };
    return this.spawn({
      ...snapshot,
      agentPart: Object.freeze(part),
      entries: replaceOrAppend(snapshot.entries, compileDeclaration({ id: "agent", ...part })),
    });
  }
}

function createSnapshot(
  options: AgentOptions<ToolSchemaSource | undefined>
): BuilderSnapshot {
  const entries: DefinitionPart[] = [];
  const instructions =
    options.instructions === undefined
      ? undefined
      : typeof options.instructions === "string"
      ? [options.instructions]
      : options.instructions;
  if (instructions !== undefined || options.tools !== undefined || options.outputSchema !== undefined)
    deprecate(
      "NYLORUN_DEP_AGENT_OPTIONS",
      "Agent({ instructions, tools, outputSchema }) is deprecated. Use .instructions(), .tools(), .subagents() and .output()."
    );
  if (instructions !== undefined || options.tools !== undefined) {
    entries.push(
      compileDeclaration({
        id: "agent",
        ...(instructions === undefined ? {} : { instructions }),
        ...(options.tools === undefined ? {} : { tools: options.tools }),
      })
    );
  }
  return {
    id: options.id,
    ...(options.name === undefined ? {} : { name: options.name }),
    ...(options.description === undefined
      ? {}
      : { description: options.description }),
    ...(options.metadata === undefined ? {} : { metadata: options.metadata }),
    outputSchema: options.outputSchema,
    entries: Object.freeze(entries),
    ...(instructions === undefined && options.tools === undefined
      ? {}
      : {
          agentPart: Object.freeze({
            ...(instructions === undefined ? {} : { instructions: Object.freeze([...instructions]) }),
            ...(options.tools === undefined ? {} : { tools: Object.freeze([...options.tools]) }),
          }),
        }),
  };
}

function singleValue(id: string, what: string): BuildDiagnostic {
  return Object.freeze({
    code: "agent.single-value",
    message: `'${id}' already has an ${what}; set it once`,
  });
}

function addDiagnostics(
  current: readonly BuildDiagnostic[] | undefined,
  added: readonly BuildDiagnostic[]
): readonly BuildDiagnostic[] | undefined {
  if (added.length === 0) return current;
  return Object.freeze([...(current ?? []), ...added]);
}

/** Replace the entry with the same id in place, or append it. */
function replaceOrAppend(
  entries: readonly DefinitionPart[],
  bound: DefinitionPart
): readonly DefinitionPart[] {
  const index = entries.findIndex((item) => item.id === bound.id);
  if (index < 0) return Object.freeze([...entries, bound]);
  return Object.freeze([...entries.slice(0, index), bound, ...entries.slice(index + 1)]);
}

export type { Implementations };
