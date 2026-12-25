import { mkdir, readFile, rm } from "node:fs/promises";
import { join, basename, resolve } from "node:path";
import { createHash } from "node:crypto";
import { root, packages, packageName, npm, readJson, writeJson, packagePath } from "../lib/repo.mjs";
import { validatePlan } from "./model.mjs";

export const integrity = async (path) =>
  `sha512-${createHash("sha512")
    .update(await readFile(path))
    .digest("base64")}`;
/** The version of `name` in the checkout: the one a release publishes, or the one already on npm. */
const shippedVersion = async (name, repo) =>
  (await readJson(join(repo, packagePath(name), "package.json"))).version;
export async function packRelease(directory, plan, repo = root) {
  await validatePlan(plan, repo);
  await rm(directory, { recursive: true, force: true });
  await mkdir(directory, { recursive: true });
  const artifacts = {};
  for (const name of packages) {
    const version = await shippedVersion(name, repo);
    const candidate = Boolean(plan.packages[name]);
    const result = JSON.parse(
      await npm(
        [
          "pack",
          ...(candidate ? [] : [`${packageName(name)}@${version}`]),
          "--json",
          "--ignore-scripts",
          "--pack-destination",
          directory,
        ],
        { cwd: candidate ? join(repo, packagePath(name)) : directory, capture: true },
      ),
    )[0];
    if (result.name !== packageName(name) || result.version !== version)
      throw new Error(`Unexpected tarball identity for ${name}.`);
    const file = basename(result.filename);
    const hash = await integrity(join(directory, file));
    if (hash !== result.integrity)
      throw new Error(`Tarball integrity mismatch for ${name}.`);
    artifacts[name] = { file, integrity: hash, version, candidate };
  }
  await writeJson(join(directory, "artifacts.json"), { plan, artifacts });
  return artifacts;
}
export async function readArtifacts(directory, plan, repo = root) {
  const saved = await readJson(join(directory, "artifacts.json"));
  if (JSON.stringify(saved.plan) !== JSON.stringify(plan))
    throw new Error("Artifacts do not match the reviewed release plan.");
  const artifacts = {};
  for (const name of packages) {
    const artifact = saved.artifacts[name];
    const version = await shippedVersion(name, repo);
    if (!artifact || artifact.version !== version)
      throw new Error(`Invalid artifact for ${name}.`);
    if (artifact.file !== basename(artifact.file))
      throw new Error(`Invalid artifact for ${name}.`);
    const path = resolve(directory, artifact.file);
    if ((await integrity(path)) !== artifact.integrity)
      throw new Error(`Artifact was modified: ${name}.`);
    artifacts[name] = { ...artifact, path };
  }
  return artifacts;
}
