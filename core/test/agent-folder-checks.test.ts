/**
 * The checks that make `check` the whole verdict that needs no Runtime: JSON Schemas, cron and
 * time zones, the sections against each other and the runtime's kind, approval, secrets as
 * warnings, the compiler's own wording, CRLF, natural order and `$schema`.
 */
import { describe, expect, it } from "vitest";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { cronScheduleIssue, isTimeZone, sectionGapsAt } from "../src/define.js";
import { compileAgentFolder, folderTextPaths, type AgentFolderDiagnostic, type AgentFolderEntry } from "../src/folder/index.js";

const encoder = new TextEncoder();

function compile(files: Record<string, string>) {
  const entries: AgentFolderEntry[] = [];
  const bytes = new Map<string, Uint8Array>();
  for (const [path, content] of Object.entries(files)) {
    const data = encoder.encode(content);
    entries.push({ path, size: data.byteLength, sha256: bytesToHex(sha256(data)) });
    bytes.set(path, data);
  }
  return compileAgentFolder({ entries, files: new Map(folderTextPaths(entries).map((path) => [path, bytes.get(path)!])) });
}

const errors = (diagnostics: readonly AgentFolderDiagnostic[]) => diagnostics.filter((item) => item.severity === "error");
const warnings = (diagnostics: readonly AgentFolderDiagnostic[]) => diagnostics.filter((item) => item.severity === "warning");

const AGENT = "---\nname: shop\ndescription: Looks up orders.\n---\nLook up the order the user names.\n";
/** The agent with `schema` as its output schema, in `order.schema.json` beside AGENT.md. */
const withSchema = (schema: unknown) => ({
  "AGENT.md": "---\nname: shop\ndescription: Looks up orders.\noutputSchema: ./order.schema.json\n---\nLook up the order the user names.\n",
  "order.schema.json": typeof schema === "string" ? schema : JSON.stringify(schema, null, 2),
});
/** A token-shaped string, built so the source holds none. */
const fakeToken = (prefix: string) => `${prefix}${"a1B2c3D4e5".repeat(4)}`;

describe("agent folders: JSON Schemas are checked as JSON Schema and as the engine reads them", () => {
  it("refuses a type that is not a JSON Schema type, at its line and column, with a did-you-mean", () => {
    const result = compile(withSchema(`{\n  "type": "objekt",\n  "properties": { "id": { "type": "string" } }\n}\n`));
    expect(result.manifest).toBeUndefined();
    expect(errors(result.diagnostics)).toEqual([
      expect.objectContaining({
        code: "json_schema_invalid",
        file: "order.schema.json",
        line: 2,
        column: 11,
        pointer: "/harness/outputSchema/type",
        message: "type \"objekt\" is not a JSON Schema type. Did you mean 'object'? The types are null, boolean, object, array, number, string and integer",
      }),
    ]);
  });

  it("checks an outputSchema in AGENT.md's frontmatter, and nested schemas everywhere", () => {
    const result = compile({
      "AGENT.md": "---\nname: shop\ndescription: Orders.\noutputSchema:\n  type: object\n  properties:\n    total: { type: numbr }\n---\nAnswer.\n",
    });
    expect(errors(result.diagnostics)).toEqual([
      expect.objectContaining({ code: "json_schema_invalid", file: "AGENT.md", line: 7, column: 20, message: expect.stringContaining("Did you mean 'number'?") }),
    ]);
  });

  it("names every shape problem in a schema file in one pass", () => {
    const schema = `{
  "type": "object",
  "properties": {
    "lines": { "type": "array", "items": { "type": "strin" } },
    "note": { "anyOf": [{ "type": "string" }, { "type": "nul" }] },
    "meta": { "type": "object", "additionalProperties": { "type": "texte" } },
    "tags": { "type": "object", "properties": [] },
    "ref": { "$ref": "#/$defs/missing" }
  },
  "required": "lines",
  "$defs": { "money": { "type": "number", "minimum": "0" } }
}`;
    const result = compile({
      "AGENT.md": "---\nname: shop\ndescription: Orders.\noutputSchema: /schemas/order.json\n---\nAnswer.\n",
      "schemas/order.json": schema,
    });
    const found = errors(result.diagnostics).map((item) => [item.file, item.line, item.code]);
    expect(found).toEqual([
      ["schemas/order.json", 4, "json_schema_invalid"],
      ["schemas/order.json", 5, "json_schema_invalid"],
      ["schemas/order.json", 6, "json_schema_invalid"],
      ["schemas/order.json", 7, "json_schema_invalid"],
      ["schemas/order.json", 8, "json_schema_invalid"],
      ["schemas/order.json", 10, "json_schema_invalid"],
      ["schemas/order.json", 11, "json_schema_invalid"],
    ]);
    expect(errors(result.diagnostics).find((item) => item.line === 10)!.message).toContain("required is a list of property names");
    expect(errors(result.diagnostics).find((item) => item.line === 7)!.message).toContain("properties is a map of property names to schemas");
  });

  it("refuses required entries that are not names, and what the engine cannot use", () => {
    const run = (schema: unknown) => errors(compile(withSchema(schema)).diagnostics).map((item) => item.message);
    expect(run({ type: "object", required: [1] })[0]).toContain("required lists property names, which are strings");
    expect(run({ type: "object", if: { type: "object" }, then: { required: ["a"] } })[0]).toContain("if is JSON Schema, but the engine cannot use it");
    expect(run({ type: "object", properties: { a: { $ref: "#/definitions/a" } }, definitions: { a: { type: "string" } } })[0]).toContain(
      "resolves a $ref to the schema itself (#) or to one of its $defs",
    );
    expect(run({ type: "object", properties: { a: { $ref: "https://example.com/a.json" } } })[0]).toContain("names another document");
    expect(run({ type: "object", properties: { a: { type: "string", pattern: "([" } } })[0]).toContain("is not a regular expression");
  });

  it("only warns on an unknown keyword close to a known one, and compiles", () => {
    const result = compile(withSchema({ type: "object", proprties: { id: { type: "string" } }, "x-note": 1 }));
    expect(errors(result.diagnostics)).toEqual([]);
    expect(result.manifest).toBeDefined();
    expect(warnings(result.diagnostics)).toEqual([
      expect.objectContaining({ code: "json_schema_keyword", file: "order.schema.json", message: expect.stringContaining("Did you mean 'properties'?") }),
    ]);
  });
});

