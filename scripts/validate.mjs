import { existsSync } from "node:fs";
import { join } from "node:path";
import { root, packages, npm, script, node, packagePath } from "./lib/repo.mjs";

async function build() {
  for (const name of packages) await script("build", name);
}
async function tests() {
  for (const name of packages) await script("test", name);
  await npm(["test", "--workspace", "@nylorun/local"]);
  await script("test:tooling");
}
const [command, ...flags] = process.argv.slice(2);
try {
  if (!["build", "test", "check"].includes(command) || flags.some((flag) => flag !== "--built"))
    throw new Error("Usage: validate.mjs build|test|check [--built]");
  if (command !== "test" && !flags.includes("--built")) await build();
  if (command === "test") await tests();
  if (command === "check") {
    await node("scripts/check-boundaries.mjs");
    // The README and guide snippets marked <!-- doc-test: … --> (scripts/doc-tests.mjs).
    await node("scripts/doc-tests.mjs");
    await script("format:check", "harness");
    await script("test:types", "harness");
    await tests();
    for (const name of packages) {
      const cwd = join(root, packagePath(name));
      if (existsSync(join(cwd, "scripts/check-package.mjs")))
        await node(join(cwd, "scripts/check-package.mjs"), [], { cwd });
    }
    await node("scripts/check-isolated.mjs");
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
