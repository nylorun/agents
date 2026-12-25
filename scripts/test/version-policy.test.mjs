import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isBreakingBump,
  parseProtocolConstants,
  planVersions,
  protocolEquals,
} from "../release/version-policy.mjs";
import { packageDirectory, packageName } from "../lib/repo.mjs";

const versions = {
  core: "0.1.0-beta.1",
  harness: "0.10.0-beta.1",
  agents: "0.1.0-beta.1",
  runtime: "0.1.0-beta.1",
  nylorun: "0.1.0-beta.1",
};
const intent = (name, type = "patch") => ({
  id: `change-${name}`,
  summary: "Change behavior.",
  releases: [{ name: packageName(name), type }],
});

test("a release computes each package's version and follows what depends on it", () => {
  const { plan, releases } = planVersions(versions, [intent("harness", "minor"), intent("runtime")]);
  assert.deepEqual(plan, {
    version: 1,
    channel: "beta",
    packages: { harness: "0.11.0-beta", runtime: "0.1.1-beta", nylorun: "0.1.1-beta" },
  });
  for (const release of releases)
    assert.equal(release.newVersion, plan.packages[packageDirectory(release.name)]);
});

for (const [before, type, expected] of [
  ["0.11.0-beta", "patch", "0.11.1-beta"],
  ["0.11.0-beta", "minor", "0.12.0-beta"],
  ["0.11.0-beta", "major", "0.12.0-beta"],
  ["1.2.3-beta", "major", "2.0.0-beta"],
  ["0.11.0", "patch", "0.11.1-beta"],
  ["0.11.0-beta.8", "patch", "0.11.1-beta"],
])
  test(`${before} with ${type} intent becomes ${expected}`, () => {
    assert.equal(
      planVersions(
        { ...versions, harness: before },
        [intent("harness", type)]
      ).plan.packages.harness,
      expected
    );
  });

test("the strongest intent wins without double-counting changesets", () => {
  const changes = [
    intent("harness"),
    { ...intent("harness", "minor"), id: "feature" },
  ];
  assert.equal(
    planVersions(versions, changes).plan.packages.harness,
    "0.11.0-beta"
  );
});

test("invalid inputs and empty release intent fail before applying a plan", () => {
  assert.throws(() => planVersions(versions, []), /No pending/);
  assert.throws(
    () => planVersions({ ...versions, runtime: "invalid" }, []),
    /Invalid current/
  );
  assert.throws(
    () => planVersions(versions, [intent("unknown")]),
    /Unsupported/
  );
  assert.throws(
    () => planVersions(versions, [intent("runtime", "invalid")]),
    /Unsupported/
  );
  const stable = Object.fromEntries(
    Object.keys(versions).map((name) => [name, "1.0.0"])
  );
  assert.throws(() => planVersions(stable, []), /No pending/);
});

test("a release reaches each package that depends on or carries the one that changed", () => {
  const packagesOf = (name) => Object.keys(planVersions(versions, [intent(name)]).plan.packages).sort();
  assert.deepEqual(packagesOf("core"), ["agents", "core", "harness", "nylorun", "runtime"]);
  assert.deepEqual(packagesOf("harness"), ["harness", "nylorun", "runtime"]);
  assert.deepEqual(packagesOf("agents"), ["agents", "nylorun"]);
  assert.deepEqual(packagesOf("runtime"), ["nylorun", "runtime"]);
  assert.deepEqual(packagesOf("nylorun"), ["nylorun"]);
});

const protocolV1 = {
  version: 1,
  protocol: { min: 1, max: 1, features: [] },
};
const protocolV2 = {
  version: 2,
  protocol: { min: 2, max: 2, features: ["runtime-tenants"] },
};

test("protocol parse and equality helpers", () => {
  const parsed = parseProtocolConstants(`
export const PROTOCOL_VERSION = 2;
export const PROTOCOL_FEATURES = ["runtime-tenants"] as const;
export const HOST_PROTOCOL: ProtocolRange = {
  min: 2,
  max: 2,
  features: PROTOCOL_FEATURES,
};
`);
  assert.deepEqual(parsed, protocolV2);
  assert.equal(protocolEquals(protocolV2, protocolV2), true);
  assert.equal(protocolEquals(protocolV1, protocolV2), false);
  assert.equal(isBreakingBump("minor", "0.4.0-beta"), true);
  assert.equal(isBreakingBump("patch", "0.4.0-beta"), false);
  assert.equal(isBreakingBump("major", "1.0.0"), true);
  assert.equal(isBreakingBump("minor", "1.0.0"), false);
});

test("protocol change without breaking bumps for core/runtime/agents/nylorun fails", () => {
  assert.throws(
    () =>
      planVersions(versions, [intent("harness", "minor")], {
        currentProtocol: protocolV2,
        releasedProtocol: protocolV1,
      }),
    /PROTOCOL_VERSION or HOST_PROTOCOL changed.*core, agents/,
  );
});

test("protocol change with only patch intent fails", () => {
  assert.throws(
    () =>
      planVersions(
        versions,
        [
          intent("core", "patch"),
          intent("agents", "patch"),
        ],
        { currentProtocol: protocolV2, releasedProtocol: protocolV1 },
      ),
    /breaking bump/,
  );
});

test("protocol change with pre-1.0 minor bumps for core and agents passes", () => {
  const { plan } = planVersions(
    versions,
    [
      intent("core", "minor"),
      intent("agents", "minor"),
    ],
    { currentProtocol: protocolV2, releasedProtocol: protocolV1 },
  );
  assert.equal(plan.packages.core, "0.2.0-beta");
  assert.equal(plan.packages.agents, "0.2.0-beta");
});

test("protocol change after 1.0 requires major bumps", () => {
  const stable = {
    core: "1.0.0",
    harness: "1.0.0",
    agents: "1.0.0",
    runtime: "1.0.0",
    nylorun: "1.0.0",
  };
  assert.throws(
    () =>
      planVersions(
        stable,
        [
          intent("core", "minor"),
          intent("agents", "minor"),
        ],
        { currentProtocol: protocolV2, releasedProtocol: protocolV1 },
      ),
    /breaking bump/,
  );
  const { plan } = planVersions(
    stable,
    [
      intent("core", "major"),
      intent("agents", "major"),
    ],
    { currentProtocol: protocolV2, releasedProtocol: protocolV1 },
  );
  assert.equal(plan.packages.core, "2.0.0-beta");
});

test("unchanged protocol does not require breaking bumps", () => {
  const { plan } = planVersions(versions, [intent("harness")], {
    currentProtocol: protocolV2,
    releasedProtocol: protocolV2,
  });
  assert.equal(plan.packages.harness, "0.10.1-beta");
  assert.equal(plan.packages.core, undefined);
});
