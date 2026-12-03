import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { loadMcpServers, loadPlugin, PluginError, type PluginDiagnostic } from "../src/plugins/load.js";
import { plugin } from "../src/plugins/plugin.js";
import { Agent } from "../src/builder.js";

const PLUGIN_SCHEMA =
  "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";
const MCP_SCHEMA = "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json";

function root(): string {
  return mkdtempSync(join(tmpdir(), "nylorun-plugin-"));
}

function write(directory: string, path: string, contents: string): void {
  const file = join(directory, path);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, contents);
}

function manifest(name: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    $schema: PLUGIN_SCHEMA,
    name,
    ...extra,
  });
}

it("rejects a plugin.json without $schema before discovering components", () => {
  const directory = root();
  write(directory, "plugin.json", JSON.stringify({ name: "demo", version: "0.1.1", displayName: "Demo" }));
  write(directory, "skills/triage/SKILL.md", "not a skill");
  expect(() => loadPlugin(directory)).toThrow(PluginError);
  try {
    loadPlugin(directory);
  } catch (error) {
    expect((error as PluginError).code).toBe("plugin.schema-missing");
    expect((error as PluginError).message).toBe(
      `plugin.json needs $schema, the Agent Plugins version it targets: "$schema": "${PLUGIN_SCHEMA}"`
    );
    // An unknown field is still only reported.
    expect((error as PluginError).diagnostics.map((item) => item.code)).toEqual(["plugin.unknown-field"]);
  }
});

it("rejects an invalid name or a field of the wrong type, and only those", () => {
  const rejected = (extra: Record<string, unknown>) => {
    const directory = root();
    write(directory, "plugin.json", JSON.stringify({ $schema: PLUGIN_SCHEMA, ...extra }));
    try {
      loadPlugin(directory);
    } catch (error) {
      return (error as PluginError).code;
    }
    return "loaded";
  };
  for (const name of ["my-plugin", "acme.tools", "lint3r", "a"]) expect(rejected({ name })).toBe("loaded");
  for (const name of ["My-Plugin", "-start", "has--double", "too.many..dots", "", "a".repeat(65), 7])
    expect(rejected({ name })).toBe("plugin.name-invalid");
  expect(rejected({ name: "ok", version: 1 })).toBe("plugin.manifest-invalid");
  expect(rejected({ name: "ok", keywords: "x" })).toBe("plugin.manifest-invalid");
  expect(rejected({ name: "ok", author: { name: "A", twitter: "@a" } })).toBe("plugin.manifest-invalid");
  // Metadata is checked by type only.
  expect(rejected({ name: "ok", version: "next", homepage: "not a url", author: { email: "nobody" } })).toBe("loaded");
});

it("disables MCP for an mcp.json without $schema and still loads the plugin's skills", () => {
  const directory = root();
  write(directory, "plugin.json", manifest("demo"));
  write(directory, "mcp.json", JSON.stringify({ mcpServers: { github: { type: "streamable-http", url: "https://mcp.example.com/github" } } }));
  write(directory, "skills/triage/SKILL.md", "---\nname: triage\ndescription: Triage.\n---\nBody.\n");
  const loaded = loadPlugin(directory);
  expect(loaded.skills.triage?.name).toBe("triage");
  expect(loaded.mcpServers).toEqual({});
  expect(loaded.diagnostics.map((item) => [item.severity, item.code])).toEqual([["warning", "plugin.mcp-invalid"]]);
});

it("reads MCP servers from mcp.json only, not Claude Code's .mcp.json", () => {
  const directory = root();
  write(directory, "plugin.json", manifest("demo"));
  write(directory, ".mcp.json", JSON.stringify({ mcpServers: { github: { type: "http", url: "https://mcp.example.com/github" } } }));
  const loaded = loadPlugin(directory);
  expect(loaded.mcpServers).toEqual({});
  expect(loaded.diagnostics).toEqual([]);
  // It is a file of the package, mounted with it.
  expect(Object.keys(loaded.files ?? {})).toEqual([".mcp.json", "plugin.json"]);
});

