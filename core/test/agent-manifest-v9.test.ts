import { describe, expect, it } from "vitest";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  AgentManifestSchemaAny,
  AgentManifestV9Schema,
  PutAgentManifestRequestSchema,
  type AgentManifestV8,
  type AgentManifestV9,
} from "../src/contracts.js";
import { lowerManifestV9, lowerManifestV9Checked, loopManifestOf } from "../src/define.js";
import { hashManifest } from "../src/compatibility.js";
import { compileAgentFolder, folderPluginEdit, folderTextPaths, type AgentFolderDiagnostic, type AgentFolderEntry } from "../src/folder/index.js";
import { PLUGIN_NAMES, pluginTools } from "../src/plugins/index.js";

/**
 * Agent manifest v9 (an agent as an Agent Plugin, with its Runtime Configuration) lowers to the
 * agent manifest v8 body an agent-folder/3 folder with the same plugins compiles to: the same body
 * and the same loop manifest hash, for every combination of the Runtime's plugins.
 */

const encoder = new TextEncoder();

function compile(files: Record<string, string | undefined>) {
  const entries: AgentFolderEntry[] = [];
  const bytes = new Map<string, Uint8Array>();
  for (const [path, content] of Object.entries(files)) {
    if (content === undefined) continue;
    const data = encoder.encode(content);
    entries.push({ path, size: data.byteLength, sha256: bytesToHex(sha256(data)) });
    bytes.set(path, data);
  }
  const text = new Map(folderTextPaths(entries).map((path) => [path, bytes.get(path)!]));
  return compileAgentFolder({ entries, files: text });
}

const errors = (diagnostics: readonly AgentFolderDiagnostic[]) => diagnostics.filter((item) => item.severity === "error");
const md = (front: string, body = "") => `---\n${front}---\n${body}`;
const loopHash = (manifest: AgentManifestV8) => hashManifest(loopManifestOf(manifest) as never);
const v9 = (value: unknown): AgentManifestV9 => AgentManifestV9Schema.parse(value);

/** Every subset of the Runtime's plugins, as a bit mask. */
const subsets = Array.from({ length: 1 << PLUGIN_NAMES.length }, (_, mask) => PLUGIN_NAMES.filter((_, index) => mask & (1 << index)));

