import type { JsonObject } from "./shared.js";
import type { EngineBlockName } from "../engine/names.js";
import type { WorkflowManifest, WorkflowNode } from "./workflow.js";

/**
 * Published manifest schema version. Version 7 is flat: the
 * agent's instructions, tools, skills and MCP servers sit at the top level, with no capabilities.
 */
export type ManifestSchemaVersion = 7;

/** Which Agent Plugin brought a skill or an MCP server: its `plugin.json` name and version. */
export interface PluginLabel {
  readonly name: string;
  readonly version?: string;
}

/**
 * An Agent Plugin an agent was composed with. `files` is set when the plugin holds files beyond the
 * parts the manifest carries (its skills, servers and subagent files): then every file of the
 * plugin but secret-shaped ones, by path, as `sha256:<hex>`, mounted read-only in the sandbox at
 * `/plugins/<name>@<hash>/` (`pluginFolderOf`).
 */
export interface PluginManifest extends PluginLabel {
  readonly files?: Readonly<Record<string, string>>;
}

/**
 * Whether each call waits for a person's approval, in a manifest saved before the Tenant's tool
 * policy (the Tool Gate holds such a call). New definitions use the Tenant's tool policy instead.
 */
export type ApprovalMode = "never" | "always";

/**
 * The methods an HTTP tool used. `POST`, `PUT` and `PATCH` sent the tool input as a JSON body;
 * `GET` and `DELETE` sent no body and put it in the query string.
 */
export type HttpToolMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * An HTTP tool's request, in a manifest saved before HTTP tools were removed: the input's path
 * parameters in the URL, the rest as a JSON body (or, for `GET` and `DELETE`, as the query
 * string), the answer as the output. HTTP tools are no longer supported: a manifest with one is
 * refused at save (`httpToolRefusal`), and one saved before still reads, but its calls fail.
 * Serve the tool from a remote MCP server instead.
 */
export interface HttpToolTarget {
  /**
   * Absolute `http` or `https` URL. Its path may name input fields as `{field}`, such as
   * `https://api.example.com/orders/{orderId}`: each is a required field of the input schema,
   * sent percent-encoded in its place and not again in the query string or body. A query string
   * in the URL is kept, and the input's fields are added after it.
   */
  readonly url: string;
  /** Default `POST`. */
  readonly method?: HttpToolMethod;
  /**
   * Adds a vault credential to each request, as for a remote MCP server: the credential in the
   * vault of the session's Agent bound to `url` (a `bearer` token or a `headers` map, sent to its
   * `via` when it has one, with its identity header). In an agent manifest v8 it names a
   * `runtime.secrets` slot, checked when the manifest is saved; it labels the tool in coverage.
   * When the vault holds none, the call fails with `http.credential` and is not sent.
   */
  readonly credential?: string;
  /**
   * How long the service may take to answer. Default 60000, at most the Tenant's Runtime limit
   * `httpToolTimeoutMs` (`PUT /v1/tenant/limits`).
   */
  readonly timeoutMs?: number;
}

export interface ToolManifest {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema: JsonObject;
  readonly outputSchema?: JsonObject;
  /**
   * Present when this tool is another agent. The engine runs it with a fresh context and
   * returns its final output; its input is always `{ task: string }`. One level deep. A flow
   * (workflow manifest v3), in a manifest saved before flows were removed, fails when called.
   */
  readonly agent?: AgentManifest | WorkflowManifest;
  /**
   * The Agent Plugin an agent used as a tool came from, as a plugin's skills and MCP servers are
   * labelled: only with `agent`. Shown by `nylorun check` and Studio; the run ignores it.
   */
  readonly plugin?: PluginLabel;
  /**
   * An HTTP tool's request, read from a manifest saved before HTTP tools were removed; no longer
   * accepted at save (`httpToolRefusal`). Never with `agent`.
   */
  readonly http?: HttpToolTarget;
  /**
   * @deprecated Removed with the Tenant's tool policy: the Runtime refuses a definition that sets it, and tool
   * approvals are the Tenant's tool policy (`PUT /v1/tenant/tool-policy`). Read only from
   * manifests saved before, which the Tool Gate still holds for approval.
   */
  readonly approval?: ApprovalMode;
}

