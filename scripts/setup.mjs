import { npm, node, verifyToolchain } from "./lib/repo.mjs";

try {
  await verifyToolchain();
  await npm(["ci"]);
  await node("scripts/validate.mjs", ["build"]);
  console.log(
    "Ready. Run an agent with node cli/nylorun/dist/cli.js run <folder> <message>.",
  );
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
