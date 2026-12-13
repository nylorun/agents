import assert from "node:assert/strict";
import test from "node:test";
import {
  agentVersionOf,
  attentionOf,
  cascadeText,
  computeOf,
  isFlowManifest,
  keepText,
  othersOnItNote,
  stateLabel,
} from "../web/src/sandbox-list.ts";

const manifest = (name, harness = {}) => ({
  name,
  version: 3,
  hash: "h",
  manifest: { manifestSchemaVersion: 8, name, harness },
  agents: 0,
  createdAt: "2026-10-15T00:00:00.000Z",
  savedBy: { actor: "studio" },
});

test("a sandbox names the agent version it was last pointed at, and its state", () => {
  assert.equal(agentVersionOf({ agent: { name: "triage", version: 4 } }), "triage@4");
  assert.equal(agentVersionOf({ agent: null }), "—");
  assert.equal(stateLabel("input_required"), "Input required");
  assert.equal(computeOf({ compute: { state: "ready" } }), "ready");
  assert.equal(computeOf({ compute: { state: "running", pod: { observed: "stopped" } } }), "stopped");
  assert.equal(
    attentionOf({
      state: "failing",
      attention: [
        { state: "failing", reason: "pull failed", sessionId: "s1" },
        { state: "working", reason: "turn" },
      ],
    }),
    "s1: pull failed",
  );
});

test("an agent runs a flow when its harness section is a workflow", () => {
  assert.equal(isFlowManifest(manifest("analyst", { kind: "workflow" })), true);
  assert.equal(isFlowManifest(manifest("triage")), false);
  assert.equal(isFlowManifest(undefined), false);
});

test("a session says whether it is kept, when it goes, and what its delete takes with it", () => {
  const now = new Date("2026-12-01T00:00:00.000Z");
  assert.equal(keepText({ keep: true, deleteAt: null }, now), "kept");
  assert.equal(keepText({ keep: false, deleteAt: null }, now), "not kept");
  assert.equal(
    keepText({ keep: false, deleteAt: "2027-03-01T00:00:00.000Z" }, now),
    "not kept: deleted if unused by 2027-03-01",
  );
  assert.equal(keepText({ keep: false, deleteAt: "2026-11-01T00:00:00.000Z" }, now), "not kept: deleted once unused");
  assert.equal(cascadeText(1), ", its sandbox and its secrets");
  assert.equal(cascadeText(3), ", its sandbox and its secrets, and the 2 sessions of flows it opened");
  assert.equal(othersOnItNote({ session: "s1", sessions: [{ id: "s1" }] }), "");
  assert.equal(
    othersOnItNote({ session: "s1", sessions: [{ id: "s1" }, { id: "s1.sub" }] }),
    " 1 subagent or flow session runs on it too.",
  );
});
