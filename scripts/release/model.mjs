import { readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import semver from "semver";
import applyReleasePlan from "@changesets/apply-release-plan";
import readChangesets from "@changesets/read";
import { readConfig } from "@changesets/config";
import { getPackages } from "@manypkg/get-packages";
import { root, packages, readJson, writeJson, run, packageDirectory, packageName, packagePath } from "../lib/repo.mjs";
import { planVersions } from "./version-policy.mjs";

export async function prepareVersions(repo) {
  const workspace = await getPackages(repo);
  // @changesets/config v4 and apply-release-plan@8 both use manypkg v3 graphs (rootDir).
  const { config, errors } = await readConfig(repo);
  if (config == null) {
    throw new Error(
      errors?.length ? errors.join("\n") : "Invalid @changesets/config",
    );
  }
  if (config.fixed.length || config.linked.length || config.ignore.length)
    throw new Error(
      "Release policy requires independently versioned, non-ignored packages.",
    );
  const before = Object.fromEntries(
    await Promise.all(
      packages.map(async (name) => [
        name,
        (await readJson(join(repo, packagePath(name), "package.json"))).version,
      ]),
    ),
  );
  let legacy;
  try {
    legacy = await readJson(join(repo, ".changeset/pre.json"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (legacy && (legacy.tag !== "beta" || !Array.isArray(legacy.changesets)))
    throw new Error("Unsupported legacy prerelease state.");
  const allChangesets = await readChangesets(repo);
  const consumed = new Set(legacy?.changesets ?? []);
  const pending = allChangesets.filter((item) => !consumed.has(item.id));
  const calculated = planVersions(before, pending);
  await applyReleasePlan(
    {
      changesets: calculated.changesets,
      releases: calculated.releases,
      preState: undefined,
    },
    workspace,
    config,
    undefined,
    // Resolve @changesets/cli/changelog from the repo root when needed.
    root,
  );
  // Every package names the exact @nylorun/* versions it was tested with.
  const after = { ...before, ...calculated.plan.packages };
  for (const name of packages) {
    const path = join(repo, packagePath(name), "package.json");
    const manifest = await readJson(path);
    for (const dependency of Object.keys(manifest.dependencies ?? {}))
      if (dependency.startsWith("@nylorun/"))
        manifest.dependencies[dependency] = after[packageDirectory(dependency)];
    await writeJson(path, manifest);
  }
  // Numbered prerelease state is retired; already-applied changes must not replay.
  if (legacy) {
    for (const item of allChangesets.filter((item) => consumed.has(item.id)))
      await rm(join(repo, ".changeset", `${item.id}.md`));
    await rm(join(repo, ".changeset/pre.json"));
  }
  await validatePlan(calculated.plan, repo);
  for (const [name, version] of Object.entries(calculated.plan.packages))
    await releaseNotes(repo, name, version);
  return calculated.plan;
}

export async function validatePlan(plan, repo) {
  if (
    plan?.version !== 1 ||
    // Every release publishes on beta; Promote to latest moves the tag.
    plan.channel !== "beta" ||
    !plan.packages ||
    !Object.keys(plan.packages).length
  )
    throw new Error("Invalid release plan.");
  for (const [name, version] of Object.entries(plan.packages)) {
    if (
      !packages.includes(name) ||
      typeof version !== "string" ||
      !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-beta)?$/.test(version) ||
      !semver.valid(version)
    )
      throw new Error(`Invalid release package/version: ${name}`);
    if (semver.prerelease(version)?.join(".") !== "beta")
      throw new Error(`Version ${version} does not match channel beta.`);
    if ((await readJson(join(repo, packagePath(name), "package.json"))).version !== version)
      throw new Error(`Release version differs from ${name}/package.json.`);
  }
  const manifests = Object.fromEntries(
    await Promise.all(
      packages.map(async (name) => [
        packageName(name),
        await readJson(join(repo, packagePath(name), "package.json")),
      ]),
    ),
  );
  for (const manifest of Object.values(manifests))
    for (const [dependency, version] of Object.entries(manifest.dependencies ?? {}))
      if (dependency.startsWith("@nylorun/") && version !== manifests[dependency]?.version)
        throw new Error(
          `${manifest.name}'s ${dependency} dependency must be the version in this repository.`,
        );
}

export async function releaseNotes(repo, name, version) {
  const lines = (
    await readFile(join(repo, packagePath(name), "CHANGELOG.md"), "utf8")
  ).split("\n");
  const start = lines.findIndex(
    (line) => line === `## ${version}` || line.startsWith(`## [${version}]`),
  );
  if (start === -1)
    throw new Error(`Missing changelog entry for ${name}@${version}.`);
  let end = start + 1;
  while (end < lines.length && !lines[end].startsWith("## ")) end++;
  return lines.slice(start, end).join("\n").trim();
}

/**
 * Registry boundary: retries may skip only byte-identical completed publications.
 *
 * The packages go out back to back, then are waited for together.
 *
 * A beta tag the registry client cannot move (an error carrying
 * `distTagCommand`: npm trusted publishing cannot edit tags of published
 * versions) does not stop the release: every package is tried, then one error
 * names the single command an npm administrator runs for all of them.
 */
export async function publishCandidates(
  plan,
  artifacts,
  registry,
  report = () => {},
) {
  const names = packages.filter((name) => plan.packages[name]);
  for (const name of names)
    if (!artifacts[name]?.integrity)
      throw new Error(`Missing verified artifact for ${name}.`);
  await Promise.all(
    names.map((name) =>
      registry.checkTag(name, plan.packages[name], plan.channel),
    ),
  );
  const untagged = await publishWave(names, plan, artifacts, registry, report);
  if (untagged.length)
    throw new Error(
      `Published, but the ${plan.channel} tag of ${untagged.length} package(s) could not be moved ` +
        `(npm trusted publishing cannot edit tags of published versions). An npm administrator runs, ` +
        `after npm login:\n  ${untagged.join(" && ")}\nthen reruns this job, which skips the tags ` +
        `and finishes the release.`,
    );
}

/**
 * Promote to latest: move each package's latest tag onto `versions` (package
 * name → version), which beta releases already published. Nothing is
 * published. Every version must be on npm before any tag moves; then every
 * tag is tried, and one error names the command for those that did not move.
 */
export async function promoteCandidates(versions, registry, report = () => {}) {
  const names = Object.keys(versions);
  await Promise.all(
    names.map((name) => registry.checkTag(name, versions[name], "latest")),
  );
  for (const name of names)
    if (!(await registry.lookup(name, versions[name])))
      throw new Error(
        `${name}@${versions[name]} is not on npm. Promote to latest only moves the tag onto versions a beta release published.`,
      );
  const results = await Promise.allSettled(
    names.map((name) => registry.ensureTag(name, versions[name], "latest")),
  );
  results.forEach((result, index) => {
    if (result.status === "fulfilled")
      report(`${names[index]}@${versions[names[index]]}: on latest`);
  });
  const untagged = settleTags(results);
  const npmSaid = results.find(({ reason }) => reason?.npmSaid)?.reason.npmSaid;
  if (untagged.length)
    throw new Error(
      `The latest tag of ${untagged.length} package(s) could not be moved. Renew the release ` +
        `environment's NPM_LATEST_TOKEN and run Promote to latest again, or have an npm ` +
        `administrator run, after npm login:\n  ${untagged.join(" && ")}` +
        (npmSaid ? `\nnpm said: ${npmSaid}` : ""),
    );
}

/** The `npm dist-tag add` commands of the tags that did not move. */
function settleTags(results) {
  const untagged = [];
  for (const result of results) {
    if (result.status === "fulfilled") continue;
    if (!result.reason?.distTagCommand) throw result.reason;
    untagged.push(result.reason.distTagCommand);
  }
  return untagged;
}

async function publishWave(names, plan, artifacts, registry, report) {
  const pending = [];
  for (const name of names) {
    const artifact = artifacts[name];
    const version = plan.packages[name];
    const published = await registry.lookup(name, version);
    if (published) {
      if (published.integrity !== artifact.integrity)
        throw new Error(`Published integrity conflict for ${name}@${version}.`);
      report(`${name}@${version}: already published with matching integrity`);
    } else {
      await registry.publish(name, artifact.path, plan.channel);
      pending.push(name);
    }
  }
  await Promise.all(
    pending.map(async (name) => {
      const version = plan.packages[name];
      const verified = await registry.waitFor(name, version);
      if (verified?.integrity !== artifacts[name].integrity)
        throw new Error(`Registry verification failed for ${name}@${version}.`);
      report(`${name}@${version}: published and verified`);
    }),
  );
  return settleTags(
    await Promise.allSettled(
      names.map((name) =>
        registry.ensureTag(name, plan.packages[name], plan.channel),
      ),
    ),
  );
}

export async function verifyReleaseCommit(repo, sha) {
  if (!/^[a-f0-9]{40}$/.test(sha ?? ""))
    throw new Error("Release requires a full lowercase commit SHA.");
  await run("git", ["merge-base", "--is-ancestor", sha, "origin/main"], {
    cwd: repo,
    capture: true,
  });
  const head = await run("git", ["rev-parse", "HEAD"], {
    cwd: repo,
    capture: true,
  });
  if (head !== sha)
    throw new Error("Checkout does not match the requested release commit.");
  const planPath = ".release/plan.json";
  const diff = await run(
    "git",
    ["diff", "--name-only", `${sha}^`, sha, "--", planPath],
    { cwd: repo, capture: true },
  );
  if (!diff) {
    // Allow a main tip that still carries the prepared plan unchanged so a
    // smoke/script fix can finish publish without bumping package versions.
    const prior = await run(
      "git",
      ["log", "-1", "--format=%H", `${sha}^`, "--", planPath],
      { cwd: repo, capture: true },
    );
    if (!prior)
      throw new Error(
        "The selected commit must introduce or update the release plan.",
      );
    const [current, prepared] = await Promise.all([
      run("git", ["show", `${sha}:${planPath}`], {
        cwd: repo,
        capture: true,
      }),
      run("git", ["show", `${prior}:${planPath}`], {
        cwd: repo,
        capture: true,
      }),
    ]);
    if (current !== prepared)
      throw new Error(
        "The selected commit must introduce or update the release plan.",
      );
  }
  await readFile(join(repo, planPath));
}
