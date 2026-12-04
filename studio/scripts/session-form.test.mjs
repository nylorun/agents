import assert from "node:assert/strict";
import test from "node:test";
import { EMPTY_SESSION_FORM, presetForm, sessionRequest } from "../web/src/session-form.ts";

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
