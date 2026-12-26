import { join } from "node:path";
import {
  root,
  readJson,
  node,
  verifyToolchain,
} from "../lib/repo.mjs";
import { validatePlan, verifyReleaseCommit, releaseNotes } from "./model.mjs";
import { packRelease, readArtifacts } from "./artifacts.mjs";
import { smokeNylorun } from "./smoke.mjs";

try {
  const args = process.argv.slice(2);
  const built = args[0] === "--built";
  if (args.length > 1 || (args.length && !built))
    throw new Error("Usage: npm run release:check [-- --built]");
  await verifyToolchain();
  if (process.env.RELEASE_SHA)
    await verifyReleaseCommit(root, process.env.RELEASE_SHA);
  const plan = await readJson(join(root, ".release/plan.json"));
  await validatePlan(plan, root);
  for (const [name, version] of Object.entries(plan.packages))
    await releaseNotes(root, name, version);
  if (!built) await node("scripts/validate.mjs", ["check"]);
  const directory = join(root, ".tmp/release-artifacts");
  await packRelease(directory, plan);
  const artifacts = await readArtifacts(directory, plan);
  // The tarballs together, installed the way a developer installs nylorun.
  await smokeNylorun(Object.values(artifacts).map((artifact) => artifact.path));
  console.log(
    `Exact release combination passed. Verified artifacts: ${directory}`,
  );
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
