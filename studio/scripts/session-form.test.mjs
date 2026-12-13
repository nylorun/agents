import assert from "node:assert/strict";
import test from "node:test";
import {
  advancedSummary,
  EMPTY_SESSION_FORM,
  presetForm,
  presetShowsAdvanced,
  sessionRequest,
} from "../web/src/session-form.ts";

test("a new session runs the latest version on an empty disk of its own by default", () => {
  assert.deepEqual(sessionRequest({ ...EMPTY_SESSION_FORM, agent: "triage" }), { agent: "triage" });
  assert.deepEqual(sessionRequest({ ...EMPTY_SESSION_FORM, agent: "triage", version: "3" }), { agent: "triage@3" });
  // A session typed while an empty disk was picked is not sent.
  assert.deepEqual(sessionRequest({ ...EMPTY_SESSION_FORM, agent: "triage", from: "s-1" }), { agent: "triage" });
});

test("it copies an earlier session's disk, is kept when asked, with its metadata", () => {
  assert.deepEqual(
    sessionRequest({ ...EMPTY_SESSION_FORM, agent: "triage", disk: "copy", from: " s-1 ", keep: true, metadata: "ticket=42\n" }),
    { agent: "triage", keep: true, from: { session: "s-1", version: "latest" }, metadata: { ticket: "42" } },
  );
  assert.deepEqual(sessionRequest({ ...EMPTY_SESSION_FORM, agent: "triage", disk: "copy", from: "s-1", fromVersion: "2" }), {
    agent: "triage",
    from: { session: "s-1", version: 2 },
  });
});

test("what is missing or wrong is said before the request", () => {
  assert.throws(() => sessionRequest(EMPTY_SESSION_FORM), /Pick the agent/);
  assert.throws(() => sessionRequest({ ...EMPTY_SESSION_FORM, agent: "triage", version: "0" }), /whole number/);
  assert.throws(() => sessionRequest({ ...EMPTY_SESSION_FORM, agent: "triage", disk: "copy" }), /Pick the session/);
  assert.throws(
    () => sessionRequest({ ...EMPTY_SESSION_FORM, agent: "triage", disk: "copy", from: "s-1", fromVersion: "x" }),
    /disk version/,
  );
  assert.throws(() => sessionRequest({ ...EMPTY_SESSION_FORM, agent: "triage", metadata: "ticket" }), /key=value/);
});

test("a preset picks the agent, the version and the disk it copies", () => {
  assert.deepEqual(presetForm({}, "first"), { ...EMPTY_SESSION_FORM, agent: "first" });
  assert.deepEqual(presetForm({ agent: "triage", version: 2 }), { ...EMPTY_SESSION_FORM, agent: "triage", version: "2" });
  assert.deepEqual(presetForm({ from: "s-1" }, "a"), { ...EMPTY_SESSION_FORM, agent: "a", disk: "copy", from: "s-1" });
});

test("Advanced options open on their own only when a preset picked the disk or the version", () => {
  assert.equal(presetShowsAdvanced({}), false);
  assert.equal(presetShowsAdvanced({ agent: "triage" }), false);
  assert.equal(presetShowsAdvanced({ agent: "triage", version: 2 }), true);
  assert.equal(presetShowsAdvanced({ from: "s-1" }), true);
});

test("folded Advanced options say the defaults, or only what differs from them", () => {
  const form = { ...EMPTY_SESSION_FORM, agent: "triage" };
  assert.equal(advancedSummary(form), "Empty disk · Latest version");
  assert.equal(advancedSummary({ ...form, from: "s-1" }), "Empty disk · Latest version");
  assert.equal(advancedSummary({ ...form, disk: "copy" }), "A copy of an earlier session's disk");
  assert.equal(advancedSummary({ ...form, disk: "copy", from: "s-1", fromVersion: "2", version: "3" }), "A copy of s-1's disk v2 · v3");
  assert.equal(advancedSummary({ ...form, keep: true }), "Kept");
  assert.equal(advancedSummary({ ...form, metadata: "ticket=42\n\n" }), "1 metadata key");
  assert.equal(advancedSummary({ ...form, version: "2", metadata: "a=1\nb=2" }), "v2 · 2 metadata keys");
});
