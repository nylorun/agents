import assert from "node:assert/strict";
import test from "node:test";
import { inspectorPlace } from "../web/src/inspector-tabs.ts";

const place = (fields) => ({ tab: "events", agentView: "version", filesView: "sandbox", eventsView: "log", ...fields });

test("a session opens on Events: an agent's log, a workflow's progress", () => {
  assert.deepEqual(inspectorPlace(null, null, false), place({}));
  assert.deepEqual(inspectorPlace(null, null, true), place({ eventsView: "progress" }));
  assert.equal(inspectorPlace("nonsense", null, false).tab, "events");
});

test("the four tabs and their views come from ?inspector= and ?view=", () => {
  assert.deepEqual(inspectorPlace("agent", null, false), place({ tab: "agent" }));
  assert.deepEqual(inspectorPlace("agent", "sandbox", false), place({ tab: "agent", agentView: "sandbox" }));
  // The view's name before protocol 21.
  assert.deepEqual(inspectorPlace("agent", "workspace", false), place({ tab: "agent", agentView: "sandbox" }));
  assert.deepEqual(inspectorPlace("files", null, false), place({ tab: "files" }));
  assert.deepEqual(inspectorPlace("files", "session", false), place({ tab: "files", filesView: "session" }));
  assert.equal(inspectorPlace("usage", null, false).tab, "usage");
  assert.equal(inspectorPlace("events", "iterations", true).eventsView, "iterations");
  assert.equal(inspectorPlace("events", "log", true).eventsView, "log");
  // An agent session has no workflow views.
  assert.equal(inspectorPlace("events", "progress", false).eventsView, "log");
});

test("the tab and view names before keep working", () => {
  assert.deepEqual(inspectorPlace("manifest", null, false), place({ tab: "agent" }));
  assert.deepEqual(inspectorPlace("manifest", "declared", false), place({ tab: "agent" }));
  assert.deepEqual(inspectorPlace("manifest", "deployed", false), place({ tab: "agent", agentView: "sandbox" }));
  assert.deepEqual(inspectorPlace("agent", "deployed", false), place({ tab: "agent", agentView: "sandbox" }));
  assert.deepEqual(inspectorPlace("environment", null, false), place({ tab: "agent", agentView: "sandbox" }));
  assert.equal(inspectorPlace("record", null, false).tab, "files");
  assert.equal(inspectorPlace("artifacts", null, false).tab, "files");
  assert.deepEqual(inspectorPlace("tree", null, true), place({ eventsView: "progress" }));
  assert.deepEqual(inspectorPlace("iterations", null, true), place({ eventsView: "iterations" }));
  assert.equal(inspectorPlace("iterations", null, false).eventsView, "log");
});