describe("agent manifest v9: the schema", () => {
  it("takes an agent as a plugin and its Runtime Configuration", () => {
    const manifest = v9({
      manifestSchemaVersion: 9,
      name: "triage",
      plugin: {
        instructions: ["Sort the inbox."],
        model: "anthropic/claude-sonnet-4-5",
        plugins: [{ name: "nylorun-memory", settings: { access: "read_only" } }, { name: "nylorun-sandbox", tools: ["read"] }, { name: "support-kit", version: "1.0.0" }],
      },
      runtime: { kind: "pod", harness: { loop: { compaction: { threshold: 1000 } }, toolSearch: true }, roles: { builder: "anthropic/claude-opus-4-1" } },
    });
    expect(manifest.plugin.plugins).toHaveLength(3);
    expect(AgentManifestSchemaAny.parse(manifest)).toEqual(manifest);
  });

  it("refuses what agent manifest v8's harness section held, naming where it went", () => {
    for (const [key, value, words] of [
      ["engine", {}, "Runtime plugins"],
      ["memory", {}, "nylorun-memory"],
      ["loop", {}, "runtime.harness.loop"],
      ["roles", {}, "runtime.roles"],
      ["id", "nylorun", "runtime.harness.id"],
      ["kind", "workflow", "agent manifest v8"],
    ] as const) {
      const result = AgentManifestV9Schema.safeParse({ manifestSchemaVersion: 9, name: "a", plugin: { instructions: [], [key]: value } });
      expect(result.success, key).toBe(false);
      expect(JSON.stringify(result.error!.issues), key).toContain(words);
    }
  });

  it("refuses a Runtime plugin's unknown tool at lowering, an unknown nylorun- name, settings on another plugin, and loop.plan", () => {
    const tools = lowerManifestV9Checked(v9({ manifestSchemaVersion: 9, name: "a", plugin: { instructions: [], plugins: [{ name: "nylorun-plan", tools: ["plan"] }] } }));
    expect(tools.issues.map((item) => item.message)).toEqual(["plan is not a tool of nylorun-plan: update_plan"]);
    const unknown = AgentManifestV9Schema.safeParse({ manifestSchemaVersion: 9, name: "a", plugin: { instructions: [], plugins: [{ name: "nylorun-memroy" }] } });
    expect(JSON.stringify(unknown.error!.issues)).toContain("is not one of the Runtime's plugins");
    const settings = AgentManifestV9Schema.safeParse({
      manifestSchemaVersion: 9,
      name: "a",
      plugin: { instructions: [], plugins: [{ name: "nylorun-plan", settings: { access: "read_only" } }] },
    });
    expect(JSON.stringify(settings.error!.issues)).toContain("takes no settings");
    const loop = AgentManifestV9Schema.safeParse({ manifestSchemaVersion: 9, name: "a", plugin: { instructions: [] }, runtime: { kind: "none", harness: { loop: { plan: true } } } });
    expect(JSON.stringify(loop.error!.issues)).toContain("nylorun-plan");
  });

  it("refuses a subagent that declares no engine features", () => {
    const result = AgentManifestV9Schema.safeParse({
      manifestSchemaVersion: 9,
      name: "a",
      plugin: {
        instructions: [],
        tools: [{ name: "helper", inputSchema: { type: "object" }, agent: { manifestSchemaVersion: 7, id: "helper", instructions: ["Help."] } }],
      },
    });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error!.issues)).toContain("Subagent 'helper' declares no engine features");
  });

  it("saves as v8 or v9, and names any other version", () => {
    expect(PutAgentManifestRequestSchema.safeParse({ manifestSchemaVersion: 9, name: "a", plugin: { instructions: [] } }).success).toBe(true);
    expect(PutAgentManifestRequestSchema.safeParse({ manifestSchemaVersion: 8, name: "a", harness: {} }).success).toBe(true);
    const seven = PutAgentManifestRequestSchema.safeParse({ manifestSchemaVersion: 7, name: "a", harness: {} });
    expect(seven.error!.issues[0]!.message).toContain("nylorun migrate v8");
    const ten = PutAgentManifestRequestSchema.safeParse({ manifestSchemaVersion: 10, name: "a" });
    expect(ten.error!.issues[0]!.message).toBe("Unsupported manifestSchemaVersion 10: use 8 or 9");
  });
});

