import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { migrateCommand } from "../../src/client/migrate.js";
import { temporaryDir, temporaryHome, testDeps } from "../stack/support.js";

describe("nylorun migrate pod", () => {
  it("rewrites kind virtual to pod in JSON, keeping the rest of each file, and names code to change", async () => {
    const dir = await temporaryDir();
    await mkdir(join(dir, "agents", "support", "agents", "helper"), { recursive: true });
    await mkdir(join(dir, "src"), { recursive: true });
    await mkdir(join(dir, "node_modules", "dep"), { recursive: true });
    const runtime = '{\n  "$schema": "https://docs.nylorun.com/schemas/runtime-manifest/v1.json",\n  "kind": "virtual",\n  "network": { "allowedHosts": [] }\n}\n';
    await writeFile(join(dir, "agents", "support", "runtime.json"), runtime);
    await writeFile(join(dir, "agents", "support", "agents", "helper", "runtime.json"), '{ "kind":"virtual" }');
    await writeFile(join(dir, "manifest.json"), JSON.stringify({ manifestSchemaVersion: 8, name: "a", harness: {}, runtime: { kind: "virtual" } }));
    await writeFile(join(dir, "flow.json"), JSON.stringify({ kind: "workflow", note: "virtual" }));
    await writeFile(join(dir, "node_modules", "dep", "runtime.json"), '{ "kind": "virtual" }');
    await writeFile(join(dir, "src", "main.ts"), 'await save({ agent, runtime: { kind: "virtual" } });\n');
    const deps = Object.assign(testDeps(await temporaryHome()), { cwd: dir });
    expect(await migrateCommand(deps, ["pod"])).toBe(0);

    expect(await readFile(join(dir, "agents", "support", "runtime.json"), "utf8")).toBe(runtime.replace('"virtual"', '"pod"'));
    expect(await readFile(join(dir, "agents", "support", "agents", "helper", "runtime.json"), "utf8")).toBe('{ "kind":"pod" }');
    expect(JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")).runtime).toEqual({ kind: "pod" });
    // What names no runtime kind, and dependencies, stay as they are.
    expect(JSON.parse(await readFile(join(dir, "flow.json"), "utf8"))).toEqual({ kind: "workflow", note: "virtual" });
    expect(await readFile(join(dir, "node_modules", "dep", "runtime.json"), "utf8")).toBe('{ "kind": "virtual" }');
    expect(deps.lines).toEqual([
      `Rewrote ${join("agents", "support", "agents", "helper", "runtime.json")}: kind pod.`,
      `Rewrote ${join("agents", "support", "runtime.json")}: kind pod.`,
      "Rewrote manifest.json: kind pod.",
    ]);
    expect(deps.errors[0]).toBe(`  change by hand: ${join("src", "main.ts")} sets kind "virtual" in code; set it to "pod".`);
    expect(deps.errors[1]).toMatch(/nylorun local sandbox enable.*Publish the agents again \(nylorun apply\): new sessions run in a pod/);

    // A second run finds nothing.
    deps.lines.length = 0;
    await writeFile(join(dir, "src", "main.ts"), 'await save({ agent, runtime: { kind: "pod" } });\n');
    expect(await migrateCommand(deps, ["pod", "."])).toBe(0);
    expect(deps.lines).toEqual(["Nothing under . names kind virtual."]);
  });
});