export interface SkillManifest {
  readonly name: string;
  readonly description: string;
  /**
   * Only a person starts this skill (`SKILL.md`'s `disable-model-invocation: true`): the model's
   * catalog and `load_skill` leave it out unless the turn's message names it (`skill`), and an
   * agent used as a tool never gets it. Absent means the model may load it.
   */
  readonly disableModelInvocation?: true;
  /**
   * Every file of the skill's folder, by its path in the folder (`/`-separated, e.g.
   * `SKILL.md`, `scripts/run.py`, `assets/logo.png`), as `sha256:<hex>`: the definition files
   * the Runtime holds and serves. `SKILL.md` is required.
   */
  readonly files: Readonly<Record<string, string>>;
  /** The Agent Plugin that brought the skill. Absent: the agent's own. */
  readonly plugin?: PluginLabel;
}

/**
 * One tool's settings on an MCP server (manifest v6). Each setting resolves from the
 * tool's own entry, then the `"*"` entry, then the server, then the default.
 */
export interface McpToolSettings {
  /** `false`: the tool never reaches the model and cannot be called. Default `true`. */
  readonly enabled?: boolean;
  /** @deprecated Removed, as `ToolManifest.approval`; read only from older manifests. */
  readonly approval?: ApprovalMode;
  /**
   * `true`: the tool leaves the model's tool list; the model finds it with `tool_search` and runs
   * it with `tool_call`. A hint the harness reads (`turn.start.mcp`): Nylorun's engine
   * follows it, and without one defers when the agent's MCP tools would take more than a tenth of
   * the model's context window.
   */
  readonly deferred?: boolean;
}

interface McpServerFields {
  readonly name: string;
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  /** @deprecated Removed, as `ToolManifest.approval`; read only from older manifests. */
  readonly approval?: ApprovalMode;
  /** Defers every tool of the server, or none (manifest v6). Default: automatic. */
  readonly deferred?: boolean;
  /**
   * Settings per tool (manifest v6), keyed by the server's own tool name (before
   * renaming), with `"*"` for every tool without an entry: `{"*": {enabled: false}}` and an
   * entry per wanted tool make an allowlist.
   */
  readonly tools?: Readonly<Record<string, McpToolSettings>>;
  /** The Agent Plugin that brought the server. Absent: the agent's own. */
  readonly plugin?: PluginLabel;
}

/** A remote MCP server, declared by URL. Nylorun accepts no stdio servers (`stdioMcpRefusal`). */
export type McpServerManifest =
  | (McpServerFields & { readonly type: "streamable-http" })
  | (McpServerFields & { readonly type: "sse" });

/** Network egress preset for a sandbox. Private ranges and metadata endpoints are always blocked. */
export type SandboxNetworkPreset = "none" | "dev" | "open";

/**
 * What computer an agent needs. The Runtime decides where it runs; nothing here names a backend.
 * Every field is optional; omitted fields take Runtime defaults.
 */
export interface SandboxManifest {
  /** OCI image reference. Default: the Runtime's default sandbox image. */
  readonly image?: string;
  readonly network?: {
    /** Default: "dev" (package registries and code hosts over HTTPS). */
    readonly preset?: SandboxNetworkPreset;
    /** Extra hosts to allow, e.g. "api.github.com" or "*.example.com". */
    readonly allow?: readonly string[];
  };
  readonly resources?: {
    readonly cpus?: number;
    /** Size such as "512MiB" or "2GiB". */
    readonly memory?: string;
  };
  /** Stop compute after this long without use, e.g. "15m". Files persist. */
  readonly idle?: string;
}

