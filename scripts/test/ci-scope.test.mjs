import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { root } from "../lib/repo.mjs";

const sha = "a".repeat(40);

function scope(event, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ci-scope-"));
  try {
    const output = join(dir, "output");
    const result = spawnSync("bash", ["-c", `
      git() {
        case "$1" in
          fetch) return 0 ;;
          diff)
            [[ "$*" == "diff --name-only ${sha} HEAD -- .release/plan.json" ]] || exit 2
            echo "$changed"
            return "$diff_status"
            ;;
          *) exit 2 ;;
        esac
      }
      gh() { echo "$queue"; }
      source scripts/ci/scope.sh
    `], {
      cwd: root,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH, GITHUB_OUTPUT: output, GITHUB_EVENT_NAME: event,
        GITHUB_REPOSITORY: "nylorun/agents", GITHUB_SHA: "b".repeat(40),
        BASE_SHA: sha, BEFORE: sha, changed: ".release/plan.json",
        diff_status: "0", queue: "success", ...env,
      },
    });
    assert.equal(result.status, 0, result.stderr);
    return readFileSync(output, "utf8").trim();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const fast = "full=false\nrelease=false";
const full = "full=true\nrelease=false";
const release = "full=true\nrelease=true";

test("PRs get feedback, the queue checks the merged release plan", () => {
  assert.equal(scope("pull_request"), fast);
  assert.equal(scope("merge_group", { changed: "" }), fast);
  assert.equal(scope("merge_group"), release);
});

test("the queue fails closed on a missing base or broken diff", () => {
  assert.throws(() => scope("merge_group", { BASE_SHA: "" }), /base SHA/);
  assert.throws(() => scope("merge_group", { diff_status: "128" }), /diff/);
});

test("only a successfully queued release avoids repeating the full suite on push", () => {
  assert.equal(scope("push"), fast);
  assert.equal(scope("push", { changed: "" }), full);
  assert.equal(scope("push", { queue: "" }), release);
  assert.equal(scope("push", { queue: "failure" }), release);
  assert.equal(scope("push", { BEFORE: "0".repeat(40) }), full);
});

test("manual runs always run the full tier and can rehearse the release checks", () => {
  assert.equal(scope("workflow_dispatch"), full);
  assert.equal(scope("workflow_dispatch", { VALIDATE_RELEASE: "true" }), release);
});
