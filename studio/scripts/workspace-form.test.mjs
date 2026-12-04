import assert from "node:assert/strict";
import test from "node:test";
import {
  EMPTY_AGENT_FORM,
  agentRequest,
  editRequest,
  isAgentIdText,
  labelsText,
  manifestRef,
  parseLabels,
} from "../web/src/workspace-form.ts";

const form = (fields) => ({ ...EMPTY_AGENT_FORM, ...fields });

test("a workspace is made with its id, and its owner guard and metadata when given", () => {
  assert.deepEqual(agentRequest(form({ id: " users/alice/triage " })), {
    id: "users/alice/triage",
    input: {},
  });
  assert.deepEqual(agentRequest(form({ id: "team/a", owner: " alice ", labels: "team=a\nenv = dev " })), {
    id: "team/a",
    input: { owner: "alice", metadata: { team: "a", env: "dev" } },
  });
  assert.equal(manifestRef("triage", ""), "triage");
  assert.equal(manifestRef("triage", "2"), "triage@2");
});

test("the form says which field is wrong before the request", () => {
  assert.throws(() => agentRequest(form({ id: "/bad" })), /workspace id/);
  assert.throws(() => manifestRef("", ""), /Pick the agent/);
  assert.throws(() => manifestRef("triage", "0"), /whole number/);
  assert.throws(() => agentRequest(form({ id: "a", labels: "nokey" })), /not a metadata entry/);
  assert.equal(isAgentIdText("users/alice/triage"), true);
  assert.equal(isAgentIdText("a".repeat(201)), false);
  assert.equal(isAgentIdText("a//b"), false);
});

test("an edit changes the metadata and the owner guard", () => {
  assert.deepEqual(editRequest({ labels: "team=a", owner: "" }), { metadata: { team: "a" }, owner: null });
  assert.deepEqual(editRequest({ labels: "", owner: "bob" }), { metadata: {}, owner: "bob" });
  assert.deepEqual(parseLabels("a=1\n\n b = 2 "), { a: "1", b: "2" });
  assert.equal(labelsText({ a: "1", b: "2" }), "a=1\nb=2");
});
