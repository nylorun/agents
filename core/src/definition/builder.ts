import type { DefinitionPart } from "./bound.js";
import type { PartDeclaration } from "../types/part.js";
import type { BuildDiagnostic, JsonObject } from "../types/shared.js";
import { HarnessError } from "../errors.js";
import type {
  ToolDefinition,
  ToolSchemaSource,
  SchemaOutput,
} from "../types/tool.js";
import type { AgentTool, BuiltAgent, FlowTool } from "../types/agent.js";
import type { AgentManifest, AgentRequirements, McpServerManifest } from "../types/manifest.js";
import type { WorkflowBinding, WorkflowManifest } from "../types/workflow.js";
import type { Implementations } from "./implementations.js";
import { assembleAgent } from "./assemble.js";
import { compileDeclaration } from "./declaration.js";
import { agentFrom } from "./from.js";
import { isAgentItem } from "./delegate.js";
import { normalizeMcpServers, type McpServerSpec } from "./mcp.js";
import { deprecate } from "../utils/deprecate.js";
import { WorkflowBuildError } from "./workflow/diagnostics.js";
import { flowFrom, type FlowImplementations } from "./flow/from.js";
import type { BuiltWorkflow } from "./workflow/types.js";
import { compileAgentFlow } from "./flow/compile.js";
import {
  loopStage,
  mapStage,
  named,
  parallelStage,
  pipeStages,
  stepStage,
  switchStage,
  type FlowStage,
} from "./flow/spec.js";
import type {
  BranchesOut,
  CasesOut,
  FlowAgentBuilder,
  FlowOut,
  LoopOptions,
  Named,
  PipeOut,
  StageOptions,
} from "./flow/types.js";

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

type Body = "none" | "react" | "flow";

interface BuilderSnapshot {
  readonly id: string;
  readonly name?: string;
  readonly description?: string;
  readonly metadata?: JsonObject;
  readonly outputSchema?: ToolSchemaSource;
  readonly inputSchema?: ToolSchemaSource;
  /** What the agent needs of its session's Environment. */
  readonly requires?: AgentRequirements;
  /** The model it runs on, `<provider>/<model>` (`.model()`). */
  readonly model?: string;
  readonly entries: readonly DefinitionPart[];
  /** Builder-level problems, reported with the assembly diagnostics. */
  readonly diagnostics?: readonly BuildDiagnostic[];
  readonly body: Body;
  /** Raw items of the `"agent"` part, so later calls can add to it. */
  readonly agentPart?: {
    readonly instructions?: readonly string[];
    readonly tools?: readonly (ToolDefinition<any, any, any> | AgentTool)[];
  };
  readonly mcpServers?: Readonly<Record<string, McpServerManifest>>;
  readonly stages: readonly FlowStage[];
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
  /** Rebuild a flow agent from its workflow manifest v3 and the tools its tool nodes name. */
  export function from(
    json: WorkflowManifest,
    implementations?: FlowImplementations
  ): BuiltWorkflow;
  /** Rebuild an agent from its manifest and the code of its tools, by name. */
  export function from<Info = unknown>(
    json: AgentManifest | import("../types/shared.js").JsonObject,
    implementations: Implementations<Info>
  ): BuiltAgent<Info>;
  export function from(
    json: unknown,
    implementations: Implementations<any> | FlowImplementations = {}
  ): BuiltAgent<any> | BuiltWorkflow {
    if ((json as { kind?: unknown }).kind === "workflow")
      return flowFrom(json, implementations as FlowImplementations);
    return agentFrom(json as AgentManifest, implementations as Implementations);
  }
}

const SNAPSHOT = Symbol("AgentBuilder.snapshot");

type SchemaOut<Schema> = Schema extends ToolSchemaSource ? SchemaOutput<Schema> : never;
type ReactOutput<Schema> = Schema extends ToolSchemaSource ? SchemaOutput<Schema> : string;
type StartFlow<Info, Schema, Id extends string, Cur> = FlowAgentBuilder<
  Info,
  any,
  Cur,
  SchemaOut<Schema>,
  Id
>;

export class AgentBuilder<
  Info = unknown,
  Schema extends ToolSchemaSource | undefined = undefined,
  Id extends string = string,