describe("agent folders: approval is tool policy", () => {
  it("refuses approval in AGENT.md, mcp.json and an MCP tool's settings, naming tool policy", () => {
    const result = compile({
      "AGENT.md": "---\nname: shop\ndescription: Orders.\napproval: always\nmcpServers:\n  github:\n    tools:\n      issue_write: { approval: always }\n---\nGo.\n",
      "mcp.json": JSON.stringify({ mcpServers: { github: { type: "streamable-http", url: "https://api.githubcopilot.com/mcp/", approval: "always" } } }, null, 2),
    });
    const refused = errors(result.diagnostics);
    expect(refused.map((item) => [item.code, item.file, item.line])).toEqual([
      ["approval_removed", "AGENT.md", 4],
      ["approval_removed", "AGENT.md", 8],
      ["approval_removed", "mcp.json", 6],
    ]);
    for (const item of refused) expect(item.message).toContain("tool-policy.json");
  });
});

describe("agent folders: triggers' cron and time zones", () => {
  const trigger = (front: string) => compile({ "AGENT.md": AGENT, "triggers/nightly.md": `---\n${front}session: new\n---\nWrite the nightly report.\n` });

  it("refuses a cron the Runtime would refuse, at the schedule's line", () => {
    const result = trigger('schedule: "0 25 * * *"\n');
    expect(errors(result.diagnostics)).toEqual([
      expect.objectContaining({ code: "schedule_invalid", file: "triggers/nightly.md", line: 2, column: 11, message: 'schedule "0 25 * * *": the hour is 0-23, and 25 is not' }),
    ]);
    expect(errors(trigger('schedule: "0 9 * * MONDAY"\n').diagnostics)[0]!.message).toContain("Did you mean MON?");
    expect(errors(trigger('schedule: "0 0 31 2 *"\n').diagnostics)[0]!.message).toContain("never runs");
  });

  it("refuses a time zone that is not an IANA name, with a did-you-mean", () => {
    const result = trigger('schedule: "0 2 * * *"\ntimezone: Asia/Kolkatta\n');
    expect(errors(result.diagnostics)).toEqual([
      expect.objectContaining({ code: "timezone_invalid", file: "triggers/nightly.md", line: 3, column: 11, message: expect.stringContaining("Did you mean 'Asia/Kolkata'?") }),
    ]);
  });

  it("checks triggers declared in runtime.json too", () => {
    const result = compile({
      "AGENT.md": AGENT,
      "runtime.json": `{\n  "kind": "none",\n  "triggers": {\n    "hourly": { "schedule": "60 * * * *", "timezone": "Mars/Base", "session": "new", "prompt": "Go." }\n  }\n}\n`,
    });
    expect(errors(result.diagnostics).map((item) => [item.code, item.file, item.line])).toEqual([
      ["schedule_invalid", "runtime.json", 4],
      ["timezone_invalid", "runtime.json", 4],
    ]);
  });

  it("reads five-field crons as the Runtime does", () => {
    for (const valid of ["0 2 * * *", "*/15 9-17 * * MON-FRI", "0 9 * * mon,wed", "0 0 L * *", "0 9 * * 1#2", "0 9 * * 5L", "0 0 1 JAN-MAR/2 *", "0 0 ? * 7", "5/10 * * * *"])
      expect(cronScheduleIssue(valid), valid).toBeUndefined();
    for (const invalid of ["* * * *", "60 * * * *", "0 0 0 * *", "0 0 * 13 *", "0 0 * * 8", "5-1 * * * *", "*/0 * * * *", "1,,2 * * * *", "0 0 15W * *", "0 0 * * L", "0 0 * * 0#6", "@daily"])
      expect(cronScheduleIssue(invalid), invalid).toBeDefined();
    expect(isTimeZone("Asia/Kolkata")).toBe(true);
    expect(isTimeZone("Mars/Base")).toBe(false);
  });
});

