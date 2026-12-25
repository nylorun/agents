import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { root, npm, packageName, run, packagePath } from "./lib/repo.mjs";
const temporary = await mkdtemp(join(tmpdir(), "nylorun-isolated-"));
try {
  const packed = {};
  for (const name of ["core", "harness", "agents", "runtime"]) {
    const result = JSON.parse(
      await npm(
        ["pack", "--ignore-scripts", "--json", "--pack-destination", temporary],
        { cwd: join(root, packagePath(name)), capture: true }
      )
    );
    packed[name] = join(temporary, result[0].filename);
  }
  for (const [name, deps, forbidden] of [
    ["sdk", ["core", "agents"], ["harness", "runtime", "nylorun"]],
    ["host", ["core", "harness", "runtime"], ["agents", "nylorun"]],
  ]) {
    const cwd = join(temporary, name);
    await mkdir(cwd);
    await writeFile(
      join(cwd, "package.json"),
      JSON.stringify({ private: true, type: "module" })
    );
    await npm(
      [
        "install",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        ...deps.map((dep) => packed[dep]),
      ],
      { cwd, capture: true }
    );
    for (const dependency of forbidden)
      await assert.rejects(
        access(join(cwd, "node_modules", packageName(dependency)))
      );
    const source =
      name === "sdk"
        ? `
      import assert from 'node:assert/strict';
      import { Agent } from '@nylorun/agents/define';
      import { createClient } from '@nylorun/agents/client';
      import * as sdk from '@nylorun/agents';
      import { createAgUiHandler, toNodeListener } from '@nylorun/agents/ag-ui';
      assert.equal(Agent({id:'isolated',name:'Isolated'}).manifest.id, 'isolated');
      assert.equal(typeof createClient, 'function');
      // The Runtime runs no code of the app's: the SDK serves no Action endpoint, and declares
      // no HTTP tool (an API is a remote MCP server's tools).
      assert.equal('createActionHandler' in sdk, false);
      assert.equal('http' in sdk, false);
      await assert.rejects(import('@nylorun/agents/executor'));
      assert.equal(typeof createAgUiHandler, 'function');
      assert.equal(typeof toNodeListener, 'function');
    `
        : `
      import assert from 'node:assert/strict';
      const { McpPool } = await import('@nylorun/runtime/shared/mcp/pool');
      const { piModel } = await import('@nylorun/runtime/shared/model/pi-model');
      assert.equal(typeof McpPool, 'function');
      assert.equal(typeof piModel, 'function');
    `;
    await writeFile(join(cwd, "check.mjs"), source);
    await run(process.execPath, ["check.mjs"], {
      cwd,
      capture: true,
      timeout: 30000,
    });
    console.log(
      `Isolated ${name} tarball installation passed without ${forbidden.join(
        ", "
      )}.`
    );
  }
} finally {
  await rm(temporary, { recursive: true, force: true });
}