> {
  /** Phantom carriers for flow typing (never set at runtime). */
  declare readonly __output?: ReactOutput<Schema>;
  declare readonly __id?: Id;

  readonly #snapshot: BuilderSnapshot;
  #agent?: BuiltAgent<Info, ReactOutput<Schema>>;
  #workflow?: BuiltWorkflow;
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

  /** @internal True for an agent whose body is a flow. */
  static isFlowAgent(value: unknown): boolean {
    return value instanceof AgentBuilder && value.#snapshot.body === "flow";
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
    return this.ensure().manifest as AgentManifest;
  }

  /** A flow agent's input and output schemas (local; not on the v1 wire). */
  get inputSchema(): ToolSchemaSource | undefined {
    return this.#snapshot.body === "flow" ? this.#snapshot.inputSchema : undefined;
  }

  get outputSchema(): ToolSchemaSource | undefined {
    return this.#snapshot.body === "flow" ? this.#snapshot.outputSchema : undefined;
  }

  toJSON(): AgentManifest {
    return this.ensure().toJSON() as AgentManifest;
  }

  // ── ReAct: the model decides ───────────────────────────────────────────────

  /** Add instructions. Repeated calls add more. */
  instructions(...text: readonly string[]): this {
    for (const item of text)
      if (typeof item !== "string")
        throw new HarnessError("configuration.invalid", ".instructions() takes strings");
    return this.withAgentItems("instructions()", { instructions: text });
  }

  /** Add tools. Repeated calls add more. Agents belong in `.subagents()`. */
  tools(...tools: readonly (ToolDefinition<any, any, any> | AgentTool)[]): this {
    return this.withAgentItems("tools()", { tools });
  }

  /**
   * Add agents the model may delegate a self-contained task to, and flows it may call: a flow
   * runs only as such a tool, in a session of its own the Runtime links to the call.
   */
  subagents(...agents: readonly (AgentTool | FlowTool)[]): this {
    for (const agent of agents)
      if (!isAgentItem(agent))
        throw new HarnessError("configuration.invalid", ".subagents() takes agents; tools belong in .tools()");
    return this.withAgentItems("subagents()", { tools: agents as readonly AgentTool[] });
  }

  /** Declare MCP servers. A server's `name` defaults to its key; calls merge. */
  mcp(servers: Readonly<Record<string, McpServerSpec>>): this {
    const snapshot = this.#snapshot;
    const body = this.bodyFor("react", "mcp()");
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
      ...body,
      mcpServers: Object.freeze(merged),
      entries: replaceOrAppend(snapshot.entries, part),
      diagnostics: addDiagnostics(body.diagnostics ?? snapshot.diagnostics, diagnostics),
    });
  }

  /** @internal Add a part (the SDK's `.skills()` and `.plugin()` use it). */
  protected withPart(declaration: PartDeclaration<Info>, method: string): this {
    const body = this.bodyFor("react", method);
    const snapshot = this.#snapshot;
    return this.spawn({
      ...snapshot,
      ...body,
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
    const body = this.bodyFor("react", "model()");
    if (typeof id !== "string" || id.length > 200 || !/^[A-Za-z0-9._-]+\/\S+$/.test(id))
      throw new HarnessError("configuration.invalid", ".model() takes <provider>/<model>, such as anthropic/claude-sonnet-5-5");
    if (snapshot.model !== undefined)
      return this.spawn({ ...snapshot, ...body, diagnostics: addDiagnostics(body.diagnostics ?? snapshot.diagnostics, [singleValue(snapshot.id, "model")]) });
    return this.spawn({ ...snapshot, ...body, model: id });
  }

  // ── Flow: the manifest decides ─────────────────────────────────────────────

  /** The flow agent's input. Set once. */
  input<S extends ToolSchemaSource>(
    schema: S
  ): FlowAgentBuilder<Info, SchemaOutput<S>, SchemaOutput<S>, SchemaOut<Schema>, Id> {
    const snapshot = this.#snapshot;
    const body = this.bodyFor("flow", "input()");
    if (snapshot.inputSchema !== undefined)
      return this.spawn({
        ...snapshot,
        ...body,
        diagnostics: addDiagnostics(body.diagnostics ?? snapshot.diagnostics, [singleValue(snapshot.id, "input schema")]),
      }) as never;
    return this.spawn({ ...snapshot, ...body, inputSchema: schema }) as never;
  }

  /** Add stages in order: the first gets the flow's input, each later one the previous output. */
  pipe<const Children extends readonly unknown[]>(
    ...children: Children
  ): StartFlow<Info, Schema, Id, PipeOut<Children, any>>;
  pipe(...children: unknown[]): unknown {
    return this.addStages(pipeStages(children), "pipe()");
  }

  /** @deprecated Use `.pipe()`, and `.withId()` to rename a child. */
  step<C>(child: C, options?: StageOptions): StartFlow<Info, Schema, Id, FlowOut<C>>;
  step(child: unknown, options?: Readonly<Record<string, unknown>>): unknown {
    return this.addStages([stepStage(child, options)], "step()");
  }

  /** Run one case, picked by the previous output: a string, or its `route` field. */
  switch<const Cases extends Readonly<Record<string, unknown>>>(
    cases: Cases,
    options?: StageOptions
  ): StartFlow<Info, Schema, Id, CasesOut<Cases>>;
  switch(cases: unknown, options?: Readonly<Record<string, unknown>>): unknown {
    return this.addStages([switchStage(cases, options)], "switch()");
  }

  /** Run every branch on the same input; the output is keyed by branch. */
  parallel<const Branches extends Readonly<Record<string, unknown>>>(
    branches: Branches,
    options?: StageOptions
  ): StartFlow<Info, Schema, Id, BranchesOut<Branches>>;
  parallel(branches: unknown, options?: Readonly<Record<string, unknown>>): unknown {
    return this.addStages([parallelStage(branches, options)], "parallel()");
  }

  /** Run `each` once per item of the previous output: an array, or its `items` field. */
  map<E>(each: E, options?: StageOptions): StartFlow<Info, Schema, Id, FlowOut<E>[]>;
  map(each: unknown, options?: Readonly<Record<string, unknown>>): unknown {
    return this.addStages([mapStage(each, options)], "map()");
  }

  /** Run `body` until the verifier agent passes it, at most `max` times. */
  loop<B>(body: B, options: LoopOptions): StartFlow<Info, Schema, Id, FlowOut<B>>;
  loop(body: unknown, options: object): unknown {
    return this.addStages([loopStage(body, options as Readonly<Record<string, unknown>>)], "loop()");
  }

  /** Give this agent a new step id where there is no options object. */
  withId(id: string): Named<this> {
    return named(this, id) as unknown as Named<this>;
  }

  // ── Build ─────────────────────────────────────────────────────────────────

  /** Optional no-op: returns the assembled agent facade (a workflow for flow agents). */
  build(): BuiltAgent<Info, ReactOutput<Schema>> {
    return this.ensure() as BuiltAgent<Info, ReactOutput<Schema>>;
  }

  private ensure(): BuiltAgent<Info, ReactOutput<Schema>> | BuiltWorkflow {
    if (this.#agent) return this.#agent;
    if (this.#workflow) return this.#workflow;
    if (this.#error) throw this.#error;
    const snapshot = this.#snapshot;
    if (snapshot.diagnostics?.length) {
      this.#error = new AgentBuildError(snapshot.diagnostics);
      throw this.#error;
    }
    if (snapshot.body === "flow") {
      try {
        this.#workflow = compileAgentFlow({
          id: snapshot.id,
          ...(snapshot.name === undefined ? {} : { name: snapshot.name }),
          ...(snapshot.description === undefined ? {} : { description: snapshot.description }),
          ...(snapshot.metadata === undefined ? {} : { metadata: snapshot.metadata }),
          stages: snapshot.stages,
          ...(snapshot.inputSchema === undefined ? {} : { inputSchema: snapshot.inputSchema }),
          ...(snapshot.outputSchema === undefined ? {} : { outputSchema: snapshot.outputSchema }),
        });
      } catch (error) {
        if (error instanceof WorkflowBuildError) {
          this.#error = new AgentBuildError(error.diagnostics);
          throw this.#error;
        }
        throw error;
      }
      return this.#workflow;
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

  /** Record which body a method belongs to; mixing bodies is a build error. */
  private bodyFor(kind: "react" | "flow", method: string): { body: Body; diagnostics?: readonly BuildDiagnostic[] } {
    const snapshot = this.#snapshot;
    if (snapshot.body === "none" || snapshot.body === kind) return { body: kind };
    const diagnostic =
      kind === "react"
        ? Object.freeze({
            code: "flow.no-model",
            message: `'${snapshot.id}' is driven by a flow, which runs no model loop. Move .${method} to a subagent passed to .pipe().`,
          })
        : Object.freeze({
            code: "agent.mixed-body",
            message: `'${snapshot.id}' is driven by a model loop. An agent manifest is driven by a model loop or by a flow, not both: put the model loop in a subagent and add it with .pipe().`,
          });
    return { body: snapshot.body, diagnostics: addDiagnostics(snapshot.diagnostics, [diagnostic]) };
  }

  private addStages(stages: readonly FlowStage[], method: string): unknown {
    const snapshot = this.#snapshot;
    const body = this.bodyFor("flow", method);
    return this.spawn({ ...snapshot, ...body, stages: Object.freeze([...snapshot.stages, ...stages]) });
  }

  private withAgentItems(
    method: string,
    items: { instructions?: readonly string[]; tools?: readonly (ToolDefinition<any, any, any> | AgentTool)[] }
  ): this {
    const snapshot = this.#snapshot;
    const body = this.bodyFor("react", method);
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
      ...body,
      agentPart: Object.freeze(part),
      entries: replaceOrAppend(snapshot.entries, compileDeclaration({ id: "agent", ...part })),
      ...(body.diagnostics === undefined ? {} : { diagnostics: body.diagnostics }),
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
    body: instructions !== undefined || options.tools !== undefined ? "react" : "none",
    ...(instructions === undefined && options.tools === undefined
      ? {}
      : {
          agentPart: Object.freeze({
            ...(instructions === undefined ? {} : { instructions: Object.freeze([...instructions]) }),
            ...(options.tools === undefined ? {} : { tools: Object.freeze([...options.tools]) }),
          }),
        }),
    stages: Object.freeze([]),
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
export type { WorkflowBinding, WorkflowManifest };