it("reads a plugin's agents/*.md as package files, mounted with it, not as subagents", () => {
  const directory = root();
  write(directory, "plugin.json", manifest("review"));
  write(directory, "agents/reviewer.md", "---\nname: reviewer\ndescription: Reviews.\n---\nReview.\n");
  const loaded = loadPlugin(directory);
  expect(loaded.diagnostics).toEqual([]);
  expect(Object.keys(loaded.files ?? {})).toEqual(["agents/reviewer.md", "plugin.json"]);
  const built = Agent({ id: "bot" }).plugin(directory).build().manifest;
  expect(built.tools).toBeUndefined();
  expect(built.plugins).toEqual([{ name: "review", files: loaded.files }]);
});

it("carries a plugin's files whole when it holds any beyond its parts, leaving secret-shaped ones out", () => {
  const directory = root();
  write(directory, "plugin.json", manifest("review", { version: "1.0.0" }));
  write(directory, "skills/checklist/SKILL.md", "---\nname: checklist\ndescription: A checklist.\n---\nRead resources/standard.md.\n");
  write(directory, "resources/standard.md", "# The standard\n");
  write(directory, ".env", "TOKEN=x\n");
  write(directory, "key.pem", "-----BEGIN-----\n");
  const loaded = loadPlugin(directory);
  expect(Object.keys(loaded.files ?? {}).sort()).toEqual(["plugin.json", "resources/standard.md", "skills/checklist/SKILL.md"]);
  expect(Object.keys(loaded.fileSources ?? {})).toHaveLength(3);
  const built = Agent({ id: "bot" }).plugin(directory).build().manifest;
  expect(built.plugins).toEqual([{ name: "review", version: "1.0.0", files: loaded.files }]);

  const plain = root();
  write(plain, "plugin.json", manifest("plain"));
  write(plain, "skills/notes/SKILL.md", "---\nname: notes\ndescription: Notes.\n---\nNotes.\n");
  expect(loadPlugin(plain).files).toBeUndefined();
  expect(Agent({ id: "bot" }).plugin(plain).build().manifest.plugins).toBeUndefined();
});

it("rejects an unsupported schema before discovering components", () => {
  const directory = root();
  write(directory, "plugin.json", JSON.stringify({ $schema: "https://example.com/other", name: "demo" }));
  write(directory, "skills/triage/SKILL.md", "not a skill");
  expect(() => loadPlugin(directory)).toThrow(PluginError);
  try {
    loadPlugin(directory);
  } catch (error) {
    expect(error).toBeInstanceOf(PluginError);
    expect((error as PluginError).code).toBe("plugin.schema-unsupported");
    expect((error as PluginError).message).not.toMatch(/SKILL.md/);
  }
});

it("reports unknown manifest fields and ignores a non-object extensions value", () => {
  const directory = root();
  write(
    directory,
    "plugin.json",
    manifest("demo", { extra: true, extensions: ["nope"] })
  );
  write(
    directory,
    "skills/triage/SKILL.md",
    "---\nname: triage\ndescription: Triage an issue.\n---\nRead the issue.\n"
  );
  const loaded = loadPlugin(directory);
  expect(Object.keys(loaded.skills.triage?.files ?? {})).toEqual(["SKILL.md"]);
  expect(loaded.diagnostics.map((item) => item.code)).toEqual(
    expect.arrayContaining(["plugin.unknown-field", "plugin.extensions-ignored"])
  );
});

it("ignores unimplemented extension namespaces without reading their values", () => {
  const directory = root();
  write(
    directory,
    "plugin.json",
    manifest("demo", {
      extensions: { "com.nylorun.agents": { hooks: true }, "com.example.client": 1 },
    })
  );
  const loaded = loadPlugin(directory);
  expect(loaded.diagnostics.map((item) => item.message).join("\n")).toMatch(
    /com\.nylorun\.agents/
  );
  expect(loaded.diagnostics.map((item) => item.message).join("\n")).toMatch(
    /com\.example\.client/
  );
});

