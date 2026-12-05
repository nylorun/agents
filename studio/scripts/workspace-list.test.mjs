import assert from "node:assert/strict";
import test from "node:test";
import {
  cascadeText,
  keepText,
  workspaceActivity,
  isFlowManifest,
  labelsOf,
  manifestNameOf,
  manifestVersionOf,
  stateLabel,
} from "../web/src/workspace-list.ts";

/** A workspace whose sandbox was last pointed at `name@version` (`name` alone: version 1). */
const agent = (id, manifest, fields = {}) => {
  const [name, version] = manifest.split("@");
  return {
    id,
    sandboxAgent: { name, version: Number(version ?? 1) },
    metadata: {},
    ...rest(fields),
  };
};
const rest = (fields) => ({
  state: "sleeping",
  owner: null,
  lastUsedAt: "2026-10-15T00:00:00.000Z",
  ...fields,
});
const manifest = (name, harness = {}) => ({
  name,
  version: 3,
  hash: "h",
  manifest: { manifestSchemaVersion: 8, name, harness },
  agents: 0,
  createdAt: "2026-10-15T00:00:00.000Z",
  savedBy: { actor: "studio" },
});

test("a workspace names the agent version its sandbox was last pointed at, and its metadata", () => {
  assert.equal(manifestNameOf({ sandboxAgent: { name: "triage", version: 3 } }), "triage");
  assert.equal(manifestNameOf({ sandboxAgent: null }), "");
  assert.equal(manifestVersionOf({ sandboxAgent: { name: "triage", version: 4 } }), "triage@4");
  assert.equal(manifestVersionOf({ sandboxAgent: null }), "—");
  assert.deepEqual(labelsOf({ metadata: { team: "a", env: "dev" } }), ["env=dev", "team=a"]);
  assert.equal(stateLabel("input_required"), "Input required");
});

test("a workspace was last used at its latest session event, session opening or own use", () => {
  const agents = [
    agent("old", "t", { lastUsedAt: "2026-10-01T00:00:00.000Z" }),
    agent("busy", "t", { state: "working", lastUsedAt: "2026-10-02T00:00:00.000Z" }),
    agent("asks", "t", { state: "input_required", lastUsedAt: "2026-09-01T00:00:00.000Z" }),
  ];
  // A session's event is activity too.
  const activity = workspaceActivity(agents, [
    { workspace: "old", createdAt: null, lastEventAt: "2026-10-05T00:00:00.000Z" },
    { workspace: "busy", createdAt: "2026-10-03T00:00:00.000Z", lastEventAt: null },
  ]);
  assert.equal(activity.get("old"), "2026-10-05T00:00:00.000Z");
  assert.equal(activity.get("busy"), "2026-10-03T00:00:00.000Z");
  assert.equal(activity.get("asks"), "2026-09-01T00:00:00.000Z");
  assert.equal(activity.get("none"), undefined);
});

test("an agent runs a flow when its harness section is a workflow", () => {
  assert.equal(isFlowManifest(manifest("analyst", { kind: "workflow" })), true);
  assert.equal(isFlowManifest(manifest("triage")), false);
  assert.equal(isFlowManifest(undefined), false);
});

test("a workspace says whether it is kept, when it goes, and what its delete takes with it", () => {
  const now = new Date("2026-12-01T00:00:00.000Z");
  assert.equal(keepText({ keep: true, deleteAt: null }, now), "kept");
  assert.equal(keepText({ keep: false, deleteAt: null }, now), "not kept");
  assert.equal(
    keepText({ keep: false, deleteAt: "2027-03-01T00:00:00.000Z" }, now),
    "not kept: deleted if unused by 2027-03-01",
  );
  assert.equal(keepText({ keep: false, deleteAt: "2026-11-01T00:00:00.000Z" }, now), "not kept: deleted once unused");
  assert.equal(cascadeText(0), "");
  assert.equal(cascadeText(1), ", and its 1 session with its history");
  assert.equal(cascadeText(3), ", and its 3 sessions with their history");
});
