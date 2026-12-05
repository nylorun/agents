import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { doctorStack } from "../src/doctor.js";
import { fakeDocker, temporaryHome, testDeps } from "./stack/support.js";
import { healthyCluster } from "./sandbox/support.js";
import type { KubectlRunner } from "../src/sandbox/kubectl.js";

/** kubectl that is not installed. */
const noKubectl: KubectlRunner = { run: async () => ({ code: 127, stdout: "", stderr: "spawn kubectl ENOENT", missing: true }) };

describe("doctor (the Tenant)", () => {
  it("reports Node, Docker, Compose and an absent Tenant; exit 0", async () => {
    const lines: string[] = [];
    const deps = testDeps(await temporaryHome());
    const code = await doctorStack({ json: false, deps, log: (line) => lines.push(line) });
    expect(code).toBe(0);
    const text = lines.join("\n");
    expect(text).toMatch(/node\s+✓/);
    expect(text).toMatch(/docker\s+✓ 29\.0\.0/);
    expect(text).toMatch(/compose\s+✓ 2\.40\.0/);
    expect(text).toMatch(/tenant\s+- home-root not created .*nylorun up/);
  });

  it("says when no Tenant is selected here, and still exits 0", async () => {
    const lines: string[] = [];
    const home = await temporaryHome();
    // A project without a link.
    await writeFile(join(dirname(home), "package.json"), "{}");
    const deps = testDeps(home, { env: {} });
    expect(await doctorStack({ json: false, deps, log: (line) => lines.push(line) })).toBe(0);
    expect(lines.join("\n")).toMatch(/tenant\s+- No Tenant selected/);
  });

  it("names the fix when Docker is missing and skips the Tenant; exit 1", async () => {
    const lines: string[] = [];
    const docker = fakeDocker({
      respond: (args) =>
        args[0] === "version" ? { code: 127, stdout: "", stderr: "", missing: true } : undefined,
    });
    const deps = testDeps(await temporaryHome(), { docker });
    const code = await doctorStack({ json: true, deps, log: (line) => lines.push(line) });
    expect(code).toBe(1);
    const report = JSON.parse(lines.join("\n")) as {
      docker: { ok: boolean; problem?: string };
      compose?: unknown;
      tenant?: unknown;
    };
    expect(report.docker.ok).toBe(false);
    expect(report.docker.problem).toMatch(/Docker Desktop, OrbStack, Colima/);
    expect(report.compose).toBeUndefined();
    expect(report.tenant).toBeUndefined();
  });

  it("fails on Compose v1", async () => {
    const lines: string[] = [];
    const docker = fakeDocker({
      respond: (args) =>
        args[0] === "compose" && args[1] === "version"
          ? { code: 0, stdout: "1.29.2\n", stderr: "" }
          : undefined,
    });
    const deps = testDeps(await temporaryHome(), { docker });
    expect(await doctorStack({ json: false, deps, log: (line) => lines.push(line) })).toBe(1);
    expect(lines.join("\n")).toMatch(/compose\s+✗ Docker Compose v2 is required/);
  });

  it("says where sandboxes can run: a local cluster, or how to make one, without failing", async () => {
    const home = await temporaryHome();
    const found: string[] = [];
    const deps = testDeps(home);
    expect(await doctorStack({ json: false, deps, kubectl: healthyCluster(), log: (line) => found.push(line) })).toBe(0);
    expect(found.join("\n")).toMatch(/kubernetes\s+- kind-nylorun found; run nylorun local sandbox enable/);

    const none: string[] = [];
    expect(await doctorStack({ json: false, deps, kubectl: healthyCluster({ contexts: ["prod"] }), log: (line) => none.push(line) })).toBe(0);
    expect(none.join("\n")).toMatch(/kubernetes\s+! Nylorun runs every workspace's sandbox as a pod on Kubernetes, and no local cluster was found\. Create one with `kind create cluster --name nylorun`/);

    const missing: string[] = [];
    expect(await doctorStack({ json: true, deps, kubectl: noKubectl, log: (line) => missing.push(line) })).toBe(0);
    expect(JSON.parse(missing.join("\n")).kubernetes).toMatchObject({ ok: false, enabled: false, problem: expect.stringMatching(/kubectl is not installed.*kind create cluster/) });
  });
});
