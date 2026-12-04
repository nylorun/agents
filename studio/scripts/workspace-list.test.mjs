import assert from "node:assert/strict";
import test from "node:test";
import {
  NO_OWNER,
  cascadeText,
  keepText,
  workspaceActivity,
  workspaceFilter,
  agentGroups,
  workspacesPath,
  filterWorkspaces,
  isFlowManifest,
  labelsOf,
  manifestNameOf,
  manifestVersionOf,
  sortWorkspaces,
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

test("the list is filtered to a state, a manifest, an owner and labels by its query", () => {
  assert.equal(workspacesPath(), "/workspaces");
  assert.equal(workspacesPath({ manifest: "triage" }), "/workspaces?manifest=triage");
  assert.equal(
    workspacesPath({ state: "failing", owner: NO_OWNER, labels: ["team=a"] }),
    "/workspaces?state=failing&owner=-&label=team%3Da",
  );
  assert.deepEqual(workspaceFilter("?state=working&manifest=a&owner=alice&label=team%3Da&label=bad"), {
    state: "working",
    manifest: "a",
    owner: "alice",
    labels: ["team=a"],
  });
  assert.deepEqual(workspaceFilter(""), { labels: [] });
  assert.deepEqual(workspaceFilter("?manifest="), { labels: [] });
});

test("a workspace names the agent version its sandbox was last pointed at, and its metadata", () => {
  assert.equal(manifestNameOf({ sandboxAgent: { name: "triage", version: 3 } }), "triage");
  assert.equal(manifestNameOf({ sandboxAgent: null }), "");
  assert.equal(manifestVersionOf({ sandboxAgent: { name: "triage", version: 4 } }), "triage@4");
  assert.equal(manifestVersionOf({ sandboxAgent: null }), "—");
  assert.deepEqual(labelsOf({ metadata: { team: "a", env: "dev" } }), ["env=dev", "team=a"]);
  assert.equal(stateLabel("input_required"), "Input required");
});

test("filters keep the workspaces with the state, agent, owner and every metadata entry", () => {
  const agents = [
    agent("a", "triage", { metadata: { team: "a" }, owner: "alice" }),
    agent("b", "triage@2", { state: "working" }),
    agent("c", "ship", { metadata: { team: "a", env: "dev" } }),
  ];
  const ids = (filter) => filterWorkspaces(agents, { labels: [], ...filter }).map((a) => a.id);
  assert.deepEqual(ids({ manifest: "triage" }), ["a", "b"]);
  assert.deepEqual(ids({ state: "working" }), ["b"]);
  assert.deepEqual(ids({ owner: "alice" }), ["a"]);
  assert.deepEqual(ids({ owner: NO_OWNER }), ["b", "c"]);
  assert.deepEqual(ids({ labels: ["team=a", "env=dev"] }), ["c"]);
});

test("workspaces that need input or fail come first, then the latest activity", () => {
  const agents = [
    agent("old", "t", { lastUsedAt: "2026-10-01T00:00:00.000Z" }),
    agent("failing", "t", { state: "failing", lastUsedAt: "2026-10-01T00:00:00.000Z" }),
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
  assert.deepEqual(
    sortWorkspaces(agents, activity).map((a) => a.id),
    ["asks", "failing", "old", "busy"],
  );
  // The input stays as it was.
  assert.equal(agents[0].id, "old");
});

test("groups list each agent, then any other a workspace's sandbox names, with their workspaces", () => {
  const groups = agentGroups(
    [manifest("triage"), manifest("analyst", { kind: "workflow" })],
    [agent("a", "triage"), agent("b", "gone@1"), agent("c", "triage@3", { state: "failing" })],
  );
  assert.deepEqual(
    groups.map((group) => [group.name, group.agents.map((a) => a.id), group.manifest !== undefined]),
    [
      ["analyst", [], true],
      ["triage", ["c", "a"], true],
      ["gone", ["b"], false],
    ],
  );
  assert.equal(isFlowManifest(groups[0].manifest), true);
  assert.equal(isFlowManifest(groups[1].manifest), false);
  assert.equal(isFlowManifest(undefined), false);
});

test("the list is filtered to the kept workspaces, or to those sessions made for themselves", () => {
  const kept = agent("kept", "triage", { keep: true });
  const own = agent("own", "triage", { keep: false });
  assert.equal(workspacesPath({ keep: "false" }), "/workspaces?keep=false");
  assert.deepEqual(workspaceFilter("?keep=true"), { keep: "true", labels: [] });
  assert.deepEqual(workspaceFilter("?keep=maybe"), { labels: [] });
  const ids = (keep) => filterWorkspaces([kept, own], { labels: [], ...(keep ? { keep } : {}) }).map((a) => a.id);
  assert.deepEqual(ids(), ["kept", "own"]);
  assert.deepEqual(ids("true"), ["kept"]);
  assert.deepEqual(ids("false"), ["own"]);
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