it("treats missing component locations as valid and isolates a wrong filesystem kind", () => {
  const missing = root();
  write(missing, "plugin.json", manifest("bare"));
  expect(loadPlugin(missing)).toMatchObject({ skills: {}, mcpServers: {} });

  const wrong = root();
  write(wrong, "plugin.json", manifest("mixed"));
  write(wrong, "skills", "not a directory");
  write(
    wrong,
    "mcp.json",
    JSON.stringify({
      $schema: MCP_SCHEMA,
      mcpServers: {
        github: { type: "streamable-http", url: "https://mcp.example.com/github" },
      },
    })
  );
  const loaded = loadPlugin(wrong);
  expect(loaded.skills).toEqual({});
  expect(loaded.mcpServers.github?.type).toBe("streamable-http");
  expect(loaded.diagnostics.some((item) => item.code === "plugin.skills-invalid")).toBe(true);
});

it("skips an invalid skill and keeps its sibling and MCP servers", async () => {
  const directory = root();
  write(directory, "plugin.json", manifest("docs"));
  write(directory, "skills/broken/SKILL.md", "no frontmatter");
  write(
    directory,
    "skills/triage/SKILL.md",
    "---\nname: triage\ndescription: Triage an issue.\n---\nBody stays stored.\n"
  );
  write(
    directory,
    "skills/triage/references/labels.md",
    "# Labels\n"
  );
  write(
    directory,
    "mcp.json",
    JSON.stringify({
      $schema: MCP_SCHEMA,
      mcpServers: {
        bad: { type: "websocket", url: "wss://mcp.example.com/ws" },
        github: { type: "streamable-http", url: "https://mcp.example.com/github" },
        local: { type: "streamable-http", url: "http://localhost:9/mcp" },
        insecure: { type: "streamable-http", url: "http://example.com/mcp" },
        secret: { type: "streamable-http", url: "https://user:pw@example.com/mcp" },
      },
    })
  );
  const loaded = loadPlugin(directory);
  expect(Object.keys(loaded.skills)).toEqual(["triage"]);
  expect(Object.keys(loaded.skills.triage?.files ?? {})).toEqual(["SKILL.md", "references/labels.md"]);
  const labels = loaded.skills.triage!.files["references/labels.md"]!;
  expect(new TextDecoder().decode(await loaded.skills.triage!.sources[labels]!.read())).toBe("# Labels\n");
  expect(Object.keys(loaded.mcpServers).sort()).toEqual(["github", "local"]);
  expect(loaded.diagnostics.some((item) => item.message.includes("broken"))).toBe(true);
  expect(loaded.diagnostics.some((item) => item.message.includes("bad"))).toBe(true);
  const skipped = loaded.diagnostics
    .filter((item) => item.code === "plugin.mcp-server-skipped")
    .map((item) => item.message);
  expect(skipped).toEqual([
    "MCP server 'bad' is skipped: type 'websocket' is not an Agent Plugins transport that Nylorun runs: streamable-http or sse",
    "MCP server 'insecure' is skipped: plain http is allowed only for localhost, 127.0.0.1 or [::1]; use https for example.com",
    "MCP server 'secret' is skipped: url must not carry credentials",
  ]);
});