describe("agent folders: the runtime's kind and the save checks, with positions", () => {
  it("refuses files/ when the runtime has no disk, at the files/ entry", () => {
    const result = compile({ "AGENT.md": AGENT, "files/data.csv": "a,b\n" });
    expect(errors(result.diagnostics)).toEqual([
      expect.objectContaining({ code: "runtime_kind", file: "files/data.csv", pointer: "/runtime/files", message: expect.stringContaining('add runtime.json with "kind": "pod"') }),
    ]);
    const none = compile({ "AGENT.md": AGENT, "files/data.csv": "a,b\n", "runtime.json": '{ "kind": "none" }' });
    expect(errors(none.diagnostics)[0]).toMatchObject({ code: "runtime_kind", file: "files/data.csv", message: expect.stringContaining('set "kind": "pod" in runtime.json') });
  });

  it("refuses a sandbox field on kind none, at its key", () => {
    const result = compile({ "AGENT.md": AGENT, "runtime.json": '{\n  "kind": "none",\n  "network": { "allowedHosts": ["api.example.com"] }\n}\n' });
    expect(errors(result.diagnostics)).toEqual([expect.objectContaining({ code: "runtime_kind", file: "runtime.json", line: 3, column: 3, pointer: "/runtime/network" })]);
  });

  it("refuses skills with no sandbox, at the skill or at runtime.json's kind", () => {
    const skill = { "skills/brief/SKILL.md": "---\nname: brief\ndescription: Write a brief.\n---\nWrite it.\n" };
    const bare = compile({ "AGENT.md": AGENT, ...skill });
    expect(errors(bare.diagnostics)).toEqual([
      expect.objectContaining({
        code: "manifest_inconsistent",
        file: "skills/brief/SKILL.md",
        pointer: "/harness/skills",
        message: expect.stringContaining('harness.skills needs a sandbox; the manifest has no runtime section, so an Agent made from it has none. Fix: add runtime.json with "kind": "pod"'),
      }),
    ]);
    const none = compile({ "AGENT.md": AGENT, ...skill, "runtime.json": '{\n  "kind": "none"\n}\n' });
    expect(errors(none.diagnostics)).toEqual([expect.objectContaining({ code: "manifest_inconsistent", file: "runtime.json", line: 2, column: 11 })]);
    expect(errors(compile({ "AGENT.md": AGENT, ...skill, "runtime.json": '{ "kind": "pod" }' }).diagnostics)).toEqual([]);
  });

  it("refuses kind virtual, which was removed, at runtime.json's kind and nowhere else", () => {
    const skill = { "skills/brief/SKILL.md": "---\nname: brief\ndescription: Write a brief.\n---\nWrite it.\n" };
    const result = compile({ "AGENT.md": AGENT, ...skill, "runtime.json": '{\n  "kind": "virtual"\n}\n' });
    expect(errors(result.diagnostics)).toEqual([
      expect.objectContaining({
        code: "virtual_sandbox_removed",
        file: "runtime.json",
        line: 2,
        column: 11,
        pointer: "/runtime/kind",
        message: expect.stringContaining('"kind" "virtual" was removed. Set it to "pod" for an agent with a sandbox, or to "none" for one without.'),
      }),
    ]);
    expect(result.manifest).toBeUndefined();
  });

  it("refuses a custom harness off a pod, at AGENT.md's harness", () => {
    const result = compile({ "AGENT.md": "---\nname: shop\ndescription: Orders.\nharness: workflow\n---\nGo.\n" });
    expect(errors(result.diagnostics)).toEqual([
      expect.objectContaining({
        code: "manifest_inconsistent",
        file: "AGENT.md",
        line: 4,
        column: 10,
        pointer: "/harness/id",
        message: expect.stringContaining('harness.id "workflow" needs runtime.kind "pod"; the manifest has no runtime section. Fix: add runtime.json'),
      }),
    ]);
    const imageless = compile({ "AGENT.md": "---\nname: shop\ndescription: Orders.\nharness: acme-loop\n---\nGo.\n", "runtime.json": '{ "kind": "pod" }' });
    expect(errors(imageless.diagnostics)[0]!.message).toContain('needs runtime.image: a custom harness runs from its pod\'s image. Fix: add "image" to runtime.json');
  });

  it("points a credential bound to another URL at the header that names it", () => {
    const result = compile({
      "AGENT.md": AGENT,
      "mcp.json": `{\n  "mcpServers": {\n    "github": {\n      "type": "streamable-http",\n      "url": "https://api.githubcopilot.com/mcp/",\n      "headers": { "Authorization": "Bearer \${GITHUB_TOKEN}" }\n    }\n  }\n}\n`,
      "runtime.json": JSON.stringify({ kind: "none", secrets: { GITHUB_TOKEN: { type: "bearer", url: "https://api.github.com/" } } }),
    });
    expect(errors(result.diagnostics)).toEqual([
      expect.objectContaining({ code: "manifest_inconsistent", file: "mcp.json", line: 6, column: 37, pointer: "/harness/mcpServers/github/credential" }),
    ]);
  });

  it("compiles a slot's toolPrefix into the manifest's slot, with no via (secret-routing)", () => {
    const result = compile({
      "AGENT.md": AGENT,
      "mcp.json": `{\n  "mcpServers": {\n    "web": {\n      "type": "streamable-http",\n      "url": "https://mcp.parallel.ai/mcp",\n      "headers": { "x-litellm-api-key": "\${WEB_KEY}" }\n    }\n  }\n}\n`,
      "runtime.json": JSON.stringify({
        $schema: "https://docs.nylorun.com/schemas/agent-folder/v1/runtime.1.json",
        kind: "none",
        secrets: { WEB_KEY: { type: "headers", url: "https://mcp.parallel.ai/mcp", toolPrefix: "web-", required: true } },
      }),
    });
    expect(errors(result.diagnostics)).toEqual([]);
    expect(result.diagnostics.filter((item) => item.code === "schema_url")).toEqual([]);
    expect(result.manifest?.runtime?.secrets?.WEB_KEY).toEqual({ type: "headers", url: "https://mcp.parallel.ai/mcp", toolPrefix: "web-", required: true });
    const bad = compile({ "AGENT.md": AGENT, "runtime.json": JSON.stringify({ kind: "none", secrets: { K: { type: "bearer", url: "https://x.test/mcp", toolPrefix: "has space" } } }) });
    expect(errors(bad.diagnostics)).not.toEqual([]);
  });

  it("gives each gap the manifest path it is about", () => {
    const gaps = sectionGapsAt({
      harness: { mcpServers: { gh: { name: "gh", type: "streamable-http", url: "https://x.example/mcp", credential: "NOPE" } } },
      runtime: { kind: "none" },
    });
    expect(gaps).toEqual([{ path: ["harness", "mcpServers", "gh", "credential"], message: 'harness.mcpServers.gh.credential "NOPE" is not a secret slot in runtime.secrets' }]);
  });
});

