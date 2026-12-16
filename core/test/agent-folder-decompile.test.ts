import { describe, expect, it } from "vitest";
import { z } from "zod";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { AgentManifestV8Schema, type AgentManifestV8 } from "../src/contracts.js";
import { Agent, DELEGATE_INPUT_SCHEMA } from "../src/define.js";
import { harnessSectionOf } from "../src/definition/sections.js";
import { hashManifest } from "../src/utils/hash.js";
import { compileAgentFolder, folderOfManifest, folderTextPaths, type AgentFolderEntry } from "../src/folder/index.js";

const encoder = new TextEncoder();
const hashOf = (content: string | Uint8Array) => `sha256:${bytesToHex(sha256(typeof content === "string" ? encoder.encode(content) : content))}`;

/** Compiles a folder of text or bytes, as the Runtime and the CLI hand it to the compiler. */
function compile(files: ReadonlyMap<string, string | Uint8Array>, name?: string) {
  const entries: AgentFolderEntry[] = [];
  const bytes = new Map<string, Uint8Array>();
  for (const [path, content] of files) {
    const data = typeof content === "string" ? encoder.encode(content) : content;
    entries.push({ path, size: data.byteLength, sha256: bytesToHex(sha256(data)) });
    bytes.set(path, data);
  }
  return compileAgentFolder({ entries, files: new Map(folderTextPaths(entries).map((path) => [path, bytes.get(path)!])), ...(name ? { name } : {}) });
}

const manifestHash = (manifest: AgentManifestV8) => hashManifest(manifest as never);

/** The folder of `manifest`, compiled back: it must give the same manifest hash, with no notes. */
function roundTrip(input: AgentManifestV8) {
  const manifest = AgentManifestV8Schema.parse(input);
  const folder = folderOfManifest(manifest);
  const compiled = compile(folder.files, manifest.name);
  expect(compiled.diagnostics.filter((item) => item.severity === "error")).toEqual([]);
  expect(folder.notes).toEqual([]);
  expect(folder.exact).toBe(true);
  expect(compiled.manifest).toEqual(manifest);
  expect(manifestHash(compiled.manifest!)).toBe(manifestHash(manifest));
  return folder;
}

const text = (folder: { files: ReadonlyMap<string, string | Uint8Array> }, path: string) => {
  const content = folder.files.get(path);
  return typeof content === "string" ? content : new TextDecoder().decode(content);
};

const TRIAGE: AgentManifestV8 = {
  manifestSchemaVersion: 8,
  name: "triage",
  description: "Reads a GitHub issue and proposes a label and a priority.",
  harness: {
    instructions: [
      "Triage the GitHub issue the user names as owner/repo#number. Read it, and its comments,\nwith the github tools.\n\nAnswer with one label (bug, feature, question or docs), a priority from p0 (urgent) to\np3, and one sentence on why. Change nothing on GitHub.",
    ],
    mcpServers: {
      github: {
        name: "github",
        type: "streamable-http",
        url: "https://api.githubcopilot.com/mcp/",
        headers: { "X-MCP-Toolsets": "issues", "X-MCP-Readonly": "true" },
        credential: "GITHUB_TOKEN",
      },
    },
  },
  runtime: {
    kind: "pod",
    network: { allowedHosts: [] },
    secrets: {
      GITHUB_TOKEN: {
        type: "bearer",
        url: "https://api.githubcopilot.com/mcp/",
        description: "A GitHub token that may read issues, for GitHub's MCP server",
      },
    },
  },
};

