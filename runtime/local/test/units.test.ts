import { describe, expect, it } from "vitest";
import { agentFolders, loadAgent } from "../src/agent.js";
import { machineProblem, networkOf, openComputer, openComputerImages } from "../src/computer.js";
import type { Files } from "../src/files.js";
import { answerOf, api } from "../src/http.js";
import { SessionLog } from "../src/log.js";
import { fillHeaders } from "../src/mcp.js";
import { modelOf } from "../src/model.js";
import { cloneCommand, mergeRepositories, repositoryHosts } from "../src/repositories.js";
import { readSettings } from "../src/settings.js";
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
  it("parses valid repositories in environment.json", async () => {
    const agent = await loadAgent(folderOf({ "AGENT.md": AGENT, "environment.json": JSON.stringify({ network: { access: "limited", allowedHosts: ["api.github.com"] }, repositories: [{ type: "git_repository", url: "https://github.com/acme/app", ref: "main" }] }) }));
    expect(agent.environment.repositories).toEqual([{ type: "git_repository", url: "https://github.com/acme/app", ref: "main" }]);
  });
  it("is found as the project, in agents/ or right in it", () => {
    expect([...agentFolders(folderOf({ "agents/a/AGENT.md": AGENT, "b/AGENT.md": AGENT })).keys()]).toEqual(["a"]);
    expect([...agentFolders(folderOf({ "b/AGENT.md": AGENT })).keys()]).toEqual(["b"]);
    expect(agentFolders(folderOf({ "AGENT.md": AGENT })).size).toBe(1);
  });
});

describe("an agent's version", () => {
  const versionOf = async (files: Record<string, string>) => (await loadAgent(folderOf({ "AGENT.md": AGENT, ...files }))).version;
  it("changes with what the agent runs, and not with its rules or a file it does not use", async () => {
    const before = await versionOf({});
    expect(await versionOf({ "tool-policy.json": '{"rules":[{"effect":"deny","server":"a"}]}', "README.md": "About it" })).toBe(before);
    for (const change of [{ "AGENT.md": AGENT.replace("Help.", "Help well.") }, { "environment.json": '{"network":{"access":"open"}}' }]) expect(await versionOf(change as never)).not.toBe(before);
  });
  it("names what is wrong in its rules", async () => {
    await expect(versionOf({ "tool-policy.json": '{"rules":[{"effect":"maybe"}]}' })).rejects.toThrow(/tool-policy\.json/);
  });
});

