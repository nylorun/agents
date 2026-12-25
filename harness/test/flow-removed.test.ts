import { expect, it } from "vitest";
import {
  Agent,
  DELEGATE_INPUT_SCHEMA,
  type AgentManifest,
  type ModelCall,
} from "@nylorun/core/define";
import {
  createDurableCheckpoint,
  runDurable,
  type DurableHost,
  type EffectResolution,
} from "../src/run/index.js";

/** Flows are no longer supported: a call of one, in a manifest saved before, fails to the model. */

const lead = Agent({ id: "lead" }).instructions("Delegate research.").build();
const manifest = {
  ...lead.manifest,
  tools: [
    {
      name: "research",
      description: "Researches a question.",
      inputSchema: DELEGATE_INPUT_SCHEMA,
      agent: {
        kind: "workflow",
        workflowSchemaVersion: 3,
        id: "research",
        description: "Researches a question.",
        root: { agent: "searcher" },
        agents: {
          searcher: { manifestSchemaVersion: 7, id: "searcher", instructions: ["Search."] },
        },
      },
    },
  ],
} as AgentManifest;

it("fails the call of a stored flow to the model, not the turn", async () => {
  const seen: string[] = [];
  const host: DurableHost = {
    async resolveEffect(effect) {
      seen.push(effect.kind);
      if (effect.kind !== "model") return { status: "completed", outcome: { value: null } };
      const done = (effect.input as ModelCall).prompt.find((item) => item.kind === "tool-result");
      return {
        status: "completed",
        outcome: {
          value: done
            ? JSON.stringify(done)
            : {
                output: [{ type: "tool-call", id: "c1", name: "research", args: { task: "Why?" } }],
              },
        },
      } as EffectResolution;
    },
  };
  const checkpoint = createDurableCheckpoint({
    manifest,
    sessionId: "s",
    turnId: "t",
    input: "go",
  });
  const done = await runDurable({ manifest, checkpoint, host });
  expect(done.status).toBe("completed");
  if (done.status !== "completed" || done.result.status !== "completed") return;
  expect(String(done.result.output)).toContain(
    "'research' is a flow, and flows are no longer supported",
  );
  expect(seen).not.toContain("agent");
});