describe("agent manifest v9: lowering", () => {
  it("never lowers to a body without engine, even with no plugin", () => {
    const lowered = lowerManifestV9(v9({ manifestSchemaVersion: 9, name: "bare", plugin: { instructions: ["Hi."] } }));
    expect(lowered.harness).toMatchObject({ instructions: ["Hi."], engine: { sandbox: [], artifacts: { read: true, save: true }, plugins: [] } });
    expect(lowered.runtime).toBeUndefined();
  });

  it("does not lower kind virtual, which was removed", () => {
    const { manifest, issues } = lowerManifestV9Checked(
      v9({ manifestSchemaVersion: 9, name: "old", plugin: { instructions: ["Hi."] }, runtime: { kind: "virtual" } }),
    );
    expect(manifest).toBeUndefined();
    expect(issues).toContainEqual({ path: ["runtime", "kind"], message: expect.stringContaining('runtime.kind "virtual" was removed') });
  });

  for (const kind of ["none", "pod"] as const)
    it(`lowers every combination of the Runtime's plugins, with a subagent, as agent-folder/3 compiles it (kind ${kind})`, () => {
      const computer = kind !== "none";
      for (const names of subsets) {
        if (!computer && names.includes("nylorun-sandbox")) continue;
        const folder = compile({
          "AGENT.md": md(`name: agent\ndescription: An agent.\nformat: agent-folder/3\nplugins: [${names.join(", ")}]\n`, "Do the work.\n"),
          "runtime.json": JSON.stringify({ kind }),
          // A subagent with the parent's artifacts, when the parent has them: it declares its own.
          "agents/helper/AGENT.md": md(`name: helper\ndescription: Helps.\n${names.includes("nylorun-artifacts") ? "plugins: [nylorun-artifacts]\n" : ""}`, "Help.\n"),
        });
        expect(errors(folder.diagnostics), names.join(",")).toEqual([]);
        const manifest = v9({
          manifestSchemaVersion: 9,
          name: "agent",
          description: "An agent.",
          plugin: { instructions: ["Do the work."], tools: folder.manifest!.harness.kind === undefined ? (folder.manifest!.harness as { tools: never }).tools : [], plugins: names.map((name) => ({ name })) },
          runtime: { kind },
        });
        const lowered = lowerManifestV9(manifest);
        expect(lowered, names.join(",")).toEqual(folder.manifest);
        expect(loopHash(lowered)).toBe(loopHash(folder.manifest!));
      }
    });

  it("lowers tools turned off, the harness's own settings, roles and the model as agent-folder/3 compiles them", () => {
    const folder = compile({
      "AGENT.md": md(
        [
          "name: agent",
          "description: An agent.",
          "format: agent-folder/3",
          "model: anthropic/claude-sonnet-4-5",
          "effort: xhigh",
          "roles: { builder: anthropic/claude-opus-4-1 }",
          "plugins: [nylorun-memory, nylorun-interactions, nylorun-artifacts, nylorun-sandbox]",
          "mcpServers:",
          "  nylorun:",
          "    tools: { ask: { enabled: false }, bash: { enabled: false }, write: { enabled: false }, save_artifact: { enabled: false } }",
          "loop: { compaction: { threshold: 50000 } }",
          "engine: { outputs: true, toolSearch: false }",
          "",
        ].join("\n"),
        "Do the work.\n",
      ),
      "runtime.json": JSON.stringify({ kind: "pod", network: { allowedHosts: ["api.example.com"] } }),
    });
    expect(errors(folder.diagnostics)).toEqual([]);
    const lowered = lowerManifestV9(
      v9({
        manifestSchemaVersion: 9,
        name: "agent",
        description: "An agent.",
        plugin: {
          instructions: ["Do the work."],
          model: "anthropic/claude-sonnet-4-5",
          effort: "xhigh",
          plugins: [
            { name: "nylorun-memory" },
            { name: "nylorun-interactions", tools: ["request_connection"] },
                  { name: "nylorun-sandbox", tools: ["read", "edit", "grep", "glob"] },
          ],
        },
        runtime: {
          kind: "pod",
          network: { allowedHosts: ["api.example.com"] },
          harness: { loop: { compaction: { threshold: 50000 } }, outputs: true, toolSearch: false },
          roles: { builder: "anthropic/claude-opus-4-1" },
        },
      }),
    );
    expect(lowered).toEqual(folder.manifest);
    expect(loopHash(lowered)).toBe(loopHash(folder.manifest!));
    expect(lowered.harness).toMatchObject({ effort: "xhigh" });
    // The loop manifest the harness runs carries it, so the harness names it on each call.
    expect(loopManifestOf(lowered)).toMatchObject({ effort: "xhigh" });
  });

  it("lowers nylorun-memory's settings to harness.memory", () => {
    const lowered = lowerManifestV9(
      v9({
        manifestSchemaVersion: 9,
        name: "agent",
        plugin: { instructions: [], plugins: [{ name: "nylorun-memory", settings: { access: "read_only", instructions: "Remember names.", index: false } }] },
      }),
    );
    expect(lowered.harness).toMatchObject({ memory: { access: "read_only", instructions: "Remember names.", index: false } });
    const writable = lowerManifestV9(v9({ manifestSchemaVersion: 9, name: "agent", plugin: { instructions: [], plugins: [{ name: "nylorun-memory" }] } }));
    expect(writable.harness).toMatchObject({ memory: { access: "read_write" } });
    const off = lowerManifestV9Checked(
      v9({ manifestSchemaVersion: 9, name: "agent", plugin: { instructions: [], plugins: [{ name: "nylorun-memory", tools: [], settings: { access: "read_only" } }] } }),
    );
    expect(off.issues.map((item) => item.message)).toEqual(["nylorun-memory's settings are for its memory tool, which its tools leave off"]);
  });

  it("refuses what needs a computer on a runtime without one, and selfWake", () => {
    const issues = lowerManifestV9Checked(
      v9({
        manifestSchemaVersion: 9,
        name: "agent",
        plugin: { instructions: [], plugins: [{ name: "nylorun-sandbox" }] },
        runtime: { kind: "none", selfWake: true, harness: { outputs: true } },
      }),
    ).issues;
    expect(issues.map((item) => item.path.join("."))).toEqual(["runtime.selfWake", "plugin.plugins.0.name"]);
  });

  it("keeps a bundled plugin whose name begins with nylorun-, and refuses one that takes or nearly takes a Runtime plugin's", () => {
    const bundled = (entry: Record<string, unknown>) =>
      AgentManifestV9Schema.safeParse({ manifestSchemaVersion: 9, name: "a", plugin: { instructions: [], plugins: [entry] } });
    // An author's own plugins may share the prefix: only the Runtime's six names are reserved.
    expect(bundled({ name: "nylorun-bot-research" }).success).toBe(true);
    expect(bundled({ name: "nylorun-bot-signals", version: "0.78.0" }).success).toBe(true);
    const lowered = lowerManifestV9(v9({ manifestSchemaVersion: 9, name: "a", plugin: { instructions: [], plugins: [{ name: "nylorun-memory" }, { name: "nylorun-bot-research" }] } }));
    expect(lowered.harness).toMatchObject({ plugins: [{ name: "nylorun-bot-research" }] });
    // A Runtime plugin's name with a version or files is not a bundled plugin's to take.
    expect(JSON.stringify(bundled({ name: "nylorun-memory", version: "1.0.0" }).error!.issues)).toContain("is one of the Runtime's plugins");
    // A near miss of a Runtime plugin's name is a typo, not a plugin of the author's.
    expect(JSON.stringify(bundled({ name: "nylorun-memroy" }).error!.issues)).toContain("is not one of the Runtime's plugins");
    expect(JSON.stringify(bundled({ name: "nylorun-sandbx" }).error!.issues)).toContain("nylorun-sandbox");
  });

  it("names the harness id and keeps the bundled plugins", () => {
    const lowered = lowerManifestV9(
      v9({
        manifestSchemaVersion: 9,
        name: "agent",
        plugin: { instructions: ["Hi."], plugins: [{ name: "support-kit", version: "2.0.0" }] },
        runtime: { kind: "pod", image: "example.com/harness@sha256:" + "a".repeat(64), harness: { id: "custom" } },
      }),
    );
    expect(lowered.harness).toMatchObject({ id: "custom", plugins: [{ name: "support-kit", version: "2.0.0" }] });
    expect(lowered.runtime).toEqual({ kind: "pod", image: "example.com/harness@sha256:" + "a".repeat(64) });
  });
});