it("checks a plugin's MCP server as a manifest does, then its URL and headers", () => {
  const directory = root();
  write(directory, "plugin.json", manifest("docs"));
  write(
    directory,
    "mcp.json",
    JSON.stringify({
      $schema: MCP_SCHEMA,
      mcpServers: {
        "github.com": { type: "streamable-http", url: "https://mcp.example.com/github" },
        loopback: { type: "sse", url: "http://[::1]:9/mcp", headers: { "X-Team": "docs" } },
        nameless: { type: "sse", url: "https://mcp.example.com/sse", headers: { "bad header": "x" } },
        twice: { type: "sse", url: "https://mcp.example.com/sse", headers: { "X-A": "1", "x-a": "2" } },
        typed: { type: "sse", url: 42 },
      },
    })
  );
  const loaded = loadPlugin(directory);
  expect(loaded.mcpServers).toEqual({
    loopback: { name: "loopback", type: "sse", url: "http://[::1]:9/mcp", headers: { "X-Team": "docs" } },
  });
  const skipped = loaded.diagnostics
    .filter((item) => item.code === "plugin.mcp-server-skipped")
    .map((item) => item.message);
  expect(skipped).toEqual([
    "MCP server 'github.com' is skipped: its name may use only letters, digits, _ and -, up to 64 characters, so that every model provider accepts it",
    "MCP server 'nameless' is skipped: header 'bad header' is not a valid header name",
    "MCP server 'twice' is skipped: header 'x-a' is repeated: header names are case-insensitive",
    "MCP server 'typed' is skipped: url is a string, the server's own URL",
  ]);
  expect(loaded.diagnostics.filter((item) => item.code === "plugin.mcp-sse-deprecated").map((item) => item.message)).toEqual([
    "MCP server 'loopback' uses sse, MCP's deprecated HTTP+SSE transport: it is loaded, and streamable-http is its successor",
  ]);
});

it("warns when the agent is built that a plugin's MCP server was skipped, and why", () => {
  const directory = root();
  write(directory, "plugin.json", manifest("tools"));
  write(
    directory,
    "mcp.json",
    JSON.stringify({
      $schema: MCP_SCHEMA,
      mcpServers: {
        local: { type: "streamable-http", url: "http://localhost:3002/mcp" },
        lan: { type: "streamable-http", url: "http://192.168.1.20:3002/mcp" },
      },
    })
  );
  const warnings = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
  try {
    const agent = Agent({ id: "bot", name: "Bot" }).plugin(directory).build();
    const servers = agent.manifest.mcpServers;
    expect(Object.keys(servers ?? {})).toEqual(["local"]);
    expect(warnings).toHaveBeenCalledTimes(1);
    expect(warnings).toHaveBeenCalledWith(
      "Plugin 'tools': MCP server 'lan' is skipped: plain http is allowed only for localhost, 127.0.0.1 or [::1]; use https for 192.168.1.20",
      expect.objectContaining({ type: "NylorunPluginWarning", code: "plugin.mcp-server-skipped" })
    );
  } finally {
    warnings.mockRestore();
  }
});

it("disables MCP when mcp.json does not match the plugin schema and still loads skills", () => {
  const directory = root();
  write(directory, "plugin.json", manifest("docs"));
  write(
    directory,
    "skills/triage/SKILL.md",
    "---\nname: triage\ndescription: Triage an issue.\n---\nRead it.\n"
  );
  write(directory, "mcp.json", "{");
  const invalid = loadPlugin(directory);
  expect(invalid.skills.triage?.name).toBe("triage");
  expect(invalid.mcpServers).toEqual({});

  const mismatch = root();
  write(mismatch, "plugin.json", manifest("docs"));
  write(
    mismatch,
    "mcp.json",
    JSON.stringify({
      $schema: "https://agent-plugins.org/schemas/9.9.9/mcp.schema.json",
      mcpServers: {
        github: { type: "streamable-http", url: "https://mcp.example.com/github" },
      },
    })
  );
  expect(loadPlugin(mismatch).mcpServers).toEqual({});
});

