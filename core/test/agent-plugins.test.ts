import { describe, expect, it } from "vitest";
import {
  AGENT_PLUGINS_MCP_SCHEMA,
  AGENT_PLUGINS_PLUGIN_SCHEMA,
  checkAgentPluginManifest,
  checkAgentPluginMcp,
  checkAgentPluginMcpServer,
  isAgentPluginName,
} from "../src/define.js";

/** Agent Plugins 1.0.0's rules, as both of Nylorun's readers of a plugin apply them. */

const codes = (issues: readonly { severity: string; code: string }[]) => issues.map((issue) => `${issue.severity}:${issue.code}`);

describe("plugin.json", () => {
  it("takes the 1.0.0 $schema and a name, and gives the plugin's identity", () => {
    expect(checkAgentPluginManifest({ $schema: AGENT_PLUGINS_PLUGIN_SCHEMA, name: "docs", version: "1.2.0", description: "Docs." })).toEqual({
      plugin: { name: "docs", version: "1.2.0", description: "Docs." },
      issues: [],
    });
  });

  it("rejects a plugin without $schema, with another one, or with a bad name or field", () => {
    const rejected = (value: unknown) => codes(checkAgentPluginManifest(value).issues).filter((code) => code.startsWith("error:"));
    expect(rejected([])).toEqual(["error:manifest-invalid"]);
    expect(rejected({ name: "docs" })).toEqual(["error:schema-missing"]);
    expect(rejected({ $schema: "https://agent-plugins.org/schemas/2.0.0/plugin.schema.json", name: "docs" })).toEqual(["error:schema-unsupported"]);
    expect(rejected({ $schema: AGENT_PLUGINS_PLUGIN_SCHEMA, name: "Docs" })).toEqual(["error:name-invalid"]);
    expect(rejected({ $schema: AGENT_PLUGINS_PLUGIN_SCHEMA, name: "docs", license: 1, keywords: [1], author: { name: "A", role: "x" } })).toEqual([
      "error:manifest-invalid",
      "error:manifest-invalid",
      "error:manifest-invalid",
    ]);
    expect(checkAgentPluginManifest({ name: "docs" }).plugin).toBeUndefined();
  });

  it("reports and ignores unknown fields and extensions", () => {
    const checked = checkAgentPluginManifest({
      $schema: AGENT_PLUGINS_PLUGIN_SCHEMA,
      name: "docs",
      displayName: "Docs",
      extensions: { "com.example.client": 1 },
    });
    expect(checked.plugin).toEqual({ name: "docs" });
    expect(codes(checked.issues)).toEqual(["warning:unknown-field", "info:extension-ignored"]);
    expect(codes(checkAgentPluginManifest({ $schema: AGENT_PLUGINS_PLUGIN_SCHEMA, name: "docs", extensions: [] }).issues)).toEqual(["warning:extensions-ignored"]);
  });

  it("names a plugin as §5.5 does", () => {
    for (const name of ["my-plugin", "acme.tools", "lint3r", "a", "a".repeat(64)]) expect(isAgentPluginName(name)).toBe(true);
    for (const name of ["My-Plugin", "-start", "end-", "has--double", "too.many..dots", "", "a".repeat(65), "a_b"]) expect(isAgentPluginName(name)).toBe(false);
  });
});

describe("mcp.json", () => {
  const mcp = (servers: unknown, schema: unknown = AGENT_PLUGINS_MCP_SCHEMA) => JSON.stringify({ $schema: schema, mcpServers: servers });

  it("disables the plugin's servers for a file that is not the 1.0.0 format", () => {
    for (const text of ["{", "[]", JSON.stringify({ mcpServers: {} }), mcp({}, "https://agent-plugins.org/schemas/2.0.0/mcp.schema.json"), mcp([]), JSON.stringify({ $schema: AGENT_PLUGINS_MCP_SCHEMA, mcpServers: {}, extra: 1 })]) {
      const checked = checkAgentPluginMcp(text);
      expect(checked.servers).toEqual({});
      expect(codes(checked.issues)).toEqual(["warning:mcp-invalid"]);
    }
    expect(checkAgentPluginMcp(mcp({}))).toEqual({ servers: {}, issues: [] });
  });

  it("skips each server that is invalid or not run, and loads the others", () => {
    const checked = checkAgentPluginMcp(
      mcp({
        local: { type: "stdio", command: "./server" },
        remote: { type: "streamable-http", url: "https://mcp.example.com/mcp" },
        events: { type: "sse", url: "http://127.0.0.1:9/sse" },
      }),
    );
    expect(checked.servers).toEqual({
      remote: { name: "remote", type: "streamable-http", url: "https://mcp.example.com/mcp" },
      events: { name: "events", type: "sse", url: "http://127.0.0.1:9/sse" },
    });
    expect(checked.issues.map((issue) => [issue.code, issue.path, issue.transport])).toEqual([
      ["mcp-server-skipped", ["mcpServers", "local", "type"], "stdio"],
      ["mcp-sse-deprecated", ["mcpServers", "events", "type"], undefined],
    ]);
  });

  it("checks a remote server's fields, URL and headers", () => {
    const reason = (value: unknown, name = "s") => checkAgentPluginMcpServer(name, value).issues[0]?.message.replace(`MCP server '${name}' is skipped: `, "");
    expect(reason(undefined)).toBe("a server is an object with its type");
    expect(reason({ url: "https://x.example.com" })).toBe("type is required: streamable-http or sse");
    expect(reason({ type: "http", url: "https://x.example.com" })).toMatch(/Agent Plugins writes "streamable-http"/);
    expect(reason({ type: "ws", url: "wss://x.example.com" })).toMatch(/^type 'ws' is not an Agent Plugins transport/);
    expect(reason({ type: "streamable-http", url: "https://x.example.com", command: "x" })).toBe("a streamable-http server takes only type, url and headers, not command");
    expect(reason({ type: "streamable-http", url: "https://x.example.com" }, "a.b")).toMatch(/^its name may use only letters/);
    expect(reason({ type: "streamable-http" })).toBe("url is required: the server's own URL");
    expect(reason({ type: "streamable-http", url: "http://example.com/mcp" })).toMatch(/^plain http is allowed only for localhost/);
    expect(reason({ type: "streamable-http", url: "https://u:p@example.com/mcp" })).toBe("url must not carry credentials");
    expect(reason({ type: "streamable-http", url: "https://example.com/mcp#x" })).toBe("url must not have a fragment");
    expect(reason({ type: "streamable-http", url: "https://example.com/mcp", headers: { "X-A": "1", "x-a": "2" } })).toBe("header 'x-a' is repeated: header names are case-insensitive");
    expect(reason({ type: "streamable-http", url: "https://example.com/mcp", headers: { "X-A": "a\nb" } })).toBe("header 'X-A' has a CR, LF or NUL in its value");
    expect(reason({ type: "streamable-http", url: "http://localhost:3000/mcp" })).toBeUndefined();
  });

  it("uses a header as written, ${…} and all", () => {
    const checked = checkAgentPluginMcpServer("wiki", { type: "streamable-http", url: "https://wiki.example.com/mcp", headers: { Authorization: "Bearer ${TOKEN}" } });
    expect(checked.server).toEqual({ name: "wiki", type: "streamable-http", url: "https://wiki.example.com/mcp", headers: { Authorization: "Bearer ${TOKEN}" } });
    expect(codes(checked.issues)).toEqual(["warning:mcp-header-literal"]);
  });
});