/** An agent plugin folder and the agent-folder/4 folder it stands for. */
const PLUGIN_ROOT = (plugins: string, extra = "") => md(`name: bot\ndescription: A bot.\n${extra}plugins:\n${plugins}`, "Help the person.\n");
const V4_ROOT = (plugins: string, extra = "") => md(`name: bot\ndescription: A bot.\nformat: agent-folder/4\nplugins: [${plugins}]\n${extra}`, "Help the person.\n");
const LIBRARY = {
  "agents/reviewer.md": md("name: reviewer\ndescription: Checks a result.\ntools: [read, grep]\n", "Review it.\n"),
  "agents/history.md": md("name: history\ndescription: Searches past work.\ntools: [read]\n", "Search.\n"),
};

describe("agent plugin folders", () => {
  it("give an agent with a computer the shell and file tools, listed or not", () => {
    const front = (plugins: string) => ({ "AGENT.md": md(`name: bot\ndescription: A bot.\n${plugins}`, "Help.\n"), "environment.json": "{}" });
    const listed = compile(front("plugins: [nylorun-sandbox]\n"));
    const plain = compile(front(""));
    expect(errors(plain.diagnostics)).toEqual([]);
    expect(plain.manifest).toEqual(listed.manifest);
    expect(compile(front("plugins:\n  - nylorun-sandbox: { tools: [read] }\n")).manifest).not.toEqual(listed.manifest);
  });

  it("compile to agent manifest v9, which lowers to what the same agent-folder/4 folder compiles to", () => {
    const plugin = compile({
      "plugin.json": JSON.stringify({ name: "bot", description: "A bot." }),
      "AGENT.md": PLUGIN_ROOT(
        "  - nylorun-memory\n  - nylorun-plan\n  - nylorun-artifacts\n  - nylorun-sandbox: { tools: [bash, read, grep, glob] }\n",
        "harness: { loop: { compaction: { threshold: 40000 } } }\nroles: { builder: anthropic/claude-opus-4-1 }\n",
      ),
      "environment.json": "{}",
      ...LIBRARY,
    });
    const v4 = compile({
      "AGENT.md": V4_ROOT(
        "nylorun-memory, nylorun-plan, nylorun-artifacts, nylorun-sandbox",
        "mcpServers:\n  nylorun:\n    tools: { write: { enabled: false }, edit: { enabled: false } }\nloop: { compaction: { threshold: 40000 } }\nroles: { builder: anthropic/claude-opus-4-1 }\n",
      ),
      "runtime.json": JSON.stringify({ kind: "pod" }),
      ...LIBRARY,
    });
    expect(errors(plugin.diagnostics)).toEqual([]);
    expect(errors(v4.diagnostics)).toEqual([]);
    expect(plugin.compiler).toBe("agent-plugin/1");
    expect(plugin.manifest).toEqual(v4.manifest);
    expect(loopHash(plugin.manifest!)).toBe(loopHash(v4.manifest!));
    const document = plugin.document!;
    expect(document.manifestSchemaVersion).toBe(9);
    expect(document.plugin.plugins).toEqual([
      { name: "nylorun-memory" },
      { name: "nylorun-plan" },
      { name: "nylorun-sandbox", tools: ["bash", "read", "grep", "glob"] },
    ]);
    expect(document.runtime).toEqual({ kind: "pod", harness: { loop: { compaction: { threshold: 40000 } } }, roles: { builder: "anthropic/claude-opus-4-1" } });
    expect(document.plugin.tools!.map((item) => item.name).sort()).toEqual(["history", "reviewer"]);
    expect(lowerManifestV9(document)).toEqual(plugin.manifest);
  });

  it("takes nylorun-memory's settings, read-only memory among them", () => {
    const result = compile({
      "plugin.json": JSON.stringify({ name: "bot" }),
      "AGENT.md": PLUGIN_ROOT("  - nylorun-memory: { access: read_only, instructions: Remember the person's projects. }\n"),
    });
    expect(errors(result.diagnostics)).toEqual([]);
    expect(result.manifest!.harness).toMatchObject({ memory: { access: "read_only", instructions: "Remember the person's projects." } });
    expect(result.document!.plugin.plugins).toEqual([{ name: "nylorun-memory", settings: { access: "read_only", instructions: "Remember the person's projects." } }]);
  });

  it("lists its vendored plugins, and refuses one it does not list", () => {
    const kit = {
      "plugins/kit/plugin.json": JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: "kit", version: "1.0.0" }),
      "plugins/kit/skills/notes/SKILL.md": md("name: notes\ndescription: Takes notes.\n", "Take notes.\n"),
    };
    const listed = compile({
      "plugin.json": JSON.stringify({ name: "bot" }),
      "AGENT.md": PLUGIN_ROOT("  - kit\n"),
      "environment.json": "{}",
      ...kit,
    });
    expect(errors(listed.diagnostics)).toEqual([]);
    expect(listed.document!.plugin.plugins).toEqual([{ name: "nylorun-sandbox" }, { name: "kit", version: "1.0.0" }]);
    const unlisted = compile({ "plugin.json": JSON.stringify({ name: "bot" }), "AGENT.md": PLUGIN_ROOT("  - nylorun-plan\n"), "environment.json": "{}", ...kit });
    expect(errors(unlisted.diagnostics).map((item) => item.code)).toEqual(["plugin_unlisted"]);
  });

  it("refuses agent-folder/4's keys that moved, with where each went", () => {
    const result = compile({
      "plugin.json": JSON.stringify({ name: "bot" }),
      "AGENT.md": md("name: bot\ndescription: A bot.\nmemory: { access: read_only }\nloop: { plan: true }\nplugins: [nylorun-plan]\n", "Hi.\n"),
    });
    expect(errors(result.diagnostics).map((item) => [item.code, item.line])).toEqual([
      ["plugin_key_moved", 4],
      ["plugin_key_moved", 5],
    ]);
  });

  it("checks plugin.json, plugins entries and harness", () => {
    const result = compile({
      "plugin.json": JSON.stringify({ name: "other" }),
      "AGENT.md": PLUGIN_ROOT("  - nylorun-sandbox: { tools: [bsh] }\n  - nylorun-plan: { access: read_only }\n  - nowhere\n", "harness: { loop: { ask: true } }\n"),
      "environment.json": "{}",
    });
    expect(errors(result.diagnostics).map((item) => item.code).sort()).toEqual(["name_mismatch", "plugin_unknown", "tool_unknown", "unknown_key", "value_invalid"]);
  });

  it("leaves a folder with a format, or without environment.json or plugin.json, to agent-folder/1-4", () => {
    const v1 = compile({ "AGENT.md": md("name: bot\ndescription: A bot.\n", "Hi.\n") });
    expect(v1.compiler).toBe("agent-folder/1");
    expect(v1.document).toBeUndefined();
    const v3 = compile({ "plugin.json": JSON.stringify({ name: "bot" }), "AGENT.md": md("name: bot\ndescription: A bot.\nformat: agent-folder/3\nplugins: [nylorun-plan]\n", "Hi.\n") });
    expect(v3.compiler).toBe("agent-folder/3");
    expect(v3.document).toBeUndefined();
  });

  it("gives every Runtime plugin tool combination the same body as agent-folder/4", () => {
    for (const name of PLUGIN_NAMES) {
      const all = pluginTools(name);
      // An empty list leaves nylorun-sandbox off, which agent-folder/4 says by not listing it.
      for (const kept of name === "nylorun-sandbox" ? [all, all.slice(0, 1)] : [all, all.slice(0, 1), []]) {
        const plugin = compile({
          "plugin.json": JSON.stringify({ name: "bot" }),
          "AGENT.md": PLUGIN_ROOT(`  - ${name}: { tools: [${kept.join(", ")}] }\n${name === "nylorun-sandbox" ? "" : "  - nylorun-sandbox: { tools: [] }\n"}`),
          "environment.json": "{}",
        });
        const off = all.filter((tool) => !kept.includes(tool));
        const v4 = compile({
          "AGENT.md": V4_ROOT(name, off.length === 0 ? "" : `mcpServers:\n  nylorun:\n    tools: { ${off.map((tool) => `${tool}: { enabled: false }`).join(", ")} }\n`),
          "runtime.json": JSON.stringify({ kind: "pod" }),
        });
        expect(errors(plugin.diagnostics), `${name} ${kept.join(",")}`).toEqual([]);
        expect(plugin.manifest, `${name} ${kept.join(",")}`).toEqual(v4.manifest);
      }
    }
  });
});

