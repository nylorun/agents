import { expect, it } from "vitest";
import { DELEGATE_INPUT_SCHEMA } from "@nylorun/core/define";
import { agentManifest } from "../src/index.js";

const flow = {
  kind: "workflow",
  workflowSchemaVersion: 3,
  id: "pipeline",
  description: "Writes.",
  root: { agent: "writer" },
  agents: { writer: { manifestSchemaVersion: 7, id: "writer", instructions: ["Write."] } },
};

it("refuses a flow as an agent and as a tool, saying what to write instead", () => {
  const { workflowSchemaVersion: _, id: __, description: ___, ...section } = flow;
  expect(() => agentManifest({ name: "pipeline", harness: section } as never)).toThrow(/'pipeline' is a flow, and flows are no longer supported/);
  const tools = [{ name: "pipeline", description: "Writes.", inputSchema: DELEGATE_INPUT_SCHEMA, agent: flow }];
  expect(() => agentManifest({ name: "desk", harness: { instructions: ["Pass it on."], tools } } as never)).toThrow(
    /'pipeline' is a flow, and flows are no longer supported/,
  );
});