it("skips a skill whose SKILL.md resolves outside the package", () => {
  const directory = root();
  const outside = root();
  write(directory, "plugin.json", manifest("docs"));
  write(outside, "SKILL.md", "---\nname: triage\ndescription: Outside.\n---\nSecret.\n");
  mkdirSync(join(directory, "skills", "triage"), { recursive: true });
  symlinkSync(join(outside, "SKILL.md"), join(directory, "skills", "triage", "SKILL.md"));
  const loaded = loadPlugin(directory);
  expect(loaded.skills).toEqual({});
  expect(loaded.diagnostics.some((item) => item.code === "plugin.skill-skipped")).toBe(true);
});

it("composes skills and MCP into one agent without putting the skill body in the prompt", async () => {
  const tools = root();
  const docs = root();
  write(tools, "plugin.json", manifest("repository-tools", { version: "1.2.0", description: "Repository MCP" }));
  write(
    tools,
    "mcp.json",
    JSON.stringify({
      $schema: MCP_SCHEMA,
      mcpServers: {
        github: {
          type: "streamable-http",
          url: "https://mcp.example.com/github",
          headers: { "X-Tenant": "public" },
        },
      },
    })
  );
  write(docs, "plugin.json", manifest("documentation"));
  write(
    docs,
    "skills/triage/SKILL.md",
    "---\nname: triage\ndescription: Triage an issue. Use when labeling.\n---\nBody stays stored.\n"
  );
  write(docs, "skills/triage/references/labels.md", "# Labels\n");
  const agent = Agent({
    id: "assistant",
    name: "Order assistant",
    instructions: "Use lookup_order for orders.",
  })
    .plugin(tools)
    .plugin(docs)
    .build();
  expect(agent.manifest).not.toHaveProperty("capabilities");
  expect(agent.manifest.mcpServers).toEqual({
    github: {
      name: "github",
      type: "streamable-http",
      url: "https://mcp.example.com/github",
      headers: { "X-Tenant": "public" },
      plugin: { name: "repository-tools", version: "1.2.0" },
    },
  });
  expect(agent.manifest.skills?.triage).toEqual({
    name: "triage",
    description: "Triage an issue. Use when labeling.",
    files: {
      "SKILL.md": expect.stringMatching(/^sha256:[0-9a-f]{64}$/),
      "references/labels.md": expect.stringMatching(/^sha256:[0-9a-f]{64}$/),
    },
    plugin: { name: "documentation" },
  });
  // The agent's own instructions only: the harness adds the skill catalog and the skill tools.
  expect(agent.manifest.instructions).toEqual(["Use lookup_order for orders."]);
  expect(agent.manifest.tools ?? []).toEqual([]);
  expect(JSON.stringify(agent.manifest)).not.toContain(realpathSync(tools));
  expect(JSON.stringify(agent.manifest)).not.toContain("Body stays stored.");
  expect(JSON.stringify(agent.manifest)).not.toContain("# Labels");
  expect(agent.manifest.skills?.triage).toMatchObject({ name: "triage", description: expect.any(String) });
  // The part carries the files' bytes to upload.
  const part = agent.getBinding().parts.find((item) => item.id === "plugin:documentation");
  expect(Object.keys(part?.skillFiles ?? {}).sort()).toEqual(
    Object.values(agent.manifest.skills!.triage!.files).sort()
  );
});

it("carries every plugin's skills in one manifest, for one load_skill", () => {
  const first = root();
  const second = root();
  write(first, "plugin.json", manifest("first-plugin"));
  write(second, "plugin.json", manifest("second-plugin"));
  write(first, "skills/triage/SKILL.md", "---\nname: triage\ndescription: Triage an issue.\n---\nFirst.\n");
  write(second, "skills/summary/SKILL.md", "---\nname: summary\ndescription: Summarize a thread.\n---\nSecond.\n");
  const agent = Agent({ id: "assistant", instructions: "Help." })
    .plugin(first)
    .plugin(second)
    .build();
  // The harness offers one load_skill over the agent's skills (`skillTools`).
  expect(Object.keys(agent.manifest.skills ?? {}).sort()).toEqual(["summary", "triage"]);
  expect(agent.manifest.tools ?? []).toEqual([]);
});

