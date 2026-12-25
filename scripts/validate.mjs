import { join } from "node:path";
import { root, packages, npm, script, node, packagePath } from "./lib/repo.mjs";

async function build() {
  for (const name of packages) await script("build", name);
}
// `--no-runtime-tests` leaves out the Runtime's unit tests, which CI runs in shards of their own.
async function tests() {
  const skipRuntime = flags.includes("--no-runtime-tests");
  for (const name of [
    "core",
    "harness",
    "agents",
    "admin",
    "runtime",
    "nylorun",
    "cli",
    "create-agent",
  ])
    if (!(skipRuntime && name === "runtime")) await script("test", name);
  await npm(["test", "--workspace", "@nylorun/local"]);
  await script("test:tooling");
  await npm(["test"], { cwd: join(root, "examples") });
}
const [command, ...flags] = process.argv.slice(2);
try {
  if (
    !["build", "test", "check", "stack"].includes(command) ||
    flags.some((flag) => !["--built", "--no-runtime-tests"].includes(flag))
  )
    throw new Error("Usage: validate.mjs build|test|check|stack [--built] [--no-runtime-tests]");
  if (command !== "test" && !flags.includes("--built")) await build();
  if (command === "test") await tests();
  if (command === "check") {
    await node("scripts/check-boundaries.mjs");
    await node("scripts/check-ambient.mjs");
    // The README and guide snippets marked <!-- doc-test: … --> (scripts/doc-tests.mjs).
    await node("scripts/doc-tests.mjs");
    await script("format:check", "harness");
    await script("test:types", "harness");
    await script("test:types", "create-agent");
    await tests();
    for (const name of packages)
      await node(`${packagePath(name)}/scripts/check-package.mjs`, [], {
        cwd: join(root, packagePath(name)),
      });
    await node("scripts/check-isolated.mjs");
    await node("cli/create-agent/scripts/examples.mjs", ["--check"]);
    await npm(["run", "check"], { cwd: join(root, "examples") });
    await npm(["run", "build"], { cwd: join(root, "examples") });
  }
  if (command === "stack") {
    if (!flags.includes("--built"))
      await npm(["run", "build"], { cwd: join(root, "examples") });
    await node("cli/create-agent/scripts/check-stack.mjs");
    await node("cli/create-agent/scripts/check-example-assets.mjs");
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