describe("agent folders: secrets warn, and the folder still compiles", () => {
  const server = (headers: Record<string, string>) =>
    compile({ "AGENT.md": AGENT, "mcp.json": JSON.stringify({ mcpServers: { github: { type: "streamable-http", url: "https://api.githubcopilot.com/mcp/", headers } } }, null, 2) });

  it("warns on a literal token in an Authorization header, and compiles it as written", () => {
    const token = fakeToken("ghp_");
    const result = server({ Authorization: `Bearer ${token}` });
    expect(errors(result.diagnostics)).toEqual([]);
    expect(warnings(result.diagnostics)).toEqual([
      expect.objectContaining({ code: "secret_literal", file: "mcp.json", line: 7, column: 26, message: expect.stringContaining("looks like a GitHub token (ghp_…)") }),
    ]);
    const [warning] = warnings(result.diagnostics);
    expect(warning!.message).toContain("readable by anyone with agents:read");
    expect(warning!.message).toContain('"Bearer ${NAME}"');
    expect((result.manifest!.harness as { mcpServers: Record<string, { headers: object }> }).mcpServers.github.headers).toEqual({ Authorization: `Bearer ${token}` });
  });

  it("warns on any literal authentication header, and on token shapes in any header", () => {
    expect(warnings(server({ "X-Api-Key": "hunter2" }).diagnostics)[0]).toMatchObject({ code: "secret_literal", message: expect.stringContaining('a literal value, not a ${NAME} slot') });
    expect(warnings(server({ "Cookie": "session=abc" }).diagnostics)[0]).toMatchObject({ code: "secret_literal", message: expect.stringContaining('write "${NAME}"') });
    expect(warnings(server({ "X-Linear-Token": "abc" }).diagnostics)[0]).toMatchObject({ code: "secret_literal" });
    expect(warnings(server({ "X-Extra": `${fakeToken("sk-")}` }).diagnostics)[0]).toMatchObject({ message: expect.stringContaining("an API key (sk-…)") });
    expect(warnings(server({ "X-Extra": `${fakeToken("xoxb-")}` }).diagnostics)[0]).toMatchObject({ message: expect.stringContaining("a Slack token") });
    expect(warnings(server({ "X-Extra": `eyJhbGciOi.${"eyJzdWIiOi"}.c2lnbmF0dXJl` }).diagnostics)[0]).toMatchObject({ message: expect.stringContaining("JSON Web Token") });
    expect(warnings(server({ "X-MCP-Readonly": "true", Authorization: "Bearer ${GITHUB_TOKEN}" }).diagnostics)).toEqual([]);
  });

  it("warns on .env and key files, and compiles", () => {
    const result = compile({ "AGENT.md": AGENT, ".env": "TOKEN=x", ".env.example": "TOKEN=", "deploy.pem": "x", "files/tls/server.key": "x", "runtime.json": '{ "kind": "pod" }' });
    expect(errors(result.diagnostics)).toEqual([]);
    expect(result.manifest).toBeDefined();
    expect(warnings(result.diagnostics).map((item) => [item.code, item.file])).toEqual([
      ["secret_file", ".env"],
      ["secret_file", ".env.example"],
      ["secret_file", "deploy.pem"],
    ]);
    expect(warnings(result.diagnostics)[0]!.message).toContain("readable by anyone with agents:read");
  });

  it("warns on a file that looks like a tool policy", () => {
    const result = compile({ "AGENT.md": AGENT, "tool-policy.json": "{}", "github.policy.json": "{}", "docs/policy.json": "{}" });
    expect(warnings(result.diagnostics).map((item) => [item.code, item.file])).toEqual([
      ["tool_policy_file", "github.policy.json"],
      ["tool_policy_file", "tool-policy.json"],
    ]);
    expect(warnings(result.diagnostics)[0]!.message).toContain("PUT /v1/tenant/tool-policy");
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ severity: "note", code: "file_not_compiled", file: "docs/policy.json" }));
  });
});

