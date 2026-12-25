/**
 * Flows are no longer supported: a definition whose body is a flow, or that uses one as a tool, is
 * refused at save (`flowRefusal`), while a manifest saved before still parses, so a pinned version
 * and its sessions still read.
 */
import { describe, expect, it } from "vitest";
import { AgentManifestSchema, WorkflowManifestSchema } from "../src/contracts.js";
import { DELEGATE_INPUT_SCHEMA, Agent, flowRefusal, flowToolRemoved, flowsOf, isWorkflowManifest } from "../src/define.js";
import type { AgentManifest } from "../src/types/manifest.js";
import type { WorkflowManifest } from "../src/types/workflow.js";

const writer: AgentManifest = { manifestSchemaVersion: 7, id: "writer", instructions: ["Write."] };
const flow: WorkflowManifest = { kind: "workflow", workflowSchemaVersion: 3, id: "brief", description: "Writes a brief.", root: { chain: [{ agent: "writer" }] }, agents: { writer } };
const lead: AgentManifest = {
  manifestSchemaVersion: 7,
  id: "lead",
  instructions: ["Lead."],
  tools: [{ name: "brief", description: "Writes a brief.", inputSchema: DELEGATE_INPUT_SCHEMA, agent: flow }],
};

describe("flowRefusal", () => {
  it("refuses a flow and an agent that uses one as a tool, saying what to do instead", () => {
    for (const manifest of [flow, lead]) {
      expect(flowsOf(manifest)).toEqual(["brief"]);
      expect(flowRefusal(manifest)).toBe(
        "'brief' is a flow, and flows are no longer supported: write the steps as the instructions of an agent with subagents, or as a script in a skill (see MIGRATION.md)",
      );
    }
    expect(flowRefusal(writer)).toBeUndefined();
  });

  it("still parses one saved before, and builds no agent from a flow", () => {
    expect(isWorkflowManifest(flow)).toBe(true);
    expect(WorkflowManifestSchema.safeParse(flow).error?.issues).toBeUndefined();
    expect(AgentManifestSchema.safeParse(lead).error?.issues).toBeUndefined();
    expect(() => Agent.from(flow as never)).toThrow(/'brief' is a flow/);
    expect(flowToolRemoved("brief")).toBe("'brief' is a flow, and flows are no longer supported");
  });
});
