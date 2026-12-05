import assert from "node:assert/strict";
import test from "node:test";
import {
  advancedSummary,
  EMPTY_SESSION_FORM,
  presetForm,
  presetShowsAdvanced,
  sessionRequest,
} from "../web/src/session-form.ts";

test("a new session runs the latest version in a workspace of its own by default", () => {
  assert.deepEqual(sessionRequest({ ...EMPTY_SESSION_FORM, agent: "triage" }), { agent: "triage" });
  assert.deepEqual(sessionRequest({ ...EMPTY_SESSION_FORM, agent: "triage", version: "3" }), { agent: "triage@3" });
  // A workspace typed while its own was picked is not sent.
  assert.deepEqual(sessionRequest({ ...EMPTY_SESSION_FORM, agent: "triage", workspace: "ws_1" }), { agent: "triage" });
});

test("it runs in an existing workspace, or in an earlier session's, with its metadata", () => {
  assert.deepEqual(
    sessionRequest({ ...EMPTY_SESSION_FORM, agent: "triage", choice: "existing", workspace: " ws_1 ", metadata: "ticket=42\n" }),
    { agent: "triage", workspace: "ws_1", metadata: { ticket: "42" } },
  );
  // A session id names that session's workspace.
  assert.deepEqual(sessionRequest({ ...EMPTY_SESSION_FORM, agent: "triage", choice: "session", session: "s-1" }), {
    agent: "triage",
    workspace: "s-1",
  });
});

test("what is missing or wrong is said before the request", () => {
  assert.throws(() => sessionRequest(EMPTY_SESSION_FORM), /Pick the agent/);
  assert.throws(() => sessionRequest({ ...EMPTY_SESSION_FORM, agent: "triage", version: "0" }), /whole number/);
  assert.throws(() => sessionRequest({ ...EMPTY_SESSION_FORM, agent: "triage", choice: "existing" }), /Pick the workspace/);
  assert.throws(() => sessionRequest({ ...EMPTY_SESSION_FORM, agent: "triage", choice: "session" }), /Pick the session/);
  assert.throws(() => sessionRequest({ ...EMPTY_SESSION_FORM, agent: "triage", metadata: "ticket" }), /key=value/);
});

test("a preset picks the agent, the version and where it runs", () => {
  assert.deepEqual(presetForm({}, "first"), { ...EMPTY_SESSION_FORM, agent: "first" });
  assert.deepEqual(presetForm({ agent: "triage", version: 2 }), { ...EMPTY_SESSION_FORM, agent: "triage", version: "2" });
  assert.deepEqual(presetForm({ workspace: "ws_1" }, "a"), { ...EMPTY_SESSION_FORM, agent: "a", choice: "existing", workspace: "ws_1" });
  assert.deepEqual(presetForm({ session: "s-1" }, "a"), { ...EMPTY_SESSION_FORM, agent: "a", choice: "session", session: "s-1" });
});

test("Advanced options open on their own only when a preset picked where it runs or its version", () => {
  assert.equal(presetShowsAdvanced({}), false);
  assert.equal(presetShowsAdvanced({ agent: "triage" }), false);
  assert.equal(presetShowsAdvanced({ agent: "triage", version: 2 }), true);
  assert.equal(presetShowsAdvanced({ workspace: "ws_1" }), true);
  assert.equal(presetShowsAdvanced({ session: "s-1" }), true);
});

test("folded Advanced options say the defaults, or only what differs from them", () => {
  const form = { ...EMPTY_SESSION_FORM, agent: "triage" };
  assert.equal(advancedSummary(form), "Its own workspace · Latest version");
  // A workspace typed while its own was picked is not a choice.
  assert.equal(advancedSummary({ ...form, workspace: "ws_1" }), "Its own workspace · Latest version");
  assert.equal(advancedSummary({ ...form, choice: "existing" }), "An existing workspace");
  assert.equal(advancedSummary({ ...form, choice: "existing", workspace: "ws_1", version: "3" }), "Workspace ws_1 · v3");
  assert.equal(advancedSummary({ ...form, choice: "session" }), "An earlier session's workspace");
  assert.equal(advancedSummary({ ...form, choice: "session", session: "s-1" }), "Where s-1 runs");
  assert.equal(advancedSummary({ ...form, metadata: "ticket=42\n\n" }), "1 metadata key");
  assert.equal(advancedSummary({ ...form, version: "2", metadata: "a=1\nb=2" }), "v2 · 2 metadata keys");
});
