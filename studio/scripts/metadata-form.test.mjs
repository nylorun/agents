import assert from "node:assert/strict";
import test from "node:test";
import { labelsOf, labelsText, manifestRef, parseLabels } from "../web/src/metadata-form.ts";

test("an agent version is its name, or its name and a version number", () => {
  assert.equal(manifestRef("triage", ""), "triage");
  assert.equal(manifestRef(" triage ", " 2 "), "triage@2");
  assert.throws(() => manifestRef("", ""), /Pick the agent/);
  assert.throws(() => manifestRef("triage", "0"), /whole number/);
});

test("metadata is one key=value per line", () => {
  assert.deepEqual(parseLabels("a=1\n\n b = 2 "), { a: "1", b: "2" });
  assert.throws(() => parseLabels("nokey"), /not a metadata entry/);
  assert.equal(labelsText({ a: "1", b: "2" }), "a=1\nb=2");
  assert.deepEqual(labelsOf({ team: "a", env: "dev" }), ["env=dev", "team=a"]);
});