describe("folderOfManifest: the folder compiles back to the same manifest", () => {
  it("writes the triage agent as AGENT.md, mcp.json with Bearer ${GITHUB_TOKEN}, and runtime.json", () => {
    const folder = roundTrip(TRIAGE);
    expect([...folder.files.keys()]).toEqual(["AGENT.md", "mcp.json", "runtime.json"]);
    expect(text(folder, "AGENT.md")).toBe(
      `---\nname: triage\ndescription: Reads a GitHub issue and proposes a label and a priority.\n---\n${TRIAGE.harness.instructions![0]}\n`,
    );
    expect(JSON.parse(text(folder, "mcp.json"))).toEqual({
      mcpServers: {
        github: {
          type: "streamable-http",
          url: "https://api.githubcopilot.com/mcp/",
          headers: { "X-MCP-Toolsets": "issues", "X-MCP-Readonly": "true", Authorization: "Bearer ${GITHUB_TOKEN}" },
        },
      },
    });
    // The slot has a description the compiler would not derive, so runtime.json keeps it.
    expect(JSON.parse(text(folder, "runtime.json"))).toEqual(TRIAGE.runtime);
  });

  it("leaves out a slot the compiler derives identically, and runtime.json with it when nothing else is left", () => {
    const manifest: AgentManifestV8 = {
      ...TRIAGE,
      runtime: { kind: "none", secrets: { GITHUB_TOKEN: { type: "bearer", url: "https://api.githubcopilot.com/mcp/", required: true } } },
    };
    const folder = roundTrip(manifest);
    expect([...folder.files.keys()]).toEqual(["AGENT.md", "mcp.json"]);
  });

  it("writes a headers slot as ${NAME} in the header its description names", () => {
    const folder = roundTrip({
      manifestSchemaVersion: 8,
      name: "acme",
      description: "Uses Acme.",
      harness: {
        mcpServers: { acme: { name: "acme", type: "sse", url: "https://mcp.acme.test/sse", credential: "ACME_KEY", deferred: true, tools: { "*": { enabled: false } } } },
      },
      runtime: {
        kind: "none",
        secrets: { ACME_KEY: { type: "headers", url: "https://mcp.acme.test/sse", required: true, description: "Sets the X-Acme-Key header" } },
      },
    });
    expect(JSON.parse(text(folder, "mcp.json")).mcpServers.acme.headers).toEqual({ "X-Acme-Key": "${ACME_KEY}" });
    expect(folder.files.has("runtime.json")).toBe(false);
    expect(text(folder, "AGENT.md")).toContain("mcpServers:\n  acme:\n    deferred: true\n");
  });

  it("writes triggers as triggers/<id>.md, and keeps one whose prompt Markdown would change in runtime.json", () => {
    const folder = roundTrip({
      manifestSchemaVersion: 8,
      name: "nightly",
      description: "Writes the nightly brief.",
      harness: { instructions: ["Write the brief."] },
      runtime: {
        kind: "pod",
        triggers: {
          nightly: { schedule: "0 2 * * *", timezone: "Asia/Kolkata", session: "new", prompt: "Write the nightly brief.\n\nKeep it short." },
          often: { schedule: "* * * * *", session: "main", prompt: "Check." },
          launch: { at: "2026-11-01T09:00:00+05:30", session: "new", prompt: "Launch day." },
          hook: { webhook: "standard-webhooks", session: "new", prompt: "A delivery came." },
          padded: { schedule: "0 3 * * *", session: "new", prompt: "\nPadded.\n" },
        },
      },
    });
    expect([...folder.files.keys()].filter((path) => path.startsWith("triggers/"))).toEqual([
      "triggers/hook.md",
      "triggers/launch.md",
      "triggers/nightly.md",
      "triggers/often.md",
    ]);
    expect(text(folder, "triggers/often.md")).toBe('---\nschedule: "* * * * *"\nsession: main\n---\nCheck.\n');
    expect(JSON.parse(text(folder, "runtime.json"))).toEqual({
      kind: "pod",
      triggers: { padded: { schedule: "0 3 * * *", session: "new", prompt: "\nPadded.\n" } },
    });
  });

  it("needs no runtime.json for kind none when triggers make the section", () => {
    const folder = roundTrip({
      manifestSchemaVersion: 8,
      name: "pinger",
      description: "Pings.",
      harness: {},
      runtime: { kind: "none", triggers: { hourly: { schedule: "0 * * * *", session: "new", prompt: "Ping." } } },
    });
    expect([...folder.files.keys()]).toEqual(["AGENT.md", "triggers/hourly.md"]);
  });

  it("writes runtime.json for each kind, with files by hash and an explicit kind none", () => {
    roundTrip({ manifestSchemaVersion: 8, name: "bare", description: "Bare.", harness: {}, runtime: { kind: "none" } });
    const pod = roundTrip({
      manifestSchemaVersion: 8,
      name: "builder",
      description: "Builds.",
      harness: { id: "nylorun", instructions: ["Build it."] },
      runtime: {
        kind: "pod",
        image: "node:24",
        resources: { cpus: 2, memory: "2GiB" },
        storage: "10GiB",
        network: { allowedHosts: ["registry.npmjs.org"] },
        setup: [{ command: "npm ci" }],
        files: [{ path: "/workspace/kit", files: { "run.sh": hashOf("echo kit\n") } }],
        secrets: { NPM_TOKEN: { type: "environment_secret", allowedHosts: ["registry.npmjs.org"] } },
        selfWake: true,
      },
    } as AgentManifestV8);
    expect(JSON.parse(text(pod, "runtime.json")).files).toEqual([{ path: "/workspace/kit", files: { "run.sh": hashOf("echo kit\n") } }]);
    expect(text(pod, "AGENT.md")).toContain("\nharness: nylorun\n");
  });

  it("writes outputSchema, memory, loop, metadata and the harness id in AGENT.md, with YAML that reads back", () => {
    const folder = roundTrip({
      manifestSchemaVersion: 8,
      name: "writer.v2",
      description: "yes: it writes\n  and checks the brief",
      metadata: { team: "docs", tier: 1, flags: { beta: true, owners: ["*", "&a", "null"] }, empty: null, version: "1.0" },
      harness: {
        id: "nylorun",
        outputSchema: { type: "object", properties: { title: { type: "string" } }, required: ["title"] },
        memory: { access: "read_only", instructions: "Remember the house style." },
        loop: { maxTurns: 8, model: "fast" },
        model: "openrouter/anthropic/claude-sonnet-4-5",
        instructions: ["# Writer\n\nWrite the brief."],
      },
    });
    expect(text(folder, "AGENT.md")).toContain("model: openrouter/anthropic/claude-sonnet-4-5\n");
    expect(text(folder, "AGENT.md")).toContain("outputSchema: ./output.schema.json\n");
    expect(JSON.parse(text(folder, "output.schema.json"))).toEqual({ type: "object", properties: { title: { type: "string" } }, required: ["title"] });
  });

  it("writes each instruction after the first as instructions/NN-<slug>.md, padded so path order is natural order", () => {
    const instructions = Array.from({ length: 12 }, (_, index) => `## Rule ${index}\n\nFollow rule ${index}.`);
    const folder = roundTrip({ manifestSchemaVersion: 8, name: "rules", description: "Follows rules.", harness: { instructions } });
    expect([...folder.files.keys()].filter((path) => path.startsWith("instructions/"))).toEqual(
      Array.from({ length: 11 }, (_, index) => `instructions/${String(index + 1).padStart(2, "0")}-rule-${index + 1}.md`),
    );
  });

  it("writes skills from their bytes, and moves a SKILL.md's secrets to AGENT.md (the hash changes, said in a note)", () => {
    const skill = "---\nname: repo-brief\ndescription: Write a repo brief.\n---\nWrite it.\n";
    const script = new Uint8Array([35, 33, 47, 98, 105, 110, 47, 115, 104, 10, 0, 255]);
    const manifest: AgentManifestV8 = {
      manifestSchemaVersion: 8,
      name: "writer",
      description: "Writes the brief.",
      harness: {
        skills: {
          "repo-brief": {
            name: "repo-brief",
            description: "Write a repo brief.",
            files: { "SKILL.md": hashOf(skill), "scripts/check.sh": hashOf(script) },
            secrets: ["PUBLISH_TOKEN"],
          },
        },
      },
      runtime: { kind: "pod", secrets: { PUBLISH_TOKEN: { type: "environment_secret", allowedHosts: ["publish.example.com"] } } },
    };
    const bytes = new Map([
      [hashOf(skill), encoder.encode(skill)],
      [hashOf(script), script],
    ]);
    const folder = folderOfManifest(manifest, { files: bytes });
    expect(folder.notes).toEqual([]);
    expect(folder.exact).toBe(true);
    expect(folder.files.get("skills/repo-brief/scripts/check.sh")).toBe(script);
    expect(text(folder, "AGENT.md")).toContain("skills:\n  repo-brief:\n    secrets:\n      - PUBLISH_TOKEN\n");
    expect(compile(folder.files).manifest).toEqual(manifest);

    // The TypeScript loader read secrets from SKILL.md: the folder keeps them in AGENT.md instead.
    const old = "---\nname: repo-brief\ndescription: Write a repo brief.\nsecrets: [PUBLISH_TOKEN]\n---\nWrite it.\n";
    const legacy = structuredClone(manifest);
    (legacy.harness as { skills: Record<string, { files: Record<string, string> }> }).skills["repo-brief"]!.files["SKILL.md"] = hashOf(old);
    const migrated = folderOfManifest(legacy, { files: new Map([...bytes, [hashOf(old), encoder.encode(old)]]) });
    expect(text(migrated, "skills/repo-brief/SKILL.md")).toBe(skill);
    expect(migrated.notes).toEqual([expect.stringContaining("secrets moved to AGENT.md's skills block")]);
    expect(migrated.exact).toBe(false);
    expect(compile(migrated.files).manifest).toEqual(manifest);
  });

  it("writes a placeholder SKILL.md, and a note naming each file to copy in, when it has hashes only", () => {
    const manifest: AgentManifestV8 = {
      manifestSchemaVersion: 8,
      name: "writer",
      description: "Writes.",
      harness: { skills: { pub: { name: "pub", description: "Publish.", files: { "SKILL.md": hashOf("x"), "run.sh": hashOf("y") } } } },
      runtime: { kind: "pod" },
    };
    const folder = folderOfManifest(manifest);
    expect(folder.exact).toBe(false);
    expect(folder.notes).toEqual([expect.stringMatching(/^Skill pub: .*copy the skill's folder into skills\/pub\/\. Missing: SKILL\.md \(sha256:[0-9a-f]{64}\), run\.sh/)]);
    expect(text(folder, "skills/pub/SKILL.md")).toMatch(/^---\nname: pub\ndescription: Publish\.\n---\nA placeholder/);
    expect(compile(folder.files).manifest).toBeDefined();
  });

  it("seeds files/ from a last /workspace entry when it has the bytes", () => {
    const csv = "a,b\n1,2\n";
    const folder = roundTrip({
      manifestSchemaVersion: 8,
      name: "data",
      description: "Reads data.",
      harness: {},
      runtime: { kind: "pod", files: [{ path: "/workspace", files: { "data/a.csv": hashOf(csv) } }] },
    });
    expect(folder.files.has("runtime.json")).toBe(true);
    const seeded = folderOfManifest(
      { manifestSchemaVersion: 8, name: "data", description: "Reads data.", harness: {}, runtime: { kind: "pod", files: [{ path: "/workspace", files: { "data/a.csv": hashOf(csv) } }] } },
      { files: new Map([[hashOf(csv), encoder.encode(csv)]]) },
    );
    expect([...seeded.files.keys()].sort()).toEqual(["AGENT.md", "files/data/a.csv", "runtime.json"]);
    expect(seeded.exact).toBe(true);
  });

  it("writes subagents as agents/<name>/, and a flow used as a tool with its own agents/", () => {
    const research = Agent({ id: "research", description: "Researches one question." })
      .instructions("Research the question.", "## Sources\n\nCite each one.")
      .mcp({ docs: { type: "streamable-http", url: "https://mcp.docs.example.com/mcp", headers: { "X-Toolsets": "read" } } })
      .output(z.object({ answer: z.string() }));
    const step = (id: string) => Agent({ id, description: `The ${id}.` }).instructions(`Be the ${id}.`);
    const review = Agent({ id: "review", description: "Reviews an answer." }).pipe(step("reader")).pipe(step("critic"));
    const lead = Agent({ id: "lead", description: "Leads the work." })
      .instructions("Lead.")
      .subagents(research, review)
      .build();
    const folder = roundTrip({
      manifestSchemaVersion: 8,
      name: "lead",
      description: "Leads the work.",
      harness: harnessSectionOf(lead.manifest),
    } as AgentManifestV8);
    expect([...folder.files.keys()]).toEqual([
      "AGENT.md",
      "agents/research/AGENT.md",
      "agents/research/instructions/01-sources.md",
      "agents/research/mcp.json",
      "agents/research/output.schema.json",
      "agents/review/AGENT.md",
      "agents/review/agents/critic/AGENT.md",
      "agents/review/agents/reader/AGENT.md",
      "agents/review/flow.json",
    ]);
    expect(text(folder, "agents/research/AGENT.md")).toBe(
      "---\nname: research\ndescription: Researches one question.\noutputSchema: ./output.schema.json\n---\nResearch the question.\n",
    );
    expect(JSON.parse(text(folder, "agents/review/flow.json"))).toEqual({ chain: [{ agent: "reader" }, { agent: "critic" }] });
    expect(text(folder, "agents/review/AGENT.md")).toBe("---\nname: review\ndescription: Reviews an answer.\n---\n");
  });

  it("builds .model() on an agent and its subagent, and writes each as model:", () => {
    const helper = Agent({ id: "helper", description: "Helps." }).instructions("Help.").model("openai/gpt-5.5");
    const lead = Agent({ id: "lead", description: "Leads." }).instructions("Lead.").model("anthropic/claude-sonnet-5-5").subagents(helper).build();
    expect(lead.manifest).toMatchObject({ model: "anthropic/claude-sonnet-5-5" });
    expect(lead.manifest.tools?.find((tool) => tool.agent)?.agent).toMatchObject({ model: "openai/gpt-5.5" });
    const harness = harnessSectionOf(lead.manifest);
    expect(harness).toMatchObject({ model: "anthropic/claude-sonnet-5-5" });
    const folder = roundTrip({ manifestSchemaVersion: 8, name: "lead", description: "Leads.", harness } as AgentManifestV8);
    expect(text(folder, "AGENT.md")).toContain("model: anthropic/claude-sonnet-5-5");
    expect(text(folder, "agents/helper/AGENT.md")).toContain("model: openai/gpt-5.5");
    expect(() => Agent({ id: "x", description: "X." }).model("sonnet")).toThrow(/provider/);
  });

  it("writes a flow: flow.json, and one flat agents/ for it and its sub-flow", () => {
    const agent = (id: string, extra: Record<string, unknown> = {}) => ({
      manifestSchemaVersion: 7,
      id,
      description: `The ${id}.`,
      instructions: [`Be the ${id}.`],
      ...extra,
    });
    const textSchema = { type: "object", properties: { text: { type: "string" } }, required: ["text"] };
    const editor = agent("editor", { outputSchema: { type: "object", properties: { pass: { type: "boolean" }, feedback: { type: "string" } }, required: ["pass"] } });
    const manifest = {
      manifestSchemaVersion: 8,
      name: "brief",
      description: "Researches a topic, then writes and publishes a brief.",
      metadata: { team: "docs" },
      harness: {
        kind: "workflow",
        inputSchema: { type: "object", properties: { topic: { type: "string" } }, required: ["topic"] },
        outputSchema: textSchema,
        root: {
          chain: [
            { agent: "triage" },
            { id: "route", switch: { cases: { topic: { agent: "research" } }, default: { agent: "decline" } } },
            { id: "polish", loop: { run: { agent: "writer" }, verify: { agent: "editor" }, max: 1 } },
          ],
        },
        agents: {
          triage: agent("triage", { outputSchema: { type: "object", properties: { route: { type: "string" } }, required: ["route"] } }),
          decline: agent("decline"),
          writer: agent("writer", { outputSchema: textSchema }),
          editor,
          research: {
            kind: "workflow",
            workflowSchemaVersion: 3,
            id: "research",
            description: "Researches the topic, then writes the brief.",
            metadata: { stage: 2 },
            outputSchema: textSchema,
            root: {
              chain: [
                { id: "ask", map: { each: { agent: "researcher" } } },
                { id: "review", parallel: { facts: { agent: "checker" }, style: { agent: "editor" } } },
                { id: "draft", loop: { run: { agent: "writer" }, verify: { agent: "editor", id: "check" }, max: 2 } },
              ],
            },
            agents: {
              researcher: agent("researcher", { mcpServers: { wiki: { name: "wiki", type: "streamable-http", url: "https://mcp.wiki.example.com/mcp" } } }),
              checker: agent("checker"),
              writer: agent("writer", { outputSchema: textSchema }),
              editor,
            },
          },
        },
      },
    } as AgentManifestV8;
    const folder = roundTrip(manifest);
    expect([...folder.files.keys()]).toEqual([
      "AGENT.md",
      "agents/checker/AGENT.md",
      "agents/decline/AGENT.md",
      "agents/editor/AGENT.md",
      "agents/editor/output.schema.json",
      "agents/research/AGENT.md",
      "agents/research/flow.json",
      "agents/research/output.schema.json",
      "agents/researcher/AGENT.md",
      "agents/researcher/mcp.json",
      "agents/triage/AGENT.md",
      "agents/triage/output.schema.json",
      "agents/writer/AGENT.md",
      "agents/writer/output.schema.json",
      "flow.json",
      "input.schema.json",
      "output.schema.json",
    ]);
    expect(text(folder, "AGENT.md")).toBe(
      "---\nname: brief\ndescription: Researches a topic, then writes and publishes a brief.\ninputSchema: ./input.schema.json\noutputSchema: ./output.schema.json\nmetadata:\n  team: docs\n---\n",
    );
    expect(JSON.parse(text(folder, "agents/research/flow.json"))).toEqual({
      chain: [
        { id: "ask", map: { each: { agent: "researcher" } } },
        { id: "review", parallel: { facts: { agent: "checker" }, style: { agent: "editor" } } },
        { id: "draft", loop: { run: { agent: "writer" }, verify: { agent: "editor", id: "check" }, max: 2 } },
      ],
    });
  });
});

describe("folderOfManifest: what it cannot write the same way, in notes", () => {
  it("leaves an HTTP tool out, naming a remote MCP server instead, and writes no tools/", () => {
    const folder = folderOfManifest({
      manifestSchemaVersion: 8,
      name: "shop",
      description: "Refunds.",
      harness: {
        instructions: ["Refund the order."],
        tools: [
          {
            name: "refund",
            inputSchema: { type: "object" },
            http: { url: "https://shop.example.com/refunds", method: "POST" },
            approval: "always",
          },
        ],
      },
    } as AgentManifestV8);
    expect(folder.notes).toEqual([
      "Tool refund is an HTTP tool, which is no longer supported: it is left out. Serve it from a remote MCP server, declared in mcp.json.",
    ]);
    expect(folder.exact).toBe(false);
    expect([...folder.files.keys()]).toEqual(["AGENT.md"]);
    const compiled = compile(folder.files);
    expect(compiled.diagnostics.filter((item) => item.severity === "error")).toEqual([]);
    expect(compiled.manifest!.harness).toEqual({ instructions: ["Refund the order."] });
  });

  it("writes a flow's HTTP stage and HTTP verifier as tool nodes with a note, which the folder refuses until they are agents", () => {
    const writer = { manifestSchemaVersion: 7, id: "writer", description: "Writes.", instructions: ["Write."] } as const;
    const folder = folderOfManifest({
      manifestSchemaVersion: 8,
      name: "brief",
      description: "A flow.",
      harness: {
        kind: "workflow",
        root: {
          chain: [
            { loop: { run: { agent: "writer" }, verify: { http: { url: "https://cms.example.com/lint" } }, max: 1 } },
            { tool: { name: "publish", inputSchema: { type: "object" }, http: { url: "https://cms.example.com/publish" } } },
          ],
        },
        agents: { writer },
      },
    } as AgentManifestV8);
    expect(folder.exact).toBe(false);
    expect(folder.notes).toEqual([
      'A Loop\'s HTTP verifier, which is no longer supported, is written as { "tool": "verify" }: the folder does not compile until it is a verifier agent.',
      "Tool stage publish is an HTTP stage, which is no longer supported: flow.json names it, and the folder does not compile until the stage is an agent that calls the tool from a remote MCP server.",
      expect.stringMatching(/^The folder does not compile: flow\.json: HTTP tools are no longer supported: judge each attempt with a verifier agent/),
      expect.stringMatching(/^The folder does not compile: flow\.json: HTTP tools are no longer supported: serve tool 'publish' from a remote MCP server/),
    ]);
    expect([...folder.files.keys()].filter((path) => path.includes("tools/"))).toEqual([]);
    expect(JSON.parse(text(folder, "flow.json"))).toEqual({
      chain: [{ loop: { run: { agent: "writer" }, verify: { tool: "verify" }, max: 1 } }, { tool: "publish" }],
    });
    expect(compile(folder.files, "brief").diagnostics.filter((item) => item.severity === "error").map((item) => [item.code, item.file])).toEqual([
      ["http_tool_removed", "flow.json"],
      ["http_tool_removed", "flow.json"],
    ]);
  });

  it("names what a flow's folder cannot hold: display names, an unused agent, two agents of one id", () => {
    const writer = { manifestSchemaVersion: 7, id: "writer", description: "Writes.", instructions: ["Write."] } as const;
    const manifest = AgentManifestV8Schema.parse({
      manifestSchemaVersion: 8,
      name: "brief",
      description: "A flow.",
      harness: {
        kind: "workflow",
        root: { chain: [{ agent: "writer" }, { agent: "sub" }] },
        agents: {
          writer: { ...writer, name: "Brief writer" },
          spare: { manifestSchemaVersion: 7, id: "spare", description: "Never runs.", instructions: ["Wait."] },
          sub: {
            kind: "workflow",
            workflowSchemaVersion: 3,
            id: "sub",
            description: "A sub-flow.",
            root: { agent: "writer" },
            agents: { writer: { ...writer, instructions: ["Write it twice."] } },
          },
        },
      },
    });
    const folder = folderOfManifest(manifest);
    expect(folder.exact).toBe(false);
    expect(folder.notes).toEqual([
      "Agent spare is embedded, and no node names it: a folder holds only the agents its flows name, so it is left out.",
      'agents/writer/: The agent\'s display name "Brief writer" is left out: in a folder an agent\'s name is its id.',
      "agents/sub/: It embeds an agent writer that differs from the one in agents/writer/, and a flow root's agents/ holds one agent of an id: the one there is used.",
    ]);
    expect([...folder.files.keys()]).toEqual(["AGENT.md", "agents/sub/AGENT.md", "agents/sub/flow.json", "agents/writer/AGENT.md", "flow.json"]);
    // It compiles all the same: without the display name and the spare, with one writer.
    const compiled = compile(folder.files, "brief");
    expect(compiled.diagnostics.filter((item) => item.severity === "error")).toEqual([]);
    expect((compiled.manifest!.harness as { agents: Record<string, unknown> }).agents).toEqual({
      writer,
      sub: { kind: "workflow", workflowSchemaVersion: 3, id: "sub", description: "A sub-flow.", root: { agent: "writer" }, agents: { writer } },
    });
  });

  it("names each normalization: tool order, blank instructions, a missing description, a subagent tool's input", () => {
    const folder = folderOfManifest({
      manifestSchemaVersion: 8,
      name: "messy",
      harness: {
        instructions: ["\nFirst.\n", "   ", "Second.\r\nLine."],
        tools: [
          { name: "zeta", description: "Z.", inputSchema: DELEGATE_INPUT_SCHEMA, agent: { manifestSchemaVersion: 7, id: "zeta", description: "Z.", instructions: ["Z."] } },
          { name: "helper", inputSchema: { type: "object" }, agent: { manifestSchemaVersion: 7, id: "helper", instructions: ["Help."] } },
        ],
      },
    } as AgentManifestV8);
    expect(folder.exact).toBe(false);
    expect(folder.notes).toEqual([
      "The manifest has no description, which AGENT.md needs: write one there (a placeholder stands in).",
      "Tool helper is a subagent, which takes { task } in a folder: its inputSchema is left out.",
      "agents/helper/: The agent has no description, which AGENT.md needs: write one there (a placeholder stands in).",
      "harness.tools are listed as a folder gives them (helper, zeta): agents/ by folder name.",
      "Instruction 1 loses its leading and trailing blank lines, as Markdown files are read.",
      "Instruction 2 is blank, and a blank file gives no instruction: it is left out.",
      "Instruction 3 loses its leading and trailing blank lines and its CRLF line ends, as Markdown files are read.",
    ]);
    const compiled = compile(folder.files).manifest!;
    expect(compiled.harness).toMatchObject({ instructions: ["First.", "Second.\nLine."] });
    expect((compiled.harness as { tools: { name: string }[] }).tools.map((tool) => tool.name)).toEqual(["helper", "zeta"]);
  });
});
