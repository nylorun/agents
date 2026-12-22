/** Public wire contracts only. Never import checkpoint or engine modules here. */
import { z } from "zod";
import type {
  AgentHarnessSection,
  AgentManifest,
  HarnessMcpServer,
  HarnessSkill,
  McpServerManifest,
  WorkflowHarnessSection,
} from "./types/manifest.js";
import type { JsonObject, JsonValue } from "./types/shared.js";
import type { WorkflowLoopVerify, WorkflowManifest, WorkflowNode } from "./types/workflow.js";
import {
  SANDBOX_NETWORK_PRESETS,
  SANDBOX_TOOL_NAMES,
  isSandboxHostPattern,
  parseSandboxDuration,
  parseSandboxSize,
} from "./utils/sandbox.js";
import {
  REMOVED_MANIFEST_FIELDS,
  REMOVED_RUNTIME_SECTION_FIELDS,
  agentManifestVersionIssue,
  manifestVersionIssue,
  workflowVersionIssue,
} from "./definition/removed.js";
import { DELEGATE_INPUT_SCHEMA, DELEGATE_NAME_PATTERN, delegateInputIssue } from "./definition/delegate.js";
import { stdioMcpRefusal } from "./definition/mcp.js";
import { APPROVAL_MODES } from "./definition/approval.js";
import {
  HTTP_TOOL_METHODS,
  httpInputIssue,
  httpUrlIssue,
  httpUrlTemplateIssue,
  httpVerifierIssue,
} from "./definition/http-target.js";
import { canonical } from "./utils/canonical.js";
import { ENGINE_BLOCK_NAMES } from "./engine/names.js";
import { FILE_NAME_MAX, FILE_PATH_MAX, LINK_TARGET_MAX } from "./utils/file-systems.js";
export { FILE_NAME_MAX, FILE_PATH_MAX } from "./utils/file-systems.js";
import { DEFAULT_HARNESS, HARNESS_ID_PATTERN, isHarnessId } from "./utils/harness-id.js";
export { DEFAULT_HARNESS, HARNESS_ID_PATTERN, isHarnessId };
import { isDefinitionFileHash, pluginFilesIssue, skillFilesIssue } from "./utils/definition-files.js";
import { MEMORY_ACCESS, MEMORY_INSTRUCTIONS_MAX, MEMORY_OPERATIONS } from "./utils/memory.js";
export {
  MEMORY_ACCESS,
  MEMORY_COMMANDS,
  MEMORY_DESCRIPTION_MAX,
  MEMORY_INSTRUCTIONS_MAX,
  MEMORY_OPERATIONS,
  MEMORY_PATH_MAX,
  MEMORY_ROOT,
  checkMemoryCall,
  memoryAliasOf,
  memoryDescriptionOf,
  memoryPathOf,
  memoryPathWithin,
  type MemoryAccess,
  type MemoryCommandName,
  type MemoryOperation,
} from "./utils/memory.js";
export type {
  AgentHarnessSection,
  AgentManifest,
  AgentMemorySettings,
  HarnessMcpServer,
  HarnessSection,
  HarnessSkill,
  WorkflowHarnessSection,
} from "./types/manifest.js";
export type { WorkflowManifest } from "./types/workflow.js";
export { PROTOCOL_VERSION, ERROR_CODES } from "./compatibility.js";
export {
  SKILL_TOTAL_BYTES_DEFAULT,
  definitionFilesOf,
  isDefinitionFileHash,
  mountedPluginsOf,
  skillsOf,
} from "./utils/definition-files.js";
export {
  HARNESS_LIMIT_DEFAULTS,
  HarnessLimitsSchema,
  JS_STRING_MAX_LENGTH,
  RECORD_ENVELOPE_RESERVE_BYTES,
  RUNTIME_LIMIT_CEILINGS,
  RUNTIME_LIMIT_DEFAULTS,
  RuntimeLimitsSchema,
  S2_RECORD_MAX_BYTES,
  TIMER_MAX_MS,
  harnessLimitsOf,
  inlineBodyBytes,
  limitExceededMessage,
  runtimeLimitIssues,
  runtimeLimitsOf,
  type HarnessLimit,
  type HarnessLimits,
  type RuntimeLimit,
  type RuntimeLimits,
} from "./utils/runtime-limits.js";
import { RuntimeLimitsSchema, TIMER_MAX_MS } from "./utils/runtime-limits.js";
export {
  DEFAULT_CONTENT_TYPE,
  MODEL_IMAGE_TYPES,
  contentTypeFor,
  essence,
  extensionFor,
  inputLabel,
  isModelImage,
  isOffice,
  isText,
  matchesSignature,
  modelInputOf,
  normalizeContentType,
} from "./utils/media-types.js";
export type { ErrorCode } from "./compatibility.js";
import { ERROR_CODES, isArtifactId } from "./compatibility.js";
export const RequestIdSchema = z.string().min(1);
/** At most 256 characters: an identifier's grammar is the protocol's (it crosses the Runtime API, the Harness API and tokens, and means the same in every installation), so its length is a constant of protocol 15, not a setting. */
export const IdempotencyKeySchema = z.string().min(1).max(256);
const jsonObject = z.record(z.string(), z.unknown());
/**
 * A JSON object in a definition document (a schema, metadata). Documents arrive as JSON, so its
 * values are JSON values: the manifest types say `JsonObject`, and the schema checks no value.
 */
const definitionJson = jsonObject as z.ZodType<JsonObject>;
// Recursive schemas carry an `id`: a document generated from them (the Runtime's OpenAPI)
// refers back to the named schema instead of expanding it forever.
const jsonValue: z.ZodType<JsonValue> = z
  .lazy(() =>
    z.union([
      z.string(),
      z.number(),
      z.boolean(),
      z.null(),
      z.array(jsonValue),
      z.record(z.string(), jsonValue),
    ])
  )
  .meta({ id: "JsonValue" });
/**
 * A name the model sees in a tool name: a declared tool's, or an MCP server's, which
 * prefixes its tools' names. Letters, digits, `_` and `-`, up to 64: what every provider accepts.
 */
const modelFacingName = (what: string) =>
  z.string().regex(DELEGATE_NAME_PATTERN, {
    error: (issue) =>
      `${what} name '${String(issue.input)}' may use only letters, digits, _ and -, up to 64 characters, so that every model provider accepts it`,
  });
/** Which Agent Plugin brought a skill or an MCP server. */
const pluginLabelSchema = z
  .object({ name: z.string().min(1), version: z.string().min(1).optional() })
  .strict()
  .meta({ id: "PluginLabel" });
/**
 * An Agent Plugin an agent was composed with; `files`, when the plugin holds files beyond the parts
 * the manifest carries, are mounted read-only in the sandbox at `/plugins/<name>@<hash>/`.
 */
const pluginManifestSchema = z
  .object({
    name: z.string().min(1),
    version: z.string().min(1).optional(),
    files: z.record(z.string(), z.string()).optional(),
  })
  .strict()
  .superRefine((plugin, ctx) => {
    const issue = plugin.files === undefined ? undefined : pluginFilesIssue(plugin.files);
    if (issue) ctx.addIssue({ code: "custom", path: ["files"], message: `Plugin '${plugin.name}' ${issue}` });
  })
  .meta({ id: "PluginManifest" });
/** One tool's settings on an MCP server. */
const mcpToolSettingsSchema = z
  .object({
    enabled: z.boolean().optional(),
    approval: z.enum(APPROVAL_MODES).optional(),
    deferred: z.boolean().optional(),
  })
  .strict()
  .meta({ id: "McpToolSettings" });
/** One tool's settings on an MCP server: `enabled`, `approval` and `deferred`. */
export const McpToolSettingsSchema = mcpToolSettingsSchema;
/** Per-tool settings keyed by the server's tool names, `"*"` for the rest. */
const mcpServerSettings = {
  deferred: z.boolean().optional(),
  tools: z.record(z.string().min(1), mcpToolSettingsSchema).optional(),
  plugin: pluginLabelSchema.optional(),
};
const mcpServerSchema = z.discriminatedUnion(
  "type",
  [
    z
      .object({
        name: modelFacingName("MCP server"),
        type: z.literal("streamable-http"),
        url: z.string().min(1),
        headers: z.record(z.string(), z.string()).optional(),
        approval: z.enum(APPROVAL_MODES).optional(),
        ...mcpServerSettings,
      })
      .strict(),
    z
      .object({
        name: modelFacingName("MCP server"),
        type: z.literal("sse"),
        url: z.string().min(1),
        headers: z.record(z.string(), z.string()).optional(),
        approval: z.enum(APPROVAL_MODES).optional(),
        ...mcpServerSettings,
      })
      .strict(),
  ],
  { error: (issue) => stdioIssue(issue.input) },
);
/** A remote MCP server as a manifest declares it (`streamable-http` or `sse`). */
export const McpServerManifestSchema: z.ZodType<McpServerManifest> = mcpServerSchema;
/** The refusal of a `stdio` server; other bad declarations keep zod's own message. */
function stdioIssue(input: unknown): string | undefined {
  if (!input || typeof input !== "object") return undefined;
  const server = input as { type?: unknown; name?: unknown };
  if (server.type !== "stdio") return undefined;
  return stdioMcpRefusal(typeof server.name === "string" ? server.name : "(unnamed)");
}
const skillManifestSchema = z
  .object({
    name: z.string().min(1),
    description: z.string().min(1),
    files: z.record(z.string(), z.string()),
    plugin: pluginLabelSchema.optional(),
    disableModelInvocation: z.literal(true).optional(),
  })
  .strict()
  .superRefine((skill, ctx) => {
    const issue = skillFilesIssue(skill.files);
    if (issue) ctx.addIssue({ code: "custom", path: ["files"], message: `Skill '${skill.name}' ${issue}` });
  });
const sandboxManifestSchema = z
  .object({
    image: z.string().min(1).optional(),
    network: z
      .object({
        preset: z.enum(SANDBOX_NETWORK_PRESETS).optional(),
        allow: z
          .array(
            z.string().refine(isSandboxHostPattern, {
              message: "network.allow entries must be host names such as api.github.com or *.example.com",
            })
          )
          .optional(),
      })
      .strict()
      .optional(),
    resources: z
      .object({
        /** At most the Tenant's `limits.resources.cpus` (`environments.config`). */
        cpus: z.number().int().min(1).optional(),
        memory: z
          .string()
          .refine((value) => parseSandboxSize(value) !== undefined, {
            message: "resources.memory must be a size such as 512MiB or 2GiB",
          })
          .optional(),
      })
      .strict()
      .optional(),
    idle: z
      .string()
      .refine((value) => parseSandboxDuration(value) !== undefined, {
        message: "idle must be a duration such as 30s, 15m or 1h",
      })
      .optional(),
  })
  .strict();
const httpToolTargetSchema = z
  .object({
    url: z.string().superRefine((url, ctx) => {
      const issue = httpUrlIssue(url) ?? httpUrlTemplateIssue(url);
      if (issue) ctx.addIssue({ code: "custom", message: issue });
    }),
    method: z.enum(HTTP_TOOL_METHODS).optional(),
    credential: z.string().min(1).optional(),
    timeoutMs: z.number().int().positive().max(TIMER_MAX_MS).optional(),
  })
  .strict();
/**
 * An HTTP tool's request: its `url` (a template of the input's fields), `method`, `credential` and
 * `timeoutMs`. HTTP tools are no longer accepted (`httpToolRefusal`): it parses so that a
 * manifest saved before, and the sessions pinned to it, still read.
 */
export const HttpToolTargetSchema = httpToolTargetSchema;
/** A name kept for a later kind of `what` (tool, verifier), refused for now. */
const reservedKind = (what: string) =>
  z
    .unknown()
    .refine((value) => value === undefined, { message: "Functions are not available yet" })
    .optional()
    .meta({ description: `Reserved for a later kind of ${what}; refused for now.` });
/** Names kept for later kinds of tool, beside `agent` and `http`. */
const reservedToolKind = reservedKind("tool");
const toolManifestSchema = z
  .object({
    name: modelFacingName("Tool"),
    description: z.string().optional(),
    inputSchema: definitionJson,
    outputSchema: definitionJson.optional(),
    agent: z
      .lazy(() => z.union([workflowManifestSchema, AgentManifestSchema]))
      .meta({ id: "ToolAgentManifest" })
      .optional(),
    // No longer accepted at save (`httpToolRefusal`); read from a manifest saved before.
    http: httpToolTargetSchema.optional(),
    approval: z.enum(APPROVAL_MODES).optional(),
    /** The Agent Plugin an agent used as a tool came from (Host feature `plugin-subagents`). */
    plugin: pluginLabelSchema.optional(),
    fn: reservedToolKind,
    command: reservedToolKind,
  })
  .strict()
  .superRefine((tool, ctx) => {
    if (tool.agent !== undefined && tool.http !== undefined)
      ctx.addIssue({
        code: "custom",
        message: `Tool '${tool.name}' is an agent or an HTTP request, not both`,
      });
    if (tool.approval !== undefined && tool.http === undefined)
      ctx.addIssue({
        code: "custom",
        path: ["approval"],
        message: `Tool '${tool.name}' takes approval only as an HTTP tool`,
      });
    if (tool.plugin !== undefined && tool.agent === undefined)
      ctx.addIssue({
        code: "custom",
        path: ["plugin"],
        message: `Tool '${tool.name}' takes a plugin label only as an agent used as a tool`,
      });
    const parameters = tool.http && httpInputIssue(tool.http, tool.inputSchema);
    if (parameters) ctx.addIssue({ code: "custom", path: ["http", "url"], message: `Tool '${tool.name}': ${parameters}` });
  });
/** A manifest naming a removed field is refused with what replaces it. */
const removedFieldError =
  (removedFields: Readonly<Record<string, string>>) =>
  (issue: { code?: string; keys?: readonly string[] }) => {
    if (issue.code !== "unrecognized_keys") return undefined;
    const removed = issue.keys?.find((key) => removedFields[key] !== undefined);
    return removed === undefined ? undefined : removedFields[removed];
  };
/**
 * An environment variable name a shell secret or plain variable may take: a POSIX
 * name, of any length (POSIX and Linux set none; a request's body bounds it). Names the sandbox
 * needs for itself (the proxy, the trust store, `PATH`, `HOME`) and `NYLORUN_*` are reserved.
 */
export const ENVIRONMENT_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
/**
 * What an agent needs of the Environment its session opens on (protocol 14), checked when a
 * session opens (`409 environment_unsuitable`). `sandbox`: `any` and `pod` need kind `pod`,
 * `none` needs nothing. `secrets`: names its skills' scripts read, which
 * the Environment's vault must hold. The agent names no Environment: the app still maps.
 */
const agentRequirementsSchema = z
  .object({
    sandbox: z.enum(["none", "any", "pod"]).optional(),
    /** At most the Tenant's Runtime limit `environmentSecretSlots`, checked when the agent is deployed. */
    secrets: z.array(z.string().regex(ENVIRONMENT_NAME_PATTERN, "A secret name in requires is an environment variable name")).optional(),
  })
  .strict();
/**
 * The engine features an agent declares (`agent-folder/2`): `harness.engine` of an
 * agent manifest v8 and `engine` of the loop manifest (v7) the harness runs. With it, our engine
 * adds only what it names; without it, the defaults of `agent-folder/1`.
 */
const engineBlockRefSchema = z
  .object({
    name: z.enum(ENGINE_BLOCK_NAMES),
    version: z.number().int().positive(),
    sha256: z.string().regex(/^sha256:[0-9a-f]{64}$/),
    source: z.string().min(1).optional(),
  })
  .strict();
export const HarnessEngineSchema = z
  .strictObject({
    sandbox: z
      .array(z.enum(SANDBOX_TOOL_NAMES))
      .refine((tools) => new Set(tools).size === tools.length, { message: "engine.sandbox names each tool once" })
      .optional()
      .meta({ description: "The sandbox tools offered: any of bash, read, write, edit, grep and glob; needs a computer" }),
    artifacts: z
      .strictObject({ read: z.boolean().optional(), save: z.boolean().optional() })
      .optional()
      .meta({ description: "Retired in protocol 22: read and ignored. share_file, read_result and read_input are always on" }),
    outputs: z.boolean().optional().meta({ description: "Retired in protocol 22: read and ignored. Files reach the user with share_file" }),
    toolSearch: z
      .boolean()
      .optional()
      .meta({ description: "Defer MCP tools behind tool_search when their schemas pass the threshold" }),
    programmaticTools: z.boolean().optional().meta({ description: "Programmatic tool calling: the agent's code calls its MCP tools, from a bash command on a computer (Host feature programmatic-tools)" }),
    triggers: z
      .boolean()
      .optional()
      .meta({ description: "The triggers tool and its text: the root agent sets up its own triggers; never a subagent's" }),
    instructions: z
      .partialRecord(z.enum(ENGINE_BLOCK_NAMES), z.string().min(1))
      .optional()
      .meta({ description: "A block's wording replaced, by block name" }),
    blocks: z.array(engineBlockRefSchema).optional().meta({ description: "The engine text blocks the agent gets, with their hashes" }),
    plugins: z
      .array(
        z.strictObject({
          name: z.enum(["nylorun-memory", "nylorun-triggers", "nylorun-plan", "nylorun-interactions", "nylorun-files", "nylorun-sandbox", "nylorun-artifacts"]),
          tools: z.array(z.string().min(1)),
          sha256: z.string().regex(/^sha256:[0-9a-f]{64}$/),
          hosts: z.array(z.string().min(1)).optional(),
        }),
      )
      .optional()
      .meta({ description: "The Runtime's plugins the agent declares (agent-folder/3): each with the tools left on and the hash of its files" }),
  })
  .meta({ id: "HarnessEngine" });
/**
 * `harness.model` (Host feature `agent-model`): the model the agent runs on, `<provider>/<model>`
 * (the provider's id, then its model's id, which may itself hold `/`). A session opened on a
 * version that names one starts with it as its own model (`Session.model`), when the provider is
 * connected and lists the model; otherwise the Tenant's model applies. A later
 * `PUT /v1/sessions/{id}/model` still chooses another.
 */
export const AGENT_MODEL_PATTERN = /^[A-Za-z0-9._-]+\/\S+$/;
export const AGENT_MODEL_MAX_CHARS = 200;
export const AgentModelSchema = z
  .string()
  .max(AGENT_MODEL_MAX_CHARS)
  .regex(AGENT_MODEL_PATTERN, "model is <provider>/<model>, such as anthropic/claude-sonnet-4-5")
  .meta({ description: "The model the agent runs on: <provider>/<model>, such as anthropic/claude-sonnet-4-5" });
/** `harness.model` as a session's model choice: the provider before the first `/`, the model after. */
export function agentModelChoice(value: string): { provider: string; model: string } | undefined {
  if (value.length > AGENT_MODEL_MAX_CHARS || !AGENT_MODEL_PATTERN.test(value)) return undefined;
  const slash = value.indexOf("/");
  return { provider: value.slice(0, slash), model: value.slice(slash + 1) };
}
const harnessEngineField = HarnessEngineSchema.optional();
/**
 * How hard the model reasons (Host feature `model-effort`): `effort` of an agent and of each
 * subagent. The Model Gate sends the level to models that reason, after the operator's default
 * (`gates.effortDefault`) and ceiling (`gates.effortMax`), and a level the model lacks as the
 * highest it has below (else its lowest). A subagent with none takes its agent's when it runs on
 * the same model.
 */
export const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;
export const EffortLevelSchema = z
  .enum(EFFORT_LEVELS)
  .meta({ id: "EffortLevel", description: "How hard the model reasons: low, medium, high, xhigh or max" });
const effortField = EffortLevelSchema.optional();
const agentManifestSchema = z
  .strictObject(
    {
      manifestSchemaVersion: z.literal(7, {
        error: (issue) => manifestVersionIssue(issue.input),
      }),
      id: z.string().min(1),
      name: z.string().min(1).optional(),
      description: z.string().optional(),
      metadata: definitionJson.optional(),
      outputSchema: definitionJson.optional(),
      instructions: z.array(z.string()).optional(),
      tools: z.array(toolManifestSchema).optional(),
      skills: z.record(z.string(), skillManifestSchema).optional(),
      mcpServers: z.record(z.string(), mcpServerSchema).optional(),
      plugins: z.array(pluginManifestSchema).optional(),
      requires: agentRequirementsSchema.optional(),
      engine: harnessEngineField,
      effort: effortField,
      model: AgentModelSchema.optional().meta({
        description:
          "An agent used as a tool: the model it runs on, <provider>/<model> (Host feature subagent-model). Left out, it runs on its parent's model",
      }),
      // Reserved for Functions, which are deferred: developer code the Runtime will run from
      // uploaded definition files (a `functions/` folder). Any value is refused below.
      functions: z.unknown().optional().meta({ description: "Reserved: Functions are not available yet" }),
    },
    { error: removedFieldError(REMOVED_MANIFEST_FIELDS) }
  )
  .superRefine((manifest, ctx) => {
    if (manifest.functions !== undefined)
      ctx.addIssue({ code: "custom", path: ["functions"], message: "Functions are not available yet" });
    delegationIssues(manifest, (message) =>
      ctx.addIssue({ code: "custom", message })
    );
    const names = new Set<string>();
    for (const tool of manifest.tools ?? []) {
      if (tool.name.includes("__"))
        ctx.addIssue({
          code: "custom",
          message: `Tool '${tool.name}' must not contain '__', which names an MCP server's tools`,
        });
    }
    for (const tool of manifest.tools ?? []) {
      if (names.has(tool.name))
        ctx.addIssue({ code: "custom", message: "Tool names must be unique" });
      names.add(tool.name);
    }
    if (manifest.skills && Object.keys(manifest.skills).length === 0)
      ctx.addIssue({ code: "custom", message: "skills must be omitted when the agent has no skills" });
    for (const [key, skill] of Object.entries(manifest.skills ?? {}))
      if (key !== skill.name)
        ctx.addIssue({ code: "custom", message: `skills key '${key}' must equal the skill name` });
    if (manifest.mcpServers && Object.keys(manifest.mcpServers).length === 0)
      ctx.addIssue({ code: "custom", message: "mcpServers must be omitted when the agent has no servers" });
    for (const [key, server] of Object.entries(manifest.mcpServers ?? {}))
      if (key !== server.name)
        ctx.addIssue({ code: "custom", message: `mcpServers key '${key}' must equal the server name` });
  });
/**
 * An agent's manifest (manifest v7). Its output is checked against `AgentManifest` here and below
 * (`ManifestDrift`): the hand-written type keeps its read-only fields and its docs.
 */
export const AgentManifestSchema: z.ZodType<AgentManifest> = agentManifestSchema;
/** Agents used as tools: one level deep, `{ task }` input. */
function delegationIssues(manifest: AgentManifest, issue: (message: string) => void): void {
  for (const tool of manifest.tools ?? []) {
    const child = tool.agent;
    if (!child) continue;
    if (tool.name !== child.id)
      issue(`Tool '${tool.name}' must be named after the agent it runs ('${child.id}')`);
    if (!child.description?.trim() || tool.description !== child.description)
      issue(`Agent tool '${tool.name}' must carry the agent's non-empty description`);
    if (canonical(tool.inputSchema) !== canonical(DELEGATE_INPUT_SCHEMA))
      issue(`Agent tool '${tool.name}' must take the standard { task } input`);
    if (tool.outputSchema !== undefined)
      issue(`Agent tool '${tool.name}' must not declare outputSchema; the agent's outputSchema applies`);
    const input = delegateInputIssue(child.id, (child as { inputSchema?: unknown }).inputSchema);
    if (input) issue(input);
    // A subagent driven by a flow runs in its own linked session; its steps may delegate in turn.
    if ("kind" in child) continue;
    if (child.tools?.some((item) => item.agent !== undefined))
      issue(`'${child.id}' delegates to another agent; nested delegation is not supported yet`);
  }
}
// Workflow manifest v3 (flow agents): `id` on any node, embedded agents, no functions.
const workflowNodeOptions = { id: z.string().min(1).optional() };
const workflowAgentNodeSchema = z
  .object({ agent: z.string().min(1), ...workflowNodeOptions })
  .strict();
/**
 * What judges a Loop attempt: a verifier agent (`{ agent, id? }`), or an HTTP verifier
 * (`{ http }`), which is no longer accepted at save (`httpToolRefusal`) and parses only so that a
 * manifest saved before still reads. `fn` and `command` are reserved for later kinds of verifier.
 */
const workflowLoopVerifySchema = z
  .object({
    agent: z.string().min(1).optional(),
    http: httpToolTargetSchema.optional(),
    fn: reservedKind("verifier"),
    command: reservedKind("verifier"),
    ...workflowNodeOptions,
  })
  .strict()
  .superRefine((verify, ctx) => {
    if (verify.fn !== undefined || verify.command !== undefined) return;
    if ((verify.agent === undefined) === (verify.http === undefined))
      ctx.addIssue({
        code: "custom",
        message: "A Loop's verify is a verifier agent ({ agent }) or an HTTP verifier ({ http }): exactly one",
      });
    else if (verify.http !== undefined && verify.id !== undefined)
      ctx.addIssue({ code: "custom", path: ["id"], message: "An HTTP verifier takes no id" });
    const verifier = verify.http && httpVerifierIssue(verify.http);
    if (verifier) ctx.addIssue({ code: "custom", path: ["http"], message: verifier });
  })
  .meta({ id: "WorkflowLoopVerify" }) as z.ZodType<WorkflowLoopVerify>; // the refinement picks one kind
const workflowNodeKinds = z.lazy(() =>
  z.union([
    workflowAgentNodeSchema,
    z
      .object({
        tool: z
          .object({
            name: z.string().min(1),
            description: z.string().optional(),
            inputSchema: definitionJson.optional(),
            outputSchema: definitionJson.optional(),
            /**
             * An HTTP stage: no longer accepted at save (`httpToolRefusal`); read from a manifest
             * saved before.
             */
            http: httpToolTargetSchema.optional(),
          })
          .strict()
          .superRefine((tool, ctx) => {
            const parameters = tool.http && httpInputIssue(tool.http, tool.inputSchema);
            if (parameters)
              ctx.addIssue({ code: "custom", path: ["http", "url"], message: `Tool '${tool.name}': ${parameters}` });
          }),
        ...workflowNodeOptions,
      })
      .strict(),
    z.object({ chain: z.array(workflowNodeSchema).min(1), ...workflowNodeOptions }).strict(),
    z
      .object({
        switch: z
          .object({
            cases: z.record(z.string(), workflowNodeSchema),
            default: workflowNodeSchema.optional(),
          })
          .strict(),
        ...workflowNodeOptions,
      })
      .strict(),
    z
      .object({
        parallel: z
          .record(z.string(), workflowNodeSchema)
          .refine((branches) => Object.keys(branches).length > 0, {
            message: "parallel needs at least one branch",
          }),
        ...workflowNodeOptions,
      })
      .strict(),
    z
      .object({
        map: z.object({ each: workflowNodeSchema }).strict(),
        ...workflowNodeOptions,
      })
      .strict(),
    z
      .object({
        loop: z
          .object({
            run: workflowNodeSchema,
            verify: workflowLoopVerifySchema,
            max: z.number().int().positive(),
          })
          .strict(),
        ...workflowNodeOptions,
      })
      .strict(),
  ])
).meta({ id: "WorkflowNode" });
const workflowNodeSchema: z.ZodType<WorkflowNode> = workflowNodeKinds;
const workflowManifestObject = z.lazy(() =>
  z
    .object({
      kind: z.literal("workflow"),
      workflowSchemaVersion: z.literal(3, {
        error: (issue) => workflowVersionIssue(issue.input),
      }),
      id: z.string().min(1),
      name: z.string().min(1).optional(),
      description: z.string().optional(),
      metadata: definitionJson.optional(),
      inputSchema: definitionJson.optional(),
      outputSchema: definitionJson.optional(),
      sandbox: sandboxManifestSchema.optional(),
      root: workflowNodeSchema,
      agents: z.record(
        z.string().min(1),
        z.union([workflowManifestSchema, AgentManifestSchema])
      ),
    })
    .strict()
    .superRefine((manifest, ctx) => {
      for (const agentId of referencedAgents(manifest.root)) {
        if (!(agentId in manifest.agents))
          ctx.addIssue({
            code: "custom",
            path: ["agents"],
            message: `Agent '${agentId}' is used in the flow but not embedded in agents`,
          });
      }
      for (const [key, agent] of Object.entries(manifest.agents)) {
        if (agent.id !== key)
          ctx.addIssue({
            code: "custom",
            path: ["agents", key],
            message: `Embedded agent '${agent.id}' must be keyed by its id`,
          });
      }
    })
).meta({ id: "WorkflowManifest" });
const workflowManifestSchema: z.ZodType<WorkflowManifest> = workflowManifestObject;
function referencedAgents(node: WorkflowNode): string[] {
  const out: string[] = [];
  const visit = (child: WorkflowNode): void => {
    if ("agent" in child) out.push(child.agent);
    else if ("chain" in child) child.chain.forEach(visit);
    else if ("switch" in child) {
      Object.values(child.switch.cases).forEach(visit);
      if (child.switch.default) visit(child.switch.default);
    } else if ("parallel" in child) Object.values(child.parallel).forEach(visit);
    else if ("map" in child) visit(child.map.each);
    else if ("loop" in child) {
      visit(child.loop.run);
      if ("agent" in child.loop.verify) visit(child.loop.verify);
    }
  };
  visit(node);
  return out;
}
/** Workflow definition document. `kind: "workflow"`; a missing `kind` is never a workflow. */
export const WorkflowManifestSchema = workflowManifestSchema;
/**
 * The manifest types are written by hand (read-only fields, their docs); each schema above must
 * accept exactly them. Its annotation checks that what it outputs is one; `ManifestDrift` checks
 * the other way: the same keys, optional the same, with the same leaf types. Read-only modifiers
 * do not count, nor do the reserved names (typed `unknown`, refused when set). The paths stop at
 * the recursive types, which are compared on their own.
 */
type SameType<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type ShapeStop = JsonObject | AgentManifest | WorkflowManifest | WorkflowNode | WorkflowLoopVerify;
/** Whether `T` is a stop (or one kind of node), compared as a type, not by its shape. */
type IsShapeStop<T, Stop = ShapeStop> = Stop extends unknown ? SameType<T, Stop> : never;
/** Every property path of `T`: keys (`?` when optional), `[]` for an item, then the leaf's type. */
type ShapePaths<T, Top extends boolean = false> = T extends unknown
  ? Top extends false
    ? true extends IsShapeStop<T>
      ? []
      : ShapeMembers<T>
    : ShapeMembers<T>
  : never;
type ShapeMembers<T> = T extends readonly (infer Item)[]
  ? ["[]", ...ShapePaths<Item>]
  : T extends object
    ? Exclude<
        {
          [K in keyof T]: unknown extends T[K]
            ? never
            : [NonNullable<T[K]>] extends [never]
              ? never
              : [ShapeKey<T, K>] | [ShapeKey<T, K>, ...ShapePaths<NonNullable<T[K]>>];
        }[keyof T],
        undefined
      >
    : [T];
type ShapeKey<T, K extends keyof T> = {} extends Pick<T, K> ? `${K & string}?` : K;
/** `true`, or the paths only one side has. */
type ManifestDrift<Declared, Schema> = [
  Exclude<ShapePaths<Declared, true>, ShapePaths<Schema, true>>,
  Exclude<ShapePaths<Schema, true>, ShapePaths<Declared, true>>,
] extends [never, never]
  ? true
  : {
      declaredOnly: Exclude<ShapePaths<Declared, true>, ShapePaths<Schema, true>>;
      schemaOnly: Exclude<ShapePaths<Schema, true>, ShapePaths<Declared, true>>;
    };
type AssertNoDrift<T extends true> = T;
type _AgentManifestDrift = AssertNoDrift<
  ManifestDrift<AgentManifest, z.output<typeof agentManifestSchema>>
>;
type _WorkflowManifestDrift = AssertNoDrift<
  ManifestDrift<WorkflowManifest, z.output<typeof workflowManifestObject>>
>;
type _WorkflowNodeDrift = AssertNoDrift<
  ManifestDrift<WorkflowNode, z.output<typeof workflowNodeKinds>>
>;
/**
 * A loop manifest: what the engine runs (agent manifest v7's shape, or workflow manifest v3's),
 * as the Runtime makes it from an agent manifest v8's harness section (`loopManifestOf`) and a
 * session pins it.
 */
export const DefinitionDocumentSchema = z.union([
  AgentManifestSchema,
  WorkflowManifestSchema,
]);
export type DefinitionDocument = AgentManifest | WorkflowManifest;
/**
 * `*` alone: every host (a pod's open network). Private networks, loopback, the host and cloud
 * metadata endpoints stay blocked, as do ports other than 443 and 80.
 */
export const ANY_HOST = "*";
const hostPatternSchema = z.string().refine((value) => value === ANY_HOST || isSandboxHostPattern(value), {
  message: "network.allowedHosts entries must be host names such as api.github.com, *.example.com, or * for every host",
});
const durationSchema = (name: string) =>
  z.string().refine((value) => parseSandboxDuration(value) !== undefined, {
    message: `${name} must be a duration such as 30s, 15m or 1h`,
  });
const resourcesSchema = z
  .object({
    /** At most the Tenant's `limits.resources.cpus` (`environments.config`), which it sets. */
    cpus: z.number().int().min(1).optional(),
    memory: z
      .string()
      .refine((value) => parseSandboxSize(value) !== undefined, {
        message: "resources.memory must be a size such as 512MiB or 2GiB",
      })
      .optional(),
  })
  .strict();

// --- Environments (protocol 11) --------------------------------

/**
 * An Agent id (protocol 16; an Environment id before): 1–200 characters, one or more
 * `/`-separated segments of letters, digits, `.`, `_` and `-`, each starting with a letter or
 * digit (`triage`, `users/alice/triage`). Ids are hierarchical so a grant can name a family of
 * them (`users/alice/*`).
 */
const AGENT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/;
/**
 * An identifier's grammar is the protocol's: it crosses the Runtime API, tokens and grants
 * and means the same in every installation, so its length is a constant of the protocol, not a
 * setting.
 */
export const AGENT_ID_MAX_LENGTH = 200;

export function isAgentId(value: unknown): value is string {
  return typeof value === "string" && value.length <= AGENT_ID_MAX_LENGTH && AGENT_ID_PATTERN.test(value);
}

/** An Agent grant: an exact Agent id, or a prefix ending in `/*` (`team-a/*`). */
export function isAgentGrant(value: unknown): value is string {
  if (typeof value !== "string") return false;
  return value === "*" || (value.endsWith("/*") ? isAgentId(value.slice(0, -2)) : isAgentId(value));
}

/**
 * Whether `grants` (a token caller's Agent grants) reach Agent `id`: `*`, an exact entry, or a
 * prefix entry `p/*` for any id below `p/`. No grants reach no Agent.
 */
export function agentGranted(grants: readonly string[] | undefined, id: string): boolean {
  for (const grant of grants ?? []) {
    if (grant === "*") return true;
    if (grant.endsWith("/*")) {
      if (id.startsWith(grant.slice(0, -1))) return true;
    } else if (grant === id) return true;
  }
  return false;
}

export const AgentIdSchema = z
  .string()
  .refine(isAgentId, {
    message: "An Agent id is up to 200 characters: /-separated segments of letters, digits, '.', '_' and '-'",
  })
  .meta({ description: "An Agent id, such as `triage` or `users/alice/triage`" });
export const AgentGrantSchema = z.string().refine(isAgentGrant, {
  message: "An Agent grant is *, an Agent id, or a prefix ending in /* such as team-a/*",
});


/**
 * The kinds an Agent has. `pod`: its sandbox, a pod on Kubernetes with its own volume (Host
 * feature `sandbox-pods`). `none`: no compute, only the vault, for agents whose tools are remote
 * MCP servers.
 *
 * `virtual` (an emulated shell in the harness container) was removed: a manifest that names it is
 * refused at save (`virtual_sandbox_removed`, `virtualKindRefusal`). It parses only so that
 * versions and Agents saved before still read; such an Agent runs no turn until a `PUT` moves it
 * to a `pod` version.
 */
export const ENVIRONMENT_KINDS = ["virtual", "pod", "none"] as const;
export type EnvironmentKind = (typeof ENVIRONMENT_KINDS)[number];
/** The kinds a manifest may name when it is saved. */
export const RUNTIME_KINDS = ["pod", "none"] as const;
/** The kinds with a sandbox (a disk and the sandbox tools). */
export type SandboxKind = Exclude<EnvironmentKind, "none">;
/** The error code of a manifest or Agent with kind `virtual`. */
export const VIRTUAL_KIND_REMOVED = "virtual_sandbox_removed";

/**
 * Why kind `kind` is refused (kind `virtual`, which was removed), naming the fix; undefined for
 * any other kind. `where` names the field in the message, default `runtime.kind`.
 */
export function virtualKindRefusal(kind: unknown, where = "runtime.kind"): string | undefined {
  if (kind !== "virtual") return undefined;
  return `${where} "virtual" was removed: every sandbox runs as a pod on Kubernetes. Set it to "pod" (the Runtime needs a cluster: \`nylorun local sandbox enable\`) or to "none" for an agent with no sandbox.`;
}

const LABEL_KEY_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9._/-]*[A-Za-z0-9])?$/;
const LABEL_VALUE_PATTERN = /^[\x20-\x7e]*$/;
/**
 * The developer's own key-value pairs; the Runtime stores and filters them, never reads them. How
 * many, and how long a key and a value may be, are the Tenant's Runtime limits
 * `environmentLabels`, `labelKeyChars` and `labelValueChars`, checked when they are set.
 */
export const EnvironmentLabelsSchema = z.record(
  z.string().regex(LABEL_KEY_PATTERN, {
    message: "Label keys are letters, digits, '.', '_', '/' and '-', and start and end with a letter or digit",
  }),
  z.string().regex(LABEL_VALUE_PATTERN, {
    message: "Label values are printable ASCII characters",
  }),
);
export type EnvironmentLabels = z.infer<typeof EnvironmentLabelsSchema>;

/** A harness id: what a harness names itself in `hello`. */
export const HarnessIdSchema = z.string().regex(HARNESS_ID_PATTERN, {
  message: "harness must be a harness id: lowercase letters, digits and dashes, starting with a letter",
});

/**
 * An Environment's lifecycle. `idle`: stop compute after this long without a turn, at most the
 * Tenant's `limits.idle` (default the Tenant's). `deleteAfter`: delete the Environment, its vault
 * and its disk once it has gone this long unused (no turn, recipe change, secret write, stop or
 * reset); default never.
 */
export const EnvironmentLifecycleSchema = z
  .object({
    idle: durationSchema("lifecycle.idle").optional(),
    deleteAfter: durationSchema("lifecycle.deleteAfter").optional(),
  })
  .strict();
export type EnvironmentLifecycle = z.infer<typeof EnvironmentLifecycleSchema>;

/**
 * The default of a setup command's `timeout` setting. The longest one may ask for is the Tenant's
 * Runtime limit `setupCommandMs`.
 */
export const ENVIRONMENT_SETUP_TIMEOUT_DEFAULT = "10m";
const absoluteWorkspacePath = (name: string) =>
  z
    .string()
    .min(1)
    .max(FILE_PATH_MAX)
    .refine(
      (value) =>
        (value === "/workspace" || value.startsWith("/workspace/")) &&
        !value.split("/").some((segment) => segment === ".." || segment === "."),
      { message: `${name} must be /workspace or a path under it, without . or .. segments` },
    );
/**
 * One setup command (pods only): run with `/bin/sh -c` when the pod's disk is made or reset,
 * before the engine takes a turn, with the Environment's variables, secrets (as the sentinel)
 * and egress, as a turn's commands are.
 */
export const EnvironmentSetupCommandSchema = z
  .object({
    /** At most the Tenant's Runtime limit `setupCommandChars`, checked when the manifest is put. */
    command: z.string().min(1),
    /** Where it runs. Default `/workspace`. */
    cwd: absoluteWorkspacePath("cwd").optional(),
    /** Default 10m (`ENVIRONMENT_SETUP_TIMEOUT_DEFAULT`), at most the Tenant's `setupCommandMs`. */
    timeout: durationSchema("timeout").optional(),
  })
  .strict();
export type EnvironmentSetupCommand = z.infer<typeof EnvironmentSetupCommandSchema>;
/**
 * One input file (pods only): a version of a Tenant-wide artifact, copied in when the pod's disk
 * is made or reset, before the setup commands. A file artifact is written at `path`; a folder
 * artifact is unpacked under it.
 */
/** A file's path inside a `files` entry by hash: relative, `/`-separated, without `.` or `..`. */
const relativeFilePath = z
  .string()
  .min(1)
  .max(FILE_PATH_MAX)
  .refine(
    (value) =>
      !value.startsWith("/") && !value.includes("\0") && value.split("/").every((segment) => segment !== "" && segment !== "." && segment !== ".."),
    { message: "a file's path is relative, without empty, . or .. segments" },
  );
/**
 * One input file entry (pods only): files by content hash, each `sha256:<hex>` of a definition
 * file the Tenant holds (`PUT /v1/definition-files/sha256:<hex>`, at most 2 GiB each), copied
 * under `path` at its relative path. A manifest by hash moves to another Tenant with its files.
 * The artifact form (`artifactId`, `version`) stays in the schema so published documents keep
 * their `$id`, but since protocol 23 the Runtime refuses it: every session file belongs to one
 * session, and a definition's files are definition files.
 */
export const EnvironmentFileSchema = z.union([
  z
    .object({
      artifactId: z.string().refine(isArtifactId, { message: "artifactId must be an artifact id" }),
      version: z.number().int().positive(),
      path: absoluteWorkspacePath("path"),
    })
    .strict(),
  z
    .object({
      path: absoluteWorkspacePath("path"),
      files: z
        .record(
          relativeFilePath,
          z.string().refine(isDefinitionFileHash, { message: "each file is sha256:<64 lowercase hex>" }),
        )
        // At most the Tenant's Runtime limit `environmentFilesPerEntry`, checked when made.
        .refine((files) => Object.keys(files).length >= 1, { message: "files names at least one file" }),
    })
    .strict(),
]);
export type EnvironmentFile = z.infer<typeof EnvironmentFileSchema>;

/** A session setup step's id: 1–128 letters, digits and `._:/@-`, such as `git:/workspace/app`. */
export const SESSION_SETUP_STEP_ID_PATTERN = /^[A-Za-z0-9._:/@-]{1,128}$/;
/**
 * One of a session's own setup steps (Host feature `session-setup-steps`): a command, or input
 * files by hash (the shape of an `EnvironmentFileSchema` entry by hash). Given when the session
 * opens (`PutSessionRequest.steps`) or added later (`POST /v1/sessions/{id}/sandbox/steps`), each
 * runs once on each disk of the session's sandbox, in the order given: on a new disk after the
 * input files and before the version's setup commands, and on a running computer as soon as it
 * is added. A command with `after` (Host feature `session-setup-after`) runs after the version's
 * setup commands instead, so it can use what they installed. The Runtime doesn't read what a step
 * is for. Steps are kept for the sandbox's life: one is never changed or removed.
 */
export const SessionSetupStepSchema = z.union([
  EnvironmentSetupCommandSchema.extend({
    id: z.string().regex(SESSION_SETUP_STEP_ID_PATTERN, "id is 1–128 letters, digits and ._:/@-"),
    /** Run after the version's setup commands, not before them (Host feature `session-setup-after`). */
    after: z.boolean().optional(),
  }).strict(),
  z
    .object({
      id: z.string().regex(SESSION_SETUP_STEP_ID_PATTERN, "id is 1–128 letters, digits and ._:/@-"),
      files: EnvironmentFileSchema.options[1],
    })
    .strict(),
]);
export type SessionSetupStep = z.infer<typeof SessionSetupStepSchema>;

/**
 * An agent manifest's name (protocol 16): 1–64 letters, digits, `.`, `_` and `-`, starting with a
 * letter or digit, such as `triage`; a version is at most 9 digits. Manifest names and Agent ids
 * are separate namespaces.
 */
export const AGENT_MANIFEST_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export function isAgentManifestName(value: unknown): value is string {
  return typeof value === "string" && AGENT_MANIFEST_NAME_PATTERN.test(value);
}
export const AgentManifestNameSchema = z
  .string()
  .refine(isAgentManifestName, {
    message: "An agent manifest's name is 1-64 letters, digits, '.', '_' and '-', starting with a letter or digit",
  })
  .meta({ description: "An agent manifest's name, such as `triage`" });
/**
 * Which agent manifest an Agent is made from: `name` (tracking: the latest version when the Agent
 * is created, and each version saved later) or `name@n` (pinned to version `n`).
 */
export function parseAgentManifestRef(ref: string): { name: string; version?: number } | undefined {
  const at = ref.lastIndexOf("@");
  const name = at < 0 ? ref : ref.slice(0, at);
  if (!isAgentManifestName(name)) return undefined;
  if (at < 0) return { name };
  const version = ref.slice(at + 1);
  return /^[1-9][0-9]{0,8}$/.test(version) ? { name, version: Number(version) } : undefined;
}
export const AgentManifestRefSchema = z
  .string()
  .refine((value) => parseAgentManifestRef(value) !== undefined, {
    message: "manifest is an agent manifest's name, or name@version such as triage@3",
  })
  .meta({ description: "`name` (tracking) or `name@n` (pinned)" });

/**
 * What an Environment's artifacts, its sessions' skills and its disk versions may hold: part of
 * its manifest, fixed for its life. Each limit left out is the Tenant's (`/v1/tenant/files`,
 * `/v1/tenant/skills`, `/v1/tenant/limits`) as it is when the limit is checked, and none may be
 * above the Tenant's.
 */
export const EnvironmentLimitsSchema = z
  .object({
    artifacts: z
      .object({
        /** The largest file one artifact upload, save or export may store. */
        fileBytes: z.number().int().positive().optional(),
        /** The most bytes the artifacts of its sessions and its disk versions may hold together. */
        totalBytes: z.number().int().positive().optional(),
      })
      .strict()
      .optional(),
    skills: z
      .object({
        /** The most bytes one skill's files may hold together, for a session to open in it. */
        totalBytes: z.number().int().positive().optional(),
      })
      .strict()
      .optional(),
    /** Its disk versions, within the Tenant's Runtime limits `diskVersion*` (`/v1/tenant/limits`). */
    disk: z
      .object({
        /** The most bytes of files one version of its disk holds. */
        versionBytes: z.number().int().positive().optional(),
        /** The most entries (files, links, empty directories) one version holds. */
        versionEntries: z.number().int().positive().optional(),
      })
      .strict()
      .optional(),
    /**
     * Its triggers, within the Tenant's Runtime limits `triggersPerAgent`,
     * `triggerMinIntervalMs` and `triggerRunsPerHour`: lowering one deletes nothing.
     */
    triggers: z
      .object({
        /** The most triggers its agents may make with the `triggers` tool; at most `triggersPerAgent`. */
        count: z.number().int().positive().optional(),
        /** The shortest gap between two runs of a schedule its agents make; at least `triggerMinIntervalMs`. */
        minIntervalMs: z.number().int().positive().optional(),
        /** The most runs its triggers start or queue in any hour; at most `triggerRunsPerHour`. */
        runsPerHour: z.number().int().positive().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type EnvironmentLimits = z.infer<typeof EnvironmentLimitsSchema>;

/**
 * Plain variables every sandbox command and setup command gets (not secrets: they are stored and
 * shown as they are). A secret of the same name among the session's secrets wins.
 */
export const EnvironmentVariablesSchema = z
  .record(
    z
      .string()
      .regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/, "a variable name is letters, digits and _, not starting with a digit")
      .refine((name) => !name.toUpperCase().startsWith("NYLORUN_"), "NYLORUN_ variables are the Runtime's own"),
    z.string().max(8192),
  )
  .refine((env) => Object.keys(env).length <= 100, "at most 100 variables");
export type EnvironmentVariables = z.infer<typeof EnvironmentVariablesSchema>;

/**
 * The fields of a runtime section (agent manifest v8, protocol 16): what the Runtime provides
 * around an Agent's loop. Environment manifest v1's fields, which they were until protocol 16.
 */
const runtimeFields = {
  /**
   * `pod` (needs sandbox pods, `nylorun local sandbox enable`) or `none`. Fixed. `virtual` parses
   * only in what was saved before it was removed (`virtualKindRefusal`).
   */
  kind: z.enum(ENVIRONMENT_KINDS),
  /** Pods only: the workload image, by digest (default `python:3.13-slim`). */
  image: z.string().min(1).optional(),
  resources: resourcesSchema.optional(),
  /** Pods only: the volume's size (default 5GiB). Fixed. */
  storage: z
    .string()
    .refine((value) => parseSandboxSize(value) !== undefined, {
      message: "storage must be a size such as 5GiB",
    })
    .optional(),
  /** Hosts the sandbox may reach; pods also take `*.suffix` patterns. */
  network: z
    .object({ allowedHosts: z.array(hostPatternSchema).optional() })
    .strict()
    .optional(),
  lifecycle: EnvironmentLifecycleSchema.optional(),
  /** Pods only: commands run when the disk is made or reset, before any turn. */
  setup: z.array(EnvironmentSetupCommandSchema).optional(),
  /** Pods only: artifact versions or files by hash copied in when the disk is made or reset, before `setup`. */
  files: z.array(EnvironmentFileSchema).optional(),
  /** Pods only: plain environment variables passed to setup and sandbox commands. */
  env: EnvironmentVariablesSchema.optional(),
  /** What its artifacts and its sessions' skills may hold, at most the Tenant's limits. Fixed. */
  limits: EnvironmentLimitsSchema.optional(),
};

export const EnvironmentRecipeSchema = z
  .object({
    image: z.string().optional(),
    resources: z.object({ cpus: z.number().int(), memory: z.string() }).strict().optional(),
    storage: z.string().optional(),
    network: z.object({ allowedHosts: z.array(z.string()) }).strict().optional(),
    harness: z.string(),
    lifecycle: EnvironmentLifecycleSchema,
    setup: z.array(EnvironmentSetupCommandSchema).optional(),
    files: z.array(EnvironmentFileSchema).optional(),
    /** Plain variables, from the sandbox's `computer`. */
    env: EnvironmentVariablesSchema.optional(),
    /** As the manifest set them: a limit left out is the Tenant's when it is checked. */
    limits: EnvironmentLimitsSchema.optional(),
    secrets: z.lazy(() => EnvironmentSecretSlotsSchema).optional(),
  })
  .strict();
export type EnvironmentRecipe = z.infer<typeof EnvironmentRecipeSchema>;

/** A session on an Agent, as the Agent's view lists it: none is special. */
export const AgentSessionSchema = z
  .object({
    id: z.string(),
    ownerUserId: z.string(),
    status: z.string(),
    activeTurnId: z.string().nullable(),
  })
  .strict();

/** What the Runtime wants of a pod (`desired`) and what it last saw (`observed`). */
export const POD_DESIRED = ["running", "suspended", "deleted"] as const;
export const POD_OBSERVED = [
  "creating",
  "running",
  "suspended",
  "lost",
  "failed",
  "deleting",
] as const;
export type PodDesired = (typeof POD_DESIRED)[number];
export type PodObserved = (typeof POD_OBSERVED)[number];
export const AgentPodViewSchema = z
  .object({
    desired: z.enum(POD_DESIRED),
    observed: z.enum(POD_OBSERVED),
    /** Bumped by every reset: each generation has its own volume. */
    volumeGeneration: z.number().int().nonnegative(),
    /** Bumped each time a pod joins; a host token of an older epoch is refused. */
    hostEpoch: z.number().int().nonnegative(),
    /** Why it failed, or was lost. */
    reason: z.string().optional(),
    /**
     * The workload image by digest (`repo@sha256:…`), pinned the first time a pod was ready:
     * every later pod runs it. Absent before then, or for an image with no repository.
     */
    imageDigest: z.string().optional(),
  })
  .strict();
export type AgentPodView = z.infer<typeof AgentPodViewSchema>;

/**
 * The compute states an Agent's environment reports (`compute.state`): `ready` (no compute to
 * start), `creating`, `running` or `stopped`. An open set: clients must
 * accept values they do not know.
 */
export const COMPUTE_STATES = ["ready", "creating", "running", "stopped"] as const;

/**
 * An Agent's state (protocol 16), derived when it is read, the first that holds:
 *
 * - `paused`: its desired state is `off` (nothing in protocol 16 sets it).
 * - `failing`: its compute failed or was lost, or a session's latest finished turn failed.
 * - `input_required`: a session waits on a person (an approval or interaction, or an uncertain
 *   effect), even while another works.
 * - `working`: a turn runs.
 * - `sleeping`: nothing to do.
 *
 * An open set: clients must accept values they do not know.
 */
export const AGENT_STATES = ["paused", "failing", "input_required", "working", "sleeping"] as const;
export type AgentState = (typeof AGENT_STATES)[number];
/** What made an Agent's state, or another state that also holds (`attention`). */
export const AgentAttentionSchema = z
  .object({
    state: z.enum(AGENT_STATES),
    /** The session behind it; absent for the Agent's compute. */
    sessionId: z.string().optional(),
    /** Why, for a person: the session's status, or the compute's failure. */
    reason: z.string(),
  })
  .strict();
export type AgentAttention = z.infer<typeof AgentAttentionSchema>;


/** `POST /v1/sessions/{id}/sandbox/snapshot`: a new version of the sandbox's disk. */
export const SandboxSnapshotSchema = z
  .object({
    /** The session that owns the sandbox. */
    sessionId: z.string(),
    artifactId: z.string(),
    version: z.number().int().positive(),
    format: z.string(),
    /** Entries in the version: files, links and empty directories. */
    files: z.number().int().nonnegative(),
    /** The files' bytes. */
    bytes: z.number().int().nonnegative(),
    /** Of those, the bytes stored now (the rest were stored already). */
    storedBytes: z.number().int().nonnegative(),
    durationMs: z.number().int().nonnegative(),
    /** True when the disk had not changed: `version` is the latest, and nothing was stored. */
    unchanged: z.boolean(),
    createdAt: z.string(),
  })
  .strict();
export type SandboxSnapshot = z.infer<typeof SandboxSnapshotSchema>;
/** `POST /v1/sessions/{id}/sandbox/restore`: which version of its disk to put back. */
export const RestoreSandboxRequestSchema = z
  .object({
    requestId: RequestIdSchema.optional(),
    version: z.union([z.number().int().positive(), z.literal("latest")]),
  })
  .strict();
export type RestoreSandboxRequest = z.infer<typeof RestoreSandboxRequestSchema>;
export const SandboxRestoreSchema = z
  .object({
    /** The session that owns the sandbox. */
    sessionId: z.string(),
    restored: z.number().int().positive(),
    /**
     * `done` once the version is back; `pending` while a pod's new volume is
     * seeded (`disk.operation` in the view until it ends; turns wait for it).
     */
    status: z.enum(["done", "pending"]),
    volumeGeneration: z.number().int().nonnegative().optional(),
  })
  .strict();
export type SandboxRestore = z.infer<typeof SandboxRestoreSchema>;
/** `GET /v1/sessions/{id}/sandbox/versions`: its disk versions, newest first. */
export const SandboxDiskVersionsSchema = z
  .object({
    /** The session that owns the sandbox. */
    sessionId: z.string(),
    /** The folder artifact that holds them (read trees, files and diffs through `/v1/files`). */
    artifactId: z.string().nullable(),
    latest: z.number().int().positive().nullable(),
    versions: z.array(
      z
        .object({
          version: z.number().int().positive(),
          bytes: z.number().int().nonnegative(),
          createdAt: z.string(),
        })
        .strict(),
    ),
  })
  .strict();
export type SandboxDiskVersions = z.infer<typeof SandboxDiskVersionsSchema>;


/** A turn that was running on an Agent when one of its connections opened. */
export const EgressRunningTurnSchema = z
  .object({ sessionId: z.string(), turnId: z.string() })
  .strict();
export type EgressRunningTurn = z.infer<typeof EgressRunningTurnSchema>;

/**
 * One connection a pod Agent opened through egress-gate: written when it closes,
 * or at once when the gate refused it, to the Agent's own stream as `agent.egress`. The
 * connection is the Agent's: its egress token names the pod, and the Agent's sessions run turns
 * in parallel. `runningTurns` lists the turns active on it as the connection opened, at
 * most 16, as context and never as the owner.
 *
 * `startedAt` is the gate's clock at CONNECT and `durationMs` runs from there to the close, so
 * the span is the gate's own measurement. `bytesUp` is what the sandbox sent, `bytesDown` what it
 * got. `mode: "credential"` is a host an `environment_secret` is bound to: the gate read
 * each request (`requests`) and set a credential on it (`credentialIds`, ids only). It never
 * carries a header value, a URL path or a body.
 */
export const EgressConnectionPayloadSchema = z
  .object({
    agentId: z.string(),
    host: z.string(),
    port: z.number().int(),
    outcome: z.enum(["allowed", "refused"]),
    /** Why the gate refused it, as in its `egress_refused` log line (`host_not_allowed`, …). */
    reason: z.string().optional(),
    /** The HTTP status a refusal answered the CONNECT with. */
    status: z.number().int().optional(),
    mode: z.enum(["tunnel", "credential"]),
    credentialBound: z.boolean(),
    credentialIds: z.array(z.string()).optional(),
    requests: z.number().int().nonnegative().optional(),
    bytesUp: z.number().int().nonnegative(),
    bytesDown: z.number().int().nonnegative(),
    durationMs: z.number().nonnegative(),
    startedAt: z.string(),
    runningTurns: z.array(EgressRunningTurnSchema).max(16),
  })
  .passthrough();

/** The schema id of an Agent's lifecycle events (its stream in the record). */
export const AGENT_EVENT_SCHEMA = "nylorun.agent-event/1";
/**
 * `memory.updated`: the session's agent changed the Agent's memory with its
 * `memory` tool: each memory the call changed, what changed it and its version after. The Agent's
 * stream carries the same as `agent.memory_updated`, with the session.
 */
export const MemoryUpdatedPayloadSchema = z
  .object({
    effectId: z.string(),
    changes: z
      .array(z.object({ path: z.string(), operation: z.enum(MEMORY_OPERATIONS), version: z.number().int().positive() }).strict())
      .min(1),
  })
  .passthrough();
export const AGENT_EVENT_TYPES = [
  "agent.created",
  "agent.attached",
  "agent.detached",
  "agent.deleted",
  // Kind `pod` (Host feature `sandbox-pods`).
  "agent.running",
  // Its computer became ready: created, resumed, restarted, or moved off a draining worker.
  "agent.resumed",
  "agent.suspended",
  "agent.relaunched",
  "agent.lost",
  "agent.reset",
  "agent.failed",
  // Forked into a new Agent.
  "agent.forked",
  // Moved to another version of its manifest.
  "agent.outdated",
  "agent.version_changed",
  "agent.start_failed",
  // egress-gate: every connection the Agent opens.
  "agent.egress",
  // Triggers: each run, and a trigger paused or resumed.
  "agent.run",
  "agent.trigger_paused",
  "agent.trigger_resumed",
  "agent.trigger_secret_rotated",
  // Triggers an agent made with the triggers tool, and one deleted by an agent or a person.
  "agent.trigger_created",
  "agent.trigger_updated",
  "agent.trigger_deleted",
  // Memory: a turn changed the Agent's memories.
  "agent.memory_updated",
] as const;
export type AgentEventType = (typeof AGENT_EVENT_TYPES)[number];
/** `agent.trigger_created` and `agent.trigger_updated`'s payload. */
export const TriggerChangePayloadSchema = z
  .object({
    triggerId: z.string(),
    kind: z.enum(["schedule", "at", "webhook"]),
    /** Absent on events recorded before triggers could be put over the API, which were all `agent`. */
    origin: z.enum(["agent", "api"]).optional(),
    /** The session whose agent made it: an `agent` trigger's. */
    sessionId: z.string().optional(),
    /** Who put it: an `api` trigger's. */
    principal: z.string().optional(),
    session: z.string(),
    title: z.string().optional(),
    schedule: z.string().optional(),
    timezone: z.string().optional(),
    at: z.string().optional(),
    /** On `agent.trigger_updated` of a Runtime that serves API triggers: the definition's fields that changed. */
    changed: z.array(z.string()).optional(),
    nextRunAt: z.string().nullable(),
  })
  .passthrough();

/** The payload of each Agent lifecycle event. */
export const AGENT_EVENT_PAYLOADS = {
  "agent.created": z
    .object({
      kind: z.enum(ENVIRONMENT_KINDS),
      labels: z.record(z.string(), z.string()),
      /** The agent manifest and version it was made from, and how it refers to it. */
      manifest: z
        .object({ name: z.string(), version: z.number().int().positive(), tracking: z.enum(["tracking", "pinned"]) })
        .strict(),
      /** The Agent it was forked from, and the disk version it started from. */
      forkedFrom: z
        .object({ agent: z.string(), disk: z.number().int().positive().nullable() })
        .strict()
        .optional(),
    })
    .passthrough(),
  "agent.attached": z.object({ sessionId: z.string() }).passthrough(),
  "agent.detached": z
    .object({ sessionId: z.string(), reason: z.enum(["reset", "delete"]) })
    .passthrough(),
  /** Deleted by a `DELETE`, or by the sweep once `lifecycle.deleteAfter` passed (`reason`). */
  "agent.deleted": z
    .object({ reason: z.enum(["delete", "deleteAfter"]).optional() })
    .passthrough(),
  /** A pod joined and serves the Agent. */
  "agent.running": z.object({ hostEpoch: z.number().int() }).passthrough(),
  /**
   * Its pod became ready, so its awake time starts at this event's `time`: created, resumed,
   * restarted, or (`drain`) moved to another worker, written with the drain's `agent.suspended`.
   * The awake time ends at the Agent's next `agent.suspended`, `.failed`, `.lost`, `.reset`,
   * `.deleted`, `.start_failed` or `.resumed`.
   */
  "agent.resumed": z.object({ cause: z.enum(["use", "drain"]) }).passthrough(),
  /**
   * Stopped (`POST .../stop`, or idle): the volume is kept; the next turn starts it again.
   * `drain` (Agent Substrate): its worker stopped, so it was suspended with everything it held
   * and resumed on another worker; nothing was lost. `diskBytes`: a computer suspended as idle
   * had its disk measured first (`/workspace` and `/skills`); absent when it could not be.
   */
  "agent.suspended": z
    .object({ reason: z.enum(["stop", "idle", "restart", "drain"]), diskBytes: z.number().int().nonnegative().optional() })
    .passthrough(),
  /** Its pod was replaced (same volume): the old pod's host token no longer works. */
  "agent.relaunched": z.object({ hostEpoch: z.number().int() }).passthrough(),
  /** Its volume or node is gone: turns are refused until a reset. */
  "agent.lost": z.object({ reason: z.string() }).passthrough(),
  /** Reset: a new pod on a new, empty volume. */
  "agent.reset": z.object({ volumeGeneration: z.number().int() }).passthrough(),
  /** The pod did not become ready. */
  "agent.failed": z.object({ reason: z.string() }).passthrough(),
  /** Forked into Agent `to`: its disk started from version `disk`, `secrets` were copied. */
  "agent.forked": z
    .object({
      to: z.string(),
      disk: z.number().int().positive().nullable(),
      manifest: z.object({ name: z.string(), version: z.number().int().positive() }).strict(),
      secrets: z.number().int().nonnegative(),
    })
    .passthrough(),
  /**
   * Asked to move to version `to` of its manifest, which waits: for a value of each
   * required secret it adds (`secrets`), or for its pod's next start (`start`).
   */
  "agent.outdated": z
    .object({
      from: z.number().int().positive(),
      to: z.number().int().positive(),
      waitingFor: z.enum(["secrets", "start"]),
    })
    .passthrough(),
  /**
   * Runs version `to` of its manifest now: turns that start from here run it. `kindFrom` and
   * `kindTo` when the move changed its kind: a `virtual` Agent moved to a pod.
   */
  "agent.version_changed": z
    .object({
      from: z.number().int().positive(),
      to: z.number().int().positive(),
      kindFrom: z.enum(ENVIRONMENT_KINDS).optional(),
      kindTo: z.enum(ENVIRONMENT_KINDS).optional(),
    })
    .passthrough(),
  /**
   * Its pod did not start on version `to` (its setup failed, the pod failed, or it took longer
   * than the Host allows): it went back to version `from`, with its disk as it was.
   */
  "agent.start_failed": z
    .object({
      from: z.number().int().positive(),
      to: z.number().int().positive(),
      reason: z.string(),
      reverted: z.boolean(),
    })
    .passthrough(),
  /** A connection through egress-gate, with the turns running as it opened. */
  "agent.egress": EgressConnectionPayloadSchema,
  /** A trigger fired, or was run by hand: the run and what came of it. */
  "agent.run": z
    .object({
      runId: z.string(),
      triggerId: z.string(),
      dueAt: z.string(),
      late: z.boolean(),
      status: z.string(),
      reason: z.string().optional(),
      sessionId: z.string().optional(),
    })
    .passthrough(),
  "agent.trigger_paused": z.object({ triggerId: z.string(), reason: z.string() }).passthrough(),
  "agent.trigger_resumed": z.object({ triggerId: z.string() }).passthrough(),
  /** A webhook trigger's signing secret was made or replaced; the one before stopped working. */
  "agent.trigger_secret_rotated": z.object({ triggerId: z.string() }).passthrough(),
  /**
   * An agent made a trigger with the `triggers` tool, or a client put one over the API
   *, or either replaced one with the same id (`agent.trigger_updated`): where it came from
   * (`origin`), the session whose agent made it (`sessionId`, for `agent`) or who put it
   * (`principal`, for `api`), the session it runs in (`session`), its timing, its title, its next
   * run, and on an update the fields that changed (`changed`).
   */
  "agent.trigger_created": TriggerChangePayloadSchema,
  "agent.trigger_updated": TriggerChangePayloadSchema,
  /**
   * A trigger an agent made or a client put was deleted: by an agent of `sessionId`, or over the
   * API (`principal`); `origin` says which kind of trigger it was.
   */
  "agent.trigger_deleted": z
    .object({
      triggerId: z.string(),
      origin: z.enum(["agent", "api"]).optional(),
      sessionId: z.string().optional(),
      principal: z.string().optional(),
    })
    .passthrough(),
  /** A turn changed the Agent's memories (`memory.updated` in its session): which, and how. */
  "agent.memory_updated": MemoryUpdatedPayloadSchema.extend({ sessionId: z.string(), turnId: z.string() }),
} as const satisfies Record<AgentEventType, z.ZodType>;


export type AgentEventPayload<T extends AgentEventType> = z.infer<(typeof AGENT_EVENT_PAYLOADS)[T]>;
/** One lifecycle event on an Agent's stream, numbered from 0. */
export const AgentEventSchema = z
  .object({
    schema: z.literal(AGENT_EVENT_SCHEMA),
    eventId: z.string(),
    tenantId: z.string(),
    agentId: z.string(),
    seq: z.number().int().nonnegative(),
    time: z.string(),
    type: z.enum(AGENT_EVENT_TYPES),
    payload: z.record(z.string(), z.unknown()),
  })
  .strict();
export type AgentEvent = z.infer<typeof AgentEventSchema>;
export const ListAgentEventsResponseSchema = z
  .object({ events: z.array(AgentEventSchema) })
  .strict();

/** The schema id of the Tenant's events (its stream in the record). */
export const TENANT_EVENT_SCHEMA = "nylorun.tenant-event/1";
/**
 * The Tenant's stream (Host feature `tenant-audit`): who changed who may reach the Tenant
 * and what its sessions may do, and each use of a vault credential, read with
 * `GET /v1/tenant/audit`. Every type is the Runtime's record (layer `runtime`): the Runtime saw it
 * happen, in the change's own transaction where it could; no harness writes one. No payload carries
 * a secret value: keys, signing keys, rules and credentials are named, never shown.
 */
export const TENANT_EVENT_TYPES = [
  // An application or management key was put (created, or rotated: `rotated`) or deleted.
  "key.created",
  "key.revoked",
  // The signing keys rotated, or one was revoked.
  "signing_key.rotated",
  "signing_key.revoked",
  // The tool policy was replaced.
  "policy.changed",
  // Another Tenant setting was replaced: limits, compute, artifacts, skills, budgets, the model.
  "settings.changed",
  // A vault credential was written, replaced, deleted or used (each `vault_audit` row of one).
  "credential.created",
  "credential.rotated",
  "credential.deleted",
  "credential.used",
  // A person signed in to Studio (Studio records it with its own key).
  "studio.signed_in",
  // A session was deleted with its history (`DELETE /v1/sessions/{id}`).
  "session.deleted",
] as const;
export type TenantEventType = (typeof TENANT_EVENT_TYPES)[number];
/**
 * What wrote a Tenant event: `api`, a request to the Runtime or Management API; `operate`,
 * `nylorun-operate` on the Tenant's machine; `runtime`, the Runtime on its own (a gate using a
 * credential, a sweep deleting an Agent); `studio`, Studio's server, for a sign-in.
 */
export const TENANT_EVENT_SOURCES = ["api", "operate", "runtime", "studio"] as const;
export type TenantEventSource = (typeof TENANT_EVENT_SOURCES)[number];
/** How a person signed in to Studio: on its loopback address, with a login token, or through a sign-in proxy. */
export const STUDIO_SIGN_IN_METHODS = ["loopback", "token", "forwarded"] as const;
export type StudioSignInMethod = (typeof STUDIO_SIGN_IN_METHODS)[number];

/**
 * A credential event's payload: the `vault_audit` row's fields, never the credential's value.
 * `outcome` is the row's (`created`, `copied`, `rotated`, `deleted`, `approved`, `refused`); a use
 * names the session it was for and the URL it was sent to (`target`).
 */
const CredentialEventPayloadSchema = z
  .object({
    vaultId: z.string().optional(),
    credentialId: z.string().optional(),
    sessionId: z.string().optional(),
    target: z.string().optional(),
    outcome: z.string(),
  })
  .strict();
const KeyRoleNameSchema = z.enum(["application", "management"]);

/**
 * The payload of each Tenant event. Each is strict, so a write that carries anything else, a
 * secret above all, is refused.
 */
export const TENANT_EVENT_PAYLOADS = {
  /** Key `keyId` was issued; `rotated` when it replaced a key of that name. */
  "key.created": z.object({ keyId: z.string(), role: KeyRoleNameSchema, rotated: z.boolean() }).strict(),
  "key.revoked": z.object({ keyId: z.string(), role: KeyRoleNameSchema }).strict(),
  /** The standby key became `current`; the old current one `previous`, the old previous one `revoked`. */
  "signing_key.rotated": z
    .object({
      current: z.string(),
      standby: z.string(),
      previous: z.string().optional(),
      revoked: z.string().optional(),
      force: z.boolean(),
    })
    .strict(),
  /** Key `keyId` was revoked from `state`. */
  "signing_key.revoked": z.object({ keyId: z.string(), state: z.enum(["previous", "standby"]) }).strict(),
  /** The tool policy now holds `rules` rules, as of `updatedAt`; the rules are read from `GET /v1/tenant/tool-policy`. */
  "policy.changed": z.object({ rules: z.number().int().nonnegative(), updatedAt: z.string() }).strict(),
  /**
   * Setting `key` was replaced: `limits.config`, `environments.config`, `artifacts.config`,
   * `skills.config`, `model.budgets`, `model.inputs` or `model` (the provider and model in force,
   * `provider` and `model`; `model.inputs` names the catalog model in `model`). Never its value.
   */
  "settings.changed": z
    .object({ key: z.string(), provider: z.string().optional(), model: z.string().optional() })
    .strict(),
  "credential.created": CredentialEventPayloadSchema,
  "credential.rotated": CredentialEventPayloadSchema,
  "credential.deleted": CredentialEventPayloadSchema,
  "credential.used": CredentialEventPayloadSchema,
  /** A browser signed in to Studio, by `method`, as `subject` when it names a person. */
  "studio.signed_in": z
    .object({ method: z.enum(STUDIO_SIGN_IN_METHODS), subject: z.string().optional() })
    .strict(),
  /**
   * Session `sessionId` was deleted with its history, its sandbox (`sandboxDeleted`), and the
   * sessions of flows it opened (`linked`).
   */
  "session.deleted": z
    .object({
      sessionId: z.string(),
      linked: z.array(z.string()),
      sandboxDeleted: z.boolean(),
    })
    .strict(),
} as const satisfies Record<TenantEventType, z.ZodType>;
export type TenantEventPayload<T extends TenantEventType> = z.infer<(typeof TENANT_EVENT_PAYLOADS)[T]>;
/**
 * One event on the Tenant's stream, numbered from 0. `principal` is who acted, from the request's
 * credential: a key's name (`bootstrap`, `studio`, an application key's), `<key>:<subject>` for a
 * key acting for a person, `<issuer>:<subject>` for a token, `operate` for `nylorun-operate`,
 * and `host` for the Runtime itself.
 */
export const TenantEventSchema = z
  .object({
    schema: z.literal(TENANT_EVENT_SCHEMA),
    seq: z.number().int().nonnegative(),
    time: z.string(),
    type: z.enum(TENANT_EVENT_TYPES),
    source: z.enum(TENANT_EVENT_SOURCES),
    principal: z.string(),
    payload: z.record(z.string(), z.unknown()),
  })
  .strict();
export type TenantEvent = z.infer<typeof TenantEventSchema>;
/** A page of the Tenant's events, newest first; `nextCursor` reads older ones. */
export const TenantAuditPageSchema = z
  .object({ events: z.array(TenantEventSchema), nextCursor: z.string().nullable() })
  .strict();
export type TenantAuditPage = z.infer<typeof TenantAuditPageSchema>;
/** `POST /v1/tenant/audit/studio-sign-in`: how a person signed in to Studio, and who when known. */
export const StudioSignInRequestSchema = z
  .object({
    method: z.enum(STUDIO_SIGN_IN_METHODS),
    subject: z.string().min(1).max(200).optional(),
  })
  .strict();
export type StudioSignInRequest = z.infer<typeof StudioSignInRequestSchema>;

/**
 * A model role's name (Host feature `model-roles`): a lowercase letter, then up to 31
 * lowercase letters, digits and `-`, such as `builder`.
 */
export const AGENT_ROLE_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
export const AgentRoleNameSchema = z
  .string()
  .regex(AGENT_ROLE_PATTERN, "a role is a lowercase letter, then up to 31 lowercase letters, digits and '-', such as builder")
  .meta({ description: "A model role's name, such as builder" });
/** The hosts a harness can run on. */
export const PLACEMENT_HOSTS = ["harness-container", "sandbox"] as const;
export type PlacementHost = (typeof PLACEMENT_HOSTS)[number];

/**
 * A Tenant's Environment settings (Tenant setting `environments.config`): the limits every
 * Environment's recipe must fit, the pods' stop grace, and where harnesses may run.
 */
export const TenantEnvironmentsConfigSchema = z
  .object({
    limits: z
      .object({
        /** Hosts an Environment may allow. Default: package registries and code hosts. */
        network: z.array(hostPatternSchema).optional(),
        /** The most an Environment may ask for. */
        resources: resourcesSchema.optional(),
        /** What an Environment gets when it asks for nothing. */
        defaultResources: resourcesSchema.optional(),
        /** Stop compute after this long without use; an Environment's `lifecycle.idle` is at most this. */
        idle: durationSchema("limits.idle").optional(),
        /** The most Environments the Tenant may hold. Default 100. */
        environments: z.number().int().min(0).optional(),
      })
      .strict()
      .optional(),
    /** Pods: how long a pod has to stop. Read at every timer. Retention of unkept sessions. */
    lifecycle: z
      .object({
        /** The pod's grace period to stop (its `terminationGracePeriodSeconds`). Default 10s. */
        stopGrace: durationSchema("lifecycle.stopGrace").optional(),
        /**
         * Retention: a session with `keep: false` whose sandbox has gone this long unused (no
         * turn, change, secret write, stop or reset) is deleted with its history, its sandbox,
         * its secrets and its disk, by the Tenant sweep. Unset: never. A session with
         * `keep: true` is never deleted by it.
         */
        deleteAfter: durationSchema("lifecycle.deleteAfter").optional(),
      })
      .strict()
      .optional(),
    /**
     * Where each harness may run, by harness id (`nylorun`, or `*` for the rest):
     * `harness-container` (the Runtime's harness) and `sandbox` (the engine in a pod).
     * Default `{ "*": { hosts: ["harness-container", "sandbox"] } }`. Checked when a session
     * opens; a host left out is refused (`placement_refused`). `"*": { hosts: [] }` refuses every
     * harness the map does not name.
     */
    placement: z
      .record(
        z.string().min(1),
        z.object({ hosts: z.array(z.enum(PLACEMENT_HOSTS)) }).strict(),
      )
      .optional(),
  })
  .strict();
export type TenantEnvironmentsConfig = z.infer<typeof TenantEnvironmentsConfigSchema>;
/** `PUT /v1/tenant/sandbox`: replaces the Tenant's Environment settings (`environments.config`). */
export const PutTenantEnvironmentsRequestSchema = TenantEnvironmentsConfigSchema.extend({
  requestId: RequestIdSchema.optional(),
}).strict();
export type PutTenantEnvironmentsRequest = z.infer<typeof PutTenantEnvironmentsRequestSchema>;
const vaultWriteBase = {
  requestId: RequestIdSchema,
  idempotencyKey: IdempotencyKeySchema,
};
/** An RFC 9110 field name. */
export const HEADER_NAME_PATTERN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const CredentialHeaderNameSchema = z
  .string()
  .regex(HEADER_NAME_PATTERN, "A header name is an RFC 9110 token");
/** A credential header's value: no CR, LF or NUL. */
const CredentialHeaderValueSchema = z
  .string()
  .min(1)
  .refine((value) => !/[\r\n\0]/.test(value), "A header value has no CR, LF or NUL");
/** A `headers` credential's map: one or more headers sent on every request. */
const CredentialHeadersSchema = z
  .record(CredentialHeaderNameSchema, CredentialHeaderValueSchema)
  .refine((value) => Object.keys(value).length > 0, "At least one header is required")
  .refine(
    (value) => new Set(Object.keys(value).map((name) => name.toLowerCase())).size === Object.keys(value).length,
    "Header names are case-insensitive: each may appear once",
  );
/** A loopback host as a URL's `hostname` names it: plain `http` reaches only these. */
export const LOOPBACK_HOSTS = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/i;
/**
 * `via`: where this installation reaches the credential's server, such as a
 * gateway's endpoint for it. An absolute `https` URL (`http` only to a loopback host), with no
 * userinfo, query string or fragment. Credentials are still matched by the URL the manifest
 * names; `via` changes only where the request goes.
 */
export const CredentialViaSchema = z.string().superRefine((value, ctx) => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    ctx.addIssue({ code: "custom", message: "via must be an absolute URL" });
    return;
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK_HOSTS.test(url.hostname)))
    ctx.addIssue({ code: "custom", message: "via must be https (http only to a loopback host)" });
  if (url.username || url.password)
    ctx.addIssue({ code: "custom", message: "via may not carry userinfo" });
  if (url.search || value.includes("?"))
    ctx.addIssue({ code: "custom", message: "via may not carry a query string" });
  if (url.hash || value.includes("#"))
    ctx.addIssue({ code: "custom", message: "via may not carry a fragment" });
});
/**
 * The identity header: each request carries the session owner's subject in
 * `header`, for a gateway that keeps each person's accounts. A session with no person as its
 * owner (the reserved `installation`) sends none.
 */
export const CredentialIdentitySchema = z.object({ header: CredentialHeaderNameSchema }).strict();
export type CredentialIdentity = z.infer<typeof CredentialIdentitySchema>;
/**
 * `toolPrefix`: what the gateway at `via` puts before each tool name it lists, such as
 * LiteLLM's `github-` (Host feature `gateway-credentials`). The Runtime lists the server's tools
 * without it, so tool names, a manifest's `tools` settings and tool policy rules name the server's
 * own tools, and calls a tool by the name the gateway listed. On an Agent's secret, only with
 * `via`. A manifest's `bearer` or `headers` slot may name it too (Host feature `secret-routing`),
 * with or without a `via`: it applies whenever the credential's requests go to a `via`, and wins
 * over the secret's.
 */
export const CredentialToolPrefixSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[\x21-\x7e]+$/, "A tool prefix is printable ASCII with no spaces");
/** Where a credential's requests go, and whom they name. Neither is secret. */
const credentialRouting = {
  via: CredentialViaSchema.optional(),
  identity: CredentialIdentitySchema.optional(),
};
/** A `toolPrefix` names how a gateway lists tools, so it needs the gateway's `via`. */
const prefixNeedsVia = (routing: { via?: string | undefined; toolPrefix?: string | undefined }) =>
  routing.toolPrefix === undefined || routing.via !== undefined;
const PREFIX_NEEDS_VIA = {
  message: "toolPrefix needs via: it is how the gateway there names tools",
  path: ["toolPrefix"],
};
/** On rotate: absent keeps the current value, `null` removes it. */
const credentialRoutingChange = {
  via: CredentialViaSchema.nullable().optional(),
  identity: CredentialIdentitySchema.nullable().optional(),
};
export const RESERVED_ENVIRONMENT_NAMES: ReadonlySet<string> = new Set([
  "PATH",
  "HOME",
  "PWD",
  "SHELL",
  "USER",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NO_PROXY",
  "ALL_PROXY",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NODE_EXTRA_CA_CERTS",
  "REQUESTS_CA_BUNDLE",
  "CURL_CA_BUNDLE",
  "GIT_SSL_CAINFO",
  "AWS_CA_BUNDLE",
]);
export function isReservedEnvironmentName(name: string): boolean {
  const upper = name.toUpperCase();
  return RESERVED_ENVIRONMENT_NAMES.has(upper) || upper.startsWith("NYLORUN_");
}
const EnvironmentNameSchema = z
  .string()
  .regex(ENVIRONMENT_NAME_PATTERN, "An environment variable name is a letter or _ followed by letters, digits or _")
  .refine((name) => !isReservedEnvironmentName(name), "That environment variable name is reserved");
/**
 * The value a sandbox sees for every `environment_secret`: never the secret. Word
 * characters only, so CLIs that check a token's format before sending it (the Vercel CLI
 * refuses anything matching `\W`) still send the request egress-gate sets the header on.
 */
export const ENVIRONMENT_SECRET_SENTINEL = "nylorun_managed";
/**
 * How egress-gate writes an `environment_secret` into a request: one header, set on
 * every request to a bound host. `format` is text with `{value}` once, optionally inside a
 * `{base64:…}` group, for example `Bearer {value}` (the default),
 * `Basic {base64:x-access-token:{value}}` or `{value}`.
 */
export const ENVIRONMENT_SECRET_DEFAULT_INJECT = { header: "Authorization", format: "Bearer {value}" } as const;
const BASE64_GROUP = /\{base64:((?:[^{}]|\{value\})*)\}/g;
export function isInjectFormat(format: string): boolean {
  if (/[\r\n\0]/.test(format)) return false;
  const values = format.match(/\{value\}/g)?.length ?? 0;
  const rest = format.replace(BASE64_GROUP, (_, inner: string) => inner.replace(/\{value\}/g, "")).replace(/\{value\}/g, "");
  return values === 1 && !/[{}]/.test(rest);
}
/** `format` with `{value}` replaced, and each `{base64:…}` group encoded. */
export function renderInjectFormat(format: string, value: string): string {
  return format
    .replace(BASE64_GROUP, (_, inner: string) => base64Utf8(inner.replace(/\{value\}/g, () => value)))
    .replace(/\{value\}/g, () => value);
}
/**
 * The request headers an API key commonly travels in, lowercase: OpenAI's and most APIs'
 * `Authorization`, Anthropic's `x-api-key`, Google's `x-goog-api-key` and Azure's `api-key`. A
 * secret's stand-in sent in any of them on a host the secret is bound to gets the secret, whatever
 * header the secret names, so a client that puts its key where its own API wants it just works.
 */
export const KEY_HEADERS: readonly string[] = ["authorization", "x-api-key", "x-goog-api-key", "api-key"];
/**
 * The header value a secret's `value` becomes in request header `sent`: the secret's own
 * `inject` header (or `sent` left out) takes its format; `Authorization` otherwise takes
 * `Bearer {value}`; any other header the bare value.
 */
export function injectValueFor(inject: { readonly header: string; readonly format: string }, sent: string | undefined, value: string): string {
  const header = sent?.toLowerCase();
  if (header === undefined || header === inject.header.toLowerCase()) return renderInjectFormat(inject.format, value);
  if (header === "authorization") return `Bearer ${value}`;
  return value;
}
/**
 * The headers a request to a host bound to a secret with header `own` may carry its stand-in in,
 * lowercase: `own` first, then `KEY_HEADERS`.
 */
export function keyHeadersFor(own: string): string[] {
  return [...new Set([own.toLowerCase(), ...KEY_HEADERS])];
}
function base64Utf8(text: string): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary);
}
export const EnvironmentSecretInjectSchema = z
  .object({
    header: CredentialHeaderNameSchema,
    format: z.string().min(1).refine(isInjectFormat, "format has {value} exactly once, optionally inside one {base64:…} group"),
  })
  .strict();
export type EnvironmentSecretInject = z.infer<typeof EnvironmentSecretInjectSchema>;
/** Exact host names an `environment_secret` may be sent to: no wildcards, no IP literals. */
const AllowedHostsSchema = z
  .array(
    z
      .string()
      .toLowerCase()
      .refine(
        (host) => /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host) && !/^\d+(\.\d+){3}$/.test(host),
        "allowedHosts takes exact host names such as api.github.com: no wildcard, port or IP address",
      ),
  )
  .min(1)
  .refine((hosts) => new Set(hosts).size === hosts.length, "allowedHosts lists each host once");
/** At most the Tenant's Runtime limit `secretValueChars`, checked when it is written. */
const EnvironmentValueSchema = z
  .string()
  .min(1)
  .refine((value) => !/[\r\n\0]/.test(value), "A value has no CR, LF or NUL");

/**
 * The name of a credential for a tool (`bearer` or `headers`): a label of 1–64 characters.
 * An identifier's grammar is the protocol's: it crosses the Runtime API, tokens and grants
 * and means the same in every installation, so its length is a constant of protocol 15, not a
 * setting.
 */
export const TOOL_SECRET_NAME_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
/**
 * `PUT /v1/agents/{agentId}/secrets/{name}`: creates or replaces one credential
 * in the Environment's vault. For `environment_secret` and `environment_variable` the name is
 * the variable's name (a POSIX name, not reserved); for `bearer` and `headers` it is a label.
 * The same name and type keeps the credential and re-seals its value and binding; another type
 * replaces it. Values are write-only: no route reads them back. Two `environment_secret`
 * credentials bound to one host, or two `bearer`/`headers` credentials for one URL, are
 * `409 credential_conflict`.
 */
export const PutAgentSecretRequestSchema = z.discriminatedUnion("type", [
  z
    .object({
      requestId: RequestIdSchema.optional(),
      type: z.literal("environment_secret"),
      value: EnvironmentValueSchema,
      allowedHosts: AllowedHostsSchema,
      inject: EnvironmentSecretInjectSchema.optional(),
    })
    .strict(),
  z
    .object({
      requestId: RequestIdSchema.optional(),
      type: z.literal("environment_variable"),
      value: EnvironmentValueSchema,
    })
    .strict(),
  z
    .object({
      requestId: RequestIdSchema.optional(),
      type: z.literal("bearer"),
      url: z.string().min(1),
      value: z.string().min(1),
      ...credentialRouting,
      toolPrefix: CredentialToolPrefixSchema.optional(),
    })
    .strict()
    .refine(prefixNeedsVia, PREFIX_NEEDS_VIA),
  z
    .object({
      requestId: RequestIdSchema.optional(),
      type: z.literal("headers"),
      url: z.string().min(1),
      headers: CredentialHeadersSchema,
      ...credentialRouting,
      toolPrefix: CredentialToolPrefixSchema.optional(),
    })
    .strict()
    .refine(prefixNeedsVia, PREFIX_NEEDS_VIA),
  /**
   * The Runtime's workload token as the bearer (#496): no value is stored. Each request reads
   * `NYLORUN_WORKLOAD_TOKEN_FILE` and sends `Authorization: Bearer <token>` to `via` only, a
   * gateway whose origin the operator lists in `NYLORUN_WORKLOAD_TOKEN_ORIGINS`.
   */
  z
    .object({
      requestId: RequestIdSchema.optional(),
      type: z.literal("workload"),
      url: z.string().min(1),
      via: CredentialViaSchema,
      identity: CredentialIdentitySchema.optional(),
      toolPrefix: CredentialToolPrefixSchema.optional(),
    })
    .strict(),
]);
export type PutAgentSecretRequest = z.infer<typeof PutAgentSecretRequestSchema>;
/**
 * A secret write on an Environment whose manifest declares the secret's slot: only the
 * value, `value` (or `headers` for a `headers` slot). Its type and binding come from the slot,
 * except this installation's routing of a `bearer` or `headers` slot (Host feature
 * `secret-routing`): `via`, where its requests go, which wins over the slot's; and the gateway's
 * `toolPrefix`, which needs a `via` (the write's or the slot's) and gives way to the slot's.
 */
export const PutAgentSecretValueRequestSchema = z
  .object({
    requestId: RequestIdSchema.optional(),
    value: z.string().min(1).optional(),
    headers: CredentialHeadersSchema.optional(),
    /**
     * A `bearer` or `headers` slot: where this installation sends the credential's requests,
     * such as a gateway's endpoint for the server. Wins over the slot's `via`; the credential is
     * still chosen by the slot's `url`.
     */
    via: CredentialViaSchema.optional(),
    /** A `bearer` or `headers` slot with a `via`: how the gateway there prefixes tool names. */
    toolPrefix: CredentialToolPrefixSchema.optional(),
  })
  .strict()
  .refine((body) => (body.value === undefined) !== (body.headers === undefined), {
    message: "Send value, or headers for a headers secret",
  });
export type PutAgentSecretValueRequest = z.infer<typeof PutAgentSecretValueRequestSchema>;
/** Whether `name` may name a secret of `type` (`PUT .../secrets/{name}`); a message when not. */
export function environmentSecretNameError(
  type: PutAgentSecretRequest["type"],
  name: string,
): string | undefined {
  if (type === "environment_secret" || type === "environment_variable") {
    if (!ENVIRONMENT_NAME_PATTERN.test(name))
      return "An environment variable name is a letter or _ followed by letters, digits or _";
    if (isReservedEnvironmentName(name)) return `${name} is a reserved environment variable name`;
    return undefined;
  }
  return TOOL_SECRET_NAME_PATTERN.test(name)
    ? undefined
    : "A credential name is 1-64 letters, digits, '.', '_' and '-'";
}

// --- Environment manifests (protocol 14) -----------------------------------------

const slotBase = {
  /** Whether a session whose agent needs it may open without it. Default false. */
  required: z.boolean().optional(),
  /** At most the Tenant's Runtime limit `secretDescriptionChars`, checked when the manifest is put. */
  description: z.string().optional(),
};
/**
 * One secret an Environment of a kind needs: its type and binding, never its value. The
 * value is written into each Environment's vault (`PUT /v1/agents/{id}/secrets/{name}`
 * with `{ value }`, or `{ headers }` for `headers`), and the binding comes from here. A
 * `bearer` or `headers` slot may name the gateway's `toolPrefix` without a `via`, so a folder
 * names how tools are listed and each installation binds where requests go (the write's `via`,
 * Host feature `secret-routing`). At each request the credential's `via` is the secret's, else
 * the slot's, else none (the slot's `url`), and its tool prefix the slot's, else the secret's.
 */
export const EnvironmentSecretSlotSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("environment_secret"),
      allowedHosts: AllowedHostsSchema,
      inject: EnvironmentSecretInjectSchema.optional(),
      ...slotBase,
    })
    .strict(),
  z.object({ type: z.literal("environment_variable"), ...slotBase }).strict(),
  z
    .object({
      type: z.literal("bearer"),
      url: z.string().min(1),
      ...credentialRouting,
      toolPrefix: CredentialToolPrefixSchema.optional(),
      ...slotBase,
    })
    .strict(),
  z
    .object({
      type: z.literal("headers"),
      url: z.string().min(1),
      ...credentialRouting,
      toolPrefix: CredentialToolPrefixSchema.optional(),
      ...slotBase,
    })
    .strict(),
]);
export type EnvironmentSecretSlot = z.infer<typeof EnvironmentSecretSlotSchema>;
/** A manifest's secret slots: at most the Tenant's Runtime limit `environmentSecretSlots`. */
export const EnvironmentSecretSlotsSchema = z
  .record(z.string(), EnvironmentSecretSlotSchema)
  .superRefine((slots, ctx) => {
    for (const name of Object.keys(slots)) {
      const error = environmentSecretNameError(slots[name]!.type, name);
      if (error) ctx.addIssue({ code: "custom", path: [name], message: error });
    }
  });
export type EnvironmentSecretSlots = z.infer<typeof EnvironmentSecretSlotsSchema>;

// --- Agent manifest v8 (protocol 16) ----------------------------------------------

/** The schema version of an agent manifest the Runtime saves at `/v1/agent-manifests/{name}`. */
export const AGENT_MANIFEST_V8_SCHEMA_VERSION = 8;
/** A skill of the harness section: v7's, and the secret slots its scripts read. */
const harnessSkillSchema = z
  .object({
    name: z.string().min(1),
    description: z.string().min(1),
    files: z.record(z.string(), z.string()),
    plugin: pluginLabelSchema.optional(),
    disableModelInvocation: z.literal(true).optional(),
    secrets: z
      .array(z.string().regex(ENVIRONMENT_NAME_PATTERN, "A skill's secrets are environment variable names"))
      .optional(),
  })
  .strict()
  .superRefine((skill, ctx) => {
    const issue = skillFilesIssue(skill.files);
    if (issue) ctx.addIssue({ code: "custom", path: ["files"], message: `Skill '${skill.name}' ${issue}` });
  });
const harnessMcpServerFields = {
  name: modelFacingName("MCP server"),
  url: z.string().min(1),
  headers: z.record(z.string(), z.string()).optional(),
  /** A `runtime.secrets` slot of type `bearer` or `headers` bound to `url`. */
  credential: z.string().min(1).optional(),
  ...mcpServerSettings,
};
const harnessMcpServerSchema = z.discriminatedUnion(
  "type",
  [
    z.object({ type: z.literal("streamable-http"), ...harnessMcpServerFields }).strict(),
    z.object({ type: z.literal("sse"), ...harnessMcpServerFields }).strict(),
  ],
  { error: (issue) => stdioIssue(issue.input) },
);
const harnessIdField = HarnessIdSchema.optional().meta({
  description: "The harness that runs the loop: `nylorun` (ours, the default) or a custom harness's id",
});
const harnessLoopField = definitionJson
  .optional()
  .meta({ description: "The harness's own settings, passed to it in turn.start; the Runtime never reads them" });
/**
 * `harness.memory`: turns the Agent's memory on. Its `access` holds in every turn,
 * whoever starts it; `instructions` follow the engine's own memory rules.
 */
export const HarnessMemorySchema = z.strictObject({
  access: z.enum(MEMORY_ACCESS).optional().meta({ description: "`read_write` (the default) or `read_only`" }),
  instructions: z
    .string()
    .max(MEMORY_INSTRUCTIONS_MAX)
    .optional()
    .meta({ description: "What this agent should remember, after the engine's own memory rules" }),
  index: z
    .boolean()
    .optional()
    .meta({ description: "agent-folder/2: false pins no memory index in a session. Default true" }),
});
const harnessMemoryField = HarnessMemorySchema.optional()
  .meta({ description: "The Agent's memory: Markdown files under /memories it keeps across sessions" });
const harnessModelField = AgentModelSchema.optional();
/**
 * `harness.roles` (Host feature `model-roles`): a model for each role a session may be
 * opened with (`PUT /v1/sessions/{id}` `role`, an A2A message's `metadata.role`), checked as
 * `harness.model` is. A session opened with no role runs on `harness.model`.
 */
export const AgentRolesSchema = z
  .record(AgentRoleNameSchema, AgentModelSchema)
  .meta({ description: "The model of each role a session may be opened with: <role>: <provider>/<model>" });
const harnessRolesField = AgentRolesSchema.optional();
/** Fields the harness section refuses with where they went. */
const REMOVED_HARNESS_FIELDS: Readonly<Record<string, string>> = Object.freeze({
  requires:
    "harness.requires left the API in agent manifest v8: the Runtime checks the harness against the runtime section when the manifest is saved. Keep requires in harness.manifest.json, where the CLI checks it",
  manifestSchemaVersion: "manifestSchemaVersion belongs at the top of the agent manifest, not in harness",
  name: "name belongs at the top of the agent manifest, not in harness",
  description: "description belongs at the top of the agent manifest, not in harness",
  metadata: "metadata belongs at the top of the agent manifest, not in harness",
  approval: "Tool approvals are the Tenant's tool policy (PUT /v1/tenant/tool-policy)",
});
const agentHarnessObject = z
  .strictObject(
    {
      id: harnessIdField,
      instructions: z.array(z.string()).optional(),
      tools: z.array(toolManifestSchema).optional(),
      skills: z.record(z.string(), harnessSkillSchema).optional(),
      mcpServers: z.record(z.string(), harnessMcpServerSchema).optional(),
      plugins: z.array(pluginManifestSchema).optional(),
      outputSchema: definitionJson.optional(),
      loop: harnessLoopField,
      memory: harnessMemoryField,
      model: harnessModelField,
      effort: effortField,
      roles: harnessRolesField,
      engine: harnessEngineField,
      functions: z.unknown().optional().meta({ description: "Reserved: Functions are not available yet" }),
    },
    { error: removedFieldError(REMOVED_HARNESS_FIELDS) },
  )
  .superRefine((harness, ctx) => {
    if (harness.functions !== undefined)
      ctx.addIssue({ code: "custom", path: ["functions"], message: "Functions are not available yet" });
    delegationIssues({ tools: harness.tools } as AgentManifest, (message) => ctx.addIssue({ code: "custom", message }));
    const names = new Set<string>();
    for (const tool of harness.tools ?? []) {
      if (tool.name.includes("__"))
        ctx.addIssue({
          code: "custom",
          message: `Tool '${tool.name}' must not contain '__', which names an MCP server's tools`,
        });
      if (names.has(tool.name)) ctx.addIssue({ code: "custom", message: "Tool names must be unique" });
      names.add(tool.name);
    }
    if (harness.skills && Object.keys(harness.skills).length === 0)
      ctx.addIssue({ code: "custom", message: "harness.skills must be omitted when the agent has no skills" });
    for (const [key, skill] of Object.entries(harness.skills ?? {}))
      if (key !== skill.name)
        ctx.addIssue({ code: "custom", message: `harness.skills key '${key}' must equal the skill name` });
    if (harness.mcpServers && Object.keys(harness.mcpServers).length === 0)
      ctx.addIssue({ code: "custom", message: "harness.mcpServers must be omitted when the agent has no servers" });
    for (const [key, server] of Object.entries(harness.mcpServers ?? {}))
      if (key !== server.name)
        ctx.addIssue({ code: "custom", message: `harness.mcpServers key '${key}' must equal the server name` });
  });
const workflowHarnessObject = z
  .object({
    kind: z.literal("workflow"),
    id: harnessIdField,
    inputSchema: definitionJson.optional(),
    outputSchema: definitionJson.optional(),
    root: workflowNodeSchema,
    agents: z.record(z.string().min(1), z.union([workflowManifestSchema, AgentManifestSchema])),
    plugins: z.array(pluginLabelSchema).optional(),
    loop: harnessLoopField,
  })
  .strict()
  .superRefine((flow, ctx) => {
    if (flow.id !== undefined && flow.id !== DEFAULT_HARNESS)
      ctx.addIssue({ code: "custom", path: ["id"], message: `A flow runs in our harness: harness.id must be ${DEFAULT_HARNESS} or left out` });
    for (const agentId of referencedAgents(flow.root))
      if (!(agentId in flow.agents))
        ctx.addIssue({
          code: "custom",
          path: ["agents"],
          message: `Agent '${agentId}' is used in the flow but not embedded in agents`,
        });
    for (const [key, agent] of Object.entries(flow.agents))
      if (agent.id !== key)
        ctx.addIssue({ code: "custom", path: ["agents", key], message: `Embedded agent '${agent.id}' must be keyed by its id` });
  });
/** What runs inside the loop of an agent: the `harness` section of agent manifest v8. */
export const AgentHarnessSectionSchema: z.ZodType<AgentHarnessSection> = agentHarnessObject.meta({
  id: "AgentHarnessSection",
});
/** A flow's `harness` section (`kind: "workflow"`). */
export const WorkflowHarnessSectionSchema: z.ZodType<WorkflowHarnessSection> = workflowHarnessObject.meta({
  id: "WorkflowHarnessSection",
});
/** The `harness` section: an agent's loop, or a flow (`kind: "workflow"`). */
export const HarnessSectionSchema = z.union([WorkflowHarnessSectionSchema, AgentHarnessSectionSchema]);
type _AgentHarnessDrift = AssertNoDrift<ManifestDrift<AgentHarnessSection, z.output<typeof agentHarnessObject>>>;
type _WorkflowHarnessDrift = AssertNoDrift<ManifestDrift<WorkflowHarnessSection, z.output<typeof workflowHarnessObject>>>;
type _HarnessSkillDrift = AssertNoDrift<ManifestDrift<HarnessSkill, z.output<typeof harnessSkillSchema>>>;
type _HarnessMcpServerDrift = AssertNoDrift<ManifestDrift<HarnessMcpServer, z.output<typeof harnessMcpServerSchema>>>;

/**
 * A trigger's id in `runtime.triggers`: 1–64 letters, digits, `.`, `_` and `-`,
 * starting with a letter or digit. The map key; it names the trigger in routes and runs.
 */
export const TriggerIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, {
    message: "A trigger id is 1-64 letters, digits, '.', '_' and '-', starting with a letter or digit",
  })
  .meta({ description: "A trigger's id, such as `hourly-check`" });

/** The signature schemes a webhook trigger verifies: Standard Webhooks only. */
export const WEBHOOK_SCHEMES = ["standard-webhooks"] as const;

/**
 * One trigger of an agent manifest's `runtime.triggers`: exactly one of
 * `schedule` (five-field cron, minute granularity, in `timezone`, an IANA name, default UTC), `at`
 * (one run at an RFC 3339 time with an offset) or `webhook` (a webhook endpoint verified with the
 * named scheme), plus the `session` each run goes to and the author's `prompt`.
 *
 * `session` is a session id of the Agent, opened on the trigger's first run if it does not
 * exist, or `"new"` for a new session per run (`run-<runId>`). The Runtime keeps no main session.
 * The cron's smallest gap, the `at` time, the prompt's length and how many triggers a
 * manifest holds are checked against the Tenant's Runtime limits when it is saved.
 */
const TRIGGER_FIELDS = {
  schedule: z
    .string()
    .regex(/^\S+(\s+\S+){4}$/, { message: "schedule is five cron fields: minute hour day-of-month month day-of-week" })
    .optional(),
  timezone: z.string().min(1).optional(),
  at: z.iso.datetime({ offset: true, message: "at is an RFC 3339 time with an offset, such as 2026-11-01T09:00:00+05:30" }).optional(),
  webhook: z.enum(WEBHOOK_SCHEMES).optional(),
  session: z.string().min(1).max(200),
  prompt: z.string().min(1),
};
/** A trigger has exactly one of `schedule`, `at` or `webhook`, and `timezone` only with `schedule`. */
function checkTriggerKind(trigger: { schedule?: string; at?: string; webhook?: string; timezone?: string }, ctx: z.RefinementCtx): void {
  const kinds = [trigger.schedule, trigger.at, trigger.webhook].filter((value) => value !== undefined);
  if (kinds.length !== 1) ctx.addIssue({ code: "custom", message: "A trigger has exactly one of schedule, at or webhook" });
  if (trigger.timezone !== undefined && trigger.schedule === undefined)
    ctx.addIssue({ code: "custom", path: ["timezone"], message: "timezone goes with schedule" });
}
export const TriggerSchema = z.strictObject(TRIGGER_FIELDS).superRefine(checkTriggerKind).meta({ id: "Trigger" });
export type Trigger = z.infer<typeof TriggerSchema>;
/** What a trigger is: the field it has, or `wake` for a session's own booking. */
export const TRIGGER_KINDS = ["schedule", "at", "webhook", "wake"] as const;
export type TriggerKind = (typeof TRIGGER_KINDS)[number];
/** A trigger's kind, from its manifest entry. */
export function triggerKindOf(trigger: Trigger): Exclude<TriggerKind, "wake"> {
  return trigger.schedule !== undefined ? "schedule" : trigger.at !== undefined ? "at" : "webhook";
}

/**
 * A trigger's status on an Agent: `active` fires, `paused` does not (`pausedReason`
 * `manual`, or `new` for one an upgrade added), `completed` is an `at` that ran.
 */
export const TRIGGER_STATUSES = ["active", "paused", "completed"] as const;

/** The longest title an agent or a client gives a trigger it makes. */
export const TRIGGER_TITLE_MAX = 80;


/** `in` of the `triggers` tool: a delay in minutes, hours or days, such as `30m`, `2h`, `1d`. */
export const TRIGGER_DELAY_PATTERN = /^[1-9][0-9]*(m|h|d)$/;
/** Where an agent-made trigger runs: the calling session (`this`), or a session of its own (`own`). */
export const TRIGGER_TOOL_SESSIONS = ["this", "own"] as const;
const triggerCreateSchema = z
  .strictObject({
    command: z.literal("create"),
    id: TriggerIdSchema,
    title: z.string().min(1).max(TRIGGER_TITLE_MAX).optional(),
    schedule: TriggerSchema.shape.schedule,
    timezone: z.string().min(1).optional(),
    at: TriggerSchema.shape.at,
    in: z.string().regex(TRIGGER_DELAY_PATTERN, { message: "in is a delay such as 30m, 2h or 1d" }).optional(),
    session: z.enum(TRIGGER_TOOL_SESSIONS),
    prompt: z.string().min(1),
  })
  .superRefine((input, ctx) => {
    if ([input.schedule, input.at, input.in].filter((value) => value !== undefined).length !== 1)
      ctx.addIssue({ code: "custom", message: "Give exactly one of schedule, at or in" });
    if (input.timezone !== undefined && input.schedule === undefined)
      ctx.addIssue({ code: "custom", path: ["timezone"], message: "timezone goes with schedule" });
  });
/**
 * A call of the `triggers` tool, which the Runtime serves for an agent whose version
 * declares `engine.triggers`: `list` the triggers the calling session made; `create` one (or
 * replace the session's own with the same `id`) with exactly one of `schedule` (with `timezone`),
 * `at` or `in`, the `session` it runs in and its `prompt`; `delete` one by `id`.
 */
export const TriggerToolInputSchema = z.discriminatedUnion("command", [
  z.strictObject({ command: z.literal("list") }),
  triggerCreateSchema,
  z.strictObject({ command: z.literal("delete"), id: TriggerIdSchema }),
]);
export type TriggerToolInput = z.infer<typeof TriggerToolInputSchema>;
/** One trigger as the `triggers` tool lists it. */
export const TriggerToolItemSchema = z
  .strictObject({
    id: z.string(),
    title: z.string().nullable(),
    status: z.enum(TRIGGER_STATUSES),
    schedule: z.string().optional(),
    timezone: z.string().optional(),
    at: z.string().optional(),
    /** The session it runs in: the calling session's id, or its own (`<session>_t_<id>`). */
    session: z.string(),
    nextRunAt: z.string().nullable(),
    prompt: z.string(),
  });
/** What a `triggers` call answers: the trigger made, the list, or the one deleted. */
export const TriggerToolOutputSchema = z.union([
  z.strictObject({
    id: z.string(),
    status: z.enum(TRIGGER_STATUSES),
    nextRunAt: z.string().nullable(),
    session: z.string(),
    /** The Runtime's clock when it answered, so the model knows the time. */
    now: z.string().optional(),
  }),
  z.strictObject({ triggers: z.array(TriggerToolItemSchema), now: z.string().optional() }),
  z.strictObject({ id: z.string(), deleted: z.literal(true) }),
]);
export type TriggerToolOutput = z.infer<typeof TriggerToolOutputSchema>;

/**
 * One of an Agent's memories, as `GET /v1/agents/{id}/memories` lists it: its
 * path under `/memories`, size, content hash (the precondition a `PUT` may send), the
 * `description` of its frontmatter when it has one, and its version, which every change bumps.
 */
export const MemorySummarySchema = z
  .object({
    path: z.string(),
    bytes: z.number().int().nonnegative(),
    contentSha256: z.string(),
    description: z.string().nullable(),
    version: z.number().int().positive(),
    updatedAt: z.string(),
  })
  .strict();
export type MemorySummary = z.infer<typeof MemorySummarySchema>;
/** `GET /v1/agents/{id}/memories`: memories by path. */
export const MemoryListSchema = z
  .object({ memories: z.array(MemorySummarySchema), nextCursor: z.string().nullable() })
  .strict();
export type MemoryList = z.infer<typeof MemoryListSchema>;
/** `GET /v1/agents/{id}/memories/{path}`: one memory with its content. */
export const MemorySchema = MemorySummarySchema.extend({ content: z.string() }).strict();
export type Memory = z.infer<typeof MemorySchema>;
/**
 * `PUT /v1/agents/{id}/memories/{path}`: the memory's whole content, creating it or replacing it.
 * With `contentSha256`, the write applies only while the memory's content still has that hash
 * (`409 memory_conflict` with the current text otherwise); an empty string requires that no
 * memory has the path.
 */
export const PutMemoryRequestSchema = z
  .object({
    content: z.string(),
    contentSha256: z.string().optional(),
  })
  .strict();
export type PutMemoryRequest = z.infer<typeof PutMemoryRequestSchema>;
/**
 * One change to a memory: what changed it (`create`, `str_replace`, `insert`, `delete`,
 * `rename`), the content it left (`null` for a delete), and who made it: `agent:<manifest>@<n>`
 * for a turn, with its session, turn and trigger run, or the principal of an API call. A rename's
 * version is on the new path and names the old one in `fromPath`.
 */
export const MemoryVersionSchema = z
  .object({
    id: z.string(),
    path: z.string(),
    fromPath: z.string().nullable(),
    operation: z.enum(MEMORY_OPERATIONS),
    bytes: z.number().int().nonnegative().nullable(),
    contentSha256: z.string().nullable(),
    actor: z.string(),
    sessionId: z.string().nullable(),
    turnId: z.string().nullable(),
    triggerRunId: z.string().nullable(),
    createdAt: z.string(),
  })
  .strict();
export type MemoryVersion = z.infer<typeof MemoryVersionSchema>;
/** `GET /v1/agents/{id}/memory_versions/{versionId}`: one version with the content it left. */
export const MemoryVersionDetailSchema = MemoryVersionSchema.extend({ content: z.string().nullable() })
  .strict();
export type MemoryVersionDetail = z.infer<typeof MemoryVersionDetailSchema>;
/** `GET /v1/agents/{id}/memory_versions`: versions, newest first. */
export const MemoryVersionPageSchema = z
  .object({ versions: z.array(MemoryVersionSchema), nextCursor: z.string().nullable() })
  .strict();
export type MemoryVersionPage = z.infer<typeof MemoryVersionPageSchema>;

/**
 * What the Runtime provides around the loop: the `runtime` section of agent manifest v8, with
 * environment manifest v1's fields but its identity and its `harness` (now `harness.id`).
 * `triggers` start the Agent's turns with no client connected; `selfWake` offers
 * the agent `schedule_wake`, which books its session's next turn.
 */
const runtimeSectionObject = z
  .strictObject(
    {
      kind: z.enum(ENVIRONMENT_KINDS, {
        error: () => `runtime.kind is required: ${RUNTIME_KINDS.join(" or ")}`,
      }),
      image: runtimeFields.image,
      resources: runtimeFields.resources,
      storage: runtimeFields.storage,
      network: runtimeFields.network,
      lifecycle: runtimeFields.lifecycle,
      setup: runtimeFields.setup,
      files: runtimeFields.files,
      env: runtimeFields.env,
      limits: runtimeFields.limits,
      secrets: EnvironmentSecretSlotsSchema.optional(),
      triggers: z
        .record(TriggerIdSchema, TriggerSchema)
        .optional()
        .meta({ description: "What starts the Agent's turns with no client connected, by trigger id" }),
      selfWake: z
        .boolean()
        .optional()
        .meta({ description: "Offer the agent schedule_wake: it books its session's next turn itself" }),
    },
    { error: removedFieldError(REMOVED_RUNTIME_SECTION_FIELDS) },
  )
  .meta({ id: "RuntimeSection" });
export const RuntimeSectionSchema = runtimeSectionObject;
export type RuntimeSection = z.infer<typeof RuntimeSectionSchema>;

/**
 * Agent manifest v8 (protocol 16): one versioned document with what runs inside the
 * agent loop (`harness`) and what the Runtime provides around it (`runtime`), saved at
 * `PUT /v1/agent-manifests/{name}`. Without `runtime`, an Agent made from it is kind `none`.
 * The Runtime also checks the two sections against each other when it is saved (`sectionGaps`).
 */
export const AgentManifestV8Schema = z
  .object({
    manifestSchemaVersion: z.literal(AGENT_MANIFEST_V8_SCHEMA_VERSION, {
      error: (issue) => agentManifestVersionIssue(issue.input),
    }),
    name: AgentManifestNameSchema,
    /** At most the Tenant's Runtime limit `manifestDescriptionChars`, checked when it is saved. */
    description: z.string().optional(),
    metadata: definitionJson.optional(),
    harness: HarnessSectionSchema,
    runtime: RuntimeSectionSchema.optional(),
  })
  .strict()
  .meta({ id: "AgentManifestV8" });
export type AgentManifestV8 = z.infer<typeof AgentManifestV8Schema>;

/**
 * `harness.manifest.json`, an authoring file `nylorun apply` and the SDK's `composeManifest`
 * read: the harness section, whose `skills`, `mcpServers` and `plugins` may be paths relative to
 * the file, with a `credentials` map from MCP server names to `runtime.secrets`
 * slots, and `requires`, a portable contract the composer checks against the runtime section.
 * The API never sees it.
 */
export const HARNESS_MANIFEST_FILE_SCHEMA_VERSION = 1;
const pathField = (what: string) => z.string().min(1).meta({ description: `A path to ${what}, relative to this file` });
export const HarnessManifestFileSchema = z
  .object({
    $schema: z.string().optional(),
    id: harnessIdField,
    instructions: z.array(z.string()).optional(),
    tools: z.array(toolManifestSchema).optional(),
    skills: z
      .union([pathField("a folder of skill folders"), z.record(z.string(), harnessSkillSchema)])
      .optional(),
    mcpServers: z
      .union([pathField("an mcp.json file"), z.record(z.string(), harnessMcpServerSchema)])
      .optional(),
    plugins: z.array(z.union([pathField("an Agent Plugin folder"), pluginLabelSchema])).optional(),
    outputSchema: definitionJson.optional(),
    loop: harnessLoopField,
    memory: harnessMemoryField,
    model: harnessModelField,
    effort: effortField,
    roles: harnessRolesField,
    engine: harnessEngineField,
    /** MCP server name → the `runtime.secrets` slot it authenticates with. */
    credentials: z.record(z.string().min(1), z.string().min(1)).optional(),
    /** What this harness needs of any runtime it is combined with; checked by the composer only. */
    requires: agentRequirementsSchema.optional(),
  })
  .strict();
export type HarnessManifestFile = z.infer<typeof HarnessManifestFileSchema>;
/** `runtime.manifest.json`: the runtime section as a file, often shared by many agents. */
export const RUNTIME_MANIFEST_FILE_SCHEMA_VERSION = 1;
export const RuntimeManifestFileSchema = runtimeSectionObject.extend({
  $schema: z.string().optional(),
  /** Also `{ path, from }`: a folder beside the file that the composer uploads by hash as `{ path, files }`. */
  files: z
    .array(
      z.union([
        EnvironmentFileSchema,
        z.object({ path: z.string().min(1), from: z.string().min(1) }).strict(),
      ]),
    )
    .optional(),
});
export type RuntimeManifestFile = z.infer<typeof RuntimeManifestFileSchema>;
/**
 * `agent.manifest.json`: an agent manifest v8 whose `harness` and `runtime` may each be a path to
 * an authoring file (or inline). The composer resolves both and sends one document.
 */
export const AgentManifestFileSchema = z
  .object({
    $schema: z.string().optional(),
    manifestSchemaVersion: z.literal(AGENT_MANIFEST_V8_SCHEMA_VERSION, {
      error: (issue) => agentManifestVersionIssue(issue.input),
    }),
    name: AgentManifestNameSchema,
    description: z.string().optional(),
    metadata: definitionJson.optional(),
    harness: z.union([pathField("a harness.manifest.json file"), HarnessManifestFileSchema, WorkflowHarnessSectionSchema]),
    runtime: z.union([pathField("a runtime.manifest.json file"), RuntimeManifestFileSchema]).optional(),
  })
  .strict();
export type AgentManifestFile = z.infer<typeof AgentManifestFileSchema>;

/**
 * Agent manifest v9: an agent is an Agent Plugin (`plugin`: its instructions, model, output
 * schema, tools, skills, MCP servers, and one `plugins` list of the Runtime's own `nylorun-*`
 * plugins and the bundled plugins it was composed with), and where it runs is its Runtime
 * Configuration (`runtime`: the runtime section of agent manifest v8, plus the harness that runs
 * the loop with its settings, and the models of its roles). The Runtime lowers it to the agent
 * manifest v8 body it runs (`lowerManifestV9`, `@nylorun/core/define`) when it is saved, so the
 * engine features an agent gets are always declared, by its Runtime plugins. A flow is not an
 * agent manifest v9: it stays an agent manifest v8 (`harness.kind: "workflow"`).
 */
export const AGENT_MANIFEST_V9_SCHEMA_VERSION = 9;
/** The Runtime's plugins, by name: the `nylorun-*` entries of `plugin.plugins`. */
export const RUNTIME_PLUGIN_NAMES = [
  "nylorun-memory",
  "nylorun-triggers",
  "nylorun-plan",
  "nylorun-interactions",
  "nylorun-files",
  "nylorun-sandbox",
  // Before protocol 22: `nylorun-files`'s name. Still read in stored manifests; changes nothing,
  // since every agent has `nylorun-files`.
  "nylorun-artifacts",
] as const;
/** What a Runtime plugin's name begins with. A bundled plugin may share it, but never take one of their names. */
export const RUNTIME_PLUGIN_PREFIX = "nylorun-";

/** The Levenshtein distance between two short names. */
function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1)
      next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}
/**
 * One of the Runtime's plugins an agent uses: `tools` leaves only those of its tools on (all,
 * when left out), and `settings` are the plugin's own: `nylorun-memory` takes the memory settings
 * (`access`, `instructions`, `index`) that agent manifest v8 keeps in `harness.memory`.
 */
export const RuntimePluginEntrySchema = z
  .strictObject({
    name: z.enum(RUNTIME_PLUGIN_NAMES).meta({ description: "One of the Runtime's plugins" }),
    tools: z
      .array(z.string().min(1))
      .optional()
      .meta({ description: "The plugin's tools left on, by name: every one when left out, none when empty" }),
    settings: HarnessMemorySchema.optional().meta({
      description: "The plugin's settings: nylorun-memory takes access (read_write, the default, or read_only), instructions and index",
    }),
  })
  .meta({ id: "RuntimePluginEntry" });
export type RuntimePluginEntry = z.infer<typeof RuntimePluginEntrySchema>;
/** One entry of `plugin.plugins`: a Runtime plugin, or a bundled Agent Plugin (`PluginManifest`). */
const agentPluginEntrySchema = z.union([RuntimePluginEntrySchema, pluginManifestSchema]);
export type AgentPluginEntry = z.infer<typeof agentPluginEntrySchema>;
/** Whether a `plugin.plugins` entry is one of the Runtime's plugins. */
export function isRuntimePluginEntry(entry: AgentPluginEntry): entry is RuntimePluginEntry {
  return (RUNTIME_PLUGIN_NAMES as readonly string[]).includes(entry.name) && !("version" in entry) && !("files" in entry);
}
/** Fields agent manifest v8's harness section has that agent manifest v9's plugin section refuses, with where they went. */
const REMOVED_PLUGIN_SECTION_FIELDS: Readonly<Record<string, string>> = Object.freeze({
  engine:
    "plugin.engine is not part of agent manifest v9: the Runtime plugins in plugin.plugins declare the engine features an agent gets, and runtime.harness sets toolSearch and outputs",
  loop: "plugin.loop is not part of agent manifest v9: the harness's settings are runtime.harness.loop, and plan, connections and ask are the Runtime plugins nylorun-plan and nylorun-interactions",
  memory: "plugin.memory is not part of agent manifest v9: list nylorun-memory in plugin.plugins, with its settings",
  roles: "plugin.roles is not part of agent manifest v9: the models of roles are runtime.roles",
  id: "plugin.id is not part of agent manifest v9: the harness that runs the loop is runtime.harness.id",
  kind: "A flow is not an agent manifest v9: save it as agent manifest v8, with harness.kind workflow",
});
/** The `loop` keys our harness reads that are Runtime plugins in agent manifest v9. */
const PLUGIN_LOOP_KEYS: Readonly<Record<string, string>> = { plan: "nylorun-plan", connections: "nylorun-interactions", ask: "nylorun-interactions" };
/**
 * Every agent the tools embed, with where it is, that declares no engine features (`engine`): in
 * agent manifest v9 none may be left to the defaults of `agent-folder/1`.
 */
function undeclaredEngines(
  tools: readonly z.infer<typeof toolManifestSchema>[] | undefined,
  path: readonly (string | number)[],
): { path: (string | number)[]; name: string }[] {
  const found: { path: (string | number)[]; name: string }[] = [];
  const visit = (agent: AgentManifest | WorkflowManifest, at: (string | number)[], name: string): void => {
    if ("kind" in agent) {
      for (const [id, inner] of Object.entries(agent.agents)) visit(inner, [...at, "agents", id], id);
      return;
    }
    if (agent.engine === undefined) found.push({ path: at, name });
    for (const [index, tool] of (agent.tools ?? []).entries())
      if (tool.agent !== undefined) visit(tool.agent, [...at, "tools", index, "agent"], tool.name);
  };
  for (const [index, tool] of (tools ?? []).entries())
    if (tool.agent !== undefined) visit(tool.agent as AgentManifest | WorkflowManifest, [...path, index, "agent"], tool.name);
  return found;
}
/**
 * The `plugin` section of agent manifest v9: the agent as an Agent Plugin. Its parts are those of
 * agent manifest v8's harness section (`tools` holds subagents, each subagent a loop
 * manifest that declares its own `engine`), and `plugins` lists the Runtime's plugins the agent
 * uses and the bundled plugins its skills, servers and subagents came from.
 */
export const AgentPluginSectionSchema = z
  .strictObject(
    {
      instructions: z.array(z.string()).meta({ description: "The agent's instructions, in order" }),
      model: harnessModelField,
      effort: effortField,
      outputSchema: definitionJson.optional(),
      tools: z.array(toolManifestSchema).optional().meta({ description: "Subagents (agents used as tools). A tool with http is no longer accepted: serve it from a remote MCP server" }),
      skills: z.record(z.string(), harnessSkillSchema).optional(),
      mcpServers: z.record(z.string(), harnessMcpServerSchema).optional(),
      plugins: z.array(agentPluginEntrySchema).optional().meta({
        description:
          "The Runtime's plugins the agent uses (nylorun-*, each with the tools left on and its settings), and the bundled Agent Plugins it was composed with",
      }),
    },
    { error: removedFieldError(REMOVED_PLUGIN_SECTION_FIELDS) },
  )
  .superRefine((plugin, ctx) => {
    const bundled = (plugin.plugins ?? []).filter((entry) => !isRuntimePluginEntry(entry));
    // The parts agent manifest v8's harness section checks, checked the same way.
    const harness = agentHarnessObject.safeParse({
      instructions: plugin.instructions,
      ...(plugin.tools === undefined ? {} : { tools: plugin.tools }),
      ...(plugin.skills === undefined ? {} : { skills: plugin.skills }),
      ...(plugin.mcpServers === undefined ? {} : { mcpServers: plugin.mcpServers }),
      ...(bundled.length === 0 ? {} : { plugins: bundled }),
    });
    if (!harness.success)
      for (const issue of harness.error.issues)
        if (issue.code === "custom") ctx.addIssue({ code: "custom", path: issue.path, message: issue.message.replace(/^harness\./, "plugin.") });
    const seen = new Set<string>();
    for (const [index, entry] of (plugin.plugins ?? []).entries()) {
      const at = ["plugins", index];
      if (seen.has(entry.name)) ctx.addIssue({ code: "custom", path: [...at, "name"], message: `plugin.plugins lists ${entry.name} twice` });
      seen.add(entry.name);
      if (!isRuntimePluginEntry(entry)) {
        // Only the Runtime's six names are reserved: an author's own plugins may share the
        // prefix (Nylorun Bot's are nylorun-bot-*). A name a typo or two from one of the six is
        // taken for a mistyped Runtime plugin, not a bundled plugin of that name.
        const near = RUNTIME_PLUGIN_NAMES.find((name) => editDistance(name, entry.name) <= 2);
        if ((RUNTIME_PLUGIN_NAMES as readonly string[]).includes(entry.name))
          ctx.addIssue({
            code: "custom",
            path: [...at, "name"],
            message: `${entry.name} is one of the Runtime's plugins, which take no version or files: a bundled plugin takes another name`,
          });
        else if (near !== undefined)
          ctx.addIssue({
            code: "custom",
            path: [...at, "name"],
            message: `${entry.name} is not one of the Runtime's plugins (${RUNTIME_PLUGIN_NAMES.join(", ")}): did you mean ${near}? A bundled plugin takes a name further from theirs`,
          });
        continue;
      }
      if (entry.settings !== undefined && entry.name !== "nylorun-memory")
        ctx.addIssue({ code: "custom", path: [...at, "settings"], message: `${entry.name} takes no settings: only nylorun-memory does` });
      const tools = new Set<string>();
      for (const [position, tool] of (entry.tools ?? []).entries()) {
        if (tools.has(tool)) ctx.addIssue({ code: "custom", path: [...at, "tools", position], message: `${entry.name}'s tools name ${tool} twice` });
        tools.add(tool);
      }
    }
    for (const { path, name } of undeclaredEngines(plugin.tools, ["tools"]))
      ctx.addIssue({
        code: "custom",
        path,
        message: `Subagent '${name}' declares no engine features (engine): in agent manifest v9 every agent declares the ones it uses, as an agent folder compiles them, so none gets the defaults of agent-folder/1`,
      });
  })
  .meta({ id: "AgentPluginSection" });
export type AgentPluginSection = z.infer<typeof AgentPluginSectionSchema>;
/**
 * `runtime.harness` of agent manifest v9: the harness that runs the loop (`id`), its own settings
 * (`loop`, passed to it each turn; plan, connections and ask are Runtime plugins instead), and the
 * engine settings no plugin holds: `toolSearch`, `programmaticTools` and `outputs`.
 */
export const RuntimeHarnessSchema = z
  .strictObject({
    id: harnessIdField,
    loop: definitionJson
      .optional()
      .superRefine((loop, ctx) => {
        for (const key of Object.keys(loop ?? {}))
          if (PLUGIN_LOOP_KEYS[key] !== undefined)
            ctx.addIssue({
              code: "custom",
              path: [key],
              message: `loop.${key} is the Runtime plugin ${PLUGIN_LOOP_KEYS[key]} in agent manifest v9: list it in plugin.plugins`,
            });
      })
      .meta({ description: "The harness's own settings, passed to it each turn (ours reads compaction); the Runtime never reads them" }),
    toolSearch: z.boolean().optional().meta({ description: "Defer MCP tools behind tool_search when their schemas pass the threshold" }),
    programmaticTools: z.boolean().optional().meta({ description: "Programmatic tool calling: the agent's code calls its MCP tools, from a bash command on a computer (Host feature programmatic-tools)" }),
    outputs: z.boolean().optional().meta({ description: "Retired in protocol 22: read and ignored. Files reach the user with share_file" }),
  })
  .meta({ id: "RuntimeHarness" });
export type RuntimeHarness = z.infer<typeof RuntimeHarnessSchema>;
/**
 * The Runtime Configuration of agent manifest v9 (`runtime`): where the agent runs. The runtime
 * section of agent manifest v8 (`kind` required), with the harness that runs the loop and its
 * settings (`harness`), and the model of each role a session may be opened with (`roles`).
 */
export const RuntimeConfigurationSchema = runtimeSectionObject
  .extend({
    harness: RuntimeHarnessSchema.optional(),
    roles: harnessRolesField,
  })
  .meta({ id: "RuntimeConfiguration" });
export type RuntimeConfiguration = z.infer<typeof RuntimeConfigurationSchema>;
/** Agent manifest v9: `{ manifestSchemaVersion: 9, name, description?, metadata?, plugin, runtime? }`. */
export const AgentManifestV9Schema = z
  .strictObject({
    manifestSchemaVersion: z.literal(AGENT_MANIFEST_V9_SCHEMA_VERSION, {
      error: (issue) => agentManifestVersionIssue(issue.input),
    }),
    name: AgentManifestNameSchema,
    /** At most the Tenant's Runtime limit `manifestDescriptionChars`, checked when it is saved. */
    description: z.string().optional(),
    metadata: definitionJson.optional(),
    plugin: AgentPluginSectionSchema,
    runtime: RuntimeConfigurationSchema.optional(),
  })
  .meta({ id: "AgentManifestV9" });
export type AgentManifestV9 = z.infer<typeof AgentManifestV9Schema>;
/** Why a document is neither agent manifest v8 nor v9, from its `manifestSchemaVersion`. */
function anyVersionError(issue: { code?: string; input?: unknown }): string | undefined {
  if (issue.code !== "invalid_union") return undefined;
  const input = issue.input as { manifestSchemaVersion?: unknown } | undefined;
  return agentManifestVersionIssue(input?.manifestSchemaVersion);
}
/** An agent manifest the Runtime saves: v8, or v9, which it lowers to v8. */
export const AgentManifestSchemaAny = z.discriminatedUnion("manifestSchemaVersion", [AgentManifestV8Schema, AgentManifestV9Schema], {
  error: anyVersionError,
});
export type AgentManifestAny = z.infer<typeof AgentManifestSchemaAny>;
/** Whether an agent manifest is v9. */
export function isAgentManifestV9(manifest: { readonly manifestSchemaVersion: number }): manifest is AgentManifestV9 {
  return manifest.manifestSchemaVersion === AGENT_MANIFEST_V9_SCHEMA_VERSION;
}

/**
 * `PUT /v1/agent-manifests/{name}`: the manifest, whose `name` is the path's: agent manifest v8,
 * or v9 (Host feature `agent-manifest-v9`), which the Runtime lowers to v8 and keeps as saved.
 */
export const PutAgentManifestRequestSchema = z.discriminatedUnion(
  "manifestSchemaVersion",
  [
    AgentManifestV8Schema.extend({ requestId: RequestIdSchema.optional() }).strict(),
    AgentManifestV9Schema.extend({ requestId: RequestIdSchema.optional() }).strict(),
  ],
  { error: anyVersionError },
);
export type PutAgentManifestRequest = z.infer<typeof PutAgentManifestRequestSchema>;
/** Who saved a version: the subject a request acted for, else `application`. */
export const AgentManifestSavedBySchema = z.object({ actor: z.string() }).strict();
/** One version of an agent manifest. */
/**
 * The edit that fixes a diagnostic, when only one edit can (`nylorun check --fix`):
 * `rename_key` renames the key at `line` and `column` of `file` from `from` to `to`, the one known
 * key it is close to; `crlf` makes `file`'s CRLF line ends LF; `move_skill_secrets` moves a
 * `SKILL.md`'s `secrets` to `AGENT.md`'s `skills` block, as `skills: { <skill>: { secrets } }`.
 */
export const AgentFolderFixSchema = z
  .discriminatedUnion("kind", [
    z
      .object({
        kind: z.literal("rename_key"),
        file: z.string(),
        line: z.number().int().positive(),
        column: z.number().int().positive(),
        from: z.string(),
        to: z.string(),
      })
      .strict(),
    z.object({ kind: z.literal("crlf"), file: z.string() }).strict(),
    z.object({ kind: z.literal("move_skill_secrets"), file: z.string(), skill: z.string(), secrets: z.array(z.string()) }).strict(),
  ])
  .meta({ id: "AgentFolderFix" });
export type AgentFolderFix = z.infer<typeof AgentFolderFixSchema>;
/**
 * One problem or remark about an agent folder: an `error` keeps it from compiling.
 * `file` is the path in the folder, with the line and column when known; `pointer` the field in
 * the manifest; `fix` the edit that fixes it, when only one edit can.
 */
export const AgentFolderDiagnosticSchema = z
  .object({
    severity: z.enum(["error", "warning", "info", "note"]),
    code: z.string(),
    message: z.string(),
    file: z.string().optional(),
    line: z.number().int().positive().optional(),
    column: z.number().int().positive().optional(),
    pointer: z.string().optional(),
    fix: AgentFolderFixSchema.optional(),
  })
  .strict()
  .meta({ id: "AgentFolderDiagnostic" });
export type AgentFolderDiagnostic = z.infer<typeof AgentFolderDiagnosticSchema>;
/** The folder a version was compiled from: the compiler that built it, and its size. */
export const AgentManifestSourceSummarySchema = z
  .object({
    /** The compiler format, such as `agent-folder/1`. */
    compiler: z.string(),
    files: z.number().int().nonnegative(),
    bytes: z.number().int().nonnegative(),
  })
  .strict();
export type AgentManifestSourceSummary = z.infer<typeof AgentManifestSourceSummarySchema>;
export const AgentManifestViewSchema = z
  .object({
    name: z.string(),
    version: z.number().int().positive(),
    /** The hash of `manifest` (of `document`, when there is one): equal manifests have equal hashes. */
    hash: z.string(),
    manifest: AgentManifestV8Schema,
    savedBy: AgentManifestSavedBySchema,
    createdAt: z.string(),
    /** How many Agents were made from this version. */
    agents: z.number().int().nonnegative(),
    /** The folder it was compiled from; absent for a version saved as JSON. */
    source: AgentManifestSourceSummarySchema.optional(),
    /**
     * The manifest as it was saved, when that was agent manifest v9 (a v9 document, or an agent
     * plugin folder): `manifest` is then the agent manifest v8 the Runtime lowered it to and runs,
     * and `hash` is this document's.
     */
    document: AgentManifestV9Schema.optional(),
  })
  .strict();
/** One file of an agent folder: its path, size and SHA-256 (lowercase hex). */
export const AgentFolderEntrySchema = z
  .object({
    path: z.string().min(1).max(1024),
    size: z.number().int().nonnegative(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/, { message: "sha256 is 64 lowercase hex digits" }),
    contentType: z.string().optional(),
    mode: z.number().int().nonnegative().max(0o7777).optional(),
  })
  .strict();
export type AgentFolderEntry = z.infer<typeof AgentFolderEntrySchema>;
/** The media type of an agent folder sent by hash to `PUT /v1/agent-manifests/{name}`. */
export const AGENT_FOLDER_MEDIA_TYPE = "application/vnd.nylorun.folder+json";
/**
 * `PUT /v1/agent-manifests/{name}` with `Content-Type: application/vnd.nylorun.folder+json`
 *: an agent folder by hash, each file uploaded first with `PUT /v1/definition-files/sha256:<hex>`.
 */
export const PutAgentFolderRequestSchema = z
  .object({
    requestId: RequestIdSchema.optional(),
    format: z.literal("nylorun.folder.v2"),
    entries: z.array(AgentFolderEntrySchema),
  })
  .strict();
export type PutAgentFolderRequest = z.infer<typeof PutAgentFolderRequestSchema>;
/** One file of a version's source: its path, size and SHA-256 (lowercase hex). */
const AgentManifestSourceEntrySchema = z
  .object({ path: z.string(), size: z.number().int().nonnegative(), sha256: z.string() })
  .strict();
/** `GET /v1/agent-manifests/{name}/versions/{v}/source`: the folder a version was compiled from. */
export const AgentManifestSourceSchema = z
  .object({
    name: z.string(),
    version: z.number().int().positive(),
    compiler: z.string(),
    files: z.number().int().nonnegative(),
    bytes: z.number().int().nonnegative(),
    /** Every file, sorted by path. */
    entries: z.array(AgentManifestSourceEntrySchema),
  })
  .strict();
export type AgentManifestSource = z.infer<typeof AgentManifestSourceSchema>;
/**
 * `GET /v1/agent-manifests/{name}/source/diff?from=&to=`: what changed between two
 * versions' sources, by path and SHA-256. Each list is sorted by path; `unchanged` counts the
 * files both hold with the same bytes.
 */
export const AgentManifestSourceDiffSchema = z
  .object({
    name: z.string(),
    from: z.number().int().positive(),
    to: z.number().int().positive(),
    /** Files only `to` holds. */
    added: z.array(AgentManifestSourceEntrySchema),
    /** Files only `from` holds. */
    removed: z.array(AgentManifestSourceEntrySchema),
    /** Files both hold with other bytes: each as `from` held it and as `to` does. */
    changed: z.array(
      z
        .object({
          path: z.string(),
          from: z.object({ size: z.number().int().nonnegative(), sha256: z.string() }).strict(),
          to: z.object({ size: z.number().int().nonnegative(), sha256: z.string() }).strict(),
        })
        .strict(),
    ),
    unchanged: z.number().int().nonnegative(),
  })
  .strict();
export type AgentManifestSourceDiff = z.infer<typeof AgentManifestSourceDiffSchema>;
export type AgentManifestView = z.infer<typeof AgentManifestViewSchema>;
/** `GET /v1/agent-manifests`: each manifest's latest version, by name. */
export const ListAgentManifestsResponseSchema = z
  .object({ manifests: z.array(AgentManifestViewSchema) })
  .strict();
export type ListAgentManifestsResponse = z.infer<typeof ListAgentManifestsResponseSchema>;
/** `GET /v1/agent-manifests/{name}/versions`: every version, newest first. */
export const AgentManifestVersionsSchema = z
  .object({
    name: z.string(),
    latest: z.number().int().positive(),
    versions: z.array(
      z
        .object({
          version: z.number().int().positive(),
          hash: z.string(),
          savedBy: AgentManifestSavedBySchema,
          createdAt: z.string(),
          agents: z.number().int().nonnegative(),
        })
        .strict(),
    ),
  })
  .strict();
export type AgentManifestVersions = z.infer<typeof AgentManifestVersionsSchema>;
/** Something a save would do that the saver should know: never a refusal. */
export const AgentManifestWarningSchema = z
  .object({ code: z.string(), message: z.string() })
  .strict();
export type AgentManifestWarning = z.infer<typeof AgentManifestWarningSchema>;
/** One field a save changes, by its section and its path in it. */
export const AgentManifestChangeSchema = z
  .object({
    /** `harness`, `runtime`, or `manifest` for the top-level fields. */
    section: z.enum(["manifest", "harness", "runtime"]),
    path: z.string(),
    op: z.enum(["add", "remove", "replace"]),
    from: z.unknown().optional(),
    to: z.unknown().optional(),
  })
  .strict();
export type AgentManifestChange = z.infer<typeof AgentManifestChangeSchema>;
/**
 * `PUT /v1/agent-manifests/{name}?dryRun=true`: what saving it would do, with nothing saved.
 * `errors` lists every reason the Runtime would refuse it: the gaps between its sections, the
 * Tenant's limits, its files; a save with errors is refused. A save moves every Agent that tracks
 * the manifest: `moves` counts them by when the new version applies. `behind` counts
 * the Agents that stay on an older version: pinned ones, and tracking ones it cannot move.
 */
export const AgentManifestPlanSchema = z
  .object({
    name: z.string(),
    /** The latest version now, or `null` for a new manifest. */
    from: z.number().int().positive().nullable(),
    /** The version a save would answer: `from` when nothing changed. */
    to: z.number().int().positive(),
    unchanged: z.boolean(),
    changes: z.array(AgentManifestChangeSchema),
    warnings: z.array(AgentManifestWarningSchema),
    errors: z.array(z.string()),
    behind: z.number().int().nonnegative(),
    /** The tracking Agents a save moves: at once, at their pod's next start, once their secrets are set. */
    moves: z
      .object({
        now: z.number().int().nonnegative(),
        nextStart: z.number().int().nonnegative(),
        secrets: z.number().int().nonnegative(),
      })
      .strict(),
    /** An agent folder's, or an agent manifest v9's: the agent manifest v8 it compiles or lowers to. */
    manifest: AgentManifestV8Schema.optional(),
    /** An agent manifest v9's, or an agent plugin folder's: the document the version would keep as saved. */
    document: AgentManifestV9Schema.optional(),
    /** An agent folder's only: what the compiler noted, none of them errors. */
    diagnostics: z.array(AgentFolderDiagnosticSchema).optional(),
    /** An agent folder's only: the compiler format, such as `agent-folder/1`. */
    compiler: z.string().optional(),
  })
  .strict();
export type AgentManifestPlan = z.infer<typeof AgentManifestPlanSchema>;
/** `PUT /v1/agent-manifests/{name}`: the version saved (or the latest, unchanged). */
export const SaveAgentManifestResponseSchema = z
  .object({
    manifest: AgentManifestViewSchema,
    unchanged: z.boolean(),
    warnings: z.array(AgentManifestWarningSchema),
    /** An agent folder's only: what the compiler noted, none of them errors. */
    diagnostics: z.array(AgentFolderDiagnosticSchema).optional(),
  })
  .strict();
export type SaveAgentManifestResponse = z.infer<typeof SaveAgentManifestResponseSchema>;
export const DeleteAgentManifestResponseSchema = z
  .object({ name: z.string(), deleted: z.boolean() })
  .strict();
export type DeleteAgentManifestResponse = z.infer<typeof DeleteAgentManifestResponseSchema>;
/**
 * What a model may read (protocol 12): `text` always; `image`, `pdf`, `office` (Word, Excel,
 * PowerPoint), `audio` and `video` when its catalog entry or the operator says so. In this order.
 */
export const MODEL_INPUTS = ["text", "image", "pdf", "office", "audio", "video"] as const;
export const ModelInputSchema = z.enum(MODEL_INPUTS);
export type ModelInput = z.infer<typeof ModelInputSchema>;
/**
 * The defaults of a custom endpoint's `contextWindow` and `maxTokens` settings (and the window
 * assumed for a model the Runtime knows nothing of): small, since an early compaction beats a
 * failed call.
 */
export const CUSTOM_MODEL_SETTING_DEFAULTS = Object.freeze({ contextWindow: 32_768, maxTokens: 8_192 });
/**
 * Where a custom endpoint's per-call header takes its value from the call (#493): one of the
 * calling session's metadata values (`key`, such as `org`), the session's id, or its owner when
 * it is a person. A subagent's call reads the session that owns its sandbox. A call whose source
 * has no value sends no header. Settings saved before protocol 21 named the session's sandbox
 * `agent` (`agent.label`, `agent.id`): they read as `session.metadata` and `session.id`.
 */
export const ModelCallHeaderSourceSchema = z.preprocess(
  (value) => {
    if (!value || typeof value !== "object") return value;
    const from = (value as { from?: unknown }).from;
    if (from === "agent.label") return { ...value, from: "session.metadata" };
    if (from === "agent.id") return { ...value, from: "session.id" };
    return value;
  },
  z.discriminatedUnion("from", [
    z.object({ from: z.literal("session.metadata"), key: z.string().min(1) }).strict(),
    z.object({ from: z.literal("session.id") }).strict(),
    z.object({ from: z.literal("session.owner") }).strict(),
  ]),
);
export type ModelCallHeaderSource = z.infer<typeof ModelCallHeaderSourceSchema>;
/**
 * What the Runtime cannot learn from a custom OpenAI-compatible endpoint:
 * its context window and output limit (default `CUSTOM_MODEL_SETTING_DEFAULTS`), whether it
 * reasons, what it reads (`inputs`; default text only) and pi-ai `compat` settings
 * (`thinkingFormat`, `thinkingTokenBudgetField`, `chatTemplateKwargs`, …). `headers` are sent on
 * every call and `callHeaders` resolved per call from the calling session, for a gateway that
 * attributes or budgets each call (#493): they are settings, never secrets, and read back as such,
 * so neither may set `authorization`.
 */
export const CustomModelSettingsSchema = z
  .object({
    contextWindow: z.number().int().min(1).optional(),
    maxTokens: z.number().int().min(1).optional(),
    reasoning: z.boolean().optional(),
    inputs: z.array(ModelInputSchema).optional(),
    compat: z.record(z.string(), z.unknown()).optional(),
    headers: z.record(CredentialHeaderNameSchema, CredentialHeaderValueSchema).optional(),
    callHeaders: z.record(CredentialHeaderNameSchema, ModelCallHeaderSourceSchema).optional(),
  })
  .strict();
export type CustomModelSettings = z.infer<typeof CustomModelSettingsSchema>;
/**
 * How the Runtime authenticates to the model: a stored key, a stored OAuth grant, (a custom
 * endpoint only) the Runtime's workload token, read from `NYLORUN_WORKLOAD_TOKEN_FILE` on every
 * call and never stored (#496), (`google-vertex` only, Host feature `model-host-identity`) the
 * Host's own identity: Google's Application Default Credentials, found at each call and never
 * stored, on a Host whose operator lends it with `NYLORUN_MODEL_HOST_IDENTITY`, or (Host feature
 * `session-credentials`) `provider`: a key asked of the Host's credential provider for the
 * session at each call and never stored, on a Host that asks it for sessions' credentials
 * (`NYLORUN_CREDENTIAL_PROVIDER_SESSIONS=on`).
 */
export const HOST_MODEL_AUTH_TYPES = ["api_key", "oauth", "workload", "host_identity", "provider"] as const;
export type HostModelAuthType = (typeof HOST_MODEL_AUTH_TYPES)[number];
export const PutHostModelRequestSchema = z
  .object({
    ...vaultWriteBase,
    provider: z.string().min(1),
    model: z.string().min(1),
    baseUrl: z.string().min(1).optional(),
    settings: CustomModelSettingsSchema.optional(),
    auth: z.discriminatedUnion("type", [
      z
        .object({
          type: z.literal("api_key"),
          key: z.string().min(1),
          env: z.record(z.string(), z.string()).optional(),
        })
        .strict(),
      z
        .object({
          type: z.literal("oauth"),
          refresh: z.string().min(1),
          access: z.string().min(1),
          expires: z.number(),
        })
        .passthrough(),
      z.object({ type: z.literal("workload") }).strict(),
      z
        .object({
          type: z.literal("host_identity"),
          /** The Google Cloud project the calls go to and bill. */
          project: z.string().regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/, "a Google Cloud project id"),
          /** Where they run: a region such as `us-central1`, or `global`. */
          location: z.string().regex(/^[a-z][a-z0-9-]*$/, "a Google Cloud location"),
        })
        .strict(),
      z.object({ type: z.literal("provider") }).strict(),
    ]),
  })
  .strict();
export type PutHostModelRequest = z.infer<typeof PutHostModelRequestSchema>;
export type HostModelView =
  | { readonly configured: false }
  | {
      readonly configured: true;
      readonly provider: string;
      readonly model: string;
      readonly authType: HostModelAuthType;
      readonly baseUrl?: string;
      readonly settings?: CustomModelSettings;
    };
export const SelectHostModelRequestSchema = z
  .object({
    ...vaultWriteBase,
    provider: z.string().min(1),
    model: z.string().min(1),
    baseUrl: z.string().min(1).optional(),
  })
  .strict();
export type SelectHostModelRequest = z.infer<
  typeof SelectHostModelRequestSchema
>;
export type HostModelProviderInfo = z.infer<typeof HostModelProviderInfoSchema>;
export const ENVIRONMENT_SECRET_TYPES = [
  "bearer",
  "headers",
  "workload",
  "environment_secret",
  "environment_variable",
] as const;
/**
 * One credential of an Environment's vault, never its value: what it is bound to (the server
 * `url` for `bearer` and `headers`; the hosts and header for `environment_secret`).
 */
export const AgentSecretViewSchema = z
  .object({
    name: z.string(),
    type: z.enum(ENVIRONMENT_SECRET_TYPES),
    binding: z
      .object({
        url: z.string().optional(),
        allowedHosts: z.array(z.string()).optional(),
        inject: EnvironmentSecretInjectSchema.optional(),
      })
      .strict(),
    /** A `headers` credential's header names (lower case), never their values. */
    headerNames: z.array(z.string()).optional(),
    /**
     * Where its requests go: the secret's own `via`, else its slot's (Host feature
     * `secret-routing`). Absent: to its `url`.
     */
    via: z.string().optional(),
    /**
     * How the gateway at `via` prefixes tool names (Host feature `gateway-credentials`): its
     * slot's, else the secret's; only with a `via`.
     */
    toolPrefix: z.string().optional(),
    identity: CredentialIdentitySchema.optional(),
    createdAt: z.string(),
    rotatedAt: z.string().optional(),
  })
  .strict();
export type AgentSecretView = z.infer<typeof AgentSecretViewSchema>;
export const ListAgentSecretsResponseSchema = z
  .object({ secrets: z.array(AgentSecretViewSchema) })
  .strict();
export type ListAgentSecretsResponse = z.infer<typeof ListAgentSecretsResponseSchema>;
/** The MCP transports a preview speaks: a manifest's remote server types. */
export const MCP_PREVIEW_TYPES = ["streamable-http", "sse"] as const;
/**
 * `POST /v1/tenant/mcp/preview`: what a remote MCP server offers, before an agent
 * names it. The Runtime connects with the credential for `url` among session `session`'s
 * secrets (none without one), lists the tools and closes the connection; it never calls a
 * tool.
 */
export const McpPreviewRequestSchema = z
  .object({
    requestId: RequestIdSchema.optional(),
    /** The server's URL, as a manifest would name it: an absolute `http` or `https` URL. */
    url: z.string().min(1).superRefine((value, ctx) => {
      let url: URL;
      try {
        url = new URL(value);
      } catch {
        ctx.addIssue({ code: "custom", message: "url must be an absolute URL" });
        return;
      }
      if (url.protocol !== "https:" && url.protocol !== "http:")
        ctx.addIssue({ code: "custom", message: "url must be http or https" });
      if (url.username || url.password)
        ctx.addIssue({ code: "custom", message: "url may not carry userinfo" });
    }),
    /** The transport, as a manifest declares it. Default `streamable-http`. */
    type: z.enum(MCP_PREVIEW_TYPES).optional(),
    /**
     * The server name the agent will use: it prefixes the tools' model names. Default: the URL
     * host's name before its top-level domain (`linear` for `mcp.linear.app`).
     */
    name: modelFacingName("MCP server").optional(),
    /** The session whose secret for `url` to send. Default: none is sent. */
    session: z.string().min(1).optional(),
  })
  .strict();
export type McpPreviewRequest = z.infer<typeof McpPreviewRequestSchema>;
/** One tool a preview found. */
export const McpPreviewToolSchema = z
  .object({
    /** The server's own name for the tool. */
    serverToolName: z.string(),
    /**
     * What the model would call it as Nylorun's engine names MCP tools; absent when the
     * engine leaves the tool out (its input schema is not one it can use). A harness of your own
     * names tools itself.
     */
    modelName: z.string().optional(),
    description: z.string().optional(),
    /** The server's annotations of the tool (`readOnlyHint`, `destructiveHint`, `title`, …). */
    annotations: z.record(z.string(), z.unknown()).optional(),
    /** The size of the tool's input schema as JSON: what it costs the model's context. */
    schemaBytes: z.number().int().nonnegative(),
  })
  .strict();
export type McpPreviewTool = z.infer<typeof McpPreviewToolSchema>;
/**
 * A preview. A server that answered `401` is `authRequired`, with its RFC 9728
 * protected-resource metadata when it publishes any: it needs a person's sign-in or a key the
 * Environment's vault does not hold, so reach it with a key or through a gateway (`via`).
 */
export const McpPreviewSchema = z
  .object({
    /** The server name the model names were made with. */
    name: z.string(),
    url: z.string(),
    type: z.enum(MCP_PREVIEW_TYPES),
    /** True when a credential of the Environment's vault was sent. */
    credentialSent: z.boolean(),
    /** The server's `initialize` answer: its name, version and title. */
    serverInfo: z.record(z.string(), z.unknown()).optional(),
    /** The server's instructions from `initialize`. */
    instructions: z.string().optional(),
    tools: z.array(McpPreviewToolSchema),
    /** Tools Nylorun's engine names otherwise than `server__tool`. */
    renamed: z.array(z.object({ serverToolName: z.string(), name: z.string() }).strict()),
    authRequired: z
      .object({
        /** Where the server's protected-resource metadata was read from. */
        resourceMetadataUrl: z.string().optional(),
        /** The metadata (RFC 9728): `resource`, `authorization_servers`, `scopes_supported`, … */
        resourceMetadata: z.record(z.string(), z.unknown()).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type McpPreview = z.infer<typeof McpPreviewSchema>;
/** A credential coverage names: the session whose secrets hold it, and its name, never its value. */
export const CoverageCredentialSchema = z
  .object({
    session: z.string(),
    /** The secret's name among the session's secrets. */
    name: z.string(),
    /** Where the credential sends the requests instead of the URL (a gateway). */
    via: z.string().optional(),
  })
  .strict();
export type CoverageCredential = z.infer<typeof CoverageCredentialSchema>;
/**
 * What a session would send for one URL an agent declares:
 * - `covered`: the session's secrets hold a credential for it (`credential`);
 * - `missing`: it holds none: an MCP server is called without a credential (a public server
 *   needs none).
 */
export const COVERAGE_STATUSES = ["covered", "missing"] as const;
export type CoverageStatus = (typeof COVERAGE_STATUSES)[number];
/**
 * One remote MCP server credential an agent declares. `kind` `http`, an HTTP tool's, is no longer
 * listed (HTTP tools are no longer supported); the schema keeps it for older answers.
 */
export const CredentialCoverageEntrySchema = z
  .object({
    kind: z.enum(["mcp", "http"]),
    /** The agent that declares it: absent for the agent itself, else a subagent or a flow's agent. */
    agentId: z.string().optional(),
    /** A flow's HTTP stage or HTTP verifier: its stage key. */
    stage: z.string().optional(),
    /** The MCP server's name, or the HTTP tool's (or stage's) name. */
    name: z.string(),
    /** The server's name, or the HTTP tool's `credential`. */
    serverName: z.string(),
    /** The URL a credential must be bound to, as the vault compares it. */
    url: z.string(),
    /** True when the call fails without a credential (an HTTP tool's `credential`). */
    required: z.boolean(),
    status: z.enum(COVERAGE_STATUSES),
    /** The credential the session would send, when `covered`. */
    credential: CoverageCredentialSchema.optional(),
    /** What the session would do, in a sentence. */
    message: z.string(),
  })
  .strict();
export type CredentialCoverageEntry = z.infer<typeof CredentialCoverageEntrySchema>;
const commandBase = {
  requestId: RequestIdSchema,
  idempotencyKey: IdempotencyKeySchema,
};
/**
 * What a message to a busy session does (protocol 17): `queue` waits for the running turn to
 * end and starts the next one; `reject` is refused with `409 session_busy`. A protocol 17 client's
 * default is `queue`, a protocol 16 client's `reject`. `steer` (Host feature `steer`) joins
 * the running turn before its next step, when our engine runs it; a workflow session queues it,
 * and one the turn doesn't take starts the next turn like a queued message.
 */
export const MessageDeliverySchema = z.enum(["queue", "reject", "steer"]);
export type MessageDelivery = z.infer<typeof MessageDeliverySchema>;
/**
 * A message's `removeTools` (Host feature `remove-tools`): the tools its turn may not use, by
 * name. In the root agent and each agent it uses as a tool, a name removes the declared tool of
 * that name (an agent used as a tool included), `<server>__<tool>` disables an MCP server's tool
 * (the server's name and the tool's own name on it), `<server>` every tool of that server, and a
 * Runtime plugin's tool is named `nylorun__<tool>` or by its own name (`memory`). Applied to the version the turn runs, after a turn's first segment re-pins the session to its
 * Agent's version; names that version does not have are ignored. Any caller may send it: it
 * only narrows.
 */
export const RemoveToolsSchema = z.array(z.string().min(1).max(256)).max(256);
/** The most context items one message carries. */
export const MESSAGE_CONTEXT_MAX_ITEMS = 16;
/** The most bytes a message's context items take, as JSON. */
export const MESSAGE_CONTEXT_MAX_BYTES = 16 * 1024;
/**
 * A message's `context` (Host feature `message-context`): facts for its own turn only,
 * such as the time or who the agent is today. Our engine puts them in the `<runtime-context>` block
 * of every model call of that turn, after the history; later turns leave them out. The
 * `message.user` event keeps them.
 */
export const MessageContextSchema = z
  .array(
    z
      .object({
        type: z.string().min(1).max(64).optional(),
        value: jsonValue,
      })
      .strict(),
  )
  .min(1)
  .max(MESSAGE_CONTEXT_MAX_ITEMS)
  .refine((items) => new TextEncoder().encode(JSON.stringify(items)).length <= MESSAGE_CONTEXT_MAX_BYTES, {
    message: `A message's context takes at most ${MESSAGE_CONTEXT_MAX_BYTES} bytes as JSON`,
  });
export type MessageContextItem = z.infer<typeof MessageContextSchema>[number];
const messageBase = {
  ...commandBase,
  type: z.literal("message"),
  /**
   * Optional turn manifest (Loop patch): a variant of the version the turn runs. Validated
   * against the session's pin when the message is accepted, and again against the Agent's
   * version when the turn's first segment re-pins the session to it; one that is no variant of
   * that version keeps the turn on the version it pinned (`turn.version_kept`).
   */
  manifest: AgentManifestSchema.optional(),
  removeTools: RemoveToolsSchema.optional(),
  delivery: MessageDeliverySchema.optional(),
  context: MessageContextSchema.optional(),
  /**
   * The skill a person starts with this message (Host feature `person-started-skills`): one of the
   * root agent's skills, by name, offered to the model for this turn even when only a person may
   * start it (`disableModelInvocation`). A name the session's agent doesn't hold is
   * `400 unknown_skill`. A message naming a skill waits for its own turn: it never steers.
   */
  skill: z.string().min(1).max(64).optional(),
};
/**
 * One part of a user message (protocol 6): text, or a file by artifact id. A file part without
 * `version` means the artifact's latest version when the message is accepted; the Runtime pins
 * it then. The model reads an image as an image, a text file as text, and refuses other files.
 */
export const MessagePartSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string().min(1) }).strict(),
  z
    .object({
      type: z.literal("file"),
      artifactId: z.string().min(1),
      version: z.number().int().positive().optional(),
    })
    .strict(),
]);
export type MessagePart = z.infer<typeof MessagePartSchema>;
/**
 * Exactly one of `content`, `data` or `parts` (protocol 6). Optional `manifest` for per-turn
 * agent patches.
 */
export const MessageEventBodySchema = z.union([
  z
    .object({
      ...messageBase,
      content: z.string().min(1),
    })
    .strict(),
  z
    .object({
      ...messageBase,
      data: jsonValue,
    })
    .strict(),
  z
    .object({
      ...messageBase,
      /** At most the Tenant's Runtime limit `messageParts`, checked when the message is accepted. */
      parts: z.array(MessagePartSchema).min(1),
    })
    .strict(),
]);
/** What one effect came to: its value, and the agent state it changes. */
export const EffectOutcomeSchema = z
  .object({
    value: z.unknown(),
    statePatch: jsonObject.optional(),
  })
  .strict();
export type EffectOutcome = z.infer<typeof EffectOutcomeSchema>;
export const SessionCommandSchema = z.union([
  MessageEventBodySchema,
  z
    .object({
      ...commandBase,
      type: z.literal("approve"),
      interactionId: z.string().min(1),
      approved: z.boolean(),
    })
    .strict(),
  z
    .object({
      ...commandBase,
      type: z.literal("respond"),
      interactionId: z.string().min(1),
      value: z.unknown(),
    })
    .strict(),
  z
    .object({
      ...commandBase,
      type: z.literal("cancel"),
      reason: z.string().optional(),
    })
    .strict(),
]);
export const SessionEventBodySchema = SessionCommandSchema;
export type SessionCommand = z.infer<typeof SessionCommandSchema>;
export type SessionEventBody = SessionCommand;
export type MessageEventBody = z.infer<typeof MessageEventBodySchema>;
/** The envelope every session event carries (`nylorun.event/2`). */
export const EVENT_SCHEMA = "nylorun.event/2";
/**
 * Who wrote an event: the writer says so, not the event's type. `client` is a
 * command over the Runtime API (its `principal` says who sent it), `core` is core's own logic
 * (settle, sweeps, the flow host, exports, the tools core serves), `harness` is what a harness
 * reported (`source.id` is its harness id, `runId` its run), and the gates are themselves.
 * `loop` and `api` are what older events say.
 */
export const EventSourceKindSchema = z.enum([
  "client",
  "core",
  "model-gate",
  "tool-gate",
  "egress-gate",
  "sandboxes",
  "edge",
  "init",
  "controller",
  "loop",
  "supervisor",
  "harness",
  "evidence",
  "operator",
  "human",
  "api",
]);
export type EventSourceKind = z.infer<typeof EventSourceKindSchema>;
/**
 * Whose account an event is: the agent's or the Runtime's. A session's events have one each
 * (`EVENT_CATALOG`); every event on an Agent's stream (`AGENT_EVENT_TYPES`) is the Runtime's.
 */
export const EVENT_LAYERS = ["agent", "runtime"] as const;
export type EventLayer = (typeof EVENT_LAYERS)[number];
/**
 * How far an event can be trusted, by who could forge it. `observed`: the Runtime saw it itself
 * (commands, the tools core serves, gate records, core's settle). `claimed`: a harness reported
 * it (an assistant message, a tool result it ran, its turn's end), so it is the harness's claim;
 * the Model Gate's usage row is the measured record of the same model call.
 */
export const EvidenceClassSchema = z.enum([
  "observed",
  "measured",
  "attested",
  "claimed",
  "asserted",
]);
export type EvidenceClass = z.infer<typeof EvidenceClassSchema>;
/** A command's sender: from the request's credential, never from its body. */
export const EventPrincipalSchema = z
  .object({
    /** `trigger`: core, for an Agent's trigger; its id is the trigger's. */
    kind: z.enum(["application", "subject", "flow-host", "core", "trigger"]),
    id: z.string(),
  })
  .strict();
export type EventPrincipal = z.infer<typeof EventPrincipalSchema>;

/**
 * Who wrote an event, as its writer says. Absent, core wrote it and saw it (`core`,
 * `observed`).
 */
export interface EventWriter {
  readonly source: { readonly kind: EventSourceKind; readonly id: string };
  readonly evidence?: EvidenceClass;
  /** The run the event was written in. */
  readonly runId?: string;
  readonly principal?: EventPrincipal;
}

/**
 * The envelope fields. Not strict: a client strips fields it does not know, so the envelope
 * can grow without a protocol bump.
 */
const eventEnvelope = {
  schema: z.literal(EVENT_SCHEMA),
  eventId: z.string(),
  tenantId: z.string().min(1),
  sessionId: z.string(),
  /** The run the event belongs to; null until runs exist. */
  runId: z.string().nullable(),
  turnId: z.string().nullable(),
  /** The session's restore incarnation; 0 until restores exist. */
  incarnation: z.number().int().nonnegative(),
  /** The session's ownership epoch when the event was written. */
  epoch: z.number().int().nonnegative(),
  /** Position in the session's log, from 0, in commit order. */
  seq: z.number().int().nonnegative(),
  /** `base64url(sessionId:seq)`: resume from here with `Last-Event-ID` or `?cursor=`. */
  cursor: z.string(),
  /** When the event was written (ISO 8601). */
  time: z.string(),
  /** The version of the event type's payload schema. */
  schemaVersion: z.number().int().positive(),
  source: z.object({ kind: EventSourceKindSchema, id: z.string() }),
  evidence: EvidenceClassSchema,
  /** Who sent a command (`command.*`, a cancel's `turn.cancelled`), from its credential. */
  principal: EventPrincipalSchema.optional(),
  trace: z
    .object({
      traceId: z.string(),
      spanId: z.string(),
      parentSpanId: z.string().optional(),
    })
    .optional(),
  visibility: z.enum(["public", "internal", "restricted"]),
  retention: z.enum(["full", "metadata"]),
};
/**
 * Any session event: the envelope with an open `type` and `payload`. Clients read an event of
 * a type they do not know as this; `SessionEventSchema` types the known ones.
 */
export const LiveEventSchema = z.object({
  ...eventEnvelope,
  type: z.string().min(1),
  payload: z.unknown(),
});
/** Any session event (`SessionEvent` when its type is known). */
export type LiveEvent = z.infer<typeof LiveEventSchema>;
export const AcceptedResponseSchema = z.object({
  status: z.literal("accepted"),
  turnId: z.string().nullable(),
  cursor: z.string().nullable(),
  requestId: z.string(),
});
export type AcceptedResponse = z.infer<typeof AcceptedResponseSchema>;
/**
 * A message the session queued because a turn runs or waits (protocol 17): it starts the next
 * turn when this one ends. `position` counts from 1, the first to go. `delivery` is what applied
 *: `steer` when the running turn takes it before a step, `queue` otherwise; a Host without
 * the feature `steer` leaves it out.
 */
export const QueuedResponseSchema = z.object({
  status: z.literal("queued"),
  queuedMessageId: z.string(),
  position: z.number().int().positive(),
  delivery: z.enum(["queue", "steer"]).optional(),
  cursor: z.string().nullable(),
  requestId: z.string(),
});
export type QueuedResponse = z.infer<typeof QueuedResponseSchema>;
/** What a session command answers: accepted, or, for a message, queued. */
export const CommandResponseSchema = z.union([AcceptedResponseSchema, QueuedResponseSchema]);
export type CommandResponse = z.infer<typeof CommandResponseSchema>;
export const RejectedResponseSchema = z.object({
  status: z.literal("rejected"),
  code: z.enum(ERROR_CODES),
  message: z.string(),
  details: z.unknown().optional(),
  /** What to do about it, for a person: a command, a field to change or a request to make. */
  fix: z.string().optional(),
  /** A page that explains the refusal (a URL). */
  docs: z.string().optional(),
  activeTurnId: z.string().optional(),
  requestId: z.string().optional(),
});
export type RejectedResponse = z.infer<typeof RejectedResponseSchema>;
/** The agent a call belongs to. Set on work for an agent used as a tool; absent for the root. */
export const AgentRefSchema = z
  .object({
    id: z.string().min(1),
    path: z.string().min(1),
    delegationId: z.string().min(1).optional(),
  })
  .strict();

/**
 * Transcript events (Host feature `transcript-events`): the log entries a chat UI
 * renders. They are part of the event catalog (`EVENT_CATALOG`); `parseTranscriptEvent`
 * types the ones a client reads. Objects pass unknown fields through, so a newer
 * Host can add fields without breaking older clients.
 */
const eventAgent = { agent: AgentRefSchema.passthrough().optional() };
const toolIds = {
  /** The model's tool call id; a call from code: the command's, then `/c<seq>`. */
  callId: z.string().min(1),
  /** The harness invocation of the call; interactions refer to it. */
  invocationId: z.string().min(1),
};
/**
 * Who made a tool call other than the model (Host feature `programmatic-tools`): the code a
 * `bash` command ran (`kind: "code"`), named by that command's call id. Absent: the model.
 */
const toolCaller = {
  caller: z
    .object({ kind: z.literal("code"), callId: z.string().min(1) })
    .passthrough()
    .optional(),
};
/**
 * When a gate served a call: its own start and end, as it measured them. Absent when no
 * gate measured the call (a fixture model, a sandbox or core-served tool, a call refused before
 * it was sent).
 */
export const GateTimesSchema = z
  .object({ startedAt: z.string(), endedAt: z.string() })
  .passthrough();
/**
 * What the Model Gate's meter recorded for a model call, from the usage ledger: the
 * tokens and cost the Runtime counts, beside the `usage` the harness reported. `cachedTokens`
 * and `costUsd` are absent when zero.
 */
export const MeteredUsageSchema = z
  .object({
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    totalTokens: z.number().int().nonnegative(),
    cachedTokens: z.number().int().nonnegative().optional(),
    costUsd: z.number().nonnegative().optional(),
  })
  .passthrough();
/**
 * One retry of a model call: the attempt it started, the first counted as 1,
 * the delay waited before it, and the error that ended the attempt before it, as the provider or
 * its SDK worded it, cut to 300 characters.
 */
export const ModelRetrySchema = z
  .object({
    attempt: z.number().int().min(2),
    delayMs: z.number().int().nonnegative(),
    error: z.string(),
  })
  .passthrough();
export type ModelRetry = z.infer<typeof ModelRetrySchema>;
/**
 * The timing of a model call's outcome, on `message.assistant`, `model.failed` and
 * `context.compacted`. `durationMs` is the journal's window, from the intent to the outcome;
 * `gate`, `firstTokenMs` and `meteredUsage` are the meter's, absent when no gate metered the
 * call. `attempts` and `retries` are the gate's: how many times it called the provider, and why
 * it called again; absent from a call a Runtime before 0.50 served.
 */
const modelOutcomeFacts = {
  /** The model call's effect id. */
  effectId: z.string().min(1).optional(),
  /** From the intent to the outcome, as the journal saw them. */
  durationMs: z.number().int().nonnegative().optional(),
  gate: GateTimesSchema.optional(),
  /** From the gate's start of the call to the provider's first stream event. */
  firstTokenMs: z.number().int().nonnegative().optional(),
  meteredUsage: MeteredUsageSchema.optional(),
  /** The provider calls the gate made for this one, the first included: more than 1 after a retry. */
  attempts: z.number().int().positive().optional(),
  /** Each retry, in order; absent when the first attempt was the last. */
  retries: z.array(ModelRetrySchema).optional(),
};
/**
 * `message.assistant`: one completed model step. `invocationId` is the model call's.
 * `model`, `finishReason` and `usage` are present when the provider reported them. A step that
 * said nothing (no text, no tool calls, as a structured answer) has `text: ""` and no tool
 * calls: it is in the log for its timing, and is never a message (`isEmptyAssistantMessage`).
 */
export const AssistantMessagePayloadSchema = z
  .object({
    invocationId: z.string().min(1),
    text: z.string(),
    model: z
      .object({ provider: z.string(), model: z.string() })
      .passthrough()
      .optional(),
    finishReason: z.string().optional(),
    usage: z.record(z.string(), z.number()).optional(),
    toolCalls: z.array(
      z
        .object({
          callId: z.string().min(1),
          name: z.string().min(1),
          input: z.unknown(),
        })
        .passthrough()
    ),
    ...modelOutcomeFacts,
    ...eventAgent,
  })
  .passthrough();
/** True when a `message.assistant` said nothing: no text and no tool calls. */
export function isEmptyAssistantMessage(payload: {
  readonly text?: unknown;
  readonly toolCalls?: readonly unknown[];
}): boolean {
  return (
    (typeof payload.text !== "string" || payload.text === "") &&
    (payload.toolCalls?.length ?? 0) === 0
  );
}
/**
 * `model.failed`: a model call that failed in a known way. The turn
 * then fails with `model.<code>`, or recovers.
 */
export const ModelFailedPayloadSchema = z
  .object({
    invocationId: z.string().min(1).optional(),
    code: z.string().min(1),
    message: z.string(),
    retryable: z.boolean(),
    ...modelOutcomeFacts,
    ...eventAgent,
  })
  .passthrough();
/**
 * `context.compacted`: the harness summarized older history to fit the model's window, or
 * because the session moved to another agent version (`trigger: "agent_changed"`), and said so with the transcript edit that replaced it (`kind: "compaction"`,
 * protocol 15). Token counts are the harness's estimates; `invocationId` and the model facts are
 * the last summary call's. Written once per compaction, when the segment's edit is recorded.
 */
export const ContextCompactedPayloadSchema = z
  .object({
    invocationId: z.string().min(1).optional(),
    trigger: z.enum(["threshold", "overflow", "agent_changed"]),
    tokensBefore: z.number().int().nonnegative(),
    tokensAfter: z.number().int().nonnegative(),
    ...modelOutcomeFacts,
    ...eventAgent,
  })
  .passthrough();
/** How a tool call ended: the tool answered, the Runtime ended it, or a cancel did. */
export const TOOL_CALL_STATUSES = ["completed", "failed", "cancelled"] as const;
/**
 * Where a tool call ran, its effect's target kind (protocol 15): an MCP server, an HTTP
 * tool's URL (read from calls made before HTTP tools were removed), the session's sandbox, the harness that runs the turn (`harness`: a tool it runs
 * in its own process, such as our engine's skill, artifact and `tool_search` tools), or the
 * Runtime itself (`runtime`: `schedule_wake`).
 */
export const TOOL_CALL_KINDS = ["mcp", "http", "sandbox", "harness", "runtime"] as const;
/**
 * What the Tenant's tool policy did with a tool call, when it did more than allow
 * it: `deny` refused it unsent; `ask` held it for a person, who approved it (`approvedBy`, when
 * known) or denied it.
 */
export const ToolPolicyFactSchema = z
  .object({
    decision: z.enum(["ask", "deny"]),
    reason: z.string(),
    approvedBy: z.string().optional(),
  })
  .passthrough();
/**
 * Why the Host's credential provider had no credential for a session's request, as it said so in
 * its `404 not_found` answer or its `session/variables` answer's `unavailable` list: `none`, no
 * vault the session attaches has one (an org vault may); `needs_sign_in`, the vault
 * named has one nobody signed in to; `needs_value`, the vault named has one without a value. The
 * Runtime passes it on as the provider said it, and never interprets it.
 */
export const CREDENTIAL_MISSING_REASONS = ["none", "needs_sign_in", "needs_value"] as const;
export type CredentialMissingReason = (typeof CREDENTIAL_MISSING_REASONS)[number];
/** The credential provider's reason and the vault it names, on a credential it did not give. */
const credentialMissingFacts = {
  reason: z.enum(CREDENTIAL_MISSING_REASONS).optional(),
  /** The vault the provider named: the one whose credential is not ready. */
  vault: z.string().min(1).optional(),
};
/**
 * The credential a `credential_rejected` MCP call needed (`tool.completed` `error.credential`),
 * or a server that answered `401` at discovery needed (its `mcp.discovered` entry's
 * `credential`): the server's URL without its query string or fragment, and whether one was
 * sent. Unsent: the session's secrets and the credential provider held none for it, with the
 * provider's `reason` and `vault` when it gave them. Never a credential value.
 */
export const ToolCredentialSchema = z
  .object({
    kind: z.literal("mcp"),
    /**
     * The MCP server's URL without its query string or fragment: its origin and path, as the vault
     * and the credential provider were asked for it. A token in a URL's query is never recorded.
     */
    url: z.string().min(1),
    /** Whether a credential was sent: false when none was held for the URL. */
    sent: z.boolean(),
    ...credentialMissingFacts,
  })
  .passthrough();
export type ToolCredential = z.infer<typeof ToolCredentialSchema>;
/**
 * `tool.completed`: how one tool call ended, written once per call. `status`
 * `completed`: the tool answered, with its output or the tool error it reported (`error`).
 * `failed`: the Runtime ended the call (`tool.disabled`, `tool.unavailable`, `tool.denied`, or
 * `tool.interrupted` for a call a crash interrupted, which may have run). `cancelled`: the turn
 * was cancelled while the call ran; it may have run. `attempts` above 1: the call was sent again
 * after a crash, with the same key.
 */
export const ToolCompletedPayloadSchema = z
  .object({
    ...toolIds,
    ...toolCaller,
    /** The tool call's effect id. */
    effectId: z.string().min(1).optional(),
    /** The name the model called the tool by, as its harness named it: for display. */
    toolName: z.string().min(1),
    status: z.enum(TOOL_CALL_STATUSES).optional(),
    kind: z.enum(TOOL_CALL_KINDS).optional(),
    /** The MCP server (for an HTTP tool's call made before HTTP tools were removed: its URL host). */
    server: z.string().min(1).optional(),
    /**
     * The tool's identity (protocol 15): an MCP tool's own name on `server` (an HTTP tool's
     * declared name, for a call made before). Tool policy and approval key on it.
     */
    tool: z.string().min(1).optional(),
    /**
     * The skill the call ran: `load_skill` and `read_skill_resource` name it, and a sandbox tool
     * whose input names its folder, `/skills/<name>@<hash>/`, ran its files.
     */
    skill: z.string().min(1).optional(),
    /** The Agent Plugin that brought the call's MCP server or skill. */
    plugin: pluginLabelSchema.optional(),
    /** How many times the call was sent: 0 when the Runtime refused it, above 1 after a crash re-sent it. */
    attempts: z.number().int().nonnegative().optional(),
    /** From the first send to the outcome; absent when the call never ran. */
    durationMs: z.number().int().nonnegative().optional(),
    /**
     * The Tool Gate's own start and end of the call's last send: an MCP tool through the
     * gateway. Absent for a sandbox or core-served tool.
     */
    gate: GateTimesSchema.optional(),
    policy: ToolPolicyFactSchema.optional(),
    output: z.unknown().optional(),
    error: z
      .object({
        code: z.string(),
        message: z.string(),
        /**
         * With `credential_rejected`: the MCP server (an HTTP tool's `credential`, for a call
         * made before) whose server answered `401` (or, through a credential's `via`, whose gateway
         * reported that the server behind it did): the integration refused the credential.
         */
        server: z.string().optional(),
        /**
         * With `credential_rejected` of the Runtime's workload token: the origin of the gateway
         * that refused it (#496), an expired or unrotated token.
         */
        gateway: z.string().optional(),
        /**
         * With `credential_rejected`: the credential the call needed, its URL and whether one
         * was sent; absent from a Runtime before 0.64.
         */
        credential: ToolCredentialSchema.optional(),
        /** An MCP tool error: true when calling again may work, as for `mcp.unreachable`. */
        retryable: z.boolean().optional(),
      })
      .passthrough()
      .optional(),
    /**
     * How many credential values the Runtime replaced with `[redacted]` in `output` or `error`:
     * the server echoed what it was sent. Absent when none.
     */
    redacted: z.number().int().positive().optional(),
    ...eventAgent,
  })
  .passthrough();
/**
 * `tool.started` (protocol 20): a tool call was sent, written once before its first send, with the
 * same ids `tool.completed` ends it with. A call the Runtime refuses before sending has none.
 */
export const ToolStartedPayloadSchema = z
  .object({
    ...toolIds,
    ...toolCaller,
    effectId: z.string().min(1).optional(),
    toolName: z.string().min(1),
    kind: z.enum(TOOL_CALL_KINDS).optional(),
    server: z.string().min(1).optional(),
    tool: z.string().min(1).optional(),
    skill: z.string().min(1).optional(),
    plugin: pluginLabelSchema.optional(),
    ...eventAgent,
  })
  .passthrough();
export const EffectUncertainPayloadSchema = z
  .object({ effectId: z.string().min(1), message: z.string().optional() })
  .passthrough();
/**
 * How a turn that ended went, on `turn.completed`, `turn.failed` and `turn.cancelled`:
 * `durationMs` from the turn's start to its end, waits for a person included, so the turn's span
 * holds every crossing in it; `pausedMs`, how much of that it waited paused; `activeMs`, the time
 * it worked (`durationMs` less `pausedMs`), which an operator meters; `totals` from the
 * usage ledger (`steps`: the model calls the gate metered). Absent on a turn
 * that started before the Runtime recorded them.
 */
const turnEndFacts = {
  durationMs: z.number().int().nonnegative().optional(),
  pausedMs: z.number().int().nonnegative().optional(),
  activeMs: z.number().int().nonnegative().optional(),
  /** The agent manifest version the session runs (protocol 16): the agent the turn's span names. */
  manifest: z.object({ name: z.string(), version: z.number().int() }).passthrough().optional(),
  totals: z
    .object({
      steps: z.number().int().nonnegative(),
      tokens: z.number().int().nonnegative(),
      costUsd: z.number().nonnegative(),
    })
    .passthrough()
    .optional(),
};
export const TurnCompletedPayloadSchema = z
  .object({ output: z.unknown(), ...turnEndFacts })
  .passthrough();
export const TurnPausedPayloadSchema = z
  .object({
    interactions: z.array(
      z
        .object({
          invocationId: z.string().min(1),
          /** The model's tool call id, when an agent's tool call asked. */
          callId: z.string().min(1).optional(),
          interaction: z
            .object({ id: z.string().min(1), kind: z.string() })
            .passthrough(),
          status: z.string().optional(),
        })
        .passthrough()
    ),
  })
  .passthrough();
/** Either `{ error: { code, message } }` or, when a segment threw, `{ message }`. */
export const TurnFailedPayloadSchema = z
  .object({
    error: z
      .object({ code: z.string().optional(), message: z.string().optional() })
      .passthrough()
      .optional(),
    message: z.string().optional(),
    ...turnEndFacts,
  })
  .passthrough();
export const TurnCancelledPayloadSchema = z
  .object({ reason: z.string().optional(), ...turnEndFacts })
  .passthrough();
/**
 * `message.queued` (protocol 17): a message arrived while the session's turn ran or waited, and
 * waits in its queue. `position` counts from 1; the message's `message.user` is written when
 * a turn takes it. `delivery` says whether the running turn may take it before a step.
 */
export const MessageQueuedPayloadSchema = z
  .object({
    queuedMessageId: z.string(),
    position: z.number().int().positive(),
    requestId: z.string(),
    delivery: z.enum(["queue", "steer"]).optional(),
  })
  .passthrough();
/**
 * `wake.booked`: the session's agent booked its next turn with `schedule_wake`,
 * at `at`, replacing any booking before. `wake.cancelled`: it cancelled its booking.
 */
export const WakeBookedPayloadSchema = z
  .object({ at: z.string(), note: z.string(), effectId: z.string(), replaced: z.boolean() })
  .passthrough();
export const WakeCancelledPayloadSchema = z.object({ effectId: z.string() }).passthrough();
/** The states of a plan step (`plan.updated`). */
export const PLAN_STEP_STATES = ["pending", "active", "done", "blocked", "skipped"] as const;
export type PlanStepState = (typeof PLAN_STEP_STATES)[number];
/** The most steps one plan holds, and the most characters (UTF-16 units) of a label and a note. */
export const PLAN_LIMITS = Object.freeze({ steps: 20, labelChars: 120, noteChars: 280 });
/** One step of an agent's plan: a short label, its state, and an optional note. */
export const PlanStepSchema = z
  .object({
    label: z.string().min(1).max(PLAN_LIMITS.labelChars),
    state: z.enum(PLAN_STEP_STATES),
    note: z.string().max(PLAN_LIMITS.noteChars).optional(),
  })
  .passthrough();
export type PlanStep = z.infer<typeof PlanStepSchema>;
/**
 * `plan.updated`: the agent's whole plan, as its last `update_plan` call left it (our engine's
 * built-in tool, which a version opts into with `harness.loop.plan`), never a diff. Our harness
 * claims it. Labels and notes are the agent's short text, never tool arguments or results; the A2A
 * server serves the latest under `progress/v1`.
 */
export const PlanUpdatedPayloadSchema = z
  .object({ steps: z.array(PlanStepSchema).max(PLAN_LIMITS.steps) })
  .passthrough();
/**
 * `queue.taken` (protocol 17): the turn that started with the queued messages, in order. With
 * `step`, the running turn took steered messages before that step instead.
 */
export const QueueTakenPayloadSchema = z
  .object({
    turnId: z.string(),
    queuedMessageIds: z.array(z.string()).min(1),
    step: z.number().int().positive().optional(),
  })
  .passthrough();
/**
 * `queue.failed` (Host feature `queue-recovery`): queued messages no turn will take. The Agent
 * refused their turn's start for longer than the Runtime limit `queuedStartMs`, or in a way no
 * retry changes; `error.code` says which (`queue.start_expired`, `queue.start_refused`) and
 * `error.reason` is the refusal's own code. `queue.cancelled`: a client removed them (A2A
 * `CancelTask`). Neither has a turn.
 */
export const QueueFailedPayloadSchema = z
  .object({
    queuedMessageIds: z.array(z.string()).min(1),
    error: z
      .object({ code: z.string(), message: z.string(), reason: z.string().optional() })
      .passthrough(),
  })
  .passthrough();
export const QueueCancelledPayloadSchema = z
  .object({ queuedMessageIds: z.array(z.string()).min(1), reason: z.string().optional() })
  .passthrough();
/** Where the model a session's turns call comes from (`SessionModelRecord.source`). */
export const SESSION_MODEL_SOURCES = ["manifest", "role", "session", "tenant"] as const;
/**
 * Why a session's turns call the Tenant's model and not the one its manifest (`harness.model`) or
 * its own choice (`PUT /v1/sessions/{id}/model`) names: that model's provider is not connected,
 * its provider's catalog does not list it, or it is no `<provider>/<model>` the Tenant takes.
 */
export const SESSION_MODEL_FALLBACK_REASONS = ["provider_not_connected", "not_in_catalog", "invalid_model"] as const;
/**
 * The model a subagent that names its own (`model` on its manifest, Host feature `subagent-model`)
 * runs on, on `subagent.started`: `source` `subagent` when its own is used, `inherit` when it runs on
 * the agent's model in its place, with `reason` and the model `requested`. Absent for a subagent
 * that names none: it runs on the agent's model.
 */
export const SubagentModelSchema = z
  .object({
    provider: z.string(),
    model: z.string(),
    source: z.enum(["subagent", "inherit"]),
    reason: z.enum(SESSION_MODEL_FALLBACK_REASONS).optional(),
    requested: z
      .object({ provider: z.string(), model: z.string(), by: z.literal("subagent") })
      .strict()
      .optional(),
  })
  .strict();
export type SubagentModel = z.infer<typeof SubagentModelSchema>;
/** Lifecycle of an agent used as a tool. `agent.delegationId` is the parent call's invocation. */
export const DelegationPayloadSchema = z
  .object({
    agent: AgentRefSchema.passthrough(),
    callId: z.string().optional(),
    /** On `subagent.started`: the model of a subagent that names its own. */
    model: SubagentModelSchema.optional(),
  })
  .passthrough();
/** Context or prompt management injection during a turn. */
export const ContextInjectedPayloadSchema = z
  .object({
    kind: z.enum(["pinned", "message_context", "skills", "plan_reminder", "prompt_gc", "agents_md"]),
    turnId: z.string().optional(),
    stepId: z.string().optional(),
    source: z.string().optional(),
    count: z.number().int().nonnegative().optional(),
    bytes: z.number().int().nonnegative().optional(),
    summary: z.string().optional(),
    ...eventAgent,
  })
  .passthrough();
/** Model tool call rejected at step sealing before reaching any tool executor. */
export const ToolValidationFailedPayloadSchema = z
  .object({
    callId: z.string(),
    toolName: z.string(),
    code: z.string().min(1),
    message: z.string(),
    stepId: z.string().optional(),
    issues: z.array(z.unknown()).optional(),
    ...eventAgent,
  })
  .passthrough();
/** Summarized reasoning block emitted alongside an assistant step when the model provides reasoning. */
export const ReasoningSummaryPayloadSchema = z
  .object({
    invocationId: z.string().min(1),
    summary: z.string().min(1),
    blockCount: z.number().int().positive(),
    chars: z.number().int().positive(),
    ...eventAgent,
  })
  .passthrough();
/** Compaction performed inside an isolated subagent delegation. */
export const SubagentCompactionPayloadSchema = z
  .object({
    agent: AgentRefSchema.passthrough(),
    trigger: z.enum(["threshold", "overflow", "agent_changed"]),
    tokensBefore: z.number().int().nonnegative(),
    tokensAfter: z.number().int().nonnegative(),
    stepId: z.string().optional(),
  })
  .passthrough();
const TRANSCRIPT_PAYLOADS = {
  "message.assistant": AssistantMessagePayloadSchema,
  "model.failed": ModelFailedPayloadSchema,
  "context.compacted": ContextCompactedPayloadSchema,
  "tool.completed": ToolCompletedPayloadSchema,
  "turn.uncertain": EffectUncertainPayloadSchema,
  "turn.completed": TurnCompletedPayloadSchema,
  "turn.paused": TurnPausedPayloadSchema,
  "turn.failed": TurnFailedPayloadSchema,
  "turn.cancelled": TurnCancelledPayloadSchema,
  "subagent.started": DelegationPayloadSchema,
  "subagent.completed": DelegationPayloadSchema,
} as const;
export type TranscriptEventType = keyof typeof TRANSCRIPT_PAYLOADS;
export const TRANSCRIPT_EVENT_TYPES = Object.keys(
  TRANSCRIPT_PAYLOADS
) as readonly TranscriptEventType[];

/** `message.user`: the message a client sent, as accepted. */
export const CommandMessagePayloadSchema = z
  .object({
    ...commandBase,
    type: z.literal("message"),
    content: z.string().optional(),
    data: jsonValue.optional(),
    /** Text and file parts (protocol 6), as sent: a file part names an artifact, never bytes. */
    parts: z.array(MessagePartSchema).optional(),
    /** The turn manifest the message carried, if any. */
    manifest: z.unknown().optional(),
    /** The tools the message's turn may not use (Host feature `remove-tools`). */
    removeTools: z.array(z.string()).optional(),
    /** The context items the message carried for its turn (Host feature `message-context`). */
    context: z.array(z.object({ type: z.string().optional(), value: jsonValue }).strict()).optional(),
    /** The skill a person started with the message (Host feature `person-started-skills`). */
    skill: z.string().optional(),
    delivery: MessageDeliverySchema.optional(),
    /** Set when the message waited in the session's queue (protocol 17): its id there. */
    queuedMessageId: z.string().optional(),
    /**
     * What sent it, when not a client: a trigger's run (`trigger`, with the trigger
     * and run ids), or the session's own booked wake (`self`).
     */
    cause: z
      .object({ kind: z.enum(["trigger", "self"]), triggerId: z.string(), runId: z.string() })
      .strict()
      .optional(),
    /**
     * The W3C trace context the message was sent with: the turn's trace is the caller's,
     * and its root span the child of the caller's span.
     */
    trace: z
      .object({ traceparent: z.string(), tracestate: z.string().optional() })
      .passthrough()
      .optional(),
  })
  .passthrough();
/** `command.approve`: an answer to an approval interaction. */
export const CommandApprovePayloadSchema = z
  .object({
    ...commandBase,
    type: z.literal("approve"),
    interactionId: z.string().min(1),
    approved: z.boolean(),
  })
  .passthrough();
/** `command.respond`: an answer to an input interaction. */
export const CommandRespondPayloadSchema = z
  .object({
    ...commandBase,
    type: z.literal("respond"),
    interactionId: z.string().min(1),
    value: z.unknown(),
  })
  .passthrough();
/**
 * `interaction.answered` (protocol 20; `command.approve` and `command.respond` before): a person
 * answered an interaction. `kind` is `approval` (with `approved`) or `response` (with `value`);
 * `type` is the command that carried it (`approve` or `respond`).
 */
export const InteractionAnsweredPayloadSchema = z
  .object({
    ...commandBase,
    type: z.enum(["approve", "respond"]),
    kind: z.enum(["approval", "response"]),
    interactionId: z.string().min(1),
    approved: z.boolean().optional(),
    value: z.unknown().optional(),
  })
  .passthrough();
/**
 * `interaction.requested` (protocol 20): a call that waits on a person, one per interaction, as
 * its turn pauses: the same entry `turn.paused` lists, written before it.
 */
export const InteractionRequestedPayloadSchema = z
  .object({
    invocationId: z.string().min(1),
    callId: z.string().min(1).optional(),
    toolName: z.string().optional(),
    interaction: z
      .object({ id: z.string().min(1), kind: z.string() })
      .passthrough(),
  })
  .passthrough();
/**
 * `turn.started` (protocol 20): a turn took its message and runs. Written after the turn's
 * `message.user` events. `queuedMessageIds` names the queued messages it took; `cause` a
 * trigger's run or a booked wake that started it.
 */
export const TurnStartedPayloadSchema = z
  .object({
    queuedMessageIds: z.array(z.string()).optional(),
    /** The agent version the turn runs (Host feature `session-agent`). */
    agent: z.object({ name: z.string(), version: z.number().int() }).strict().optional(),
    cause: z.object({ kind: z.string() }).passthrough().optional(),
  })
  .passthrough();
/** `turn.resumed` (protocol 20): a paused turn goes on, after the answer to `interactionId`. */
export const TurnResumedPayloadSchema = z
  .object({ interactionId: z.string().min(1) })
  .passthrough();
/**
 * `sandbox.starting`, `sandbox.running`, `sandbox.stopped` (protocol 20; one `environment.state`
 * before): the session's sandbox changed state. `state` repeats the type's state
 * (`creating`, `running`, `stopped`).
 */
export const EnvironmentStatePayloadSchema = z
  .object({
    state: z.enum(["creating", "running", "stopped"]),
    backend: z.string(),
    isolation: z.string().optional(),
    image: z.string().optional(),
    network: z.unknown().optional(),
    reattach: z.boolean().optional(),
    lost: z.boolean().optional(),
    note: z.string().optional(),
    error: z.string().optional(),
  })
  .passthrough();
/**
 * `sandbox.attached` (protocol 21; `workspace.attached` in protocol 20, `agent.attached` before):
 * the session runs on the sandbox of session `sandboxOf`, its own or, for a subagent or a flow's
 * session, the session that opened it. The sandbox's own stream records the same attachment.
 * Events stored before protocol 21 carry no `sandboxOf`.
 */
export const SandboxAttachedPayloadSchema = z
  .object({ sandboxOf: z.string().optional() })
  .passthrough();
/** @deprecated Protocol 19's `agent.attached` payload; read `sandbox.attached`. */
export const AgentAttachedPayloadSchema = z
  .object({ agentId: z.string() })
  .passthrough();
/**
 * `egress.request` (Host feature `session-credentials`): one request the Runtime sent for the
 * session to a host outside it, written by the gate that sent it. Every model call (`model`, from
 * the Model Gate), and each request that carried a credential: to an MCP server (`mcp`, from the
 * Tool Gate) or set by egress-gate on a sandbox's request (`shell`). `credential.source` says
 * whether the credential came from the session's secrets (`session`; `workspace` when written
 * before protocol 21) or the Host's credential provider, and
 * `name` is the credential's or the variable's name when it has one. `tls` is what the request's
 * connection negotiated, when the gate could read it: the version, the key exchange group (such
 * as `X25519MLKEM768`) and the cipher suite. It never carries a header value, a path or a body.
 */
export const EgressRequestPayloadSchema = z
  .object({
    kind: z.enum(["model", "mcp", "shell"]),
    host: z.string(),
    method: z.string().optional(),
    status: z.number().int().optional(),
    durationMs: z.number().nonnegative().optional(),
    credential: z
      .object({
        source: z.enum(["session", "workspace", "provider"]),
        name: z.string().optional(),
        /** The request header the value went in, lowercase. */
        header: z.string().optional(),
      })
      .passthrough()
      .optional(),
    tls: z
      .object({ version: z.string(), group: z.string().optional(), cipher: z.string().optional() })
      .passthrough()
      .optional(),
  })
  .passthrough();
/**
 * `credential.missing` (Host feature `session-credentials`): a sandbox's request to a host one of
 * the session's variables from the credential provider may be set on went without it. Either the
 * provider listed the variable as unavailable to the session (`session/variables`
 * `unavailable`: no vault the session attaches holds it, or the one that does has no value) and
 * the request sent its stand-in in the variable's header, which egress-gate then refuses
 * (`credential_unavailable`); or the provider listed it but had no value when asked (its
 * `404 not_found`). Written by egress-gate once per turn, variable and host. `reason` and `vault`
 * are the provider's, when it gave them; `plugin` and `skill` the ones that declare the variable,
 * when the Runtime knows. Never a value.
 */
export const CredentialMissingPayloadSchema = z
  .object({
    kind: z.literal("variable"),
    /** The environment variable. */
    name: z.string().min(1),
    /** The host the request went to. */
    host: z.string().min(1),
    ...credentialMissingFacts,
    plugin: pluginLabelSchema.optional(),
    skill: z.string().min(1).optional(),
  })
  .passthrough();
/**
 * `credential.used`: a vault secret or a session's variable went out on a sandbox's request,
 * where egress can't report the request itself (Agent Substrate's egress, through the keys
 * provider: no method or status). It names the variable, the host and the header the request
 * carried its stand-in in, which may differ from the one the secret names. Once per session,
 * turn, variable, host and header in a process. Never a value.
 */
export const CredentialUsedPayloadSchema = z
  .object({
    /** The environment variable (or the vault secret's name). */
    name: z.string().min(1),
    host: z.string().min(1),
    /** The request header the value went in, lowercase. */
    header: z.string().min(1),
    source: z.enum(["session", "provider"]),
  })
  .passthrough();
/** `sandbox.command_completed`: one sandbox tool call finished. */
export const EnvironmentExecPayloadSchema = z
  .object({
    tool: z.string(),
    command: z.string().optional(),
    outcome: z.string(),
    code: z.string().optional(),
    durationMs: z.number().nonnegative(),
  })
  .passthrough();
/** One step of a sandbox's setup: an input file copied into place, or a command run. */
export const SetupStepSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("file"),
      /** The session setup step's id, for a step of the session's own (`SessionSetupStep`). */
      id: z.string().optional(),
      path: z.string(),
      durationMs: z.number().nonnegative(),
    })
    .passthrough(),
  z
    .object({
      kind: z.literal("command"),
      id: z.string().optional(),
      command: z.string(),
      cwd: z.string(),
      exitCode: z.number().int().optional(),
      durationMs: z.number().nonnegative(),
    })
    .passthrough(),
]);
export type SetupStep = z.infer<typeof SetupStepSchema>;
/**
 * `sandbox.setup_completed`: the session's sandbox ran its setup (its input files, then its
 * commands) on a new disk (`new_disk`), again because the agent version's setup changed
 * (`setup_changed`), or on a disk forked from a disk version onto other setup (`forked`). A
 * resume that finds the setup done records none; a run of only the session's own setup steps
 * added since (`SessionSetupStep`) is `added`. `steps` are those that ran, in order; on a
 * failure `failedStep` indexes the step that failed (absent when an engine too old to list its
 * steps reported it) and `output` holds the end of its output.
 */
export const SandboxSetupCompletedPayloadSchema = z
  .object({
    status: z.enum(["ok", "failed"]),
    reason: z.enum(["new_disk", "setup_changed", "forked", "added"]).optional(),
    durationMs: z.number().nonnegative().optional(),
    steps: z.array(SetupStepSchema).optional(),
    failedStep: z.number().int().nonnegative().optional(),
    output: z.string().optional(),
  })
  .passthrough();
/** `flow.stage_started`: a workflow tool node started. */
export const NodeStartedPayloadSchema = z
  .object({
    path: z.string(),
    kind: z.string(),
    key: z.string(),
    iterations: z.string().optional(),
  })
  .passthrough();
/**
 * `flow.stage_completed`: a flow's HTTP stage or HTTP verifier ended, or a tool stage the Runtime
 * refused to run, named as its `flow.stage_started` names it. `status` reads as
 * `tool.completed`'s: `completed` when the stage's server answered (an error answer included),
 * `failed` when the Runtime ended it, `cancelled` when a cancel did. `gate` is the Tool Gate's
 * own start and end of its last send.
 */
export const NodeCompletedPayloadSchema = z
  .object({
    path: z.string(),
    kind: z.string(),
    key: z.string(),
    iterations: z.string().optional(),
    effectId: z.string().min(1),
    status: z.enum(TOOL_CALL_STATUSES),
    /** From the first send to the outcome; absent when the stage never ran. */
    durationMs: z.number().int().nonnegative().optional(),
    gate: GateTimesSchema.optional(),
  })
  .passthrough();
/** `flow.stage_session_opened`: a workflow node runs as a linked agent session. */
export const NodeAgentPayloadSchema = z
  .object({
    path: z.string(),
    iterations: z.string().optional(),
    sessionId: z.string(),
    turnId: z.string().nullable().optional(),
  })
  .passthrough();
/** `flow.loop_started`: a Loop started its `n`th agent turn. */
export const LoopIterationPayloadSchema = z
  .object({
    path: z.string(),
    n: z.number().int(),
    sessionId: z.string().optional(),
    turnId: z.string().optional(),
    manifestHash: z.string().optional(),
  })
  .passthrough();
/** `flow.loop_verified`: a Loop's verifier judged iteration `n`. */
export const LoopVerifiedPayloadSchema = z
  .object({
    path: z.string(),
    n: z.number().int(),
    pass: z.boolean(),
    feedback: z.string().optional(),
    data: z.unknown().optional(),
  })
  .passthrough();
/**
 * `transcript.updated` (internal): the own loop's model-facing transcript after a
 * settled segment, as an edit of the previous one: keep its first `keep` entries, then append
 * `entries`; the result has `length` entries. `keep` is 0 for a snapshot (after compaction, or
 * for a session written before transcripts were recorded). Large edits are split into
 * consecutive events, each appending to the last. Entries are the engine's `TranscriptEntry`
 * values, checked by the Runtime when it folds them. Never served to clients.
 */
export const TranscriptUpdatedPayloadSchema = z
  .object({
    keep: z.number().int().nonnegative(),
    entries: z.array(z.unknown()),
    length: z.number().int().nonnegative(),
  })
  .passthrough();

/**
 * Where an artifact version's bytes came from: a client's upload, a harness over the artifact
 * seam (our engine's `share_file` and its tool results; its outputs folder before protocol 22), an Environment's
 * disk version (`snapshot`), or core's turn-end export of a sandbox's outputs, which versions
 * before protocol 15 name (`export`).
 */
export const ArtifactSourceSchema = z.enum(["upload", "engine", "export", "snapshot"]);
export type ArtifactSource = z.infer<typeof ArtifactSourceSchema>;
/**
 * Who an artifact is for: `model` for a file our engine stored only so its model could
 * see it (a sandbox image or PDF it read). Such an artifact stays in the session, readable by id,
 * but is no output: no A2A task file, no AG-UI history entry, not in a session's artifact list.
 * Absent for everything else.
 */
export const ArtifactAudienceSchema = z.literal("model");
export type ArtifactAudience = z.infer<typeof ArtifactAudienceSchema>;
/**
 * What an artifact holds: one file, or a folder, whose versions are manifests of paths to
 * content-addressed files.
 */
export const ArtifactKindSchema = z.enum(["file", "folder"]);
export type ArtifactKind = z.infer<typeof ArtifactKindSchema>;
/**
 * What a file is to its session (protocol 22): `input`, a file the user gave it (an upload);
 * `output`, a file the agent shared (`share_file`); `record`, a file the engine kept for its
 * model (a tool result too large to show), readable by id and never listed.
 */
export const FileRoleSchema = z.enum(["input", "output", "record"]);
export type FileRole = z.infer<typeof FileRoleSchema>;
/**
 * `file.created` and `file.version_created` (protocol 6): a file or folder artifact of the
 * session, or a new version of one, committed. Ids, sizes and hashes, never bytes. A folder's
 * `size` is the sum of its files' and its `sha256` is its manifest's.
 */
export const ArtifactVersionPayloadSchema = z
  .object({
    artifactId: z.string(),
    kind: ArtifactKindSchema,
    name: z.string(),
    contentType: z.string(),
    version: z.number().int().positive(),
    size: z.number().int().nonnegative(),
    sha256: z.string(),
    source: ArtifactSourceSchema,
    /** `model`: stored only for the model to see; absent for an output. */
    audience: ArtifactAudienceSchema.optional(),
    /** The tool call that shared it (`share_file`), when our engine did. */
    callId: z.string().optional(),
    /** `input` (given to the session), `output` (shared by its agent) or `record` (protocol 22). */
    role: FileRoleSchema.optional(),
    /** A title the agent gave it with `share_file`. */
    title: z.string().optional(),
    /** The sandbox path it was shared from. */
    path: z.string().optional(),
    /** A folder's number of files. */
    fileCount: z.number().int().nonnegative().optional(),
    /**
     * True when the listing and the bytes are the harness's claim (a turn-end export): the
     * Runtime stored what the harness holding the sandbox supplied, without observing it.
     */
    claimed: z.boolean().optional(),
  })
  .passthrough();
/** `file.deleted`: the artifact and every version of it are gone. */
export const ArtifactDeletedPayloadSchema = z
  .object({ artifactId: z.string(), name: z.string() })
  .passthrough();
/**
 * Why the turn-end save of a session's outputs folder stored nothing although the sandbox had
 * outputs: our engine's claim (protocol 15), with the limit it met.
 */
export const ArtifactExportSkipReasonSchema = z.enum([
  "too_many_files",
  "file_too_large",
  "too_large",
  "tenant_total",
  /** Past the session's Agent's own total (its manifest's `runtime.limits.artifacts.totalBytes`). */
  "environment_total",
]);
export type ArtifactExportSkipReason = z.infer<typeof ArtifactExportSkipReasonSchema>;
/**
 * `file.export_skipped`: the turn's outputs were past a limit, so no folder version was
 * written. The turn itself completed.
 */
export const ArtifactExportSkippedPayloadSchema = z
  .object({
    /** The folder artifact the export writes: `outputs`. */
    name: z.string(),
    reason: ArtifactExportSkipReasonSchema,
    message: z.string(),
    /** The limit passed: files, or bytes. */
    limit: z.number().int().nonnegative().optional(),
    /** The file past the per-file limit (`file_too_large`). */
    path: z.string().optional(),
  })
  .passthrough();
/**
 * `file.export_failed`: the turn-end save of the outputs folder could not finish (the sandbox
 * or the artifact seam failed), as our engine claims it. The turn itself completed; the next turn
 * saves again.
 */
export const ArtifactExportFailedPayloadSchema = z
  .object({ name: z.string(), message: z.string() })
  .passthrough();

/**
 * `engine.diagnostic`: our engine met something about the session's agent that the agent's
 * declarations decide, and says so instead of choosing for it, such as `mcp_tools_inline`:
 * an agent that does not declare `engine.toolSearch` has MCP tool schemas past the share of the
 * model's context window at which they would be deferred, and keeps them all in its tool list.
 */
export const EngineDiagnosticPayloadSchema = z
  .object({
    code: z.string().min(1),
    message: z.string(),
    /** The agent used as a tool it is about; absent for the session's root agent. */
    agentId: z.string().optional(),
  })
  .passthrough();

/**
 * The model a session's turns call, and why (`model` on `GET /v1/sessions/{id}`, and the
 * `session.model_changed` event): `source` `manifest` for the model its Agent's version names
 * (`harness.model`, Host feature `agent-model`), `role` for the model of the role it was opened
 * with (`harness.roles`, Host feature `model-roles`, named in `role`), `session` for its own
 * choice, `tenant` for the Tenant's model. On a fallback to the Tenant's, `reason` says why the
 * model `requested` (by the manifest, the role or the session) is not used.
 */
export const SessionModelRecordSchema = z
  .object({
    provider: z.string(),
    model: z.string(),
    source: z.enum(SESSION_MODEL_SOURCES),
    /** The role the session was opened with, when its model is, or was asked to be, the role's. */
    role: z.string().optional(),
    reason: z.enum(SESSION_MODEL_FALLBACK_REASONS).optional(),
    requested: z
      .object({ provider: z.string(), model: z.string(), by: z.enum(["manifest", "role", "session"]) })
      .strict()
      .optional(),
  })
  .strict();
export type SessionModelRecord = z.infer<typeof SessionModelRecordSchema>;
/**
 * `session.model_changed`: the model the session's turns call was set (the session opened, its own model
 * was chosen or cleared) or changed (at a turn's start: a provider was connected or disconnected,
 * the Tenant's model changed), fallbacks included. `previous` is what it was, absent at the first.
 */
/**
 * `session.agent_changed` (Host feature `session-agent`): the session moved to another version of
 * its agent, as asked, at the start of turn `turnId`. The turn runs the new version, after the
 * harness summarized the history before it.
 */
export const SessionAgentChangedPayloadSchema = z
  .object({
    from: z.object({ name: z.string(), version: z.number().int() }).strict(),
    to: z.object({ name: z.string(), version: z.number().int() }).strict(),
  })
  .passthrough();

export const SessionModelPayloadSchema = SessionModelRecordSchema.extend({
  previous: SessionModelRecordSchema.optional(),
}).passthrough();

/**
 * `turn.version_kept`: a turn's first segment did not move the session to the version it was
 * asked to move to (`PUT /v1/sessions/{id}/agent`; `from` is the version the session keeps, `to`
 * the one asked). `variant_invalid`: the turn manifest its message carried is no variant of that
 * version, and the turn runs it on the version it was accepted for, so the variant never widens
 * what the turn may do. `sandbox_busy`: another session's turn holds the sandbox on
 * other settings. The move stays asked for, and a later turn makes it.
 */
export const TurnVersionKeptPayloadSchema = z
  .object({
    reason: z.enum(["variant_invalid", "sandbox_busy"]),
    from: z.object({ name: z.string(), version: z.number().int() }).strict(),
    to: z.object({ name: z.string(), version: z.number().int() }).strict(),
    message: z.string(),
  })
  .passthrough();

/** What readying one declared MCP server found (`mcp.discovered`). */
export const McpServerOutcomeSchema = z
  .object({
    /** The agent used as a tool that declares the server; absent for the session's root agent. */
    agentId: z.string().optional(),
    serverName: z.string(),
    /** The Agent Plugin that brought the server. */
    plugin: pluginLabelSchema.optional(),
    /** `refused`: the vault has no usable credential for it; `failed`: it could not be reached or listed. */
    outcome: z.enum(["connected", "refused", "failed"]),
    message: z.string(),
    /** The tools it added to the session that its `tools` settings leave enabled; 0 unless connected. */
    tools: z.number().int().nonnegative(),
    /** Listed tools the server's `tools` settings disable; absent when none. */
    disabled: z.number().int().positive().optional(),
    /**
     * Keys of the server's `tools` settings that name no tool it listed: a diagnostic,
     * since servers change their lists.
     */
    unknownTools: z.array(z.string()).optional(),
    /** The credentials a refusal names. */
    credentialIds: z.array(z.string()).optional(),
    /**
     * With `failed` for a server that answered `401` at discovery: the credential it needed, its
     * URL and whether one was sent, as a `credential_rejected` call's `error.credential` names
     * it; absent from a Runtime before 0.65.
     */
    credential: ToolCredentialSchema.optional(),
  })
  .passthrough();
export type McpServerOutcome = z.infer<typeof McpServerOutcomeSchema>;
/**
 * `mcp.discovered`: the session's first turn readied its MCP servers and pinned the tools they
 * offer, one outcome per declared server. A server that did not connect adds no tools until a
 * later turn's first segment, which tries it again: once it answers, it joins the session's
 * snapshot and a second `mcp.discovered` names it (`rejoined`, with only the servers that joined).
 * This is where the model's missing tools show (also `mcpDiagnostics`).
 */
export const McpDiscoveredPayloadSchema = z
  .object({
    servers: z.array(McpServerOutcomeSchema),
    /** Set when the servers joined the snapshot at a later turn, having failed at the first. */
    rejoined: z.literal(true).optional(),
  })
  .passthrough();

/**
 * The event catalog: every session event type, its payload schema, its
 * payload schema version and who writes it. A type not listed here cannot be written. A type
 * with `visibility: "internal"` is recorded and folded by the Runtime but never served to
 * clients (SSE, history, AG-UI and A2A skip it).
 *
 * Evolution: new types and new optional payload fields are additive (clients ignore types
 * they do not know, and payloads pass unknown fields through). A breaking payload change is a
 * new type or a protocol version, never an edit in place.
 */
export const EVENT_CATALOG = {
  "message.user": { payload: CommandMessagePayloadSchema, source: "api", version: 1, layer: "agent" },
  "interaction.requested": { payload: InteractionRequestedPayloadSchema, source: "loop", version: 1, layer: "agent" },
  "interaction.answered": { payload: InteractionAnsweredPayloadSchema, source: "api", version: 1, layer: "agent" },
  "turn.started": { payload: TurnStartedPayloadSchema, source: "api", version: 1, layer: "agent" },
  "turn.resumed": { payload: TurnResumedPayloadSchema, source: "api", version: 1, layer: "agent" },
  "turn.completed": { payload: TurnCompletedPayloadSchema, source: "loop", version: 1, layer: "agent" },
  "turn.paused": { payload: TurnPausedPayloadSchema, source: "loop", version: 1, layer: "agent" },
  "turn.failed": { payload: TurnFailedPayloadSchema, source: "loop", version: 1, layer: "agent" },
  "turn.cancelled": { payload: TurnCancelledPayloadSchema, source: "api", version: 1, layer: "agent" },
  "turn.version_kept": { payload: TurnVersionKeptPayloadSchema, source: "api", version: 1, layer: "runtime" },
  "session.model_changed": { payload: SessionModelPayloadSchema, source: "api", version: 1, layer: "runtime" },
  "session.agent_changed": { payload: SessionAgentChangedPayloadSchema, source: "api", version: 1, layer: "runtime" },
  "message.queued": { payload: MessageQueuedPayloadSchema, source: "api", version: 1, layer: "runtime" },
  "queue.taken": { payload: QueueTakenPayloadSchema, source: "api", version: 1, layer: "runtime" },
  "queue.failed": { payload: QueueFailedPayloadSchema, source: "api", version: 1, layer: "runtime" },
  "queue.cancelled": { payload: QueueCancelledPayloadSchema, source: "api", version: 1, layer: "runtime" },
  "wake.booked": { payload: WakeBookedPayloadSchema, source: "api", version: 1, layer: "runtime" },
  "wake.cancelled": { payload: WakeCancelledPayloadSchema, source: "api", version: 1, layer: "runtime" },
  "memory.updated": { payload: MemoryUpdatedPayloadSchema, source: "api", version: 1, layer: "agent" },
  "message.assistant": { payload: AssistantMessagePayloadSchema, source: "loop", version: 1, layer: "agent" },
  "model.failed": { payload: ModelFailedPayloadSchema, source: "loop", version: 1, layer: "agent" },
  "context.compacted": { payload: ContextCompactedPayloadSchema, source: "loop", version: 1, layer: "agent" },
  "tool.started": { payload: ToolStartedPayloadSchema, source: "loop", version: 1, layer: "agent" },
  "tool.completed": { payload: ToolCompletedPayloadSchema, source: "loop", version: 1, layer: "agent" },
  "turn.uncertain": { payload: EffectUncertainPayloadSchema, source: "loop", version: 1, layer: "agent" },
  "subagent.started": { payload: DelegationPayloadSchema, source: "loop", version: 1, layer: "agent" },
  "subagent.completed": { payload: DelegationPayloadSchema, source: "loop", version: 1, layer: "agent" },
  "mcp.discovered": { payload: McpDiscoveredPayloadSchema, source: "loop", version: 1, layer: "runtime" },
  "plan.updated": { payload: PlanUpdatedPayloadSchema, source: "loop", version: 1, layer: "agent" },
  "engine.diagnostic": { payload: EngineDiagnosticPayloadSchema, source: "loop", version: 1, layer: "runtime" },
  "sandbox.starting": { payload: EnvironmentStatePayloadSchema, source: "loop", version: 1, layer: "runtime" },
  "sandbox.running": { payload: EnvironmentStatePayloadSchema, source: "loop", version: 1, layer: "runtime" },
  "sandbox.stopped": { payload: EnvironmentStatePayloadSchema, source: "loop", version: 1, layer: "runtime" },
  "sandbox.command_completed": { payload: EnvironmentExecPayloadSchema, source: "loop", version: 1, layer: "runtime" },
  "sandbox.setup_completed": { payload: SandboxSetupCompletedPayloadSchema, source: "api", version: 1, layer: "runtime" },
  "egress.request": { payload: EgressRequestPayloadSchema, source: "egress-gate", version: 1, layer: "runtime" },
  "credential.missing": {
    payload: CredentialMissingPayloadSchema,
    source: "egress-gate",
    version: 1,
    layer: "runtime",
  },
  "credential.used": { payload: CredentialUsedPayloadSchema, source: "egress-gate", version: 1, layer: "runtime" },
  "sandbox.attached": { payload: SandboxAttachedPayloadSchema, source: "api", version: 1, layer: "runtime" },
  "flow.stage_started": { payload: NodeStartedPayloadSchema, source: "loop", version: 1, layer: "agent" },
  "flow.stage_completed": { payload: NodeCompletedPayloadSchema, source: "loop", version: 1, layer: "agent" },
  "flow.stage_session_opened": { payload: NodeAgentPayloadSchema, source: "loop", version: 1, layer: "agent" },
  "flow.loop_started": { payload: LoopIterationPayloadSchema, source: "loop", version: 1, layer: "agent" },
  "flow.loop_verified": { payload: LoopVerifiedPayloadSchema, source: "api", version: 1, layer: "agent" },
  "file.created": { payload: ArtifactVersionPayloadSchema, source: "api", version: 1, layer: "runtime" },
  "file.version_created": {
    payload: ArtifactVersionPayloadSchema,
    source: "api",
    version: 1,
    layer: "runtime",
  },
  "file.deleted": { payload: ArtifactDeletedPayloadSchema, source: "api", version: 1, layer: "runtime" },
  "file.export_skipped": {
    payload: ArtifactExportSkippedPayloadSchema,
    source: "api",
    version: 1,
    layer: "runtime",
  },
  "file.export_failed": {
    payload: ArtifactExportFailedPayloadSchema,
    source: "api",
    version: 1,
    layer: "runtime",
  },
  "transcript.updated": {
    payload: TranscriptUpdatedPayloadSchema,
    source: "loop",
    version: 1,
    layer: "agent",
    visibility: "internal",
  },
  "context.injected": {
    payload: ContextInjectedPayloadSchema,
    source: "loop",
    version: 1,
    layer: "agent",
  },
  "tool.validation_failed": {
    payload: ToolValidationFailedPayloadSchema,
    source: "loop",
    version: 1,
    layer: "agent",
  },
  "reasoning.summary": {
    payload: ReasoningSummaryPayloadSchema,
    source: "loop",
    version: 1,
    layer: "agent",
  },
  "subagent.compaction": {
    payload: SubagentCompactionPayloadSchema,
    source: "loop",
    version: 1,
    layer: "agent",
  },
} as const satisfies Record<
  string,
  {
    payload: z.ZodType;
    source: EventSourceKind;
    version: number;
    /**
     * Whose account the event is: `agent`, what the agent saw and did (inputs, model and
     * tool calls, the harness's own work, turns), for the developer reading the session; or
     * `runtime`, what the Runtime did to the session (queue, wakes, settings, the computer,
     * artifacts, diagnostics). A property of the type: the envelope does not carry it.
     */
    layer: EventLayer;
    visibility?: "public" | "internal";
  }
>;
export type EventType = keyof typeof EVENT_CATALOG;
export const EVENT_TYPES = Object.keys(EVENT_CATALOG) as readonly EventType[];
/** An event type's layer; `undefined` for a type this version does not know. */
export function eventLayer(type: string): EventLayer | undefined {
  return Object.hasOwn(EVENT_CATALOG, type) ? EVENT_CATALOG[type as EventType].layer : undefined;
}
/** Drops the index signatures `passthrough` adds, so plain interfaces are assignable. */
type Closed<T> = T extends readonly (infer U)[]
  ? Closed<U>[]
  : T extends object
  ? { [K in keyof T as string extends K ? never : K]: Closed<T[K]> }
  : T;
/**
 * The payload a writer passes for an event of `type` (checked again at runtime against the
 * catalog, unknown fields included).
 */
export type EventPayload<T extends EventType> = Closed<
  z.input<(typeof EVENT_CATALOG)[T]["payload"]>
>;
export function isEventType(type: string): type is EventType {
  return Object.hasOwn(EVENT_CATALOG, type);
}

/**
 * Event types renamed in protocol 20, each old name with the type it reads as now. Stored events
 * keep the name they were written with; `currentEvent` renames them wherever a log is read.
 * `environment.state` reads as one of three types, by its `state`.
 */
export const LEGACY_EVENT_TYPES = {
  "command.message": "message.user",
  "command.approve": "interaction.answered",
  "command.respond": "interaction.answered",
  "effect.uncertain": "turn.uncertain",
  "agent.attached": "sandbox.attached",
  "workspace.attached": "sandbox.attached",
  "session.model": "session.model_changed",
  "delegation.started": "subagent.started",
  "delegation.completed": "subagent.completed",
  "node.started": "flow.stage_started",
  "node.completed": "flow.stage_completed",
  "node.agent": "flow.stage_session_opened",
  "loop.iteration": "flow.loop_started",
  "loop.verified": "flow.loop_verified",
  "environment.exec": "sandbox.command_completed",
  "artifact.created": "file.created",
  "artifact.version.created": "file.version_created",
  "artifact.deleted": "file.deleted",
  "artifact.export.skipped": "file.export_skipped",
  "artifact.export.failed": "file.export_failed",
} as const satisfies Record<string, EventType>;
export type LegacyEventType = keyof typeof LEGACY_EVENT_TYPES | "environment.state";

const SANDBOX_STATE_TYPES = {
  creating: "sandbox.starting",
  running: "sandbox.running",
  stopped: "sandbox.stopped",
} as const satisfies Record<string, EventType>;
const TURN_END_TYPES: ReadonlySet<string> = new Set(["turn.completed", "turn.failed", "turn.cancelled"]);

const isPayloadRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The type a stored type reads as now: itself, or its protocol 20 name. */
export function currentEventType(type: string, payload?: unknown): string {
  if (type === "environment.state") {
    const state = isPayloadRecord(payload) ? payload.state : undefined;
    return SANDBOX_STATE_TYPES[state as keyof typeof SANDBOX_STATE_TYPES] ?? "sandbox.running";
  }
  return Object.hasOwn(LEGACY_EVENT_TYPES, type)
    ? LEGACY_EVENT_TYPES[type as keyof typeof LEGACY_EVENT_TYPES]
    : type;
}

/**
 * A stored event as a protocol 20 reader sees it: an event written under a protocol 19 name is
 * renamed, and its payload given the fields the new type carries (`kind` on an answered
 * interaction). Any other event is returned as it is.
 */
export function currentEvent<E extends { type: string; payload?: unknown }>(event: E): E {
  const type = currentEventType(event.type, event.payload);
  const payload = event.payload;
  if (type === event.type) return event;
  if (!isPayloadRecord(payload)) return { ...event, type };
  if (event.type === "command.approve") return { ...event, type, payload: { ...payload, kind: "approval" } };
  if (event.type === "command.respond") return { ...event, type, payload: { ...payload, kind: "response" } };
  return { ...event, type };
}

/** Protocol 19's name for each protocol 20 type it had under another name. */
const PROTOCOL_19_TYPES: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(LEGACY_EVENT_TYPES)
    .filter(([legacy]) => legacy !== "command.approve" && legacy !== "command.respond" && legacy !== "workspace.attached")
    .map(([legacy, now]) => [now, legacy])
);

/**
 * An event as a protocol 19 client reads it: a renamed type under its protocol 19 name (an
 * answered interaction as `command.approve` or `command.respond`, a sandbox state as
 * `environment.state`). Types new in protocol 20 pass through: clients ignore types they do not
 * know.
 */
export function protocol19Event<E extends { type: string; payload?: unknown }>(event: E): E {
  if (event.type === "interaction.answered")
    return { ...event, type: isPayloadRecord(event.payload) && event.payload.kind === "approval" ? "command.approve" : "command.respond" };
  if (event.type === "sandbox.starting" || event.type === "sandbox.running" || event.type === "sandbox.stopped")
    return { ...event, type: "environment.state" };
  const legacy = PROTOCOL_19_TYPES[event.type];
  return legacy === undefined ? event : { ...event, type: legacy };
}

/** The stored types a filter on `types` must read: each type and its protocol 19 names. */
export function storedEventTypes(types: readonly string[]): string[] {
  const stored = new Set<string>(types);
  for (const [legacy, now] of Object.entries(LEGACY_EVENT_TYPES)) if (stored.has(now)) stored.add(legacy);
  if (types.some((type) => type.startsWith("sandbox.") && type !== "sandbox.command_completed")) stored.add("environment.state");
  return [...stored];
}

type EventSchemaOf<T extends EventType> = z.ZodObject<
  typeof eventEnvelope & {
    type: z.ZodLiteral<T>;
    payload: (typeof EVENT_CATALOG)[T]["payload"];
  }
>;
function eventSchema<T extends EventType>(type: T): EventSchemaOf<T> {
  return z.object({
    ...eventEnvelope,
    type: z.literal(type),
    payload: EVENT_CATALOG[type].payload,
  }) as unknown as EventSchemaOf<T>;
}
/** One schema per event type, keyed by type (the OpenAPI components). */
export const EVENT_SCHEMAS = Object.fromEntries(
  EVENT_TYPES.map((type) => [type, eventSchema(type)])
) as { [T in EventType]: EventSchemaOf<T> };
/** A session event of a known type, discriminated on `type`. */
export const SessionEventSchema = z.discriminatedUnion(
  "type",
  EVENT_TYPES.map((type) => EVENT_SCHEMAS[type]) as unknown as [
    EventSchemaOf<EventType>,
    ...EventSchemaOf<EventType>[],
  ]
);
export type SessionEvent = {
  [T in EventType]: z.infer<EventSchemaOf<T>>;
}[EventType];
/** The session event of type `T`. */
export type SessionEventOf<T extends EventType> = Extract<SessionEvent, { type: T }>;
/**
 * Reads one event from the wire: typed when its type is in the catalog and it matches, else
 * the bare envelope (a newer Runtime's type, which a client ignores). Throws only when even
 * the envelope does not match.
 */
export function parseSessionEvent(value: unknown): SessionEvent | LiveEvent {
  const current =
    isPayloadRecord(value) && typeof value.type === "string" ? currentEvent(value as { type: string }) : value;
  const known = SessionEventSchema.safeParse(current);
  if (known.success) return known.data as SessionEvent;
  return LiveEventSchema.parse(current);
}
export const SessionItemsResponseSchema = z.object({
  items: z.array(SessionEventSchema),
  cursor: z.string().nullable(),
});
export type SessionItemsResponse = {
  items: (SessionEvent | LiveEvent)[];
  cursor: string | null;
};

export type TranscriptEvent = SessionEventOf<TranscriptEventType>;
/** Types a transcript event's payload; `undefined` for other types or a malformed payload. */
export function parseTranscriptEvent(
  event: LiveEvent
): TranscriptEvent | undefined {
  event = currentEvent(event);
  if (!Object.hasOwn(TRANSCRIPT_PAYLOADS, event.type)) return undefined;
  const parsed =
    TRANSCRIPT_PAYLOADS[event.type as TranscriptEventType].safeParse(
      event.payload
    );
  return parsed.success
    ? ({ ...event, payload: parsed.data } as TranscriptEvent)
    : undefined;
}
export const ProtocolRangeSchema = z
  .object({
    min: z.number().int(),
    max: z.number().int(),
    features: z.array(z.string()),
  })
  .strict();

export const HealthResponseSchema = z
  .object({
    status: z.literal("ok"),
    service: z.string(),
    version: z.string(),
    protocol: ProtocolRangeSchema,
    coreVersion: z.string(),
    hostId: z.string(),
    pid: z.number().int(),
  })
  .strict();
export const ReadyResponseSchema = z.object({
  status: z.enum(["ready", "not_ready"]),
  service: z.string(),
  checks: z.record(z.string(), z.boolean()),
  /** The open Tenant's harnesses: `connected` counts those on the Harness API listener. */
  harness: z
    .object({ mode: z.enum(["remote", "in-process"]), connected: z.number().int().nonnegative() })
    .optional(),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
export type ReadyResponse = z.infer<typeof ReadyResponseSchema>;

export const ProtocolRejectedResponseSchema = z
  .object({
    status: z.literal("rejected"),
    code: z.literal("protocol_unsupported"),
    protocol: ProtocolRangeSchema,
  })
  .strict();
export type ProtocolRejectedResponse = z.infer<
  typeof ProtocolRejectedResponseSchema
>;

export const TenantEnvelopeSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1),
    schemaVersion: z.number().int(),
  })
  .strict();
export type TenantEnvelope = z.infer<typeof TenantEnvelopeSchema>;

/**
 * Why a Host's Tenant is not open (`HostTenant.cause`): it could not be opened, and the Host
 * fails readiness until the cause is repaired and the Host restarted. `database-layout-old`:
 * the database was written by a Runtime from before one Tenant per installation; this release
 * starts fresh on a new database.
 */
export const TenantCauseSchema = z
  .object({
    code: z.enum([
      "kek-missing",
      "corrupt",
      "schema-too-new",
      "migration-failed",
      "envelope-invalid",
      "open-timeout",
      "open-failed",
      "database-layout-old",
    ]),
    message: z.string(),
    repair: z.string(),
  })
  .strict();
export type TenantCause = z.infer<typeof TenantCauseSchema>;

/**
 * The Host's one Tenant. `unavailable` while it opens, when opening it failed (`cause`), or
 * when it is closing.
 */
export const HostTenantSchema = z
  .object({
    /** Null until the Tenant row has been read (an old or newer database). */
    id: z.string().min(1).nullable(),
    name: z.string().nullable(),
    state: z.enum(["open", "unavailable"]),
    envelope: TenantEnvelopeSchema.nullable(),
    cause: TenantCauseSchema.optional(),
  })
  .strict();
export type HostTenant = z.infer<typeof HostTenantSchema>;

/** A stream relay's state. */
export const StreamRelayStatusSchema = z
  .object({
    /** This process holds the replication slot (one process per slot does). */
    active: z.boolean(),
    /** Committed transactions not yet fully in S2. */
    pendingTxs: z.number().int().nonnegative(),
    /** Events queued for S2. */
    pendingRows: z.number().int().nonnegative(),
    /** The last position acknowledged to the slot. */
    confirmed: z.string().nullable(),
    /** Reconciliations of the record with S2 since start (a new or lost slot). */
    reconciliations: z.number().int().nonnegative(),
    lastError: z.string().nullable(),
    /** WAL bytes the slot holds that the relay has not confirmed, when known. */
    lagBytes: z.number().nonnegative().optional(),
  })
  .strict();
export type StreamRelayStatus = z.infer<typeof StreamRelayStatusSchema>;

/**
 * The Tenant's harnesses: `in-process` runs one in core's process; `remote` waits for
 * harnesses on the Harness API listener. `sandboxes` says one that serves the Tenant's
 * sandboxes (their `/workspace` folders) is connected (protocol 21; `workspace` before).
 */
export const HarnessStatusSchema = z
  .object({
    mode: z.enum(["in-process", "remote"]),
    connected: z.number().int().nonnegative(),
    sandboxes: z.boolean(),
  })
  .strict();
export type HarnessStatus = z.infer<typeof HarnessStatusSchema>;

/**
 * A key of the Tenant (`/v1/tenant/keys`, `nylorun-operate keys`), named by its id
 * (`APPLICATION_KEY_ID_PATTERN`), with its role. The Runtime keeps only its hash.
 */
export const OperatorKeySchema = z
  .object({
    id: z.string().min(1),
    role: z.string().min(1),
    /** When the current key was issued: created, or last rotated. */
    createdAt: z.string().min(1),
  })
  .strict();
export type OperatorKey = z.infer<typeof OperatorKeySchema>;
/** `GET /v1/tenant/keys`: the Tenant's keys, by id. */
export const ListOperatorKeysResponseSchema = z
  .object({ keys: z.array(OperatorKeySchema) })
  .strict();
export type ListOperatorKeysResponse = z.infer<typeof ListOperatorKeysResponseSchema>;
/** `PUT /v1/tenant/keys/{keyId}`: the new key, shown this once; `rotated` when it replaced one. */
export const PutOperatorKeyResponseSchema = OperatorKeySchema.extend({
  key: z.string().regex(/^[0-9a-f]{64}$/),
  rotated: z.boolean(),
}).strict();
export type PutOperatorKeyResponse = z.infer<typeof PutOperatorKeyResponseSchema>;
/** `DELETE /v1/tenant/keys/{keyId}`: the key no longer authenticates. */
export const DeleteOperatorKeyResponseSchema = z
  .object({ id: z.string().min(1), deleted: z.literal(true) })
  .strict();
export type DeleteOperatorKeyResponse = z.infer<typeof DeleteOperatorKeyResponseSchema>;

/**
 * `.nylorun/link.json`: the installation a Project uses. Format 3 names the local `tenant`
 * that `nylorun start` created or attached; `tenantId` is information only, since nothing in a
 * request selects a Tenant. Formats 0–2 are from older releases; they parse so readers can say
 * why they refuse them.
 */
export const ProjectLinkFileSchema = z
  .object({
    format: z
      .union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)])
      .default(0),
    /** The local Tenant's name (format 3); absent for an installation that is not local. */
    tenant: z.string().min(1).optional(),
    hostUrl: z.string().min(1),
    hostId: z.string().min(1),
    tenantId: z.string().min(1).optional(),
  })
  .passthrough();
export type ProjectLinkFile = z.infer<typeof ProjectLinkFileSchema>;

/**
 * `.nylorun/credentials.json`: the Project's application key and, from protocol 8, its
 * management key. Still format 1: readers that predate the management key ignore it.
 */
export const ProjectCredentialsFileSchema = z
  .object({
    format: z.union([z.literal(0), z.literal(1)]).default(0),
    applicationKey: z.string().regex(/^[0-9a-f]{64}$/),
    principalId: z.string().min(1),
    managementKey: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    managementPrincipalId: z.string().min(1).optional(),
  })
  .passthrough();
export type ProjectCredentialsFile = z.infer<
  typeof ProjectCredentialsFileSchema
>;

export const HostModelViewSchema = z.union([
  z.object({ configured: z.literal(false) }).strict(),
  z
    .object({
      configured: z.literal(true),
      provider: z.string(),
      model: z.string(),
      authType: z.enum(HOST_MODEL_AUTH_TYPES),
      baseUrl: z.string().optional(),
      settings: CustomModelSettingsSchema.optional(),
    })
    .strict(),
]);

/**
 * A session's own model (Host feature `session-model`): one of a connected provider's models,
 * used by the session's turns in place of the Tenant's model. Choosing one changes nothing else:
 * not the Tenant's model, nor another session's.
 */
export const SessionModelChoiceSchema = z
  .object({
    provider: z.string().min(1),
    model: z.string().min(1),
  })
  .strict();
export type SessionModelChoice = z.infer<typeof SessionModelChoiceSchema>;

/** `PUT /v1/sessions/{id}/model`: the model the session's next turns use. */
export const PutSessionModelRequestSchema = SessionModelChoiceSchema;

/**
 * `PUT /v1/sessions/{id}/agent` (Host feature `session-agent`): the version of its agent the
 * session moves to, `name@n`, at its next turn's start. Its current version clears a move asked
 * before.
 */
export const PutSessionAgentRequestSchema = z.object({ agent: z.string().min(1).max(200) }).strict();
export type PutSessionAgentRequest = z.infer<typeof PutSessionAgentRequestSchema>;
export type PutSessionModelRequest = z.infer<typeof PutSessionModelRequestSchema>;

/**
 * The model a session's next turn uses: its own (`source: "session"`) while its provider is
 * connected, else the Tenant's (`source: "tenant"`). `choice` is what the session chose, kept
 * while its provider is disconnected.
 */
export const SessionModelViewSchema = z.union([
  z
    .object({
      configured: z.literal(false),
      choice: SessionModelChoiceSchema.optional(),
    })
    .strict(),
  z
    .object({
      configured: z.literal(true),
      source: z.enum(["session", "tenant"]),
      provider: z.string(),
      model: z.string(),
      baseUrl: z.string().optional(),
      choice: SessionModelChoiceSchema.optional(),
    })
    .strict(),
]);
export type SessionModelView = z.infer<typeof SessionModelViewSchema>;

/** What `TenantStatusSchema` holds but the Tenant's sandboxes. */
const tenantStatusBase = z
  .object({
    tenant: TenantEnvelopeSchema,
    path: z.string().min(1),
    checks: z
      .object({
        store: z.boolean(),
        scheduler: z.boolean(),
        model: z.boolean(),
        schema: z.boolean(),
      })
      .strict(),
    model: HostModelViewSchema,
    counts: z
      .object({
        sessions: z.number().int().nonnegative(),
        runningSessions: z.number().int().nonnegative(),
        uncertainEffects: z.number().int().nonnegative(),
      })
      .strict(),
    sandbox: z
      .object({
        backend: z.string().nullable(),
        retained: z.number().int().nonnegative(),
      })
      .strict(),
    /** The Tenant's harnesses. */
    harness: HarnessStatusSchema.optional(),
    /**
     * Durable Session Execution invocations of this Tenant that need an operator: paused
     * after exhausting retries, or backing off after failures. Absent when the execution
     * cannot report them; `error` when it could not be asked.
     */
    execution: z
      .object({
        stuckInvocations: z.array(
          z
            .object({
              id: z.string(),
              status: z.string(),
              service: z.string(),
              handler: z.string(),
              key: z.string(),
              retryCount: z.number().int().nonnegative(),
              lastFailure: z.string().optional(),
              modifiedAt: z.string().optional(),
            })
            .strict(),
        ),
        error: z.string().optional(),
      })
      .strict()
      .optional(),
    /**
     * This Tenant's Durable Streams: whether the service answers, its basin, the events
     * committed but not yet relayed, and how far the relay is behind.
     */
    streams: z
      .object({
        reachable: z.boolean(),
        basin: z
          .object({
            ready: z.boolean(),
            failures: z.number().int().nonnegative(),
            lastError: z.string().nullable(),
          })
          .strict(),
        /** The basin generation session streams are in (a reset moves to the next). */
        generation: z.number().int().nonnegative(),
        /** The Tenant's own relay; null when the Host's relay serves it. */
        relay: StreamRelayStatusSchema.nullable(),
      })
      .strict()
      .optional(),
  })
  .strict();

const seedModelSchema = PutHostModelRequestSchema.omit({
  requestId: true,
  idempotencyKey: true,
});

export const SeedTenantConfigRequestSchema = z
  .object({
    requestId: RequestIdSchema,
    sandbox: z
      .object({
        /**
         * Ignored: the Runtime's sandboxes are pods, chosen by the Tenant's cluster. `virtual`
         * parses so that an older client's seed is still accepted.
         */
        backend: z.enum(["auto", "virtual"]).optional(),
        /** Seeds Tenant setting `environments.config` when it is absent. */
        config: TenantEnvironmentsConfigSchema.optional(),
      })
      .strict()
      .optional(),
    model: seedModelSchema.optional(),
    /**
     * The Tenant's model calls use the Runtime's deterministic fixture model instead of its
     * host model, e.g. for the Tenant a smoke check resets (scripts/lib/stack-tenant.mjs). Stored
     * as Tenant setting `model.fixture`. Host feature `tenant-fixture-model`.
     */
    fixtureModel: z.literal(true).optional(),
  })
  .strict();
export type SeedTenantConfigRequest = z.infer<
  typeof SeedTenantConfigRequestSchema
>;

export const SeedTenantConfigResponseSchema = z
  .object({
    applied: z.array(z.string()),
    kept: z.array(z.string()),
  })
  .strict();
export type SeedTenantConfigResponse = z.infer<
  typeof SeedTenantConfigResponseSchema
>;


/**
 * Acting for a subject (Host feature `subject-headers`): what an application principal may
 * narrow a request to. `agents:read` reads agents (definitions) and `agents:publish` publishes
 * and deletes them; `sessions:own` reaches the subject's own sessions: opens them, runs their
 * turns, and reads and changes their sandboxes and secrets.
 */
export const SUBJECT_SCOPES = ["agents:read", "agents:publish", "sessions:own"] as const;
export type SubjectScope = (typeof SUBJECT_SCOPES)[number];
/**
 * The scopes a protocol names otherwise: `agents:*` names agents (definitions) since protocol
 * 19, and sessions own their sandboxes since protocol 21, so a caller or identity file naming one
 * of these is refused with the new name rather than read as another grant.
 */
export const RENAMED_SCOPES: Readonly<Record<string, string>> = {
  "agents:write": "sessions:own",
  "agent-manifests:write": "agents:publish",
  "workspaces:read": "sessions:own",
  "workspaces:write": "sessions:own",
};
/**
 * Retired scopes: `Nylorun-Scopes` may still name them (older clients do), and they grant
 * nothing. `vaults:own` left in protocol 7; `tenant:settings` in protocol 8, when the Tenant's
 * settings moved to the Management API, which no subject reaches.
 */
const RETIRED_SUBJECT_SCOPES: readonly string[] = ["vaults:own", "tenant:settings"];

/**
 * 1–200 visible ASCII characters; spaces only inside.
 * An identifier's grammar is the protocol's: it crosses the Runtime API, tokens and grants
 * and means the same in every installation, so its length is a constant of protocol 15, not a
 * setting.
 */
const SUBJECT_PATTERN = /^[\x21-\x7e](?:[\x20-\x7e]{0,198}[\x21-\x7e])?$/;
/**
 * The owner of a session opened for no person: an MCP server's identity header
 * names nobody for it. A reserved subject.
 */
export const INSTALLATION_OWNER = "installation";
/** Owner ids the Runtime uses itself: `host` (the model vault's) and `installation`. */
const RESERVED_SUBJECTS = new Set(["host", INSTALLATION_OWNER]);

/** A valid subject: 1–200 visible ASCII characters, not reserved by the Runtime. */
export function isSubject(value: unknown): value is string {
  return (
    typeof value === "string" &&
    SUBJECT_PATTERN.test(value) &&
    !RESERVED_SUBJECTS.has(value)
  );
}

/**
 * Validates `Nylorun-Subject` and `Nylorun-Scopes`. Returns the subject and its scopes, or a
 * message naming what is wrong. Scopes are required: the Runtime never grants a default.
 */
export function parseSubjectHeaders(
  subject: string,
  scopes: string | undefined,
):
  | { ok: true; subject: string; scopes: ReadonlySet<SubjectScope> }
  | { ok: false; message: string } {
  if (!SUBJECT_PATTERN.test(subject))
    return {
      ok: false,
      message: "Nylorun-Subject must be 1-200 visible ASCII characters",
    };
  if (RESERVED_SUBJECTS.has(subject))
    return { ok: false, message: `Subject ${subject} is reserved` };
  const named = (scopes ?? "").split(" ").filter(Boolean);
  if (named.length === 0)
    return {
      ok: false,
      message: "Nylorun-Scopes is required with Nylorun-Subject",
    };
  const names = named.filter((name) => !RETIRED_SUBJECT_SCOPES.includes(name));
  if (names.includes("sandboxes:write") || names.includes("environments:write"))
    return {
      ok: false,
      message: "environments:write (sandboxes:write before protocol 11) is sessions:own in protocol 21",
    };
  const renamed = names.filter((name) => RENAMED_SCOPES[name] !== undefined);
  if (renamed.length > 0)
    return {
      ok: false,
      message: renamed.map((name) => `${name} is ${RENAMED_SCOPES[name]} now`).join("; "),
    };
  const unknown = names.filter((name) => !(SUBJECT_SCOPES as readonly string[]).includes(name));
  if (unknown.length > 0)
    return { ok: false, message: `Unknown scope ${unknown.join(", ")}` };
  return {
    ok: true,
    subject,
    scopes: new Set(names as SubjectScope[]),
  };
}

// --- token callers (Host feature `trusted-issuers`) ------------------------------------------

/**
 * Scopes a token caller (a trusted issuer's token) may carry: never `agents:publish`.
 * `sessions:own` reaches only its subject's own sessions and their sandboxes.
 */
export const TOKEN_SCOPES = ["agents:read", "sessions:own"] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number];
/**
 * The `iss` of every token a Tenant's Runtime signs itself: capability links, run, host and
 * egress tokens.
 */
export function tenantTokenIssuer(tenantId: string): string {
  return `urn:nylorun:tenant:${tenantId}`;
}

/** The Agents a caller reaches: `*` for every one, or Agent grants (ids and `p/*` prefixes). */
const AgentAllowlistSchema = z.union([
  z.literal("*"),
  z.array(z.string().min(1)),
]);

export const SIGNING_KEY_STATES = ["standby", "current", "previous", "revoked"] as const;
export type SigningKeyState = (typeof SIGNING_KEY_STATES)[number];

/** A public JSON Web Key as the JWKS publishes it. */
export const PublicJwkSchema = z
  .object({
    kty: z.literal("EC"),
    /** P-384 (ES384); P-256 (ES256) for keys made before ES384. */
    crv: z.enum(["P-384", "P-256"]),
    x: z.string(),
    y: z.string(),
    kid: z.string(),
    alg: z.enum(["ES384", "ES256"]),
    use: z.literal("sig"),
  })
  .strict();
export type PublicJwk = z.infer<typeof PublicJwkSchema>;

export const SigningKeyViewSchema = z
  .object({
    id: z.string(),
    state: z.enum(SIGNING_KEY_STATES),
    /** ES384; ES256 for keys made before ES384. */
    alg: z.enum(["ES384", "ES256"]),
    publicKey: PublicJwkSchema,
    createdAt: z.string(),
    activatedAt: z.string().nullable(),
    retiredAt: z.string().nullable(),
    revokedAt: z.string().nullable(),
  })
  .strict();
export type SigningKeyView = z.infer<typeof SigningKeyViewSchema>;

export const SigningKeyListSchema = z
  .object({ keys: z.array(SigningKeyViewSchema) })
  .strict();
export const JwksSchema = z.object({ keys: z.array(PublicJwkSchema) }).strict();
export type Jwks = z.infer<typeof JwksSchema>;

export const RotateSigningKeysRequestSchema = z
  .object({ requestId: RequestIdSchema, force: z.boolean().optional() })
  .strict();
export const RevokeSigningKeyRequestSchema = z
  .object({ requestId: RequestIdSchema })
  .strict();

// --- trusted issuers (Host feature `trusted-issuers`) --------------------------------------

/**
 * Scopes a trusted issuer's tokens may carry (`allowedScopes` in the identity file): the
 * token scopes, and `studio`, an operator scope no Runtime route requires (Studio
 * admits a person who holds it, Tenant-wide).
 */
export const ISSUER_SCOPES = [...TOKEN_SCOPES, "studio"] as const;
export type IssuerScope = (typeof ISSUER_SCOPES)[number];
/** Every scope a caller can hold: the subject scopes, and an issuer token's `studio`. */
export const CALLER_SCOPES = [...SUBJECT_SCOPES, "studio"] as const;
export type CallerScope = (typeof CALLER_SCOPES)[number];


// --- origins ---------------------------------------------------------------------------------

/** True for a serialized web origin: `scheme://host[:port]`, lowercase, no path. */
export function isSerializedOrigin(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    (url.protocol === "https:" || url.protocol === "http:") &&
    url.origin === value &&
    // Host names only: no wildcards or other characters URL parsing lets through.
    /^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*|\[[0-9a-f:.]+\])$/.test(url.hostname)
  );
}

// Successful answers of the Runtime and Management APIs that had no schema of their own. With the
// request schemas above they describe every body the Runtime sends (its OpenAPI document).


export const SESSION_STATUSES = [
  "idle",
  "runnable",
  "running",
  "waiting",
  "paused",
  "uncertain",
  "completed",
  "failed",
  "cancelled",
] as const;
/** What every session read carries; `SessionSummarySchema` adds its agent and sandbox. */
const sessionSummaryBase = z
  .object({
    id: z.string(),
    ownerUserId: z.string(),
    status: z.enum(SESSION_STATUSES),
    activeTurnId: z.string().nullable(),
  })
  .strict();
/** What a session's own read carries; `SessionViewSchema` adds its agent and sandbox. */
const sessionViewBase = z
  .object({
    id: z.string(),
    ownerUserId: z.string(),
    /** The hash of the loop manifest the session pinned. */
    manifestHash: z.string(),
    status: z.enum(SESSION_STATUSES),
    activeTurnId: z.string().nullable(),
    /** Messages waiting in the session's queue for the next turn (protocol 17). */
    queuedMessages: z.number().int().nonnegative(),
    /**
     * The harness that runs the session's turns, pinned when it opened: its
     * manifest's `harness.id`, else `nylorun`.
     */
    harness: z.string(),
    /**
     * Why the session takes no new turn, when it is closed: `protocol_16` for a session opened
     * before protocol 16 (from a definition), `protocol_13` for a session opened
     * before protocol 13, `protocol_11` for one opened before protocol 11 (a new turn is
     * `409 session_closed`; its history stays readable).
     */
    closedReason: z.string().optional(),
    mcpSnapshot: z.record(z.string(), z.unknown()).nullable(),
    mcpDiagnostics: z.array(z.record(z.string(), z.unknown())),
    /**
     * The model the session's turns call and why (`SessionModelRecord`): as its last turn
     * started, or as the session opened or chose it since. Null for a flow and while the Tenant
     * has no model.
     */
    model: SessionModelRecordSchema.nullable(),
    /**
     * The version of its agent the session moves to at its next turn's start (Host feature
     * `session-agent`); absent when none was asked.
     */
    nextAgent: z.object({ name: z.string(), version: z.number().int() }).strict().optional(),
    /** What the session waits on: interactions, approvals, timers. */
    waits: z.unknown().optional(),
    error: z.string().optional(),
    uncertainEffects: z.array(
      z
        .object({
          effectId: z.string(),
          turnId: z.string(),
          kind: z.string(),
          error: z.unknown(),
        })
        .strict(),
    ),
  })
  .strict();

/** An AGENTS.md file a sandbox call's folders brought (`AgentsMdFile`). */
export const AgentsMdFileSchema = z
  .object({
    path: z.string(),
    status: z.enum(["new", "updated", "removed"]),
    sha256: z.string().optional(),
    text: z.string().optional(),
    bytes: z.number().int().nonnegative().optional(),
    truncated: z.literal(true).optional(),
  })
  .strict();

/**
 * A sandbox tool call's answer (`POST …/sandbox/:tool`): its output, or why it failed. A call our
 * engine makes in a run may also carry the AGENTS.md files its folders brought (`agentsMd`).
 */
export const SandboxToolOutcomeSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("completed"),
      output: z.unknown(),
      agentsMd: z.object({ files: z.array(AgentsMdFileSchema) }).strict().optional(),
    })
    .strict(),
  z
    .object({ kind: z.literal("failed"), code: z.string(), message: z.string() })
    .strict(),
]);
export type SandboxToolOutcome = z.infer<typeof SandboxToolOutcomeSchema>;

export const ResetTenantResponseSchema = z.object({ ok: z.literal(true) }).strict();
export type ResetTenantResponse = z.infer<typeof ResetTenantResponseSchema>;
/**
 * `GET /v1/tenant/models`: public provider and model names, no credentials. Each model says what
 * it reads (`inputs`: its catalog's list and the operator's additions) and what the operator may
 * add (`addableInputs`, protocol 12).
 */
export const HostModelCatalogSchema = z
  .object({
    providers: z.array(
      z
        .object({
          id: z.string(),
          name: z.string(),
          models: z.array(
            z
              .object({
                id: z.string(),
                name: z.string(),
                inputs: z.array(ModelInputSchema),
                addableInputs: z.array(ModelInputSchema),
                /**
                 * The reasoning effort levels the model takes, up to the operator's ceiling
                 * (Host feature `model-effort`); empty for a model that doesn't reason. Absent
                 * from an older Runtime's answer.
                 */
                efforts: z.array(EffortLevelSchema).optional(),
              })
              .strict(),
          ),
        })
        .strict(),
    ),
  })
  .strict();
export type HostModelCatalog = z.infer<typeof HostModelCatalogSchema>;
export const HostModelProviderInfoSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    model: z.string(),
    authType: z.enum(HOST_MODEL_AUTH_TYPES),
    baseUrl: z.string().optional(),
    settings: CustomModelSettingsSchema.optional(),
    /** What the provider's selected model reads (protocol 12); absent for a model unknown here. */
    inputs: z.array(ModelInputSchema).optional(),
    lastUpdated: z.string(),
    active: z.boolean(),
  })
  .strict();
/**
 * `PUT /v1/tenant/models/inputs`: the inputs one catalog model reads (protocol 12), replacing
 * what the operator added before. Its catalog's own inputs always stay; an empty list removes
 * the additions. A custom endpoint sets `settings.inputs` on `PUT /v1/tenant/model` instead.
 */
export const PutModelInputsRequestSchema = z
  .object({
    requestId: RequestIdSchema.optional(),
    provider: z.string().min(1),
    model: z.string().min(1),
    inputs: z.array(ModelInputSchema),
  })
  .strict();
export type PutModelInputsRequest = z.infer<typeof PutModelInputsRequestSchema>;
/** What one catalog model reads now: its catalog's inputs and the operator's additions. */
export const ModelInputsViewSchema = z
  .object({
    provider: z.string(),
    model: z.string(),
    inputs: z.array(ModelInputSchema),
  })
  .strict();
export type ModelInputsView = z.infer<typeof ModelInputsViewSchema>;
export const ListProvidersResponseSchema = z
  .object({ providers: z.array(HostModelProviderInfoSchema) })
  .strict();
export type ListProvidersResponse = z.infer<typeof ListProvidersResponseSchema>;
/**
 * A provider's key, tested on request (`POST /v1/tenant/providers/{provider}/test`): one short
 * call to its model with the stored credential. `code` and `message` say why a failed call
 * failed (`auth` for a rejected key); never the reply or the key.
 */
export const HostModelTestSchema = z
  .object({
    provider: z.string(),
    model: z.string(),
    ok: z.boolean(),
    code: z.string().optional(),
    message: z.string().optional(),
    ms: z.number().int().nonnegative(),
  })
  .strict();
export type HostModelTest = z.infer<typeof HostModelTestSchema>;
const SandboxResourcesLimitSchema = z
  .object({ cpus: z.number(), memoryMiB: z.number() })
  .strict();
/**
 * A Tenant's Environment settings with every default applied (sizes in MiB): the configuration in
 * force. `GET /v1/tenant/sandbox` answers it as `effective`, beside `config`, the settings as set.
 */
export const EffectiveSandboxConfigSchema = z
  .object({
    limits: z
      .object({
        network: z.array(z.string()),
        resources: SandboxResourcesLimitSchema,
        defaultResources: SandboxResourcesLimitSchema,
        idle: z.string(),
        /** The most Environments the Tenant may hold. */
        environments: z.number().int().nonnegative().optional(),
      })
      .strict(),
    /** Pods (Host feature `sandbox-pods`): the pod's stop grace. */
    /** `deleteAfter`: the retention of sessions with `keep: false`; absent when the Tenant sets none. */
    lifecycle: z.object({ stopGrace: z.string(), deleteAfter: z.string().optional() }).strict().optional(),
    /** Where each harness may run. */
    placement: z
      .record(z.string(), z.object({ hosts: z.array(z.enum(PLACEMENT_HOSTS)) }).strict())
      .optional(),
  })
  .strict();
export type EffectiveSandboxConfig = z.infer<typeof EffectiveSandboxConfigSchema>;
/**
 * `local`: pods, the sandbox the engine runs in. `virtual` was removed; it parses only in the
 * answer of a Runtime from before.
 */
const SandboxBackendNameSchema = z.enum(["virtual", "local"]);
const SandboxIsolationSchema = z.enum(["process", "container"]);
/**
 * `GET` and `PUT /v1/tenant/sandbox`: the backend chosen, the Tenant's settings as it set them
 * (`config`) and the configuration in force (`effective`).
 */
export const TenantSandboxViewSchema = z
  .object({
    preference: z.union([z.literal("auto"), SandboxBackendNameSchema]),
    backend: SandboxBackendNameSchema.nullable(),
    isolation: SandboxIsolationSchema.nullable(),
    reason: z.string(),
    probes: z.array(
      z
        .object({
          name: SandboxBackendNameSchema,
          available: z.boolean(),
          isolation: SandboxIsolationSchema,
          reason: z.string().optional(),
          version: z.string().optional(),
        })
        .strict(),
    ),
    defaultImage: z.string(),
    /**
     * The Tenant's settings as stored (Tenant setting `environments.config`): only what it set,
     * with no defaults, in exactly the shape `PUT /v1/tenant/sandbox` takes. Put it back, changed,
     * to change one setting and keep the others. `{}` when the Tenant set nothing.
     */
    config: TenantEnvironmentsConfigSchema,
    /** The configuration in force: `config` with every default filled in, sizes in MiB. */
    effective: EffectiveSandboxConfigSchema,
    /**
     * The Tenant's cluster for pod sandboxes (`nylorun local sandbox enable`), as the sandboxes
     * service reports it; null without one, or when the service does not answer.
     */
    cluster: z
      .object({
        namespace: z.string(),
        context: z.string(),
        ready: z.boolean(),
        /** What runs the pods: `agent-sandbox` Sandboxes, or `substrate` actors (preview). */
        backend: z.enum(["agent-sandbox", "substrate"]).optional(),
        /** With backend `substrate`: the Tenant's atespace and Substrate's version. */
        atespace: z.string().optional(),
        controllerVersion: z.string().optional(),
        networkPolicy: z.object({ enforced: z.boolean(), probedAt: z.string().optional() }).optional(),
      })
      .nullable()
      .optional(),
  })
  .strict();
export type TenantSandboxView = z.infer<typeof TenantSandboxViewSchema>;

/**
 * What a usage total or a budget covers: the whole Tenant, the Agents made from one agent manifest
 * (`manifest`, by its name; scope `agent` keyed a definition id before protocol 16), or one turn.
 */
export const ModelUsageScopeSchema = z.enum(["tenant", "manifest", "turn"]);
export type ModelUsageScope = z.infer<typeof ModelUsageScopeSchema>;

/** `GET /v1/tenant/usage`: which rows of the model usage ledger to total. */
export const ModelUsageQuerySchema = z
  .object({
    scope: ModelUsageScopeSchema.default("tenant"),
    /** The manifest's name or the turn id; required for those scopes. */
    id: z.string().min(1).optional(),
    /** The current UTC day or month, or every row. */
    period: z.enum(["day", "month", "total"]).default("total"),
  })
  .strict();
export type ModelUsageQuery = z.infer<typeof ModelUsageQuerySchema>;

/** The model calls the ledger recorded for one scope and period, and what they cost. */
export const ModelUsageTotalsSchema = z
  .object({
    scope: ModelUsageScopeSchema,
    id: z.string().optional(),
    period: z.enum(["day", "month", "total"]),
    /** When the period started (ISO); absent for `total`. */
    since: z.string().optional(),
    calls: z.number().int().nonnegative(),
    tokens: z.number().int().nonnegative(),
    /** pi-ai's catalog price; custom endpoints count as $0. */
    costUsd: z.number().nonnegative(),
  })
  .strict();
export type ModelUsageTotals = z.infer<typeof ModelUsageTotalsSchema>;

/**
 * A hard cap on model spend. Before each call the model gate checks the scope's spend (and its
 * calls in flight) against the cap; once it is reached the call fails with `budget_exhausted`
 * and the turn with `model.budget_exhausted`.
 */
export const ModelBudgetSchema = z
  .object({
    /**
     * `turn` caps every turn; `manifest` the sessions of every Agent made from one agent
     * manifest; `tenant` all of them.
     */
    scope: ModelUsageScopeSchema,
    /** The agent manifest's name; `manifest` only. */
    id: z.string().min(1).optional(),
    /** The UTC period spend counts over; `manifest` and `tenant` only. */
    period: z.enum(["day", "month"]).optional(),
    /** pi-ai's catalog price; custom endpoints count as $0, so cap them in tokens. */
    limitUsd: z.number().positive().optional(),
    limitTokens: z.number().int().positive().optional(),
  })
  .strict()
  .superRefine((budget, ctx) => {
    if (budget.limitUsd === undefined && budget.limitTokens === undefined)
      ctx.addIssue({ code: "custom", message: "A budget needs limitUsd, limitTokens or both" });
    if ((budget.scope === "manifest") !== (budget.id !== undefined))
      ctx.addIssue({ code: "custom", message: "A manifest budget names the agent manifest in id; other scopes take no id" });
    if ((budget.scope === "turn") === (budget.period !== undefined))
      ctx.addIssue({ code: "custom", message: "A turn budget takes no period; manifest and Tenant budgets need one" });
  });
export type ModelBudget = z.infer<typeof ModelBudgetSchema>;

/** `PUT /v1/tenant/budgets`: replaces every budget. An empty list removes them all. */
export const PutModelBudgetsRequestSchema = z
  .object({
    requestId: RequestIdSchema.optional(),
    /** At most the Tenant's Runtime limit `modelBudgets`, checked when they are put. */
    budgets: z.array(ModelBudgetSchema),
  })
  .strict()
  .superRefine((request, ctx) => {
    const seen = new Set<string>();
    for (const budget of request.budgets) {
      const key = `${budget.scope}:${budget.id ?? "*"}`;
      if (seen.has(key))
        ctx.addIssue({ code: "custom", message: `Two budgets for ${key}; set one per scope` });
      seen.add(key);
    }
  });
export type PutModelBudgetsRequest = z.infer<typeof PutModelBudgetsRequestSchema>;

export const ModelBudgetsSchema = z.object({ budgets: z.array(ModelBudgetSchema) }).strict();
export type ModelBudgets = z.infer<typeof ModelBudgetsSchema>;

/** What a tool policy rule does to a call it matches. */
export const TOOL_POLICY_EFFECTS = ["allow", "ask", "deny"] as const;
/** A test of one field of a tool call's input; every test it sets must hold. */
export const ToolInputConditionSchema = z
  .object({
    equals: jsonValue.optional(),
    in: z.array(jsonValue).min(1).optional(),
    gt: z.number().optional(),
    gte: z.number().optional(),
    lt: z.number().optional(),
    lte: z.number().optional(),
    /**
     * A regular expression the field's string value must match: at most the Tenant's Runtime
     * limit `toolRuleTextChars`, checked when the policy is put.
     */
    matches: z.string().min(1).optional(),
  })
  .strict()
  .superRefine((condition, ctx) => {
    if (Object.keys(condition).length === 0)
      ctx.addIssue({ code: "custom", message: "A condition sets at least one of equals, in, gt, gte, lt, lte or matches" });
    if (condition.matches !== undefined)
      try {
        new RegExp(condition.matches);
      } catch {
        ctx.addIssue({ code: "custom", path: ["matches"], message: `matches is not a regular expression: ${condition.matches}` });
      }
  });
export type ToolInputCondition = z.infer<typeof ToolInputConditionSchema>;
/**
 * One rule of the Tenant's tool policy, applied at the Tool Gate to every MCP tool call
 * of every harness, and to the operations the Runtime serves itself (`kind: "runtime"`). A
 * rule matches a call when every selector it sets matches: `tool` (the tool's identity: an MCP
 * tool's own name on its server, or a runtime operation:
 * `triggers`, `memory`, `schedule_wake`; never the name a harness gave the model; `*` for any run
 * of characters), `server` (an MCP server's name), `kind` (a runtime operation matches only a rule
 * that names `kind: "runtime"`), `agent` (the agent that calls it: the agent manifest's name, or the id of an agent used
 * as a tool or of a flow's agent; never an Agent's id; the session's root agent's name matches its
 * subagents' calls too, those of the agents it uses as tools) and `when` (fields of the input, by
 * dotted path). The strictest matching rule decides: `deny` refuses the call before it is sent,
 * `ask` holds it until a person approves it on the session (`approve`), `allow` runs it. A call no
 * rule matches runs. Sandbox tools never cross the gate; their network side is egress policy.
 *
 * A `tool` with `__` in it is refused (protocol 15): no declared tool's name has one, so it can
 * only be an MCP tool's model-facing `server__tool` name. Name an MCP tool by `server` and `tool`.
 */
export const ToolRuleSchema = z
  .object({
    effect: z.enum(TOOL_POLICY_EFFECTS),
    // The selectors, and `when`'s paths, are at most the Tenant's Runtime limit
    // `toolRuleFieldChars` long; `reason` at most `toolRuleTextChars` (checked when put).
    tool: z
      .string()
      .min(1)
      .optional()
      .meta({
        description:
          "The tool's identity: an MCP tool's own name on its `server`, never the name the model calls it by. `*` matches any run of characters; a name with `__` in it is refused",
      }),
    server: z.string().min(1).optional().meta({ description: "An MCP server's name; `*` matches any run of characters" }),
    kind: z
      .enum(["mcp", "http", "runtime"])
      .optional()
      .meta({ description: "mcp, or runtime: an operation the Runtime serves itself (triggers, memory, schedule_wake), which only a rule naming it matches. http is read and matches no call: HTTP tools are no longer supported" }),
    agent: z
      .string()
      .min(1)
      .optional()
      .meta({
        description:
          "The agent that calls the tool: the agent manifest's name, or the id of an agent used as a tool or of a flow's agent, never an Agent's id. The session's root agent's name also matches the calls of the agents it uses as tools. `*` matches any run of characters",
      }),
    when: z
      .record(z.string().min(1), ToolInputConditionSchema)
      .optional()
      .meta({ description: "Fields of the call's input by dotted path, each tested by every test its condition sets" }),
    /** Why the rule exists: shown with a held or denied call. */
    reason: z.string().min(1).optional(),
  })
  .strict()
  .superRefine((rule, ctx) => {
    if (rule.kind === "runtime" && rule.server !== undefined)
      ctx.addIssue({ code: "custom", path: ["server"], message: "A runtime operation has no server: leave server out of a rule of kind runtime" });
    if (rule.tool !== undefined && rule.tool.includes("__"))
      ctx.addIssue({
        code: "custom",
        path: ["tool"],
        message: `Name an MCP tool by \`server\` and \`tool\` (its own name on the server), not by a model-facing name such as '${rule.tool}'`,
      });
  });
export type ToolRule = z.infer<typeof ToolRuleSchema>;
/** `PUT /v1/tenant/tool-policy`: replaces every rule. An empty list allows every call. */
export const PutToolPolicyRequestSchema = z
  .object({
    requestId: RequestIdSchema.optional(),
    /** At most the Tenant's Runtime limit `toolRules`, checked when they are put. */
    rules: z.array(ToolRuleSchema),
  })
  .strict();
export type PutToolPolicyRequest = z.infer<typeof PutToolPolicyRequestSchema>;
/** The Tenant's tool policy; `updatedAt` is null until one is set. */
export const ToolPolicySchema = z
  .object({ rules: z.array(ToolRuleSchema), updatedAt: z.string().nullable() })
  .strict();
export type ToolPolicy = z.infer<typeof ToolPolicySchema>;

/** A deleted resource. */
export const DeletedResponseSchema = z.object({ id: z.string() }).strict();
export type DeletedResponse = z.infer<typeof DeletedResponseSchema>;

/**
 * The last frame of a session stream the Runtime ends: `event: nylorun.closed`, when the
 * token caller's token expires.
 */
export const StreamClosedFrameSchema = z
  .object({ reason: z.enum(["token_expired"]) })
  .strict();
export type StreamClosedFrame = z.infer<typeof StreamClosedFrameSchema>;
/**
 * The `code` of an AG-UI `RUN_ERROR` the Runtime sends: a rejection's code, or `session_busy`
 * (another turn is running) or `runtime_error` (the Runtime failed). Never an HTTP body's code.
 */
export const AgUiRunErrorCodeSchema = z.enum([
  ...ERROR_CODES,
  "runtime_error",
]);
export type AgUiRunErrorCode = z.infer<typeof AgUiRunErrorCodeSchema>;

// --- Studio embedding ---------------------------------------------------

/**
 * A Tenant id as Studio's routes accept it.
 * An identifier's grammar is the protocol's: it crosses the Runtime API, tokens and grants
 * and means the same in every installation, so its length is a constant of protocol 15, not a
 * setting.
 */
const STUDIO_TENANT_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** `POST /_studio/login-tokens` body. No `tenant` mints a Host-wide token (the CLI's `{}`). */
export const StudioLoginTokenRequestSchema = z
  .object({
    tenant: z.string().regex(STUDIO_TENANT_ID, "must be a Tenant id").optional(),
    subject: z
      .string()
      .refine(isSubject, "must be 1–200 visible ASCII characters")
      .optional(),
  })
  .strict();
export type StudioLoginTokenRequest = z.infer<typeof StudioLoginTokenRequestSchema>;

export const StudioLoginTokenResponseSchema = z.object({
  /** Single-use, valid for two minutes. */
  token: z.string().min(1),
  /** The cookie login URL; refused for a token limited to a Tenant. */
  url: z.string().min(1),
  expiresAt: z.string().min(1),
  tenant: z.string().nullable(),
  subject: z.string().nullable(),
});
export type StudioLoginTokenResponse = z.infer<typeof StudioLoginTokenResponseSchema>;

/** `POST /_studio/sessions` body: the login token an embedder passed in `init`. */
export const StudioSessionRequestSchema = z.object({ token: z.string().min(1) }).strict();
export type StudioSessionRequest = z.infer<typeof StudioSessionRequestSchema>;

export const StudioSessionResponseSchema = z.object({
  /** Bearer for every `/_studio/*` request; kept in memory only. */
  sessionToken: z.string().min(1),
  tenant: z.string().nullable(),
  subject: z.string().nullable(),
  expiresAt: z.string().min(1),
});
export type StudioSessionResponse = z.infer<typeof StudioSessionResponseSchema>;

/** Message protocol versions this release speaks. */
export const STUDIO_EMBED_PROTOCOLS = [1] as const;
export const STUDIO_EMBED_MESSAGE_TYPE = "nylorun.studio";

const HEX_COLOR = z.string().regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/);

/** The embedder's theme. Unknown keys are dropped, not rejected. */
export const StudioThemeSchema = z.object({
  mode: z.enum(["light", "dark"]),
  accent: HEX_COLOR.optional(),
  background: HEX_COLOR.optional(),
  foreground: HEX_COLOR.optional(),
});
export type StudioTheme = z.infer<typeof StudioThemeSchema>;

const EMBED_ROUTE = z
  .string()
  .regex(/^\/tenants\/[^/?#\s]+(?:\/[^?#\s]*)?$/, "must be a Studio route under /tenants/");

const EXTERNAL_URL = z.string().refine((value) => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}, "must be an http or https URL");

function embed<const K extends string, S extends z.ZodRawShape>(kind: K, shape: S) {
  return z.object({
    type: z.literal(STUDIO_EMBED_MESSAGE_TYPE),
    protocol: z.number().int().positive(),
    kind: z.literal(kind),
    ...shape,
  });
}

/** Every message between an embedder and Studio. */
export const StudioEmbedMessageSchema = z.discriminatedUnion("kind", [
  embed("ready", {
    protocols: z.array(z.number().int().positive()).min(1),
    studioVersion: z.string(),
  }),
  embed("init", {
    token: z.string().min(1),
    theme: StudioThemeSchema.optional(),
    route: EMBED_ROUTE.optional(),
  }),
  embed("token.refresh", { token: z.string().min(1) }),
  embed("theme.changed", { theme: StudioThemeSchema }),
  embed("navigate", { route: EMBED_ROUTE }),
  embed("session", {
    tenant: z.string().nullable(),
    subject: z.string().nullable(),
    expiresAt: z.string(),
  }),
  embed("token.expiring", { expiresAt: z.string().nullable() }),
  embed("route.changed", { route: z.string() }),
  embed("open.external", { url: EXTERNAL_URL }),
  /** Asks the embedding app to open this session in its own UI. */
  embed("open.session", { sessionId: z.string().min(1) }),
  embed("error", { code: z.string().min(1), message: z.string() }),
]);
export type StudioEmbedMessage = z.infer<typeof StudioEmbedMessageSchema>;
export type StudioEmbedKind = StudioEmbedMessage["kind"];

/** Schemes that never name an embedder. */
const NON_EMBEDDER_SCHEMES = new Set([
  "about",
  "blob",
  "data",
  "file",
  "filesystem",
  "javascript",
  "ws",
  "wss",
]);
const CUSTOM_ORIGIN =
  /^([a-z][a-z0-9+.-]*):\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)*)(?::(\d{1,5}))?$/;

/** True for one exact embedder origin: `https://…`, `http://…` or `<custom>://host[:port]`. */
export function isFrameAncestor(value: string): boolean {
  if (value.startsWith("http://") || value.startsWith("https://"))
    return isSerializedOrigin(value);
  const match = CUSTOM_ORIGIN.exec(value);
  if (!match) return false;
  if (NON_EMBEDDER_SCHEMES.has(match[1]!)) return false;
  return match[3] === undefined || Number(match[3]) <= 65535;
}

/**
 * Parses `NYLORUN_STUDIO_FRAME_ANCESTORS`: exact origins separated by whitespace. Wildcards,
 * keywords, scheme-only entries and paths are refused with the entry named. Empty gives `[]`.
 */
export function parseFrameAncestors(value: string): string[] {
  const entries = value.split(/\s+/).filter((entry) => entry !== "");
  for (const entry of entries)
    if (!isFrameAncestor(entry))
      throw new Error(
        `${entry} is not an exact origin. Use origins such as nylorun://localhost or https://app.example.com, with no wildcards or paths.`
      );
  return [...new Set(entries)];
}

// --- File artifacts (protocol 6) ----------------------------------------

/** The JWT `typ` of a capability link's token (RFC 8725 explicit typing). */
export const ARTIFACT_LINK_TOKEN_TYPE = "nylorun-artifact+jwt";
/**
 * How long a capability link lives when its request names no `expiresIn`: the request field's
 * default. A link lives no longer than any token the Runtime signs (the Host tuning's
 * `keys.tokenTtlMaxSeconds`, 900 s by default); a longer ask gets that.
 */
export const ARTIFACT_LINK_DEFAULT_TTL_SECONDS = 300;
/** A Tenant's limits when it sets none: 100 MiB per file, 10 GiB in all. */
export const ARTIFACT_FILE_BYTES_DEFAULT = 100 * 1024 * 1024;
export const ARTIFACT_TOTAL_BYTES_DEFAULT = 10 * 1024 * 1024 * 1024;
/**
 * The longest artifact name, in characters: the longest file name a sandbox's file system takes
 * (`NAME_MAX`), since a name becomes one when the artifact is copied into a sandbox or downloaded.
 * A standard's constant, not a limit.
 */
export const ARTIFACT_NAME_MAX = FILE_NAME_MAX;
/**
 * The longest path of a file in a folder artifact, in characters: the longest path a sandbox's
 * file system takes (`PATH_MAX`), since the folder is unpacked there. A standard's constant.
 */
export const ARTIFACT_PATH_MAX = FILE_PATH_MAX;

/**
 * An artifact's labels. How many, and how long a key and a value may be, are the Tenant's Runtime
 * limits `artifactLabels`, `labelKeyChars` and `labelValueChars`, checked when they are set.
 */
export const ArtifactLabelsSchema = z.record(z.string().min(1), z.string());

/**
 * One version of an artifact: immutable once it exists. A folder version's `size` is the sum of
 * its files' sizes and its `sha256` is its manifest's.
 */
export const ArtifactVersionViewSchema = z
  .object({
    version: z.number().int().positive(),
    size: z.number().int().nonnegative(),
    sha256: z.string().meta({ description: "SHA-256 of the bytes (a folder: of its manifest), lowercase hex" }),
    contentType: z.string(),
    source: ArtifactSourceSchema,
    createdAt: z.string(),
    /** The sandbox path it was shared from (`share_file`, protocol 22); absent otherwise. */
    path: z.string().optional(),
    /** The turn that wrote it; absent for an upload. */
    turnId: z.string().optional(),
    /** The tool call that wrote it (its call id); absent when no tool did. */
    callId: z.string().optional(),
  })
  .strict();
export type ArtifactVersionView = z.infer<typeof ArtifactVersionViewSchema>;


/**
 * An artifact: an id, a name and numbered versions, its bytes in the Object store. A file's
 * version is its bytes; a folder's is a manifest of paths to content-addressed files.
 */
export const ArtifactViewSchema = z
  .object({
    artifactId: z.string(),
    kind: ArtifactKindSchema,
    name: z.string(),
    contentType: z.string().meta({ description: "The latest version's media type" }),
    /** The session it belongs to; absent for a Tenant-wide artifact an application made. */
    sessionId: z.string().optional(),
    /**
     * The sandbox whose disk versions it holds (`SandboxView.id`); absent otherwise. Such an
     * artifact changes only through `/v1/sessions/{id}/sandbox/snapshot` and its versions routes.
     */
    sandboxId: z.string().optional(),
    latestVersion: z.number().int().positive(),
    labels: z.record(z.string(), z.string()).optional(),
    /**
     * `model`: our engine stored it only so its model could see it. Readable by id;
     * never in a list of artifacts. Absent for every other artifact.
     */
    audience: ArtifactAudienceSchema.optional(),
    /** What it is to its session (protocol 22); absent for a sandbox's disk versions. */
    role: FileRoleSchema.optional(),
    /** A short title the user sees beside the name; absent for none. */
    title: z.string().optional(),
    createdAt: z.string(),
    updatedAt: z.string(),
    /** Every version, oldest first (`GET /v1/files/{file}` only). */
    versions: z.array(ArtifactVersionViewSchema).optional(),
  })
  .strict();
export type ArtifactView = z.infer<typeof ArtifactViewSchema>;

export const ListArtifactsResponseSchema = z
  .object({ artifacts: z.array(ArtifactViewSchema) })
  .strict();
export type ListArtifactsResponse = z.infer<typeof ListArtifactsResponseSchema>;

/** Paged metadata only; read the artifact separately for its version history and bytes. */
export const ArtifactListItemSchema = ArtifactViewSchema.omit({ versions: true });
export type ArtifactListItem = z.infer<typeof ArtifactListItemSchema>;
export const ArtifactPageSchema = z
  .object({ artifacts: z.array(ArtifactListItemSchema), nextCursor: z.string().nullable() })
  .strict();
export type ArtifactPage = z.infer<typeof ArtifactPageSchema>;

/** What an upload answers: the artifact, and the version the upload created. */
export const UploadArtifactResponseSchema = z
  .object({ artifact: ArtifactViewSchema, version: ArtifactVersionViewSchema })
  .strict();
export type UploadArtifactResponse = z.infer<typeof UploadArtifactResponseSchema>;

/**
 * `PUT /v1/definition-files/sha256:{hex}`: a definition file the Runtime holds, named by the
 * SHA-256 of its bytes. `201` stored it, `200` already had it.
 */
export const DefinitionFileViewSchema = z
  .object({
    sha256: z.string().regex(/^sha256:[0-9a-f]{64}$/),
    size: z.number().int().nonnegative(),
  })
  .strict();
export type DefinitionFileView = z.infer<typeof DefinitionFileViewSchema>;

export const DeleteArtifactResponseSchema = z
  .object({ artifactId: z.string(), deleted: z.boolean() })
  .strict();
export type DeleteArtifactResponse = z.infer<typeof DeleteArtifactResponseSchema>;

/** `POST /v1/files/{id}/links`: a capability link to one version. */
export const CreateArtifactLinkRequestSchema = z
  .object({
    requestId: RequestIdSchema.optional(),
    /** The version to open. Default: the latest. */
    version: z.number().int().positive().optional(),
    /** Seconds until the link stops working. Default 300; a link lives at most the Host's `keys.tokenTtlMaxSeconds` (900 s by default). */
    expiresIn: z.number().int().min(1).optional(),
    /**
     * A folder's file, by its path in the folder: the link opens that one file. Without it, a
     * folder's link opens its zip.
     */
    file: z.string().min(1).max(ARTIFACT_PATH_MAX).optional(),
  })
  .strict();
export type CreateArtifactLinkRequest = z.infer<typeof CreateArtifactLinkRequestSchema>;

/** A capability link: `GET` its path on the Runtime with no credential, until it expires. */
export const ArtifactLinkSchema = z
  .object({
    /** `/v1/file-links/<token>`, on the Runtime that minted it. */
    path: z.string(),
    artifactId: z.string(),
    version: z.number().int().positive(),
    /** The folder's file the link opens; absent for a file artifact, or a folder's zip. */
    file: z.string().optional(),
    expiresAt: z.string(),
  })
  .strict();
export type ArtifactLink = z.infer<typeof ArtifactLinkSchema>;

// --- Folder artifacts (protocol 6) -------------------------------------------------------

/** The media type of a folder artifact and of its manifests. */
export const FOLDER_CONTENT_TYPE = "application/vnd.nylorun.folder+json";
/** The manifest format a folder version is stored as. */
export const FOLDER_MANIFEST_FORMAT = "nylorun.folder.v1";
/**
 * The manifest format of an Environment's disk versions: v1's entries, plus file
 * modes and modification times, symbolic links and empty directories. Readers accept both.
 */
export const FOLDER_MANIFEST_FORMAT_V2 = "nylorun.folder.v2";
/** The folder artifact our engine saves a session's outputs to at each turn's end, one per session. */
export const OUTPUTS_ARTIFACT_NAME = "outputs";

/**
 * One file of a folder: its path in the folder (`/`-separated, relative), size, hash and type.
 * In a v2 manifest an entry may also be a symbolic link (`type: "link"`, its `target`) or an
 * empty directory (`type: "dir"`), with no bytes (`size` 0, `sha256` and `contentType` empty),
 * and any entry may carry its `mode` and `mtimeMs`.
 */
export const FolderEntrySchema = z
  .object({
    path: z.string().min(1).max(ARTIFACT_PATH_MAX),
    size: z.number().int().nonnegative(),
    sha256: z.string().meta({ description: "SHA-256 of the file's bytes, lowercase hex" }),
    contentType: z.string(),
    /** v2: absent for a file. */
    type: z.enum(["link", "dir"]).optional(),
    /** v2: the permission bits (`0o755` is 493). */
    mode: z.number().int().nonnegative().max(0o7777).optional(),
    /** v2: the modification time, ms since the epoch. */
    mtimeMs: z.number().nonnegative().optional(),
    /** v2: a link's target, as stored on the disk. */
    target: z.string().max(LINK_TARGET_MAX).optional(),
  })
  .strict();
export type FolderEntry = z.infer<typeof FolderEntrySchema>;

/**
 * A folder version as stored: the files, sorted by path, each naming its content-addressed
 * bytes by SHA-256. The one manifest format for folders, reused by disk snapshots.
 */
export const FolderManifestSchema = z
  .object({
    format: z.enum([FOLDER_MANIFEST_FORMAT, FOLDER_MANIFEST_FORMAT_V2]),
    entries: z.array(FolderEntrySchema),
  })
  .strict();
export type FolderManifest = z.infer<typeof FolderManifestSchema>;

/** `GET /v1/files/{id}/versions/{n|latest}/tree`: a folder version's files. */
export const ArtifactTreeSchema = z
  .object({
    artifactId: z.string(),
    version: z.number().int().positive(),
    /** Every file, sorted by path. */
    entries: z.array(FolderEntrySchema),
  })
  .strict();
export type ArtifactTree = z.infer<typeof ArtifactTreeSchema>;

/** `GET /v1/files/{id}/versions/{n|latest}/diff?from=m`: what changed between two versions. */
export const ArtifactDiffSchema = z
  .object({
    artifactId: z.string(),
    /** The version compared against; absent when there is none (version 1, no `from`). */
    from: z.number().int().positive().optional(),
    to: z.number().int().positive(),
    /** Files only in `to`, sorted by path. */
    added: z.array(FolderEntrySchema),
    /** Files only in `from`. */
    removed: z.array(FolderEntrySchema),
    /** Files in both whose bytes or media type differ. */
    changed: z.array(
      z.object({ path: z.string(), from: FolderEntrySchema, to: FolderEntrySchema }).strict(),
    ),
  })
  .strict();
export type ArtifactDiff = z.infer<typeof ArtifactDiffSchema>;

/** A Tenant's artifact limits, stored as Tenant setting `artifacts.config`. */
export const TenantArtifactsConfigSchema = z
  .object({
    limits: z
      .object({
        /** The largest file one upload may store, in bytes. Default 100 MiB. */
        fileBytes: z.number().int().positive().optional(),
        /** The most bytes every artifact version together may hold. Default 10 GiB. */
        totalBytes: z.number().int().positive().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type TenantArtifactsConfig = z.infer<typeof TenantArtifactsConfigSchema>;
/** `PUT /v1/tenant/files`: replaces the Tenant's artifact configuration. */
export const PutTenantArtifactsRequestSchema = TenantArtifactsConfigSchema.extend({
  requestId: RequestIdSchema.optional(),
}).strict();
export type PutTenantArtifactsRequest = z.infer<typeof PutTenantArtifactsRequestSchema>;
export const TenantArtifactsViewSchema = z
  .object({
    limits: z.object({ fileBytes: z.number().int(), totalBytes: z.number().int() }).strict(),
    /**
     * Bytes the artifacts store now: every file version, plus each distinct file of the folders
     * once (folders share content-addressed files).
     */
    usedBytes: z.number().int().nonnegative(),
  })
  .strict();
export type TenantArtifactsView = z.infer<typeof TenantArtifactsViewSchema>;

/**
 * A Tenant's skill limits, stored as Tenant setting `skills.config`: the most bytes one skill's
 * files may hold together. Unset, it is `SKILL_TOTAL_BYTES_DEFAULT` (2 GiB).
 */
export const TenantSkillsConfigSchema = z
  .object({
    limits: z
      .object({
        /** The most bytes one skill's files may hold together. Default 2 GiB. */
        totalBytes: z.number().int().positive().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type TenantSkillsConfig = z.infer<typeof TenantSkillsConfigSchema>;
/** `PUT /v1/tenant/skills`: replaces the Tenant's skill configuration. */
export const PutTenantSkillsRequestSchema = TenantSkillsConfigSchema.extend({
  requestId: RequestIdSchema.optional(),
}).strict();
export type PutTenantSkillsRequest = z.infer<typeof PutTenantSkillsRequestSchema>;
export const TenantSkillsViewSchema = z
  .object({ limits: z.object({ totalBytes: z.number().int() }).strict() })
  .strict();
export type TenantSkillsView = z.infer<typeof TenantSkillsViewSchema>;

/**
 * A Tenant's Runtime limits, stored as Tenant setting `limits.config`: what
 * one record entry, model call, model file, tool answer, harness state and Harness API chunk may
 * hold. Each limit left out is its default (`RUNTIME_LIMIT_DEFAULTS`); none may pass its ceiling
 * (`RUNTIME_LIMIT_CEILINGS`, a `400` naming it).
 */
export const TenantLimitsConfigSchema = z
  .object({ limits: RuntimeLimitsSchema.partial().strict().optional() })
  .strict();
export type TenantLimitsConfig = z.infer<typeof TenantLimitsConfigSchema>;
/** `PUT /v1/tenant/limits`: replaces the Tenant's Runtime limits. */
export const PutTenantLimitsRequestSchema = TenantLimitsConfigSchema.extend({
  requestId: RequestIdSchema.optional(),
}).strict();
export type PutTenantLimitsRequest = z.infer<typeof PutTenantLimitsRequestSchema>;
/** The Runtime limits in force: the Tenant's, with the default for each it leaves out. */
export const TenantLimitsViewSchema = z.object({ limits: RuntimeLimitsSchema }).strict();
export type TenantLimitsView = z.infer<typeof TenantLimitsViewSchema>;

/** Opt-in session reads (Host feature `session-reads`): what a page of sessions adds. */
const sessionListItemBase = sessionSummaryBase
  .extend({
    lastTurnId: z.string().nullable(),
    createdAt: z.string().nullable(),
    lastEventAt: z.string().nullable(),
  })
  .strict();
export const SessionManifestViewSchema = z
  .object({
    sessionId: z.string(),
    /** The agent manifest version it pinned; `null` for a session closed by protocol 16. */
    definition: z.object({ name: z.string(), version: z.number().int().positive() }).strict().nullable(),
    manifestHash: z.string(),
    /** The loop manifest it pinned: that version's harness section, as the harness runs it. */
    manifest: z.record(z.string(), z.unknown()),
  })
  .strict();
export type SessionManifestView = z.infer<typeof SessionManifestViewSchema>;
export const HistoryPageSchema = SessionItemsResponseSchema.extend({ tail: z.boolean() });
export type HistoryPage = z.infer<typeof HistoryPageSchema>;
const usageNumbers = {
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  totalTokens: z.number().int().nonnegative(),
  cachedTokens: z.number().int().nonnegative(),
  cacheWriteTokens: z.number().int().nonnegative(),
  reasoningTokens: z.number().int().nonnegative(),
  costUsd: z.number().nonnegative(),
};
/**
 * A cost by the token kind it paid for, at the prices in force when the call was made:
 * uncached input, input read from the provider's cache, input written to it, and output.
 */
export const CostSplitSchema = z
  .object({
    input: z.number().nonnegative(),
    cacheRead: z.number().nonnegative(),
    cacheWrite: z.number().nonnegative(),
    output: z.number().nonnegative(),
  })
  .strict();
export type CostSplit = z.infer<typeof CostSplitSchema>;
export const SessionUsageTotalsSchema = z
  .object({
    sessionId: z.string(),
    turnId: z.string().nullable(),
    asOf: z.string(),
    ...usageNumbers,
    calls: z.number().int().nonnegative(),
    duplicates: z.number().int().nonnegative(),
    unpricedCalls: z.number().int().nonnegative(),
    unreportedCalls: z.number().int().nonnegative(),
    unknownQualityCalls: z.number().int().nonnegative(),
    /**
     * `costUsd` by token kind, summed over the `splitCalls` calls that kept their split. A call
     * recorded before the split was kept counts in `costUsd` only. Protocol 18, like
     * `modelTimeMs` and `timedCalls`: an older client's read leaves all four out.
     */
    costSplit: CostSplitSchema,
    splitCalls: z.number().int().nonnegative(),
    /**
     * The calls' durations added up, from when the gate sent each call to when its answer was
     * complete, over the `timedCalls` calls the gate timed. Calls that overlap each count in full.
     */
    modelTimeMs: z.number().int().nonnegative(),
    timedCalls: z.number().int().nonnegative(),
  })
  .strict();
export type SessionUsageTotals = z.infer<typeof SessionUsageTotalsSchema>;
/**
 * What a model call's input was made of, in tokens, estimated by the gate from the call it sent:
 * each part's characters (a file at a fixed size) scaled so the parts add up to the input the
 * provider reported (uncached, read from cache and written to it). Providers report one total,
 * so this is an estimate. `instructions`: the system prompt (the agent's instructions and its
 * skills' descriptions); `tools`: the tool definitions; `messages`: the user's and the model's
 * messages, with the model's tool calls; `toolOutputs`: what tool calls returned; `files`: files
 * and images; `summary`: a compaction's summary of earlier history; `context`: other context the
 * harness added (metadata, pinned blocks, reminders).
 */
export const PromptPartsSchema = z
  .object({
    instructions: z.number().int().nonnegative(),
    tools: z.number().int().nonnegative(),
    messages: z.number().int().nonnegative(),
    toolOutputs: z.number().int().nonnegative(),
    files: z.number().int().nonnegative(),
    summary: z.number().int().nonnegative(),
    context: z.number().int().nonnegative(),
  })
  .strict();
export type PromptParts = z.infer<typeof PromptPartsSchema>;
export const ModelCallSchema = z
  .object({
    id: z.string(),
    /**
     * The model effect the call served: the effect id its harness sent as `Idempotency-Key`,
     * so a call is joined to the journal.
     */
    effectId: z.string(),
    sessionId: z.string(),
    turnId: z.string(),
    /** The agent manifest the calling agent came from (protocol 16; `agentId` before). */
    manifestName: z.string(),
    provider: z.string().nullable(),
    model: z.string().nullable(),
    at: z.string(),
    /**
     * When the gate sent the call, and when its answer was complete; null when untimed. Protocol
     * 18, like `usage.costSplit`: an older client's read leaves them out.
     */
    startedAt: z.string().nullable(),
    endedAt: z.string().nullable(),
    outcome: z.enum(["completed", "failed"]),
    usage: z
      .object({
        ...usageNumbers,
        duplicate: z.boolean(),
        tokensReported: z.boolean().nullable(),
        costKnown: z.boolean().nullable(),
        /** `costUsd` by token kind; null for a call recorded before the split was kept. */
        costSplit: CostSplitSchema.nullable(),
      })
      .strict()
      .nullable(),
    /**
     * The input's parts, estimated (`PromptParts`); null for a call recorded before they were
     * kept, or one with no input reported. Absent from an older Runtime's read.
     */
    promptParts: PromptPartsSchema.nullable().optional(),
    /**
     * The reasoning effort the call was sent at (Host feature `model-effort`); null for a model
     * that doesn't reason, or a call recorded before the level was kept. Absent from an older
     * Runtime's read.
     */
    effort: EffortLevelSchema.nullable().optional(),
    /**
     * The subagent (an agent used as a tool) that made the call: its `id` and its `path`
     * (`<agent>/<subagent>`). Null for a call of the session's own agent (`manifestName`), and
     * for a call recorded before the ledger kept it. Absent from an older Runtime's read.
     */
    agent: z.object({ id: z.string(), path: z.string() }).strict().nullable().optional(),
  })
  .strict();
export type ModelCall = z.infer<typeof ModelCallSchema>;
export const ModelCallsPageSchema = z
  .object({ calls: z.array(ModelCallSchema), nextCursor: z.string().nullable(), asOf: z.string() })
  .strict();
export type ModelCallsPage = z.infer<typeof ModelCallsPageSchema>;
export const ModelCallExportPageSchema = z
  .object({
    calls: z.array(ModelCallSchema),
    next: z.string().nullable(),
    caughtUp: z.boolean(),
    asOf: z.string(),
  })
  .strict();
export type ModelCallExportPage = z.infer<typeof ModelCallExportPageSchema>;
/**
 * A page of every Agent's events, in safe transaction order (`GET /v1/tenant/agent-events`):
 * `next` reads on, and `caughtUp` says the page reached the newest committed event.
 */
export const AgentEventExportPageSchema = z
  .object({
    events: z.array(AgentEventSchema),
    next: z.string().nullable(),
    caughtUp: z.boolean(),
    asOf: z.string(),
  })
  .strict();
export type AgentEventExportPage = z.infer<typeof AgentEventExportPageSchema>;
/**
 * A turn's status in the turn index (Host feature `turns`): `running` from its first
 * `message.user` and again after an answer, `paused` while it waits for a person, then one of
 * the three ends.
 */
export const TURN_STATUSES = ["running", "paused", "completed", "failed", "cancelled"] as const;
export const TurnStatusSchema = z.enum(TURN_STATUSES);
export type TurnStatus = z.infer<typeof TurnStatusSchema>;
/**
 * One turn as the turn index keeps it (Host feature `turns`), written in the transaction of the
 * event that changed it, so it agrees with the session's log. `totals` are the turn's end facts
 * (null until it ends, or for a turn that ended before the Runtime recorded them); `a2a` names the
 * A2A context and task when the session is an A2A context.
 */
export const TurnSummarySchema = z
  .object({
    turnId: z.string(),
    sessionId: z.string(),
    /** The agent its session runs: its name (protocol 21). */
    agent: z.string(),
    status: TurnStatusSchema,
    startedAt: z.string(),
    endedAt: z.string().nullable(),
    /** When its status last changed (the event's time). */
    changedAt: z.string(),
    totals: z
      .object({
        steps: z.number().int().nonnegative(),
        tokens: z.number().int().nonnegative(),
        costUsd: z.number().nonnegative(),
      })
      .strict()
      .nullable(),
    a2a: z.object({ contextId: z.string(), taskId: z.string() }).strict().nullable(),
  })
  .strict();
export type TurnSummary = z.infer<typeof TurnSummarySchema>;
/**
 * A page of the turn change feed (`GET /v1/turns`), in the order the turns changed: a turn
 * appears again each time it changes. Pass `cursor` as `changedAfter` to read on; it is returned
 * even when `turns` is empty. `hasMore`: another page is ready now.
 */
export const TurnChangesPageSchema = z
  .object({ turns: z.array(TurnSummarySchema), cursor: z.string(), hasMore: z.boolean() })
  .strict();
export type TurnChangesPage = z.infer<typeof TurnChangesPageSchema>;
/**
 * One tool call of a session, read from the effect journal: what ran, with what input,
 * how many sends, and how it ended. `invoking` while it runs. `uncertain` only for a call
 * recorded by an older Runtime. The output is in the session's log (`tool.completed`).
 */
export const ToolCallSchema = z
  .object({
    effectId: z.string(),
    turnId: z.string(),
    callId: z.string().nullable(),
    /** The name the model called it by: for display. */
    toolName: z.string().nullable(),
    kind: z.enum(TOOL_CALL_KINDS).nullable(),
    server: z.string().nullable(),
    /** Its identity (see `tool.completed`): an MCP tool's name on `server` (before: an HTTP tool's declared name). */
    tool: z.string().nullable(),
    /** The skill the call ran (see `tool.completed`). */
    skill: z.string().nullable(),
    /** The Agent Plugin that brought its MCP server or skill. */
    plugin: pluginLabelSchema.nullable(),
    /** `held`: the Tool Gate holds it for a person's approval. */
    status: z.enum(["invoking", "held", ...TOOL_CALL_STATUSES, "uncertain"]),
    attempts: z.number().int().nonnegative(),
    input: z.unknown(),
    error: z.object({ code: z.string(), message: z.string() }).strict().nullable(),
    startedAt: z.string().nullable(),
    settledAt: z.string().nullable(),
    durationMs: z.number().int().nonnegative().nullable(),
  })
  .strict();
export type ToolCall = z.infer<typeof ToolCallSchema>;
export const ToolCallsPageSchema = z
  .object({ calls: z.array(ToolCallSchema), nextCursor: z.string().nullable(), asOf: z.string() })
  .strict();
export type ToolCallsPage = z.infer<typeof ToolCallsPageSchema>;
/** One OTLP attribute: a key and an `AnyValue` (`stringValue`, `intValue`, …). */
export const OtlpKeyValueSchema = z
  .object({ key: z.string(), value: z.record(z.string(), z.unknown()) })
  .passthrough();
/**
 * One span as OTLP/HTTP JSON encodes it: hex ids, times in nanoseconds as decimal strings,
 * `kind` (1 internal, 3 client) and `status.code` (0 unset, 1 ok, 2 error) as numbers.
 */
export const OtlpSpanSchema = z
  .object({
    traceId: z.string(),
    spanId: z.string(),
    parentSpanId: z.string().optional(),
    name: z.string(),
    kind: z.number().int(),
    startTimeUnixNano: z.string(),
    endTimeUnixNano: z.string(),
    attributes: z.array(OtlpKeyValueSchema),
    status: z.object({ code: z.number().int(), message: z.string().optional() }).passthrough(),
  })
  .passthrough();
export type OtlpSpan = z.infer<typeof OtlpSpanSchema>;
/**
 * A turn's trace (feature `traces`): the OTLP `ExportTraceServiceRequest` JSON the Runtime
 * posts to a collector, built from the turn's log rows. One resource, one scope.
 */
export const TurnTraceSchema = z
  .object({
    resourceSpans: z.array(
      z
        .object({
          resource: z.object({ attributes: z.array(OtlpKeyValueSchema) }).passthrough(),
          scopeSpans: z.array(
            z
              .object({
                scope: z.object({ name: z.string(), version: z.string().optional() }).passthrough(),
                spans: z.array(OtlpSpanSchema),
              })
              .passthrough(),
          ),
        })
        .passthrough(),
    ),
  })
  .passthrough();
export type TurnTrace = z.infer<typeof TurnTraceSchema>;

// --- Agents, sessions and sandboxes (protocol 19, sandboxes since protocol 21) ----------
//
// A Host serves these since protocol 19. An agent is a named, versioned definition (the agent
// manifest of protocol 16–18), and a session names its agent and version, pinned when it opens.
// Since protocol 21 each session owns its sandbox: the computer and `/workspace` disk its turns,
// and those of the subagents and flows it opens, run on, and the secrets they use.

/**
 * Which agent and version a session runs (protocol 19): `name` (the latest version when the
 * session opens) or `name@n` (version `n`). The grammar of an agent manifest reference.
 */
export function parseAgentRef(ref: string): { name: string; version?: number } | undefined {
  return parseAgentManifestRef(ref);
}
export const AgentVersionRefSchema = z
  .string()
  .refine((value) => parseAgentRef(value) !== undefined, {
    message: "agent is an agent's name, or name@version such as triage@3",
  })
  .meta({ description: "`name` (its latest version) or `name@n` (version n)" });

/**
 * A session's metadata: the developer's own key-value pairs, which the Runtime stores and filters
 * on and never reads. The Tenant's Runtime limits `environmentLabels`, `labelKeyChars` and
 * `labelValueChars` bound them, as they bound an Agent's labels.
 */
export const SessionMetadataSchema = EnvironmentLabelsSchema;
export type SessionMetadata = z.infer<typeof SessionMetadataSchema>;

/**
 * A session's own computer settings (protocol 21): each one given replaces the agent version's
 * for its sandbox. Left out, a setting follows the version. A change applies at the computer's
 * next start: a running one is not stopped.
 */
export const SandboxComputerSchema = z
  .object({
    /** The workload image: a name in the Runtime's image map (`default`), or a reference. */
    image: z.string().min(1).max(512).optional(),
    /** The hosts commands may reach: names, `*.suffix` patterns, or `*` for every host. */
    network: z.object({ allowedHosts: z.array(hostPatternSchema).max(256) }).strict().optional(),
    /** Run on each new disk, and again on the next start after they change, before a turn. */
    setup: z.array(EnvironmentSetupCommandSchema).max(20).optional(),
    env: EnvironmentVariablesSchema.optional(),
  })
  .strict();
export type SandboxComputer = z.infer<typeof SandboxComputerSchema>;

/** `PATCH /v1/sessions/{id}/sandbox` (protocol 21): changes the session's computer settings. */
export const PatchSandboxRequestSchema = z
  .object({
    requestId: RequestIdSchema.optional(),
    /** Its own computer settings (`SandboxComputer`), from its computer's next start; `null` clears them. */
    computer: SandboxComputerSchema.nullable(),
  })
  .strict();
export type PatchSandboxRequest = z.infer<typeof PatchSandboxRequestSchema>;

/**
 * `POST /v1/sessions/{id}/sandbox/steps` (Host feature `session-setup-steps`): adds setup steps to
 * the session's sandbox. A step whose id it already has is left as it is when it is the same, and
 * refused (`409 step_conflict`) when it differs.
 */
export const AddSandboxStepsRequestSchema = z
  .object({
    /** Added after the sandbox's steps, in order: a step's `id` makes a retry a no-op. */
    steps: z.array(SessionSetupStepSchema).min(1).max(100),
  })
  .strict();
export type AddSandboxStepsRequest = z.infer<typeof AddSandboxStepsRequestSchema>;

/** An agent version, as a session pinned it or a sandbox was last pointed at. */
export const AgentVersionPinSchema = z
  .object({ name: z.string(), version: z.number().int().positive() })
  .strict();
export type AgentVersionPin = z.infer<typeof AgentVersionPinSchema>;

/** `GET` and `PATCH /v1/sessions/{id}/sandbox`, and its stop and reset (protocol 21). */
export const SandboxViewSchema = z
  .object({
    /** Its id (`sbx_…`): what its pod and its volumes are named from, for an operator. */
    id: z.string(),
    /** The session that owns it. */
    session: z.string(),
    /** See `AGENT_STATES`: an open set. */
    state: z.string().meta({ description: "working, sleeping, input_required, failing or paused; an open set" }),
    /** Every state that holds, with the session behind each: what made `state` first. */
    attention: z.array(AgentAttentionSchema),
    /** `on`, or `off` once paused. */
    desired: z.enum(["on", "off"]),
    compute: z
      .object({
        /** See `COMPUTE_STATES`: an open set. */
        state: z.string().meta({ description: "ready, creating, running or stopped; an open set" }),
        /** Kind `pod`: what the Runtime wants of the pod and what it last saw. */
        pod: AgentPodViewSchema.optional(),
      })
      .strict(),
    /** The limits in force now: its version's, else the Tenant's, never above the Tenant's. */
    limits: z
      .object({
        artifacts: z.object({ fileBytes: z.number().int(), totalBytes: z.number().int() }).strict(),
        skills: z.object({ totalBytes: z.number().int() }).strict(),
        disk: z.object({ versionBytes: z.number().int(), versionEntries: z.number().int() }).strict(),
      })
      .strict(),
    /** The sessions that run on it: the session, and the subagents and flows it opened. */
    sessions: z.array(AgentSessionSchema),
    /**
     * Its disk versions (Host feature `environment-disk-versions`): the latest, and the copy
     * that holds the disk now, if one does. Absent for kind `none`.
     */
    disk: z
      .object({
        latestVersion: z.number().int().positive().nullable(),
        operation: z
          .object({
            kind: z.enum(["snapshot", "restore", "seed"]),
            version: z.number().int().positive().optional(),
            startedAt: z.string(),
          })
          .strict()
          .nullable(),
      })
      .strict()
      .optional(),
    /** When it was last used: a turn, a secret write, a stop or a reset. */
    lastUsedAt: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .extend({
    /** Whether the session stays until it is deleted (`keep`). */
    keep: z.boolean(),
    /**
     * Its kind now: the kind of the version it was last pointed at, `none` before a turn of a
     * version that has a sandbox.
     */
    kind: z.enum(RUNTIME_KINDS),
    /** What it runs: the runtime section of `agent`, resolved; `null` before then. */
    recipe: EnvironmentRecipeSchema.nullable(),
    /** The session's own computer settings, or `null` when every setting follows the version. */
    computer: SandboxComputerSchema.nullable(),
    /**
     * The session's own setup steps, in order (Host feature `session-setup-steps`); absent from a
     * Runtime before them.
     */
    steps: z.array(SessionSetupStepSchema).optional(),
    /**
     * The agent version it was last pointed at (with no sandbox yet, the version whose settings,
     * such as its secret slots, it follows), or `null`.
     */
    agent: AgentVersionPinSchema.nullable(),
    /**
     * When the session and its sandbox will be deleted if they stay unused: `lastUsedAt` plus the
     * Tenant's retention, for a session with `keep: false` while the Tenant sets one; `null`
     * otherwise.
     */
    deleteAt: z.string().nullable(),
  })
  .strict();
export type SandboxView = z.infer<typeof SandboxViewSchema>;

/**
 * `PUT /v1/sessions/{id}`: the session's agent and version, owner, metadata and info. The
 * session pins the version when it opens and keeps it for its life, and owns its sandbox
 * (protocol 21).
 */
export const PutSessionRequestSchema = z
  .object({
    requestId: RequestIdSchema,
    /** The agent it runs: `name` (its latest version now) or `name@n`. Fixed once the session exists. */
    agent: AgentVersionRefSchema,
    /** Its sandbox's own computer settings. */
    computer: SandboxComputerSchema.optional(),
    /**
     * Only when the `PUT` opens it: its sandbox's own setup steps (Host feature
     * `session-setup-steps`), run once on each disk; more are added with
     * `POST /v1/sessions/{id}/sandbox/steps`.
     */
    steps: z.array(SessionSetupStepSchema).max(100).optional(),
    metadata: SessionMetadataSchema.optional(),
    /**
     * Whether it stays until it is deleted. Default `false`: a session with `keep: false` is
     * deleted, with its sandbox, once it has gone unused for the Tenant's retention.
     */
    keep: z.boolean().optional(),
    /**
     * Only when the `PUT` opens it: its sandbox's disk starts from this version of another
     * session's disk.
     */
    from: z
      .object({
        session: z.string().min(1),
        version: z.union([z.number().int().positive(), z.literal("latest")]),
      })
      .strict()
      .optional(),
    /** Required of a caller acting for a person (its own); an application key's default is `application`. */
    ownerUserId: z.string().min(1).optional(),
    info: jsonObject.optional(),
    /** The model role the session runs on (Host feature `model-roles`). Fixed once the session exists. */
    role: AgentRoleNameSchema.optional(),
  })
  .strict();
export type PutSessionRequest = z.infer<typeof PutSessionRequestSchema>;

/** `PATCH /v1/sessions/{id}` (protocol 21): changes its metadata or `keep`. */
export const PatchSessionRequestSchema = z
  .object({
    requestId: RequestIdSchema.optional(),
    /** Replaces its metadata. */
    metadata: SessionMetadataSchema.optional(),
    keep: z.boolean().optional(),
  })
  .strict();
export type PatchSessionRequest = z.infer<typeof PatchSessionRequestSchema>;

/** The agent version a session pinned when it opened (protocol 19), with that version's hash. */
export const SessionAgentSchema = AgentVersionPinSchema.extend({ hash: z.string() }).strict();
export type SessionAgent = z.infer<typeof SessionAgentSchema>;
/**
 * A session's finished turns and the time they worked: each turn end's `activeMs` summed. Absent
 * before its first turn ends, and on a session whose turns ended before the Runtime kept it.
 */
export const SessionTurnTotalsSchema = z
  .object({
    turns: z.number().int().nonnegative(),
    activeMs: z.number().int().nonnegative(),
  })
  .strict();
export type SessionTurnTotals = z.infer<typeof SessionTurnTotalsSchema>;
/** What a session read carries of its agent and finished turns. */
const sessionFields = {
  /** The agent version it pinned; `null` for a session closed before it could pin one. */
  agent: SessionAgentSchema.nullable(),
  /**
   * The session whose sandbox it runs on: its own id, or, for a subagent or a flow's session,
   * the session that opened it (protocol 21).
   */
  sandboxOf: z.string(),
  metadata: z.record(z.string(), z.string()),
  usage: SessionTurnTotalsSchema.optional(),
};
/** `PUT` and `GET /v1/sessions/{id}`. */
export const SessionViewSchema = sessionViewBase
  .extend({
    ...sessionFields,
    /** When it was deleted: only on the answer of the `DELETE` that deleted it. */
    deletedAt: z.string().optional(),
  })
  .strict();
export type SessionView = z.infer<typeof SessionViewSchema>;
export const SessionSummarySchema = sessionSummaryBase.extend(sessionFields).strict();
export type SessionSummary = z.infer<typeof SessionSummarySchema>;
/** `GET /v1/sessions`, filtered by `agent`, `status` and `metadata.<key>`. */
export const ListSessionsResponseSchema = z
  .object({ sessions: z.array(SessionSummarySchema) })
  .strict();
export type ListSessionsResponse = z.infer<typeof ListSessionsResponseSchema>;
export const SessionListItemSchema = sessionListItemBase.extend(sessionFields).strict();
export type SessionListItem = z.infer<typeof SessionListItemSchema>;
export const SessionPageSchema = z
  .object({ sessions: z.array(SessionListItemSchema), nextCursor: z.string().nullable() })
  .strict();
export type SessionPage = z.infer<typeof SessionPageSchema>;

/**
 * `DELETE /v1/sessions/{id}` (protocol 19): deletes the session and its history, and its sandbox
 * with its disk, disk versions and secrets (`sandboxDeleted`).
 */
export const DeleteSessionResponseSchema = z
  .object({ id: z.string(), deleted: z.boolean(), sandboxDeleted: z.boolean() })
  .strict();
export type DeleteSessionResponse = z.infer<typeof DeleteSessionResponseSchema>;
/**
 * `DELETE /v1/sessions?metadata.<key>=<value>` (protocol 19): the sessions it deleted, and those
 * it left (`skipped`, absent when none), each with why: `session_busy` while a turn runs.
 */
export const DeleteSessionsResponseSchema = z
  .object({
    deleted: z.array(z.string()),
    skipped: z.array(z.object({ id: z.string(), code: z.string() }).strict()).optional(),
  })
  .strict();
export type DeleteSessionsResponse = z.infer<typeof DeleteSessionsResponseSchema>;

/** The schema id of a sandbox's lifecycle events (its stream in the record, protocol 21). */
export const SANDBOX_EVENT_SCHEMA = "nylorun.sandbox-event/1";
export const SANDBOX_EVENT_TYPES = [
  "sandbox.created",
  "sandbox.attached",
  "sandbox.detached",
  "sandbox.deleted",
  // A pod (Host feature `sandbox-pods`).
  "sandbox.running",
  "sandbox.resumed",
  "sandbox.suspended",
  "sandbox.relaunched",
  "sandbox.lost",
  "sandbox.reset",
  "sandbox.failed",
  // It was pointed at another agent version.
  "sandbox.repointed",
  // egress-gate: every connection it opens.
  "sandbox.egress",
] as const;
export type SandboxEventType = (typeof SANDBOX_EVENT_TYPES)[number];
/** The payload of each sandbox lifecycle event. */
export const SANDBOX_EVENT_PAYLOADS = {
  "sandbox.created": z.object({ keep: z.boolean() }).passthrough(),
  /** A session runs on it: the session that owns it, or a subagent or flow session it opened. */
  "sandbox.attached": z.object({ sessionId: z.string() }).passthrough(),
  "sandbox.detached": z.object({ sessionId: z.string(), reason: z.enum(["reset", "delete"]) }).passthrough(),
  /**
   * Deleted with the session that owns it (`session`), or by the Tenant's retention once it went
   * unused (`deleteAfter`).
   */
  "sandbox.deleted": z
    .object({ reason: z.enum(["delete", "session", "deleteAfter"]).optional() })
    .passthrough(),
  "sandbox.running": AGENT_EVENT_PAYLOADS["agent.running"],
  "sandbox.resumed": AGENT_EVENT_PAYLOADS["agent.resumed"],
  "sandbox.suspended": z
    .object({ reason: z.enum(["stop", "idle", "drain"]), diskBytes: z.number().int().nonnegative().optional() })
    .passthrough(),
  "sandbox.relaunched": AGENT_EVENT_PAYLOADS["agent.relaunched"],
  "sandbox.lost": AGENT_EVENT_PAYLOADS["agent.lost"],
  "sandbox.reset": AGENT_EVENT_PAYLOADS["agent.reset"],
  "sandbox.failed": AGENT_EVENT_PAYLOADS["agent.failed"],
  /**
   * It now runs the runtime section of agent version `to`; `from` is the version before (`null`
   * for its first). The disk was kept (`kept`).
   */
  "sandbox.repointed": z
    .object({ from: AgentVersionPinSchema.nullable(), to: AgentVersionPinSchema, kept: z.literal(true) })
    .passthrough(),
  /** A connection through egress-gate, with the turns running as it opened. */
  "sandbox.egress": EgressConnectionPayloadSchema.omit({ agentId: true }).passthrough(),
} as const satisfies Record<SandboxEventType, z.ZodType>;
export type SandboxEventPayload<T extends SandboxEventType> = z.infer<(typeof SANDBOX_EVENT_PAYLOADS)[T]>;
/** One lifecycle event on a sandbox's stream, numbered from 0. */
export const SandboxEventSchema = z
  .object({
    schema: z.literal(SANDBOX_EVENT_SCHEMA),
    eventId: z.string(),
    tenantId: z.string(),
    /** The session that owns the sandbox. */
    sessionId: z.string(),
    seq: z.number().int().nonnegative(),
    time: z.string(),
    type: z.enum(SANDBOX_EVENT_TYPES),
    payload: z.record(z.string(), z.unknown()),
  })
  .strict();
export type SandboxEvent = z.infer<typeof SandboxEventSchema>;
export const ListSandboxEventsResponseSchema = z
  .object({ events: z.array(SandboxEventSchema) })
  .strict();

/**
 * Whether `value` is an agent grant (protocol 19, an identity file's `agents`): `*`, or an agent's
 * name. A token caller opens sessions only on the agents its grants name.
 */
export function isAgentNameGrant(value: unknown): value is string {
  return value === "*" || isAgentManifestName(value);
}
/** Whether `grants` (a token caller's agent grants, protocol 19) reach agent `name`. */
export function agentNameGranted(grants: readonly string[] | undefined, name: string): boolean {
  return (grants ?? []).some((grant) => grant === "*" || grant === name);
}


/**
 * `GET /v1/me`: who the Runtime takes the caller to be. `agents` names the agents
 * it may open sessions on (`*`, or names); a caller acting for a person reaches that person's
 * sessions.
 */
export const MeResponseSchema = z
  .object({
    subject: z
      .string()
      .optional()
      .meta({ description: "The person the request acts for; absent for an application key alone" }),
    scopes: z.array(z.enum(CALLER_SCOPES)),
    agents: AgentAllowlistSchema,
    via: z.string().meta({
      description:
        "How the caller authenticated: `application:<principalId>`, `management:<principalId>`, `subject` or `issuer:<name>`",
    }),
  })
  .strict();
export type MeResponse = z.infer<typeof MeResponseSchema>;

/**
 * `POST /v1/tenant/reset`: deletes the Tenant's `sessions` (with their sandboxes), or `all` of
 * it, its agents (definitions) included.
 */
export const ResetTenantRequestSchema = z
  .object({
    requestId: RequestIdSchema,
    scope: z.enum(["sessions", "all"]),
    activeWork: z.enum(["drain", "cancel"]),
  })
  .strict();
export type ResetTenantRequest = z.infer<typeof ResetTenantRequestSchema>;

/**
 * `POST /v1/tenant/credential-coverage`: which credential each remote MCP server of
 * agent version `agent` (`name`, its latest, or `name@n`) would get in session `session`, from
 * its secrets. It reads no secret and calls no server.
 */
export const CredentialCoverageRequestSchema = z
  .object({
    requestId: RequestIdSchema.optional(),
    agent: AgentVersionRefSchema,
    session: z.string().min(1),
  })
  .strict();
export type CredentialCoverageRequest = z.infer<typeof CredentialCoverageRequestSchema>;
export const CredentialCoverageSchema = z
  .object({
    agent: AgentVersionPinSchema,
    session: z.string(),
    /** True when every entry is `covered`. */
    complete: z.boolean(),
    /** One per declared MCP server: the agent's, then its agents'. */
    entries: z.array(CredentialCoverageEntrySchema),
  })
  .strict();
export type CredentialCoverage = z.infer<typeof CredentialCoverageSchema>;

/**
 * `GET /v1/tenant/sandbox-events` (protocol 21, the Management API): every sandbox's lifecycle
 * events, in commit order, a page at a time.
 */
export const SandboxEventsExportSchema = z
  .object({
    events: z.array(SandboxEventSchema),
    next: z.string().nullable(),
    caughtUp: z.boolean(),
    asOf: z.string(),
  })
  .strict();
export type SandboxEventsExport = z.infer<typeof SandboxEventsExportSchema>;

/**
 * `GET /v1/tenant/turn-ends` and the Host's `GET /v1/tenants/turn-ends`: the events that ended a
 * turn (`turn.completed`, `turn.failed`, `turn.cancelled`), in the order their transactions
 * committed, so a reader that keeps `next` misses none and repeats none. Each is the session event
 * as written, with its `tenantId`; its payload's `activeMs` is the time the turn worked. A session's
 * delete keeps its turn ends for 35 days, so an operator's meter reads them after it.
 */
export const TurnEndsExportSchema = z
  .object({
    events: z.array(LiveEventSchema),
    next: z.string().nullable(),
    caughtUp: z.boolean(),
    asOf: z.string(),
  })
  .strict();
export type TurnEndsExport = z.infer<typeof TurnEndsExportSchema>;

/** `GET /v1/tenant`: the Tenant's status, with its sandboxes by the session that owns each. */
export const TenantStatusSchema = tenantStatusBase
  .extend({ sandboxes: z.array(z.object({ sessionId: z.string() }).strict()) })
  .strict();
export type TenantStatus = z.infer<typeof TenantStatusSchema>;