export interface AgentManifest {
  readonly manifestSchemaVersion: ManifestSchemaVersion;
  readonly id: string;
  readonly name?: string;
  readonly description?: string;
  readonly metadata?: JsonObject;
  readonly outputSchema?: JsonObject;
  readonly instructions?: readonly string[];
  readonly tools?: readonly ToolManifest[];
  readonly skills?: Readonly<Record<string, SkillManifest>>;
  readonly mcpServers?: Readonly<Record<string, McpServerManifest>>;
  /** The Agent Plugins whose files are mounted in the sandbox: each with its `files`. */
  readonly plugins?: readonly PluginManifest[];
  /** What the agent needs of its session's Environment, checked when a session opens. */
  readonly requires?: AgentRequirements;
  /**
   * The engine features the agent declares (`agent-folder/2`): with it, our engine adds
   * only what it names; without it, every default of `agent-folder/1`.
   */
  readonly engine?: HarnessEngine;
  /**
   * How hard the model reasons on this agent's calls (Host feature `model-effort`). A subagent
   * with none takes its agent's when it runs on the same model; the Model Gate applies the
   * operator's default to a call that names none.
   */
  readonly effort?: EffortLevel;
  /**
   * The model the agent runs on, `<provider>/<model>` (Host feature `subagent-model`). An agent
   * used as a tool reads it: left out, it runs on its parent's model. The root agent's model is
   * the harness section's `model`.
   */
  readonly model?: string;
}

/** How hard the model reasons: `low`, `medium`, `high`, `xhigh` or `max`. */
export type EffortLevel = "low" | "medium" | "high" | "xhigh" | "max";

/** A sandbox tool our engine may offer: `bash`, `read`, `write`, `edit`, `grep` or `glob`. */
export type EngineSandboxTool = "bash" | "read" | "write" | "edit" | "grep" | "glob";

/**
 * The engine features an agent declares: `harness.engine` of an agent manifest v8,
 * `engine` of the loop manifest the harness runs. Its presence turns the defaults off: an agent
 * with it gets no engine tool and no engine text it does not name. Memory, skills, `loop` and
 * `runtime.selfWake` stay declared by their own keys.
 */
export interface HarnessEngine {
  /** The sandbox tools offered, in our engine's order; needs a computer. */
  readonly sandbox?: readonly EngineSandboxTool[];
  /** Retired in protocol 22, read and ignored: the file tools (`nylorun-files`) are always on. */
  readonly artifacts?: { readonly read?: boolean; readonly save?: boolean };
  /** Retired in protocol 22, read and ignored: files reach the user with `share_file`. */
  readonly outputs?: boolean;
  /** MCP tools deferred behind `tool_search` when their schemas pass the threshold. */
  readonly toolSearch?: boolean;
  /**
   * Programmatic tool calling (Host feature `programmatic-tools`): a `bash` command on a computer
   * may call the agent's MCP tools from its code (`from nylo import tools`, `require("nylo")`,
   * `tools call`), each call journaled and run like the model's.
   */
  readonly programmaticTools?: boolean;
  /** The `triggers` tool and its text: the root agent sets up its own triggers. */
  readonly triggers?: boolean;
  /** A block's wording replaced by the folder's text, by block name. */
  readonly instructions?: Readonly<Partial<Record<EngineBlockName, string>>>;
  /** The engine text blocks the agent gets, each with its version and the hash of its text. */
  readonly blocks?: readonly EngineBlockRef[];
  /**
   * The Runtime's plugins the agent declares (`agent-folder/3`), each with the tools left
   * on and the hash of its files. With it, the engine presents its tools as the server `nylorun`.
   */
  readonly plugins?: readonly HarnessEnginePlugin[];
}

/** One of the Runtime's plugins as a manifest records it (`harness.engine.plugins`). */
export interface HarnessEnginePlugin {
  readonly name: "nylorun-memory" | "nylorun-triggers" | "nylorun-plan" | "nylorun-interactions" | "nylorun-files" | "nylorun-sandbox" | "nylorun-artifacts";
  readonly tools: readonly string[];
  readonly sha256: string;
  readonly hosts?: readonly string[];
}

/** One engine text block an agent gets: `memory@1`, the SHA-256 of its text, and its source. */
export interface EngineBlockRef {
  readonly name: EngineBlockName;
  readonly version: number;
  /** `sha256:<hex>` of the block's text (its template, where the text names session facts). */
  readonly sha256: string;
  /** The folder file whose text replaces the engine's wording, when one does. */
  readonly source?: string;
}

/** What an agent needs of the Environment its session opens on (protocol 14). */
export interface AgentRequirements {
  /** `any` and `pod`: kind `pod`; `none`: nothing. */
  readonly sandbox?: "none" | "any" | "pod";
  /** Secret names (environment variables) its skills' scripts read, which the vault must hold. */
  readonly secrets?: readonly string[];
}

