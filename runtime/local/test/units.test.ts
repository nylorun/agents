import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadAgent } from "../src/agent.js";
import { machineProblem, networkOf, openComputer } from "../src/computer.js";
import type { Files } from "../src/files.js";
import { openImages } from "../src/images.js";
import { answerOf, SessionLog } from "../src/log.js";
import { fillHeaders } from "../src/mcp.js";
import { modelOf } from "../src/model.js";
import { cloneCommand, mergeRepositories, repositoryHosts } from "../src/repositories.js";
import { applyChanges, changedFiles, changesOf, copyResources, saveChanges } from "../src/resources.js";
import { resultOf } from "../src/runs.js";
import { listPlugin } from "../src/folders.js";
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

describe("a computer's folder", () => {
  it("is given by its real path, since a virtual machine refuses one that goes through a link", async () => {
    const real = folderOf({ "work/a.txt": "a" });
    const link = join(folderOf({}), "moved");
    symlinkSync(real, link);
    let bound: string | undefined;
    const builder: unknown = new Proxy({}, {
      get: (_, step) => {
        if (step === "volume") return (_at: string, volume: (each: object) => void) => (volume({ bind: (path: string) => (bound = path) }), builder);
        if (step === "createWithProgress") return () => Promise.reject(new Error("enough"));
        return () => builder;
      },
    });
    const load = async () => ({ Sandbox: { builder: () => builder } }) as never;
    const computer = openComputer(load, { name: "x", environment: {}, folder: join(link, "work"), ports: [], known: false, keys: {}, settings: readSettings(folderOf({})), report: () => undefined }, () => undefined);
    await expect(computer.readFile("a.txt")).rejects.toThrow("enough");
    expect(bound).toBe(join(realpathSync(real), "work"));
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

describe("the images a computer starts from", () => {
  const BASE = "ghcr.io/nylorun/computer-core:1";
  function fake(present: { reference: string; manifestDigest?: string }[] = []) {
    const pulls: { finish: () => void; fail: (error: Error) => void }[] = [];
    const builder: Record<string, unknown> = {};
    for (const step of ["image", "cpus", "memory", "entrypoint", "quietLogs", "pullPolicy", "replace"]) builder[step] = (value: unknown) => (step === "image" && (builder.reference = value), builder);
    builder.createWithPullProgress = async () => {
      const reference = builder.reference as string;
      const done = new Promise<void>((finish, fail) => pulls.push({ finish: () => (present.push({ reference }), finish()), fail }));
      return {
        async *[Symbol.asyncIterator]() {
          yield { kind: "resolved", totalDownloadBytes: 100 };
          yield { kind: "layerDownloadProgress", layerIndex: 0, downloadedBytes: 40 };
        },
        awaitSandbox: () => done.then(() => ({ stop: async () => undefined })),
        cancel: () => pulls.at(-1)!.fail(new Error("cancelled")),
      };
    };
    const load = async () => ({ Sandbox: { builder: () => builder, remove: async () => undefined }, Image: { list: async () => present, prune: async () => undefined, remove: async (reference: string) => void present.splice(present.findIndex((each) => each.reference === reference), 1) } }) as never;
    return { load, pulls };
  }
  const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

  it("downloads one once, says how far it is, and tries again after a failure", async () => {
    const { load, pulls } = fake();
    const images = openImages(load, { problemOf: () => undefined, released: async () => [] });
    const base = async () => (await images.list()).find(({ name }) => name === "base")!;
    expect((await base()).status).toBe("missing");
    await images.download("base");
    await tick();
    await images.download("base");
    expect(pulls).toHaveLength(1);
    expect(await base()).toMatchObject({ status: "downloading", done: 0.4 });
    pulls[0]!.fail(new Error("error decoding response body"));
    await tick();
    expect(await base()).toMatchObject({ status: "failed", problem: "error decoding response body" });
    await images.download("base");
    await tick();
    pulls[1]!.finish();
    await tick();
    expect((await base()).status).toBe("ready");
    expect(await images.has(BASE)).toBe(true);
    await images.remove("base");
    expect((await base()).status).toBe("missing");
  });

  it("offers a newer release", async () => {
    const images = openImages(fake([{ reference: BASE, manifestDigest: "sha256:old" }]).load, { problemOf: () => undefined, released: async () => ["sha256:new"] });
    await images.list();
    await tick();
    expect((await images.list()).find(({ name }) => name === "base")!.status).toBe("update");
  });

  it("says why a computer without virtual machines can't have them", async () => {
    const images = openImages(fake().load, { problemOf: () => "No virtual machines here" });
    expect((await images.list()).map(({ status }) => status)).toEqual(["missing", "missing"]);
    await expect(images.download("base")).rejects.toThrow("No virtual machines here");
    await expect(images.download("other")).rejects.toThrow("No image other");
  });
});

describe("the plugins AGENT.md lists", () => {
  const agent = "---\nname: qa # mine\nplugins: [nylorun-sandbox, 'old']\nmodel: a/b\n---\nBody plugins: keep.\n";
  it("gains and loses one, and keeps the rest as it is written", () => {
    const added = listPlugin(agent, "crm", true);
    expect(added).toContain("plugins: [ nylorun-sandbox, 'old', crm ]");
    expect(added).toContain("name: qa # mine");
    expect(added.endsWith("---\nBody plugins: keep.\n")).toBe(true);
    expect(listPlugin(added, "crm", true)).toBe(added);
    expect(listPlugin(added, "old", false)).toContain("plugins: [ nylorun-sandbox, crm ]");
    expect(listPlugin("---\nname: a\nplugins:\n  - one\n---\n", "one", false)).toBe("---\nname: a\n---\n");
    expect(listPlugin("---\nname: a\n---\nHi.", "one", true)).toBe("---\nname: a\nplugins:\n  - one\n---\nHi.");
  });
});

describe("what a run works on", () => {
  const sh = (cwd: string, script: string) => execFileSync("bash", ["-ec", script], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const repository = () => {
    const folder = folderOf({ "a.txt": "one\n", ".gitignore": "secret.txt\n", "b.txt": "b\n" });
    sh(folder, "git init -q -b main . && git add . && git -c user.name=a -c user.email=a@a.a commit -qm first && echo changed >> a.txt && rm b.txt && echo new > new.txt && echo s > secret.txt && echo K=1 > .env");
    return folder;
  };

  it("is a copy of a repository as it is now, without ignored files and keys, and what changed goes back", async () => {
    const [folder, run] = [repository(), folderOf({})];
    const names = await copyResources([{ folder }], run);
    const copy = join(run, "work", names[0]!);
    expect(readdirSync(copy).sort()).toEqual([".git", ".gitignore", "a.txt", "new.txt"]);
    expect(sh(copy, "git log --format=%s; git status --porcelain")).toBe("first\n M a.txt\n D b.txt\n?? new.txt\n");
    // The agent changes one, deletes one and adds one, and commits part of it.
    sh(copy, "echo two >> a.txt && rm new.txt && git add -A && git -c user.name=a -c user.email=a@a.a commit -qm work && mkdir d && echo z > 'd/ü z.txt' && echo K=2 > .env");
    await saveChanges(run, names);
    expect(changedFiles(changesOf(run, names)).sort()).toEqual(["a.txt", "d/ü z.txt", "new.txt"]);
    await applyChanges(run, [{ folder }], names);
    expect(readFileSync(join(folder, "a.txt"), "utf8")).toBe("one\nchanged\ntwo\n");
    expect(existsSync(join(folder, "new.txt"))).toBe(false);
    expect(readFileSync(join(folder, "d/ü z.txt"), "utf8")).toBe("z\n");
    expect(readFileSync(join(folder, ".env"), "utf8")).toBe("K=1\n");
    expect(sh(folder, "git log --format=%s")).toBe("first\n");
  });

  it("changes nothing when one file is not as it was, and names it", async () => {
    const [folder, run] = [folderOf({ "a.txt": "one\n", "b.txt": "b\n", "node_modules/x/index.js": "" }), folderOf({})];
    const names = await copyResources([{ folder }], run);
    const copy = join(run, "work", names[0]!);
    expect(existsSync(join(copy, "node_modules"))).toBe(false);
    sh(copy, "echo two > a.txt && echo bb > b.txt");
    writeFileSync(join(folder, "b.txt"), "mine\n");
    await saveChanges(run, names);
    await expect(applyChanges(run, [{ folder }], names)).rejects.toThrow(/as they were when the run began: b\.txt$/);
    expect(readFileSync(join(folder, "a.txt"), "utf8")).toBe("one\n");
  });

  it("applies to a folder inside a larger repository", async () => {
    const [folder, run] = [repository(), folderOf({})];
    sh(folder, "mkdir -p sub && echo 1 > sub/c.txt");
    const names = await copyResources([{ folder: join(folder, "sub") }], run);
    sh(join(run, "work", "sub"), "echo 2 > c.txt");
    await saveChanges(run, names);
    await applyChanges(run, [{ folder: join(folder, "sub") }], names);
    expect(readFileSync(join(folder, "sub/c.txt"), "utf8")).toBe("2\n");
  });

  it("refuses a home folder and one that isn't there", async () => {
    await expect(copyResources([{ folder: "~" }], folderOf({}))).rejects.toThrow("too much to copy");
    await expect(copyResources([{ folder: "/nowhere/at/all" }], folderOf({}))).rejects.toThrow("There is no folder");
  });
});

it("says the outcome of a run in one line", () => {
  expect(resultOf("\n## **35 of 36** pass\n\nMore.")).toBe("35 of 36 pass");
  expect(resultOf('{"verdict":"fail","summary":"The cart is wrong."}')).toBe("The cart is wrong.");
  expect(resultOf(undefined)).toBeUndefined();
});
