import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { npm, run, writeJson } from "../lib/repo.mjs";

/**
 * Install `specs` (tarball paths or npm specs) into an empty project, then make an agent with
 * `nylorun` and check it. The run itself needs a model and a virtual machine, so it is left out.
 */
export async function smokeNylorun(specs) {
  const project = await mkdtemp(join(tmpdir(), "nylorun-smoke-"));
  try {
    await writeJson(join(project, "package.json"), { name: "smoke", private: true });
    await npm(["install", "--no-audit", "--no-fund", ...specs], {
      cwd: project,
      env: { ...process.env, npm_config_cache: join(project, ".cache") },
    });
    const nylorun = (args) =>
      run(process.execPath, [join(project, "node_modules/nylorun/dist/cli.js"), ...args], {
        cwd: project,
        capture: true,
      });
    await nylorun(["init", "hello"]);
    await nylorun(["check", "hello"]);
    await nylorun(["run", "--help"]);
    console.log(`nylorun installs, makes an agent and checks it: ${specs.join(", ")}`);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
}