describe("environment.json", () => {
  const folder = (environment: unknown, extra: Record<string, string> = {}) =>
    compile({ "AGENT.md": md("name: bot\ndescription: A bot.\n", "Hi.\n"), "environment.json": typeof environment === "string" ? environment : JSON.stringify(environment, null, 2), ...extra });

  it("is the agent's computer, and makes the folder an agent plugin with no plugin.json", () => {
    const result = folder({
      $schema: "https://docs.nylorun.com/schemas/agent-folder/v1/environment.2.json",
      image: "ghcr.io/nylorun/computer-browser:1",
      network: { access: "limited", allowedHosts: ["staging.example.com"] },
      setup: "mkdir -p reports",
      env: { REPORT_MODE: "daily" },
      credentials: [{ name: "STAGING_KEY", hosts: ["staging.example.com"], description: "Signs in to staging" }],
      resources: { cpus: 2, memory: "4GiB", disk: "10GiB" },
    });
    expect(result.diagnostics).toEqual([]);
    expect(result.compiler).toBe("agent-plugin/1");
    expect(result.manifest!.runtime).toEqual({
      kind: "pod",
      image: "ghcr.io/nylorun/computer-browser:1",
      resources: { cpus: 2, memory: "4GiB" },
      storage: "10GiB",
      network: { allowedHosts: ["staging.example.com"] },
      setup: [{ command: "mkdir -p reports" }],
      env: { REPORT_MODE: "daily" },
      secrets: { STAGING_KEY: { type: "environment_secret", allowedHosts: ["staging.example.com"], description: "Signs in to staging" } },
    });
    expect(folder({}).manifest!.runtime).toEqual({ kind: "pod" });
    expect(folder({ network: { access: "open" } }).manifest!.runtime).toEqual({ kind: "pod", network: { allowedHosts: ["*"] } });
    expect(folder({ network: { access: "off" } }).manifest!.runtime).toEqual({ kind: "pod", network: { allowedHosts: [] } });
  });

  it("names what is wrong where it is written", () => {
    const at = (environment: unknown) => errors(folder(environment).diagnostics).map((item) => [item.code, item.file, item.line, item.message]);
    expect(at({ imge: "x" })).toEqual([["unknown_key", "environment.json", 2, expect.stringContaining("Did you mean 'image'?")]]);
    expect(at({ network: { access: "limited" } })).toEqual([["value_invalid", "environment.json", 3, expect.stringContaining("allowedHosts")]]);
    expect(at({ network: { access: "open", allowedHosts: ["a.example.com"] } })).toEqual([["value_invalid", "environment.json", 4, expect.stringContaining('"access": "limited"')]]);
    expect(at({ credentials: [{ name: "KEY", hosts: ["a.example.com"] }, { name: "KEY", hosts: ["b.example.com"] }] })).toEqual([
      ["value_invalid", "environment.json", expect.any(Number), expect.stringContaining("names KEY twice")],
    ]);
    expect(at("{ image")).toEqual([["json_invalid", "environment.json", 1, expect.any(String)]]);
  });

  it("replaces runtime.json, which is refused with where it went", () => {
    const refused = errors(folder({}, { "runtime.json": JSON.stringify({ kind: "pod" }) }).diagnostics);
    expect(refused.map((item) => [item.code, item.file])).toEqual([["runtime_json_replaced", "runtime.json"]]);
    expect(refused[0]!.message).toContain("environment.json replaces runtime.json");
  });
});