describe("agent folders: messages in the compiler's own words", () => {
  const raw = /Invalid input|Invalid option|Too small|Too big|expected .* received/;

  it("names a typo in memory at its key, not as an invalid harness", () => {
    const result = compile({ "AGENT.md": "---\nname: shop\ndescription: Orders.\nmemory:\n  acess: read_only\n---\nGo.\n" });
    expect(errors(result.diagnostics)).toEqual([
      expect.objectContaining({ code: "unknown_key", file: "AGENT.md", line: 5, column: 3, message: "Unknown key 'acess'. Did you mean 'access'?" }),
    ]);
  });

  it("says what a field takes, with a did-you-mean, and never zod's wording", () => {
    const kind = compile({ "AGENT.md": AGENT, "runtime.json": '{\n  "kind": "virtal"\n}' });
    expect(errors(kind.diagnostics)).toEqual([
      expect.objectContaining({ file: "runtime.json", line: 2, column: 11, message: 'kind is "pod" or "none", not "virtal"' }),
    ]);
    const access = compile({ "AGENT.md": "---\nname: shop\ndescription: Orders.\nmemory: { access: read }\n---\nGo.\n" });
    expect(errors(access.diagnostics)[0]!.message).toBe('memory.access is "read_write" or "read_only", not "read"');
    const session = compile({ "AGENT.md": AGENT, "triggers/daily.md": '---\nschedule: "0 9 * * *"\n---\nGo.\n' });
    expect(errors(session.diagnostics)).toEqual([
      expect.objectContaining({ file: "triggers/daily.md", message: 'session is required: a session id, or "new" for a new session each run' }),
    ]);
    const prompt = compile({ "AGENT.md": AGENT, "triggers/daily.md": '---\nschedule: "0 9 * * *"\nsession: new\n---\n\n' });
    expect(errors(prompt.diagnostics)).toEqual([expect.objectContaining({ code: "prompt_empty", file: "triggers/daily.md", line: 5, column: 1 })]);
    const slot = compile({ "AGENT.md": AGENT, "runtime.json": '{ "kind": "none", "secrets": { "A": { "type": "beerer" } } }' });
    expect(errors(slot.diagnostics)[0]!.message).toBe(
      'secrets.A.type is "environment_secret", "environment_variable", "bearer" or "headers", not "beerer". Did you mean \'bearer\'?',
    );
    // A typo'd key is named once, not also as a missing field.
    const typo = compile({ "AGENT.md": AGENT, "runtime.json": '{ "knd": "pod" }' });
    expect(errors(typo.diagnostics)).toEqual([expect.objectContaining({ code: "unknown_key", message: "Unknown key 'knd'. Did you mean 'kind'?" })]);
    for (const result of [kind, access, session, prompt, slot, typo]) for (const item of result.diagnostics) expect(item.message).not.toMatch(raw);
  });

  it("warns on a loop setting our harness does not read, and not for a custom harness", () => {
    const ours = compile({ "AGENT.md": "---\nname: shop\ndescription: Orders.\nloop: { maxTurns: 5 }\n---\nGo.\n" });
    expect(errors(ours.diagnostics)).toEqual([]);
    expect(warnings(ours.diagnostics)).toEqual([expect.objectContaining({ code: "loop_key", file: "AGENT.md", line: 4, message: expect.stringContaining("Unknown loop setting 'maxTurns'") })]);
    const custom = compile({ "AGENT.md": "---\nname: shop\ndescription: Orders.\nharness: acme-loop\nloop: { maxTurns: 5 }\n---\nGo.\n", "runtime.json": '{ "kind": "pod", "image": "ghcr.io/acme/loop@sha256:' + "a".repeat(64) + '" }' });
    expect(warnings(custom.diagnostics)).toEqual([]);
  });

  it("takes loop.plan, which offers the agent update_plan, as true or false", () => {
    const plan = compile({ "AGENT.md": "---\nname: shop\ndescription: Orders.\nloop: { plan: true }\n---\nGo.\n" });
    expect(plan.diagnostics).toEqual([]);
    expect(plan.manifest!.harness).toMatchObject({ loop: { plan: true } });
    const off = compile({ "AGENT.md": "---\nname: shop\ndescription: Orders.\nloop: { plan: false }\n---\nGo.\n" });
    expect(off.diagnostics).toEqual([]);
    const bad = compile({ "AGENT.md": "---\nname: shop\ndescription: Orders.\nloop: { plan: yes please }\n---\nGo.\n" });
    expect(errors(bad.diagnostics)).toEqual([expect.objectContaining({ code: "value_invalid", file: "AGENT.md", message: "loop.plan is true or false: true offers the agent update_plan" })]);
    const both = compile({ "AGENT.md": "---\nname: shop\ndescription: Orders.\nloop: { plan: true, connections: true }\n---\nGo.\n" });
    expect(both.diagnostics).toEqual([]);
    expect(both.manifest!.harness).toMatchObject({ loop: { plan: true, connections: true } });
    const badConnections = compile({ "AGENT.md": "---\nname: shop\ndescription: Orders.\nloop: { connections: 1 }\n---\nGo.\n" });
    expect(errors(badConnections.diagnostics)).toEqual([expect.objectContaining({ code: "value_invalid", message: "loop.connections is true or false: true offers the agent request_connection" })]);
    const typo = compile({ "AGENT.md": "---\nname: shop\ndescription: Orders.\nloop: { plans: true }\n---\nGo.\n" });
    expect(warnings(typo.diagnostics)).toEqual([expect.objectContaining({ code: "loop_key", message: expect.stringContaining("Did you mean 'plan'?") })]);
  });

  it("takes loop.compaction: threshold and keepTokens, and a role's over them", () => {
    const set = compile({
      "AGENT.md":
        "---\nname: shop\ndescription: Orders.\nloop:\n  compaction:\n    threshold: 40000\n    keepTokens: 15000\n    roles:\n      builder: { threshold: 120000 }\n---\nGo.\n",
    });
    expect(set.diagnostics).toEqual([]);
    expect(set.manifest!.harness).toMatchObject({
      loop: { compaction: { threshold: 40000, keepTokens: 15000, roles: { builder: { threshold: 120000 } } } },
    });
    const bad = compile({
      "AGENT.md":
        "---\nname: shop\ndescription: Orders.\nloop: { compaction: { threshold: -1, keep: 5, roles: { builder: { threshold: 1.5 } } } }\n---\nGo.\n",
    });
    expect(errors(bad.diagnostics).map((item) => item.message)).toEqual([
      "loop.compaction.threshold is a positive whole number of tokens",
      "Unknown compaction setting 'keep': loop.compaction takes threshold, keepTokens and roles",
      "loop.compaction.roles.builder.threshold is a positive whole number of tokens",
    ]);
    const notMap = compile({ "AGENT.md": "---\nname: shop\ndescription: Orders.\nloop: { compaction: 40000 }\n---\nGo.\n" });
    expect(errors(notMap.diagnostics)).toEqual([
      expect.objectContaining({ code: "value_invalid", message: "loop.compaction is a map of threshold and keepTokens, and roles" }),
    ]);
  });

  it("takes model as <provider>/<model> into harness.model, and refuses any other shape", () => {
    const named = compile({ "AGENT.md": "---\nname: shop\ndescription: Orders.\nmodel: anthropic/claude-sonnet-4-5\n---\nGo.\n" });
    expect(named.diagnostics).toEqual([]);
    expect(named.manifest!.harness).toMatchObject({ model: "anthropic/claude-sonnet-4-5" });
    // The model's id may hold a '/' of its own.
    const routed = compile({ "AGENT.md": "---\nname: shop\ndescription: Orders.\nmodel: openrouter/google/gemini-2.5-pro\n---\nGo.\n" });
    expect(routed.manifest!.harness).toMatchObject({ model: "openrouter/google/gemini-2.5-pro" });
    expect(compile({ "AGENT.md": AGENT }).manifest!.harness).not.toHaveProperty("model");
    for (const bad of ["claude-sonnet-4-5", "anthropic/", "/claude", "anthropic/claude sonnet", "an thropic/claude", "{ provider: anthropic }", "3"]) {
      const result = compile({ "AGENT.md": `---\nname: shop\ndescription: Orders.\nmodel: ${bad}\n---\nGo.\n` });
      expect(result.manifest, bad).toBeUndefined();
      expect(errors(result.diagnostics), bad).toEqual([
        expect.objectContaining({ code: "value_invalid", file: "AGENT.md", line: 4, message: expect.stringMatching(/^model is <provider>\/<model>, such as anthropic\/claude-sonnet-4-5/) }),
      ]);
    }
    const long = compile({ "AGENT.md": `---\nname: shop\ndescription: Orders.\nmodel: a/${"m".repeat(200)}\n---\nGo.\n` });
    expect(errors(long.diagnostics)).toHaveLength(1);
  });

  it("takes roles as a map of role names to <provider>/<model> into harness.roles, and refuses any other shape", () => {
    const named = compile({
      "AGENT.md": "---\nname: shop\ndescription: Orders.\nmodel: anthropic/claude-haiku-4-5\nroles:\n  builder: anthropic/claude-sonnet-4-5\n  deep-research: openrouter/google/gemini-2.5-pro\n---\nGo.\n",
    });
    expect(named.diagnostics).toEqual([]);
    expect(named.manifest!.harness).toMatchObject({
      model: "anthropic/claude-haiku-4-5",
      roles: { builder: "anthropic/claude-sonnet-4-5", "deep-research": "openrouter/google/gemini-2.5-pro" },
    });
    expect(compile({ "AGENT.md": AGENT }).manifest!.harness).not.toHaveProperty("roles");
    const notMap = compile({ "AGENT.md": "---\nname: shop\ndescription: Orders.\nroles: anthropic/claude\n---\nGo.\n" });
    expect(notMap.manifest).toBeUndefined();
    expect(errors(notMap.diagnostics)).toEqual([expect.objectContaining({ code: "value_invalid", file: "AGENT.md", message: expect.stringMatching(/^roles is a map/) })]);
    const badModel = compile({ "AGENT.md": "---\nname: shop\ndescription: Orders.\nroles: { builder: claude }\n---\nGo.\n" });
    expect(errors(badModel.diagnostics)).toEqual([expect.objectContaining({ code: "value_invalid", message: expect.stringMatching(/^roles\.builder is <provider>\/<model>/) })]);
    for (const role of ["Builder", "1st", "with_underscore", `a${"b".repeat(32)}`]) {
      const result = compile({ "AGENT.md": `---\nname: shop\ndescription: Orders.\nroles: { ${role}: anthropic/claude-sonnet-4-5 }\n---\nGo.\n` });
      expect(result.manifest, role).toBeUndefined();
      expect(errors(result.diagnostics), role).toEqual([expect.objectContaining({ code: "value_invalid", message: expect.stringContaining(`roles.${role}: a role is`) })]);
    }
  });

  it("refuses roles in an agent under agents/: it runs on the root agent's", () => {
    const result = compile({
      "AGENT.md": AGENT,
      "agents/helper/AGENT.md": "---\nname: helper\ndescription: Helps.\nroles: { builder: anthropic/claude-haiku-4-5 }\n---\nHelp.\n",
    });
    expect(errors(result.diagnostics)).toEqual([
      expect.objectContaining({ code: "nested_refused", file: "agents/helper/AGENT.md", message: expect.stringContaining("roles are the root agent's") }),
    ]);
  });

  it("keeps the model a subagent under agents/ names: it runs on it", () => {
    const result = compile({
      "AGENT.md": AGENT,
      "agents/helper/AGENT.md": "---\nname: helper\ndescription: Helps.\nmodel: anthropic/claude-haiku-4-5\n---\nHelp.\n",
    });
    expect(errors(result.diagnostics)).toEqual([]);
    const helper = (result.manifest?.harness.tools ?? []).find((tool) => tool.agent && tool.agent.id === "helper");
    expect(helper?.agent).toMatchObject({ model: "anthropic/claude-haiku-4-5" });
  });

  it("keeps a subagent file's provider/model, drops inherit and notes a Claude Code alias", () => {
    const AGENT = "---\nname: shop\ndescription: Looks up orders.\nformat: agent-folder/4\n---\nLook up the order the user names.\n";
    const named = compile({ "AGENT.md": AGENT, "agents/helper.md": "---\nname: helper\ndescription: Helps.\nmodel: openai/gpt-5.5\n---\nHelp.\n" });
    expect(errors(named.diagnostics)).toEqual([]);
    expect((named.manifest?.harness.tools ?? []).find((tool) => tool.agent)?.agent).toMatchObject({ model: "openai/gpt-5.5" });
    const inherit = compile({ "AGENT.md": AGENT, "agents/helper.md": "---\nname: helper\ndescription: Helps.\nmodel: inherit\n---\nHelp.\n" });
    expect(inherit.diagnostics).toEqual([]);
    expect((inherit.manifest?.harness.tools ?? []).find((tool) => tool.agent)?.agent).not.toHaveProperty("model");
    const alias = compile({ "AGENT.md": AGENT, "agents/helper.md": "---\nname: helper\ndescription: Helps.\nmodel: sonnet\n---\nHelp.\n" });
    expect(errors(alias.diagnostics)).toEqual([]);
    expect(alias.diagnostics).toEqual([expect.objectContaining({ code: "host_key", message: expect.stringContaining("anthropic/claude-sonnet-5-5") })]);
    expect((alias.manifest?.harness.tools ?? []).find((tool) => tool.agent)?.agent).not.toHaveProperty("model");
  });

  it("warns on an agent with no instructions, and compiles it", () => {
    const result = compile({ "AGENT.md": "---\nname: shop\ndescription: Orders.\n---\n\n" });
    expect(result.manifest).toBeDefined();
    expect(warnings(result.diagnostics)).toEqual([expect.objectContaining({ code: "instructions_empty", file: "AGENT.md", line: 5 })]);
    expect(warnings(compile({ "AGENT.md": "---\nname: shop\ndescription: Orders.\n---\n", "instructions/a.md": "Go.\n" }).diagnostics)).toEqual([]);
  });
});