/**
 * Agent manifest v8 (protocol 16): one versioned document saved at
 * `/v1/agent-manifests/{name}`, with what runs inside the agent loop (`harness`) and what the
 * Runtime provides around it (`runtime`). An Agent is made from one version of it.
 */
export type AgentManifestV8SchemaVersion = 8;

/** A skill as an agent manifest v8 declares it: a v7 skill, and the secret slots its scripts read. */
export interface HarnessSkill extends SkillManifest {
  /**
   * The `runtime.secrets` slots its scripts read, each of type `environment_secret` or
   * `environment_variable`: checked when the manifest is saved. Replaces `requires.secrets`.
   */
  readonly secrets?: readonly string[];
}

/** A remote MCP server as an agent manifest v8 declares it: no `approval`, which v8 refuses. */
export type HarnessMcpServer = (McpServerManifest extends infer Server
  ? Server extends unknown
    ? Omit<Server, "approval">
    : never
  : never) & {
  /**
   * The `runtime.secrets` slot of type `bearer` or `headers` bound to this server's URL: checked
   * when the manifest is saved. A server that names none keeps matching the vault by its URL.
   */
  readonly credential?: string;
};

/** What runs inside the loop of an agent: the `harness` section of an agent manifest v8. */
export interface AgentHarnessSection {
  /** The harness that runs the loop: `nylorun` (ours, the default) or a custom harness's id. */
  readonly id?: string;
  readonly instructions?: readonly string[];
  /** An HTTP tool's `credential` names a `runtime.secrets` slot, checked at save. */
  readonly tools?: readonly ToolManifest[];
  readonly skills?: Readonly<Record<string, HarnessSkill>>;
  readonly mcpServers?: Readonly<Record<string, HarnessMcpServer>>;
  /**
   * The Agent Plugins folded into it when it was composed, so a version records what built it; one
   * with `files` is mounted in the sandbox.
   */
  readonly plugins?: readonly PluginManifest[];
  readonly outputSchema?: JsonObject;
  /** The harness's own settings: passed to it in `turn.start`, never read by the Runtime. */
  readonly loop?: JsonObject;
  /** Turns on the Agent's memory: Markdown files it keeps across sessions. */
  readonly memory?: AgentMemorySettings;
  /**
   * The model the agent runs on, `<provider>/<model>`: a new session's own model when the provider
   * is connected and lists it (Host feature `agent-model`).
   */
  readonly model?: string;
  /** How hard the model reasons on the agent's calls (Host feature `model-effort`). */
  readonly effort?: EffortLevel;
  /**
   * The model of each role a session may be opened with, `<role>: <provider>/<model>` (Host
   * feature `model-roles`): a session opened with `role` runs on that role's model.
   */
  readonly roles?: Readonly<Record<string, string>>;
  /** The engine features the agent declares, for itself; its subagents declare their own. */
  readonly engine?: HarnessEngine;
}

/**
 * `harness.memory`: the Agent's memory, the same in every turn whoever starts it.
 * `access` is `read_write` (the default) or `read_only`; `instructions` tell the model what this
 * agent should remember, after the engine's own memory rules.
 */
export interface AgentMemorySettings {
  readonly access?: "read_write" | "read_only";
  readonly instructions?: string;
  /**
   * `false` (an `agent-folder/2` folder only): no memory index is pinned in a session, and the
   * memory rules do not mention one. Default true.
   */
  readonly index?: boolean;
}

/**
 * A flow's `harness` section: workflow manifest v3's flow without its identity, which the
 * manifest holds, or its sandbox, which the `runtime` section provides.
 */
export interface WorkflowHarnessSection {
  readonly kind: "workflow";
  /** Flows run in our harness: `nylorun` when set. */
  readonly id?: string;
  readonly inputSchema?: JsonObject;
  readonly outputSchema?: JsonObject;
  readonly root: WorkflowNode;
  readonly agents: Readonly<Record<string, AgentManifest | WorkflowManifest>>;
  readonly plugins?: readonly PluginLabel[];
  readonly loop?: JsonObject;
}

export type HarnessSection = AgentHarnessSection | WorkflowHarnessSection;

/**
 * The rest of agent manifest v8 (`AgentManifestV8`, `RuntimeSection`) is the zod schemas' output
 * in `contracts.ts`: the runtime section reuses environment manifest v1's field schemas.
 */
