import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { root } from "../lib/repo.mjs";

// Exercise the CI entry point without waiting for Docker or real backoff.
function start(message, failures, mode = "postgres") {
  const result = spawnSync("bash", ["-c", `
    docker() {
      echo "$*"
      if [[ "$*" == *" pull "* && "$failures" -gt 0 ]]; then
        failures=$((failures - 1))
        echo "$message" >&2
        return 1
      fi
    }
    sleep() { echo "sleep $1"; }
    npm() { echo "$*"; }
    source scripts/ci/start-stack.sh "$mode"
  `], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, message, failures: String(failures), mode },
  });
  return { ...result, pulls: result.stdout.split("\n").filter((s) => s.includes(" pull ")) };
}

test("a transient registry failure retries only the pull, then waits for Postgres", () => {
  const result = start("net/http: TLS handshake timeout", 1);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.pulls.length, 2);
  assert.match(result.pulls[0], /--policy missing postgres$/);
  assert.match(result.stdout, / up .*--wait .*postgres/);
});

test("persistent registry resets stop after three attempts without starting services", () => {
  const result = start("read: connection reset by peer", 3);
  assert.equal(result.status, 1);
  assert.equal(result.pulls.length, 3);
  assert.doesNotMatch(result.stdout, / up /);
});

test("a missing image fails immediately and the registry error is visible", () => {
  const result = start("manifest unknown", 1);
  assert.equal(result.status, 1);
  assert.equal(result.pulls.length, 1);
  assert.match(result.stderr, /manifest unknown/);
});

test("the full stack still runs the repository readiness checks", () => {
  const result = start("", 0, "full");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /run test:stack:up --workspace @nylorun\/runtime/);
});