describe("a computer that can't run virtual machines", () => {
  const refused = (code: string) => () => {
    throw Object.assign(new Error(code), { code });
  };
  it("is told what to change", () => {
    expect(machineProblem("linux", "x64", refused("EACCES"))).toMatch(/usermod -aG kvm/);
    expect(machineProblem("linux", "x64", refused("ENOENT"))).toMatch(/virtualization/);
    expect(machineProblem("darwin", "x64")).toMatch(/Apple chip/);
    expect(machineProblem("win32", "x64")).toMatch(/Apple chip.*Linux/);
  });
  it("is fine on a Mac with an Apple chip and on Linux with /dev/kvm open to the user", () => {
    expect(machineProblem("darwin", "arm64")).toBeUndefined();
    expect(machineProblem("linux", "arm64", () => undefined)).toBeUndefined();
  });
  it("hears it before anything is downloaded", async () => {
    let loaded = false;
    const load = async () => ((loaded = true), Promise.reject(new Error("downloaded")));
    const computer = openComputer(
      load,
      { name: "x", environment: {}, folder: folderOf({}), ports: [], known: false, keys: {}, settings: readSettings(folderOf({})), report: () => undefined },
      () => "No virtual machines here",
    );
    await expect(computer.readFile("a")).rejects.toThrow("No virtual machines here");
    expect(loaded).toBe(false);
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
  it("adds repository hosts when network is limited", () => {
    const { rules } = networkOf({ access: "limited", allowedHosts: ["a.example"] }, [], ["github.com", "a.example"]);
    expect(allowed(rules)).toEqual([{ kind: "domain", domain: "a.example" }, { kind: "domain", domain: "github.com" }]);
  });
  it("open is the public internet, never this computer or its network", () => {
    expect(allowed(networkOf({ access: "open" }, []).rules)).toEqual([{ kind: "group", group: "public" }]);
  });
});

describe("repositories", () => {
  it("merges agent and session repositories and builds blobless clone commands", () => {
    const merged = mergeRepositories(
      [{ type: "git_repository", url: "https://github.com/acme/app" }],
      [
        { type: "git_repository", url: "https://github.com/acme/app", ref: "dev" },
        { type: "git_repository", url: "https://github.com/acme/lib.git", ref: "0123456789abcdef0123456789abcdef01234567" },
      ],
    );
    expect(merged).toHaveLength(2);
    expect(repositoryHosts(merged)).toEqual(["github.com"]);
    const cmd = cloneCommand(merged[1]!, { agent: "qa", session: "s-1" });
    expect(cmd).toContain("clone --filter=blob:none --no-checkout");
    expect(cmd).toContain("checkout --detach '0123456789abcdef0123456789abcdef01234567'");
    expect(cmd).toContain("Nylorun-Session: s-1");
    expect(cmd).toContain("GITHUB_TOKEN");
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

describe("a session's record", () => {
  const candidate = (part: object) => ({ type: "transcript.updated", turnId: "t", update: { keep: 0, length: 1, entries: [{ kind: "candidate", candidate: { output: [part] } }] } });

  it("shows a reader each event once its state holds it", async () => {
    // The log program can send a record to a reader before it answers the one that saved it.
    let saved: (records: { seqNum: number; body: string }[]) => void;
    const records = new Promise<{ seqNum: number; body: string }[]>((resolve) => (saved = resolve));
    const stream = {
      append: async () => {
        saved([{ seqNum: 0, body: JSON.stringify(candidate({ type: "text", text: "Hello." })) }]);
        await new Promise((resolve) => setTimeout(resolve, 20));
      },
      readSession: async () => (async function* () { yield* await records; })(),
    };
    const log = new SessionLog("s", stream as never, {} as Files);
    const write = log.append(candidate({ type: "text", text: "Hello." }) as never);
    for await (const _ of log.follow(0)) expect(answerOf(log)).toBe("Hello.");
    await write;
  });

  it("opens a record whose next turn was saved on the entries of a failed one", async () => {
    const entries = (...texts: string[]) => texts.map((text) => ({ kind: "candidate", candidate: { output: [{ type: "text", text }] } }));
    const started = { type: "turn.started", turnId: "t", message: "m", checkpoint: {} };
    const events = [
      started,
      { type: "transcript.updated", update: { keep: 0, length: 2, entries: entries("One.", "Two.") } },
      { type: "turn.failed", status: "failed" },
      started,
      { type: "transcript.updated", update: { keep: 2, length: 3, entries: entries("Three.") } },
      { type: "turn.completed" },
    ];
    const records = events.map((event, seqNum) => ({ seqNum, body: JSON.stringify(event) }));
    const stream = { checkTail: async () => ({ tail: { seqNum: records.length } }), read: async () => ({ records }) };
    const log = await new SessionLog("s", stream as never, {} as Files).load();
    expect(answerOf(log)).toBe("Three.");
    expect(log.state.transcript).toHaveLength(3);
  });

  it("answers what an agent with an output schema returned, as JSON", async () => {
    const log = new SessionLog("s", { append: async () => undefined } as never, {} as Files);
    await log.append(candidate({ type: "json", value: { verdict: "pass" } }) as never);
    expect(answerOf(log)).toBe('{"verdict":"pass"}');
  });
});

describe("computer images", () => {
  const key = "test-local-key-0123456789";
  const auth = { authorization: `Bearer ${key}`, "content-type": "application/json" };

  function fakeMachines(initial: Array<{ reference: string; sizeBytes: number | null }> = []) {
    const cached = [...initial];
    let pruned = 0;
    const load = async () => ({
      Image: {
        list: async () => cached.map((item) => ({ ...item })),
        remove: async (ref: string) => {
          const idx = cached.findIndex((item) => item.reference === ref);
          if (idx >= 0) cached.splice(idx, 1);
        },
        prune: async () => { pruned += 1; },
      },
    }) as never;
    return { load, cached, get pruned() { return pruned; } };
  }

  it("lists cached images, deduplicates background prefetches, and clears them", async () => {
    const fake = fakeMachines([{ reference: "ghcr.io/nylorun/computer-core:1", sizeBytes: 150_000_000 }]);
    let finishPull: () => void = () => undefined;
    let pulls = 0;
    const images = openComputerImages(fake.load, folderOf({}), {
      problemOf: () => undefined,
      pull: async (image) => {
        pulls += 1;
        await new Promise<void>((resolve) => (finishPull = resolve));
        fake.cached.push({ reference: image, sizeBytes: 420_000_000 });
      },
    });
    const app = api({ sessions: () => [] } as never, {} as Files, undefined, key, images);

    const listed = await app.request("/v1/computers/images", { headers: auth });
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({
      images: [{ reference: "ghcr.io/nylorun/computer-core:1", sizeBytes: 150_000_000 }],
      prefetches: [],
    });

    const cachedRes = await app.request("/v1/computers/prefetch", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ image: "ghcr.io/nylorun/computer-core:1" }),
    });
    expect(cachedRes.status).toBe(200);
    expect(await cachedRes.json()).toEqual({ image: "ghcr.io/nylorun/computer-core:1", status: "ready", cached: true });

    const firstPull = await app.request("/v1/computers/prefetch", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ image: "ghcr.io/nylorun/computer-browser:1" }),
    });
    expect(firstPull.status).toBe(202);
    expect(await firstPull.json()).toEqual({ image: "ghcr.io/nylorun/computer-browser:1", status: "downloading", cached: false });

    const secondPull = await app.request("/v1/computers/prefetch", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ image: "ghcr.io/nylorun/computer-browser:1" }),
    });
    expect(secondPull.status).toBe(202);
    expect(pulls).toBe(1);

    finishPull();
    await new Promise((resolve) => setTimeout(resolve, 10));
    const afterPull = await (await app.request("/v1/computers/images", { headers: auth })).json();
    expect(afterPull.images).toHaveLength(2);
    expect(afterPull.prefetches).toEqual([{ image: "ghcr.io/nylorun/computer-browser:1", status: "ready" }]);

    const cleared = await app.request("/v1/computers/images", { method: "DELETE", headers: auth });
    expect(cleared.status).toBe(200);
    expect(await cleared.json()).toEqual({ removed: 2 });
    expect(fake.pruned).toBe(1);
    expect(fake.cached).toHaveLength(0);
  });

  it("rejects invalid image references and handles unsupported hosts gracefully", async () => {
    const fake = fakeMachines();
    const unsupported = openComputerImages(fake.load, folderOf({}), { problemOf: () => "No virtual machines here" });
    const app = api({ sessions: () => [] } as never, {} as Files, undefined, key, unsupported);

    const listed = await app.request("/v1/computers/images", { headers: auth });
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({ images: [], prefetches: [] });

    const badRef = await app.request("/v1/computers/prefetch", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ image: "--force bad" }),
    });
    expect(badRef.status).toBe(400);

    const blocked = await app.request("/v1/computers/prefetch", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ image: "ghcr.io/nylorun/computer-browser:1" }),
    });
    expect(blocked.status).toBe(400);
    expect((await blocked.json()).error).toMatch(/No virtual machines/);

    const cleared = await app.request("/v1/computers/images", { method: "DELETE", headers: auth });
    expect(cleared.status).toBe(200);
    expect(await cleared.json()).toEqual({ removed: 0 });
  });
});