describe("agent folders: line ends, order and $schema", () => {
  it("compiles CRLF frontmatter to the same manifest as LF, with the same positions", () => {
    const lf = { "AGENT.md": "---\nname: shop\ndescription: Orders.\nmemory: { access: read_only }\n---\nLook up orders.\n\nBe brief.\n", "triggers/daily.md": '---\nschedule: "0 9 * * *"\nsession: new\n---\nGo.\n' };
    const crlf = Object.fromEntries(Object.entries(lf).map(([path, text]) => [path, text.replace(/\n/g, "\r\n")]));
    const result = compile(crlf);
    expect(errors(result.diagnostics)).toEqual([]);
    expect(result.manifest).toEqual(compile(lf).manifest);
    const typo = compile({ "AGENT.md": "---\r\nname: shop\r\ndescription: Orders.\r\nharnes: nylorun\r\n---\r\nGo.\r\n" });
    expect(errors(typo.diagnostics)[0]).toMatchObject({ code: "unknown_key", line: 4, column: 1 });
  });

  it("orders instructions/ naturally: 2 before 10, and zero padding changes nothing", () => {
    const result = compile({ "AGENT.md": AGENT, "instructions/10-c.md": "Ten.", "instructions/2-b.md": "Two.", "instructions/1-a.md": "One.", "instructions/02-z.md": "Two, padded." });
    expect(result.manifest!.harness).toMatchObject({ instructions: ["Look up the order the user names.", "One.", "Two.", "Two, padded.", "Ten."] });
    const padded = compile({ "AGENT.md": AGENT, "instructions/01-a.md": "One.", "instructions/02-b.md": "Two.", "instructions/10-c.md": "Ten." });
    expect(padded.manifest!.harness).toMatchObject({ instructions: ["Look up the order the user names.", "One.", "Two.", "Ten."] });
  });

  it("accepts $schema in every JSON file, leaves it out of the manifest, and only warns on another kind's", () => {
    const result = compile({
      "AGENT.md": "---\nname: shop\ndescription: Looks up orders.\noutputSchema: ./t.schema.json\n---\nLook up the order the user names.\n",
      "runtime.json": '{ "$schema": "https://docs.nylorun.com/schemas/agent-folder/v1/runtime.json", "kind": "none" }',
      "t.schema.json": '{ "$schema": "https://json-schema.org/draft/2020-12/schema", "type": "object" }',
      "mcp.json": JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json", mcpServers: {} }),
    });
    expect(errors(result.diagnostics)).toEqual([]);
    expect(warnings(result.diagnostics)).toEqual([]);
    expect(result.manifest!.runtime).toEqual({ kind: "none" });
    // A JSON Schema's own $schema is its dialect, and stays.
    expect(result.manifest!.harness.outputSchema).toEqual({ $schema: "https://json-schema.org/draft/2020-12/schema", type: "object" });
    const threeFile = compile({ "AGENT.md": AGENT, "runtime.json": '{ "$schema": "https://docs.nylorun.com/schemas/runtime-manifest/v1.json", "kind": "none" }' });
    expect(warnings(threeFile.diagnostics)).toEqual([]);
    const misplaced = compile({ "AGENT.md": AGENT, "runtime.json": '{\n  "$schema": "https://docs.nylorun.com/schemas/agent-folder/v1/tool.json",\n  "kind": "none"\n}' });
    expect(errors(misplaced.diagnostics)).toEqual([]);
    expect(warnings(misplaced.diagnostics)).toEqual([
      expect.objectContaining({ code: "schema_url", file: "runtime.json", line: 2, message: expect.stringContaining("names the schema of a tool file (tools/<name>.json), and this is runtime.json") }),
    ]);
    const other = compile({ "AGENT.md": AGENT, "mcp.json": '{ "$schema": "https://example.com/mcp.json", "mcpServers": {} }' });
    expect(errors(other.diagnostics)).toEqual([]);
    expect(warnings(other.diagnostics)[0]).toMatchObject({ code: "schema_url", file: "mcp.json" });
  });
});
