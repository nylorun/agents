/**
 * Agent manifest v8 and its two authoring files as JSON Schema documents (protocol 16),
 * generated from the zod schemas the Runtime and the composer validate with, so an editor checks
 * a manifest file from its `$schema` and a client in another language validates what core
 * enforces. The build writes them to `dist/schemas/`: `@nylorun/core/schemas/agent-manifest.json`
 * (`agent.manifest.json`, whose sections may be paths), `harness-manifest.json`,
 * `runtime-manifest.json` and `agent-manifest-v9.json` (agent manifest v9, as the API takes it). Each allows a top-level `$schema`, which the composer drops before it
 * saves: the Runtime's own schemas stay strict. A runtime file's `files` also allow `{ path,
 * from }`, a folder beside the file the composer hashes into `{ path, files }`. A published `$id`
 * keeps its content but for descriptions: a change takes a new version (`published-schemas.test.ts`).
 */
import { z } from "zod";
import {
  AGENT_MANIFEST_V8_SCHEMA_VERSION,
  AGENT_MANIFEST_V9_SCHEMA_VERSION,
  AgentManifestFileSchema,
  AgentManifestV9Schema,
  HARNESS_MANIFEST_FILE_SCHEMA_VERSION,
  HarnessManifestFileSchema,
  RUNTIME_MANIFEST_FILE_SCHEMA_VERSION,
  RuntimeManifestFileSchema,
} from "./contracts.js";

/**
 * The revision of a document whose version kept its number while it gained an optional field (a
 * published `$id` names one document for good): agent manifest v8 and the harness file v1 took
 * `harness.model` (Host feature `agent-model`), published as `v8.1` and `v1.1`, then
 * `harness.engine` and `harness.memory.index` and a secret slot's `toolPrefix` (Host
 * feature `secret-routing`), published as agent manifest `v8.2`, harness file `v1.2` and runtime
 * file `v1.1`, then `harness.engine.triggers` and `runtime.limits.triggers`, published as
 * agent manifest `v8.3`, harness file `v1.3` and runtime file `v1.2`, then `harness.engine.plugins`
 *, published as agent manifest `v8.4` and harness file `v1.4`, then `harness.roles`
 *, published as agent manifest `v8.5` and harness file `v1.5`, then a tool's `plugin` label (Host
 * feature `plugin-subagents`), published as agent manifest `v8.6` and harness file `v1.6`, then a
 * plugin's mounted `files` (Host feature `plugin-files`) and a skill's `disableModelInvocation`
 * (Host feature `person-started-skills`), published as agent manifest `v8.7` and harness file `v1.7`, then the core plugin `nylorun-files`
 * (protocol 22), published as agent manifest `v8.8` and harness file `v1.8`, then `harness.effort`
 * and a loop manifest's `effort` (Host feature `model-effort`), published as agent manifest `v8.9`
 * and harness file `v1.9`, then an inlined
 * subagent's own `model` (Host feature `subagent-model`), published as agent manifest `v8.10` and
 * harness file `v1.10`, then `harness.engine.programmaticTools` (Host feature
 * `programmatic-tools`), published as agent manifest `v8.11` and harness file `v1.11`.
 */
const AGENT_MANIFEST_REVISION = 12;
const HARNESS_MANIFEST_FILE_REVISION = 11;
const RUNTIME_MANIFEST_FILE_REVISION = 3;
/**
 * Agent manifest v9 took the core plugin `nylorun-files` (protocol 22), published as `v9.1`, then
 * `plugin.effort` (Host feature `model-effort`), as `v9.2`, then an inlined subagent's own `model` (Host feature `subagent-model`),
 * as `v9.3`, then `runtime.harness.programmaticTools` (Host feature `programmatic-tools`), as `v9.4`,
 * then `runtime.env` (plain sandbox variables), as `v9.5`.
 */
const AGENT_MANIFEST_V9_REVISION = 5;

function document(schema: z.ZodType, id: string, title: string): Record<string, unknown> {
  const { $schema: _, ...definition } = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Record<
    string,
    unknown
  >;
  const properties = (definition.properties ?? {}) as Record<string, unknown>;
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: `https://docs.nylorun.com/schemas/${id}.json`,
    title,
    ...definition,
    properties: {
      $schema: { type: "string", description: "This document's JSON Schema, for editors; clients drop it before saving" },
      ...properties,
    },
  };
}

/**
 * Agent manifest v8's JSON Schema document (protocol 16): the authoring form, whose `harness`
 * and `runtime` may each be a path to an authoring file, as `agent.manifest.json` is written.
 * What the API receives has both sections written out (`AgentManifestV8Schema`).
 */
export function agentManifestJsonSchema(): Record<string, unknown> {
  return document(
    AgentManifestFileSchema,
    `agent-manifest/v${AGENT_MANIFEST_V8_SCHEMA_VERSION}.${AGENT_MANIFEST_REVISION}`,
    `Nylorun agent manifest ${AGENT_MANIFEST_V8_SCHEMA_VERSION}`,
  );
}

/**
 * Agent manifest v9's JSON Schema document: an agent as an Agent Plugin (`plugin`) with its
 * Runtime Configuration (`runtime`), as `PUT /v1/agent-manifests/{name}` takes it.
 */
export function agentManifestV9JsonSchema(): Record<string, unknown> {
  return document(AgentManifestV9Schema, `agent-manifest/v${AGENT_MANIFEST_V9_SCHEMA_VERSION}.${AGENT_MANIFEST_V9_REVISION}`, `Nylorun agent manifest ${AGENT_MANIFEST_V9_SCHEMA_VERSION}`);
}

/** `harness.manifest.json`'s JSON Schema document: the harness section as an authoring file. */
export function harnessManifestJsonSchema(): Record<string, unknown> {
  return document(
    HarnessManifestFileSchema,
    `harness-manifest/v${HARNESS_MANIFEST_FILE_SCHEMA_VERSION}.${HARNESS_MANIFEST_FILE_REVISION}`,
    `Nylorun harness manifest ${HARNESS_MANIFEST_FILE_SCHEMA_VERSION}`,
  );
}

/** `runtime.manifest.json`'s JSON Schema document: the runtime section as an authoring file. */
export function runtimeManifestJsonSchema(): Record<string, unknown> {
  return document(
    RuntimeManifestFileSchema,
    `runtime-manifest/v${RUNTIME_MANIFEST_FILE_SCHEMA_VERSION}.${RUNTIME_MANIFEST_FILE_REVISION}`,
    `Nylorun runtime manifest ${RUNTIME_MANIFEST_FILE_SCHEMA_VERSION}`,
  );
}
