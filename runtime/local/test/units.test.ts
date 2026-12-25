import { describe, expect, it } from "vitest";
import { agentFolders, loadAgent } from "../src/agent.js";
import { networkOf } from "../src/computer.js";
import { fillHeaders } from "../src/mcp.js";
import { modelOf } from "../src/model.js";
import { folderOf } from "./fixtures.js";

const AGENT = "---\nname: helper\ndescription: Helps\n---\nHelp.\n";

describe("an agent folder", () => {
  it("gets a computer without environment.json, and keeps its MCP headers unfilled", async () => {
    const agent = await loadAgent(folderOf({ "AGENT.md": AGENT, "mcp.json": JSON.stringify({ mcpServers: { a: { type: "streamable-http", url: "https://a.example/mcp", headers: { Authorization: "Bearer ${A_KEY}" } } } }) }));
    expect(agent.environment).toEqual({});
    expect(agent.manifest.engine?.sandbox).not.toEqual([]);
    expect(agent.headers).toEqual({ "https://a.example/mcp": { Authorization: "Bearer ${A_KEY}" } });
  });
  it("names each problem by file", async () => {
    await expect(loadAgent(folderOf({ "AGENT.md": AGENT, "environment.json": '{"imagee":"x"}' }))).rejects.toThrow(/environment\.json.*imagee/s);
  });
  it("is found as the project, in agents/ or right in it", () => {
    expect([...agentFolders(folderOf({ "agents/a/AGENT.md": AGENT, "b/AGENT.md": AGENT })).keys()]).toEqual(["a"]);
    expect([...agentFolders(folderOf({ "b/AGENT.md": AGENT })).keys()]).toEqual(["b"]);
    expect(agentFolders(folderOf({ "AGENT.md": AGENT })).size).toBe(1);
  });
});

describe("the computer's network", () => {
  const allowed = (rules: { destination: unknown }[]) => rules.map(({ destination }) => destination);
  it("reaches nothing without environment.json's network", () => {
    expect(networkOf(undefined, [])).toMatchObject({ defaultEgress: "deny", defaultIngress: "deny", rules: [] });
  });
  it("reaches the listed hosts, and only the named ports of this computer", () => {
    const { rules } = networkOf({ access: "limited", allowedHosts: ["a.example", "*.b.example"] }, [3000]);
    expect(allowed(rules)).toEqual([{ kind: "domain", domain: "a.example" }, { kind: "domainSuffix", suffix: "b.example" }, { kind: "group", group: "host" }]);
    expect(rules.at(-1)).toMatchObject({ ports: [{ start: 3000, end: 3000 }] });
  });
  it("open is the public internet, never this computer or its network", () => {
    expect(allowed(networkOf({ access: "open" }, []).rules)).toEqual([{ kind: "group", group: "public" }]);
  });
});

describe("keys", () => {
  it("fill a header, and a missing one is named", () => {
    expect(fillHeaders({ Authorization: "Bearer ${A}" }, { A: "1" })).toEqual({ authorization: "Bearer 1" });
    expect(() => fillHeaders({ Authorization: "Bearer ${A}" }, {})).toThrow("No key A");
  });
  it("name the variable a model's provider needs", () => {
    expect(() => modelOf("openai/gpt-5", {})).toThrow("OPENAI_API_KEY");
    expect(() => modelOf("gpt-5", {})).toThrow("<provider>/<model>");
    expect(modelOf("openai/gpt-5", { OPENAI_API_KEY: "k" })).toMatchObject({ provider: "openai", credential: { key: "k" } });
  });
});