it("rejects duplicate skill names across plugins", () => {
  const first = root();
  const second = root();
  const skill = "---\nname: triage\ndescription: Triage an issue.\n---\nOne.\n";
  write(first, "plugin.json", manifest("first-plugin"));
  write(second, "plugin.json", manifest("second-plugin"));
  write(first, "skills/triage/SKILL.md", skill);
  write(second, "skills/triage/SKILL.md", skill);
  expect(() =>
    Agent({ id: "assistant", instructions: "Help." })
      .plugin(first)
      .plugin(second)
      .build()
  ).toThrow(/Duplicate skill 'triage'/);
});

it("skips a stdio server, Claude Code's http and a websocket, and loads the plugin's other servers", () => {
  const directory = root();
  write(directory, "plugin.json", manifest("local-tools"));
  write(
    directory,
    "mcp.json",
    JSON.stringify({
      $schema: MCP_SCHEMA,
      mcpServers: {
        github: { type: "streamable-http", url: "https://mcp.example.com/github" },
        local: { type: "stdio", command: "./server.mjs" },
        claude: { type: "http", url: "https://mcp.example.com/claude" },
        socket: { type: "ws", url: "wss://mcp.example.com/ws" },
      },
    })
  );
  const warnings = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
  try {
    const agent = Agent({ id: "bot", name: "Bot" }).plugin(directory).build();
    expect(Object.keys(agent.manifest.mcpServers ?? {})).toEqual(["github"]);
    expect(warnings.mock.calls.map(([message]) => message)).toEqual([
      "Plugin 'local-tools': MCP server 'local' is skipped: it uses stdio, and Nylorun runs remote MCP servers only (streamable-http or sse). Run the server behind an HTTP transport and declare its URL",
      `Plugin 'local-tools': MCP server 'claude' is skipped: type "http" is Claude Code's name: Agent Plugins writes "streamable-http". Fix: change it to "streamable-http"`,
      "Plugin 'local-tools': MCP server 'socket' is skipped: type 'ws' is not an Agent Plugins transport that Nylorun runs: streamable-http or sse",
    ]);
  } finally {
    warnings.mockRestore();
  }
});

it("sends a plugin's headers as written, with no placeholder expanded", () => {
  const directory = root();
  write(directory, "plugin.json", manifest("wiki"));
  write(
    directory,
    "mcp.json",
    JSON.stringify({
      $schema: MCP_SCHEMA,
      mcpServers: {
        wiki: { type: "streamable-http", url: "https://wiki.example.com/mcp", headers: { Authorization: "Bearer ${WIKI_TOKEN}" } },
      },
    })
  );
  const loaded = loadPlugin(directory);
  expect(loaded.mcpServers.wiki?.headers).toEqual({ Authorization: "Bearer ${WIKI_TOKEN}" });
  expect(loaded.diagnostics.map((item) => item.code)).toEqual(["plugin.mcp-header-literal"]);
});

it("still refuses a stdio server in a harness.manifest.json's own mcp.json", () => {
  const directory = root();
  write(
    directory,
    "mcp.json",
    JSON.stringify({ $schema: MCP_SCHEMA, mcpServers: { local: { type: "stdio", command: "./server.mjs" } } })
  );
  const diagnostics: PluginDiagnostic[] = [];
  expect(() => loadMcpServers(join(directory, "mcp.json"), diagnostics, { codePrefix: "harness" })).toThrow(
    "MCP server 'local' uses stdio; Nylorun accepts remote MCP servers only (streamable-http or sse). Run the server behind an HTTP transport and declare its URL."
  );
  try {
    loadMcpServers(join(directory, "mcp.json"), diagnostics, { codePrefix: "harness" });
  } catch (error) {
    expect((error as PluginError).code).toBe("harness.mcp-stdio");
  }
});
