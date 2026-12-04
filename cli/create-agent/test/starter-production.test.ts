import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, expect, it } from "vitest";
import { starterFiles } from "../dist/scaffold.js";
import type { Compatibility } from "../src/contracts.js";

const execFileAsync = promisify(execFile);
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const npm = "npm";

const compatibility: Compatibility = {
  core: "0.4.0-beta",
  harness: "0.18.0-beta",
  agents: "0.5.0-beta",
  admin: "0.1.0-beta",
  runtime: "0.9.0-beta",
};

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((path) => rm(path, { recursive: true, force: true }))
  );
});

it("starter source imports only @nylorun/agents among Nylorun packages", async () => {
  const files = await starterFiles(compatibility);
  const sources = Object.entries(files).filter(([path]) => path.endsWith(".ts"));
  expect(sources.map(([path]) => path).sort()).toEqual([
    "agents/assistant/agent.ts",
    "agents/index.ts",
    "src/main.ts",
  ]);
  expect(files["src/main.ts"]).toBe(
    [
      "import { readFile } from \"node:fs/promises\";",
      "import { createClient } from \"@nylorun/agents\";",
      "import { agents } from \"../agents/index.js\";",
      "",
      "// Publishes each agent's next version, with the runtime it runs in, then opens one session on the",
      "// first agent and prints its reply; nothing here keeps running. The client finds the Runtime",
      "// through the Project link, or NYLORUN_RUNTIME_URL and NYLORUN_SERVER_KEY.",
      "const client = await createClient();",
      "// The runtime section the agents share: a sandbox (a pod on the Tenant's cluster) with no network.",
      "const { $schema: _, ...runtime } = JSON.parse(",
      "  await readFile(new URL(\"../runtime/scratch.runtime.json\", import.meta.url), \"utf8\"),",
      ");",
      "for (const agent of agents) {",
      "  const { manifest } = await client.agents.publish({ agent, runtime });",
      "  console.log(`Published agent ${agent.id} v${manifest.version}`);",
      "}",
      "",
      "// A session keeps the version it opened on, so each run's session runs your latest edit. With no",
      "// workspace named, it gets a workspace (and a sandbox) of its own.",
      "const session = await client.createSession({ agent: agents[0]!.id, message: \"Say hello.\" });",
      "for await (const event of session.observe()) {",
      "  const payload = (event.payload ?? {}) as { text?: unknown; error?: { message?: string } };",
      "  if (event.type === \"message.assistant\" && typeof payload.text === \"string\") console.log(payload.text);",
      "  if (event.type === \"turn.completed\") break;",
      "  if (event.type === \"turn.paused\") {",
      "    console.log(`The turn waits for a person: answer it in Studio (session ${session.id}).`);",
      "    break;",
      "  }",
      "  if (event.type === \"turn.failed\" || event.type === \"turn.cancelled\") {",
      "    // Without the Tenant's model the turn fails: see .env.example.",
      "    console.error(`The turn ended (${event.type})${payload.error?.message ? `: ${payload.error.message}` : \"\"}`);",
      "    break;",
      "  }",
      "}",
      "",
    ].join("\n")
  );
  expect(files["environments/scratch.json"]).toBeUndefined();
  expect(JSON.parse(files["runtime/scratch.runtime.json"]!)).toEqual({
    $schema: "https://docs.nylorun.com/schemas/runtime-manifest/v1.json",
    kind: "pod",
    network: { allowedHosts: [] },
  });
  for (const [path, content] of sources) {
    const imports = [
      ...content.matchAll(/from\s+["'](@nylorun\/[^"']+)["']/g),
    ].map((match) => match[1]);
    for (const specifier of imports) {
      expect(specifier, `${path} imports ${specifier}`).toBe("@nylorun/agents");
    }
  }
});

it("production install tree lists only @nylorun/agents and @nylorun/core from Nylorun", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "nylorun-starter-prod-"));
  roots.push(temporary);
  const artifacts = join(temporary, "artifacts");
  await mkdir(artifacts);
  const packed: Record<string, string> = {};
  const paths = { core: "core", agents: "sdks/agents" } as const;
  for (const name of ["core", "agents"] as const) {
    const { stdout } = await execFileAsync(
      npm,
      ["pack", "--ignore-scripts", "--json", "--pack-destination", artifacts],
      { cwd: join(repo, paths[name]), encoding: "utf8" }
    );
    packed[name] = join(artifacts, JSON.parse(stdout)[0].filename);
  }

  const project = join(temporary, "app");
  await mkdir(project);
  const files = await starterFiles(compatibility);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(project, path)), { recursive: true });
    await writeFile(join(project, path), content);
  }
  const manifest = JSON.parse(files["package.json"]!);
  manifest.dependencies["@nylorun/agents"] = packed.agents;
  delete manifest.devDependencies;
  await writeFile(
    join(project, "package.json"),
    JSON.stringify(manifest, null, 2) + "\n"
  );

  await execFileAsync(
    npm,
    [
      "install",
      "--omit=dev",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--prefer-offline",
      packed.agents,
      packed.core,
    ],
    {
      cwd: project,
      encoding: "utf8",
      env: { ...process.env, npm_config_fund: "false" },
    }
  );

  const { stdout } = await execFileAsync(
    npm,
    ["ls", "--omit=dev", "--all", "--json", "--silent"],
    { cwd: project, encoding: "utf8" }
  );
  const tree = JSON.parse(stdout) as {
    dependencies?: Record<string, { name?: string; dependencies?: unknown }>;
  };
  const nylorun = new Set<string>();
  const walk = (node: typeof tree | undefined) => {
    for (const [name, child] of Object.entries(node?.dependencies ?? {})) {
      if (name.startsWith("@nylorun/")) nylorun.add(name);
      walk(child as typeof tree);
    }
  };
  walk(tree);
  expect([...nylorun].sort()).toEqual(["@nylorun/agents", "@nylorun/core"]);
  expect(await readFile(join(project, "src/main.ts"), "utf8")).toContain(
    "@nylorun/agents"
  );
  expect(await readFile(join(project, "src/main.ts"), "utf8")).not.toMatch(
    /@nylorun\/(?!agents(?:["'/]|$))/
  );
}, 120_000); // packs and installs two tarballs; ~30 s on a busy machine
