import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, writeFile, rm, cp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  prepareVersions,
  validatePlan,
  publishCandidates,
  promoteCandidates,
  verifyReleaseCommit,
  releaseNotes,
} from "../release/model.mjs";
import { PACKAGE_PATHS, packageName, packagePath, root, readJson, writeJson, run } from "../lib/repo.mjs";

test("a Runtime beta release advances nylorun, updates its pins and keeps the other packages", async () => {
  const directory = await mkdtemp(join(tmpdir(), "nylorun-release-test-"));
  try {
    await writeJson(join(directory, "package.json"), {
      name: "fixture",
      private: true,
      workspaces: Object.values(PACKAGE_PATHS),
    });
    // @manypkg/get-packages@3 NpmTool only treats a directory as an npm
    // workspace root when package-lock.json is present.
    await writeJson(join(directory, "package-lock.json"), {
      name: "fixture",
      lockfileVersion: 3,
      requires: true,
      packages: {
        "": {
          name: "fixture",
          workspaces: Object.values(PACKAGE_PATHS),
        },
      },
    });
    await mkdir(join(directory, ".changeset"));
    await cp(
      join(root, ".changeset/config.json"),
      join(directory, ".changeset/config.json")
    );
    for (const [name, version] of Object.entries({
      core: "0.1.0-beta.1",
      harness: "0.10.0-beta.1",
      agents: "0.1.0-beta.1",
      runtime: "0.1.0-beta.1",
      nylorun: "0.1.0-beta.1",
    })) {
      await mkdir(join(directory, packagePath(name)), { recursive: true });
      await writeJson(join(directory, packagePath(name), "package.json"), {
        name: packageName(name),
        version,
        ...(name === "runtime" ? { dependencies: { "@nylorun/harness": "0.10.0-beta.1" } } : {}),
      });
    }
    await writeFile(
      join(directory, ".changeset/runtime-fix.md"),
      '---\n"@nylorun/harness": patch\n"@nylorun/runtime": patch\n---\n\nFix runtime behavior.\n'
    );
    await writeFile(
      join(directory, ".changeset/already-released.md"),
      '---\n"@nylorun/runtime": major\n---\n\nAn already published change.\n'
    );
    await writeJson(join(directory, ".changeset/pre.json"), {
      mode: "pre",
      tag: "beta",
      initialVersions: {},
      changesets: ["already-released"],
    });
    await run("git", ["init", "-b", "main"], { cwd: directory, capture: true });
    await run("git", ["add", "."], { cwd: directory, capture: true });
    await run(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "-m",
        "Fixture",
      ],
      { cwd: directory, capture: true }
    );
    const plan = await prepareVersions(directory);
    assert.deepEqual(plan.packages, {
      harness: "0.10.1-beta",
      runtime: "0.1.1-beta",
      nylorun: "0.1.1-beta",
    });
    // A package names the exact versions it was tested with.
    assert.deepEqual(
      JSON.parse(await readFile(join(directory, "runtime/shared/package.json"), "utf8")).dependencies,
      { "@nylorun/harness": "0.10.1-beta" },
    );
    await validatePlan(plan, directory);
    assert.match(
      await releaseNotes(directory, "runtime", plan.packages.runtime),
      /Fix runtime behavior/
    );
    // Every release publishes on beta; Promote to latest only moves the tag.
    await assert.rejects(
      validatePlan({ ...plan, channel: "latest" }, directory),
      /Invalid release plan/
    );
    const manifestPath = join(directory, "runtime/shared/package.json");
    const manifest = await readFile(manifestPath, "utf8");
    await writeFile(manifestPath, manifest.replace("0.10.1-beta", "0.10.0-beta"));
    await assert.rejects(validatePlan(plan, directory), /@nylorun\/harness dependency must be the version/);
    await writeFile(manifestPath, manifest);
    assert.equal(
      (
        await readFile(join(directory, "runtime/shared/CHANGELOG.md"), "utf8")
      ).includes("## 0.1.1-beta"),
      true
    );
    await assert.rejects(readFile(join(directory, ".changeset/pre.json")), {
      code: "ENOENT",
    });
    await assert.rejects(
      readFile(join(directory, ".changeset/runtime-fix.md")),
      { code: "ENOENT" }
    );
    await assert.rejects(
      readFile(join(directory, ".changeset/already-released.md")),
      { code: "ENOENT" }
    );
    assert.doesNotMatch(
      await releaseNotes(directory, "runtime", plan.packages.runtime),
      /already published/
    );
    for (const version of [
      "0.1.1-beta.1",
      "0.1.1-rc",
      "0.1.1-beta+build",
      "v0.1.1-beta",
    ]) {
      await assert.rejects(
        validatePlan(
          { ...plan, packages: { ...plan.packages, runtime: version } },
          directory
        ),
        /Invalid release package/
      );
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("publication retries retain completed packages and refuse different bytes", async () => {
  const plan = { packages: { runtime: "0.1.1-beta", nylorun: "0.1.1-beta" }, channel: "beta" };
  const artifacts = {
    runtime: { integrity: "runtime-hash", path: "runtime.tgz" },
    nylorun: { integrity: "nylorun-hash", path: "nylorun.tgz" },
  };
  const published = new Map();
  const events = [];
  let fail = true;
  const registry = {
    lookup: async (name) => published.get(name),
    checkTag: async () => {},
    async publish(name) {
      events.push(`publish ${name}`);
      if (name === "nylorun" && fail) throw new Error("temporary registry failure");
      published.set(name, { integrity: artifacts[name].integrity });
    },
    async waitFor(name) {
      events.push(`wait ${name}`);
      return published.get(name);
    },
    ensureTag: async () => {},
  };
  await assert.rejects(publishCandidates(plan, artifacts, registry), /temporary registry failure/);
  fail = false;
  await publishCandidates(plan, artifacts, registry);
  assert.deepEqual(events, ["publish runtime", "publish nylorun", "publish nylorun", "wait nylorun"]);
  published.set("runtime", { integrity: "different-hash" });
  await assert.rejects(publishCandidates(plan, artifacts, registry), /integrity conflict/);
});

test("Promote to latest tries every tag and names one command for the ones it cannot move", async () => {
  const versions = {
    core: "0.2.0-beta",
    runtime: "0.2.0-beta",
    nylorun: "0.1.0-beta",
    agents: "0.2.0-beta",
  };
  // Every version is already on npm, from its beta release.
  const published = new Set(Object.keys(versions));
  const tried = [];
  const registry = {
    lookup: async (name) => (published.has(name) ? { integrity: "hash" } : undefined),
    checkTag: async () => {},
    publish: async (name) => assert.fail(`published ${name}`),
    async ensureTag(name, version, channel) {
      assert.equal(channel, "latest");
      tried.push(name);
      if (name === "runtime") return; // Moved, or already on latest.
      const scoped = name === "nylorun" ? name : `@nylorun/${name}`;
      throw Object.assign(new Error(`${name} tag differs`), {
        distTagCommand: `npm dist-tag add ${scoped}@${version} ${channel}`,
        npmSaid: "npm error code E401\nnpm error Unable to authenticate",
      });
    },
  };
  const messages = [];
  await assert.rejects(
    promoteCandidates(versions, registry, (message) => messages.push(message)),
    (error) => {
      assert.match(error.message, /latest tag of 3 package\(s\) could not be moved/);
      assert.match(error.message, /NPM_LATEST_TOKEN/);
      // What npm answered, once: an expired token and one without access need different repairs.
      assert.equal(error.message.match(/Unable to authenticate/g)?.length, 1);
      assert.ok(
        error.message.includes(
          "npm dist-tag add @nylorun/core@0.2.0-beta latest && " +
            "npm dist-tag add nylorun@0.1.0-beta latest && " +
            "npm dist-tag add @nylorun/agents@0.2.0-beta latest",
        ),
        error.message,
      );
      return true;
    },
  );
  assert.deepEqual(tried.sort(), ["agents", "core", "nylorun", "runtime"]);
  assert.deepEqual(messages, ["runtime@0.2.0-beta: on latest"]);

  // Any other failure still stops the promotion at once.
  registry.ensureTag = async () => {
    throw new Error("registry unreachable");
  };
  await assert.rejects(promoteCandidates(versions, registry), /registry unreachable/);

  // A version a beta release never published moves no tag at all.
  registry.ensureTag = async (name) => assert.fail(`tagged ${name}`);
  published.delete("core");
  await assert.rejects(
    promoteCandidates(versions, registry),
    /core@0\.2\.0-beta is not on npm/,
  );

  // A tag never moves backward.
  registry.checkTag = async (name) => {
    if (name === "runtime") throw new Error("Refusing to move runtime's latest tag backward");
  };
  await assert.rejects(promoteCandidates(versions, registry), /backward/);
});

test("release commit validation accepts prepare commits and tips with an unchanged plan", async () => {
  const directory = await mkdtemp(join(tmpdir(), "nylorun-release-git-"));
  const git = (args) => run("git", args, { cwd: directory, capture: true });
  try {
    await git(["init", "-b", "main"]);
    const commit = async (message) => {
      await git(["add", "."]);
      await git([
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "-m",
        message,
      ]);
      return git(["rev-parse", "HEAD"]);
    };
    await writeFile(join(directory, "README.md"), "fixture");
    await commit("Initial");
    await mkdir(join(directory, ".release"));
    await writeJson(join(directory, ".release/plan.json"), { version: 1 });
    const sha = await commit("Release");
    await git(["update-ref", "refs/remotes/origin/main", sha]);
    await verifyReleaseCommit(directory, sha);
    await assert.rejects(
      verifyReleaseCommit(directory, "main"),
      /full lowercase commit SHA/
    );
    await writeFile(join(directory, "README.md"), "later");
    const later = await commit("Unmerged");
    await assert.rejects(verifyReleaseCommit(directory, later));
    await git(["update-ref", "refs/remotes/origin/main", later]);
    // Tip that only changes scripts may finish publish when the plan is unchanged.
    await verifyReleaseCommit(directory, later);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