describe("migrating a folder to an agent plugin", () => {
  /** The folder with its root files migrated, and plugin.json added. */
  const migrated = (files: Record<string, string>, format: 1 | 2 | 3 | 4, computer: boolean, vendored: string[] = []) => {
    const edit = folderPluginEdit({
      agentMd: files["AGENT.md"]!,
      ...(files["runtime.json"] === undefined ? {} : { runtimeJson: files["runtime.json"] }),
      format,
      computer,
      vendored,
    });
    if (!edit.ok) throw new Error(edit.reason);
    const { "runtime.json": _replaced, ...rest } = files;
    return { ...rest, "AGENT.md": edit.agentMd, ...(edit.environmentJson === undefined ? {} : { "environment.json": edit.environmentJson }), "plugin.json": edit.pluginJson };
  };

  it("writes a plugin.json that names the Agent Plugins 1.0.0 schema", () => {
    const edit = folderPluginEdit({ agentMd: "---\nname: support\ndescription: Answers tickets.\n---\nHelp.\n", format: 4, computer: false, vendored: [] });
    if (!edit.ok) throw new Error(edit.reason);
    expect(JSON.parse(edit.pluginJson)).toEqual({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: "support", description: "Answers tickets." });
  });

  it("keeps an agent-folder/4 folder's manifest exactly", () => {
    const before = {
      "AGENT.md": V4_ROOT(
        "nylorun-memory, nylorun-plan, nylorun-artifacts, nylorun-sandbox",
        "metadata: { team: support } # who owns it\nloop: { compaction: { threshold: 40000 } }\nroles: { builder: anthropic/claude-opus-4-1 }\nengine: { toolSearch: true }\nmcpServers:\n  nylorun:\n    tools: { '*': { enabled: false }, read: { enabled: true }, grep: { enabled: true }, memory: { enabled: true }, update_plan: { enabled: true }, read_artifact: { enabled: true } }\n",
      ),
      "runtime.json": JSON.stringify({ kind: "pod" }),
      ...LIBRARY,
    };
    const after = migrated(before, 4, true);
    expect(after["AGENT.md"]).toContain("# who owns it");
    expect(after["AGENT.md"]).not.toContain("format:");
    const [was, now] = [compile(before), compile(after)];
    expect(errors(was.diagnostics)).toEqual([]);
    expect(errors(now.diagnostics)).toEqual([]);
    expect(now.compiler).toBe("agent-plugin/1");
    expect(now.manifest).toEqual(was.manifest);
    expect(loopHash(now.manifest!)).toBe(loopHash(was.manifest!));
    expect(now.document!.plugin.plugins).toEqual([
      { name: "nylorun-memory" },
      { name: "nylorun-plan" },
      { name: "nylorun-sandbox", tools: ["read", "grep"] },
    ]);
  });

  it("writes an agent-folder/2 root's read-only memory as nylorun-memory's settings", () => {
    const before = {
      "AGENT.md": md(
        "name: notes\ndescription: Keeps notes.\nformat: agent-folder/2\nmemory: { access: read_only, instructions: Keep it short., index: false }\nloop: { plan: true, connections: true }\nengine: { sandbox: [read], artifacts: { read: true } }\n",
        "Keep notes.\n",
      ),
      "runtime.json": JSON.stringify({ kind: "pod" }),
    };
    const now = compile(migrated(before, 2, true));
    expect(errors(now.diagnostics)).toEqual([]);
    expect(now.manifest!.harness).toMatchObject({ memory: { access: "read_only", instructions: "Keep it short.", index: false }, loop: { plan: true, connections: true } });
    expect(now.document!.plugin.plugins).toEqual([
      { name: "nylorun-memory", settings: { access: "read_only", instructions: "Keep it short.", index: false } },
      { name: "nylorun-plan" },
      { name: "nylorun-interactions", tools: ["request_connection"] },
      { name: "nylorun-sandbox", tools: ["read"] },
    ]);
  });

  it("moves runtime.json's computer to environment.json, and stops on what is not the computer", () => {
    const runtime = { kind: "pod", image: "example.com/box:1", network: { allowedHosts: ["a.example.com"] }, setup: [{ command: "make" }], env: { A: "1" }, storage: "8GiB" };
    const before = { "AGENT.md": V4_ROOT("nylorun-sandbox"), "runtime.json": JSON.stringify(runtime) };
    const after = migrated(before, 4, true);
    expect(compile(after).manifest).toEqual(compile(before).manifest);
    const stops = folderPluginEdit({ agentMd: before["AGENT.md"], runtimeJson: JSON.stringify({ ...runtime, lifecycle: { idle: "5m" } }), format: 4, computer: true });
    expect(stops).toEqual({ ok: false, reason: expect.stringContaining("lifecycle") });
  });

  it("declares what an agent-folder/1 folder gets by default, and lists its vendored plugins", () => {
    const before = {
      "AGENT.md": md("name: helper\ndescription: Helps.\n", "Help.\n"),
      "runtime.json": JSON.stringify({ kind: "pod" }),
      "plugins/kit/plugin.json": JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: "kit" }),
      "plugins/kit/skills/notes/SKILL.md": md("name: notes\ndescription: Takes notes.\n", "Notes.\n"),
    };
    const now = compile(migrated(before, 1, true, ["kit"]));
    expect(errors(now.diagnostics)).toEqual([]);
    expect(now.document!.plugin.plugins!.map((plugin) => plugin.name)).toEqual(["nylorun-sandbox", "kit"]);
    expect(now.document!.runtime).toEqual({ kind: "pod", harness: { toolSearch: true } });
  });

  it("refuses a replaced wording", () => {
    const edit = folderPluginEdit({
      agentMd: md("name: a\ndescription: A.\nformat: agent-folder/2\nengine: { instructions: { memory: engine/memory.md } }\n", "Hi.\n"),
      format: 2,
      computer: false,
    });
    expect(edit).toEqual({ ok: false, reason: expect.stringContaining("engine.instructions") });
  });
});
