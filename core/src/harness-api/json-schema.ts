/**
 * The Harness API as one JSON Schema document, generated from the same zod schemas the
 * Runtime validates with, so a harness written in another language validates against what core
 * enforces. The build writes it to `dist/harness-api/harness-api.schema.json`
 * (`@nylorun/core/harness-api/schema.json`). `$defs` holds every published schema by name, and
 * each request's params and result as `<method>.params` and `<method>.result`.
 */
import { z } from "zod";
import * as gates from "./gates.js";
import * as mcp from "./mcp.js";
import * as entries from "./entries.js";
import * as transport from "./transport.js";
import { HARNESS_API_VERSION } from "./messages.js";
import {
  ArtifactMetaSchema,
  EffectIntentSchema,
  FrameSchema,
  HarnessCheckpointSchema,
  IntentAnswerSchema,
  ModelDescriptorSchema,
  EffectTargetSchema,
  TurnAgentSchema,
  OutcomeAnswerSchema,
  RecordedOutcomeSchema,
  RunGrantSchema,
  RunRoutingSchema,
  TraceContextSchema,
  TranscriptUpdateSchema,
  TurnOutputSchema,
  TurnStartSchema,
  coreMessages,
  coreRequests,
  harnessRequests,
} from "./schema.js";

const named: Record<string, unknown> = {
  ArtifactMetaSchema,
  EffectIntentSchema,
  FrameSchema,
  HarnessCheckpointSchema,
  IntentAnswerSchema,
  ModelDescriptorSchema,
  EffectTargetSchema,
  TurnAgentSchema,
  OutcomeAnswerSchema,
  RecordedOutcomeSchema,
  RunGrantSchema,
  RunRoutingSchema,
  TraceContextSchema,
  TranscriptUpdateSchema,
  TurnOutputSchema,
  TurnStartSchema,
  ...gates,
  ...mcp,
  ...entries,
  ...transport,
};

/** Every published schema by name, and each request's and message's params and result. */
export function harnessApiSchemas(): Record<string, z.ZodType> {
  const out: Record<string, z.ZodType> = {};
  for (const [name, value] of Object.entries(named))
    if (value instanceof z.ZodType && name.endsWith("Schema")) out[name.slice(0, -"Schema".length)] = value;
  for (const [method, { params, result }] of Object.entries({ ...harnessRequests, ...coreRequests })) {
    out[`${method}.params`] = params;
    out[`${method}.result`] = result;
  }
  for (const [method, params] of Object.entries(coreMessages)) out[`${method}.params`] = params;
  return out;
}

/**
 * The revision of v5's document: the claims a harness may make grew within v5 (`plan.updated`,
 * additive: core accepts more, and a v5 harness that claims none of it is unchanged), and a
 * published `$id` names one document for good. Revision 2: `engine.diagnostic` among the claims,
 * `turn.start.memory.index` absent for a version that pins none, and
 * `turn.start.memory.refresh` (an optional field a v5 harness may ignore, keeping the index it
 * pinned). Revision 3: `turn.start.agent.triggers` and the `runtime` operation `triggers`,
 * which a v5 harness that offers no `triggers` tool never sees. Revision 4: the effect kind `inputs`
: the messages steered into the running turn, which core answers at once and a v5 harness
 that never asks for it never sees. Revision 5: `artifact.write` `begin` may carry
 `audience: "model"`, which core accepts and only our own engine sends. Revision 6:
 `routing.sandbox.computer` and the request `computer.open`, which a v5 harness never
 sees unless the Tenant's pod Agents are computers. Revision 7: the request `computer.current`,
 which only a harness that drives computers sends. Revision 8: `turn.start.role`, the
 session's role, which the Runtime sends only to our own harness. Revision 9: the request
 `tenants` and the join's `tenantId`, for a Host serving hosted Tenants; a harness that never
 asks is unchanged. Revision 10: the `runtime` operations `update_plan`, `ask` and
 `request_connection`, which a v5 harness that calls none of them never sees. Revision 11:
 the claims' protocol 20 names (`sandbox.starting`, `sandbox.running`, `sandbox.stopped`,
 `sandbox.command_completed`, `file.export_skipped`, `file.export_failed`); core still accepts
 the old names, so a v5 harness that sends them is unchanged. Revision 12: `turn.start.compact`
 (`agent_changed`), which the Runtime sends only to our own harness, and the compaction trigger
 `agent_changed`. Revision 13: additive `HARNESS_CLAIMS` `context.injected`,
 `tool.validation_failed`, and `subagent.compaction`.

 Harness API 6 (protocol 21) starts again at revision 0: a harness serving sandboxes declares
 `features.sandbox` (was `workspace`), core sends it `sandbox.read`, `sandbox.write`,
 `sandbox.exec`, `sandbox.report`, `sandbox.sweep` (answered `{ sandboxes }`) and
 `sandbox.remove` (were `workspace.*`), and `turn.start.agent.id` is the session's sandbox's id.
 Revision 1 (protocol 22): `artifact.write` `begin` takes `path` and `title`, and `turn.start`
 carries `inputs`, the session's input files; a harness that sends and reads neither is unchanged.
 Revision 2: `turn.start` carries `agentModels`, the models of the subagents that run on their own
 (Host feature `subagent-model`), sent only to the Runtime's own harness. Revision 3: the Model
 Gate's call body may name `agent`, the subagent a call is for; a harness that leaves it out is
 unchanged.
 */
const SCHEMA_REVISION = 3;

/** The JSON Schema document of the Harness API (draft 2020-12). */
export function harnessApiJsonSchema(): Record<string, unknown> {
  const $defs: Record<string, unknown> = {};
  for (const [name, schema] of Object.entries(harnessApiSchemas())) {
    const { $schema: _, ...definition } = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Record<
      string,
      unknown
    >;
    $defs[name] = definition;
  }
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: `https://docs.nylorun.com/schemas/harness-api/v${HARNESS_API_VERSION}.${SCHEMA_REVISION}.json`,
    title: `Nylorun Harness API ${HARNESS_API_VERSION}`,
    $defs,
  };
}
