/**
 * AGENTS.md after a sandbox tool call: the files on the path from the workspace to each folder
 * the call touched, found by one helper command in the call's own sandbox (here the local
 * backend in a temporary folder), returned only when new, changed or removed.
 */
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_SANDBOX_TOOL_LIMITS } from "@nylorun/harness";
import type { SandboxToolName } from "@nylorun/core/define";
import { localBackend } from "../../src/adapters/sandbox/local.js";
import {
  agentsMdFiles,
  cleanAgentsMd,
  commandWords,
  discoverAgentsMd,
  touchedPaths,
  type AgentsMdLimits,
} from "../../src/shared/sandbox/agents-md.js";
import { runSandboxTool } from "../../src/shared/sandbox/tools.js";
import type { SandboxHandle } from "../../src/shared/sandbox/types.js";

const LIMITS: AgentsMdLimits = { fileBytes: 32 * 1024, callBytes: 64 * 1024, folders: 32 };
const signal = new AbortController().signal;

let root: string;
let outside: string;
let handle: SandboxHandle;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "agents-md-"));
  outside = await mkdtemp(join(tmpdir(), "agents-md-outside-"));
  handle = await localBackend({ env: { PATH: process.env.PATH }, workspace: root, shell: "/bin/sh" }).open({
    key: "agents-md",
  } as never);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

const put = async (path: string, text: string) => {
  await mkdir(join(root, path, ".."), { recursive: true });
  await writeFile(join(root, path), text);
};
const find = (tool: SandboxToolName, input: Record<string, unknown>, known: Record<string, string> = {}, limits = LIMITS) =>
  discoverAgentsMd(handle, tool, input, known, limits, 10_000, signal);
const knownOf = (files: { path: string; sha256?: string }[]) =>
  Object.fromEntries(files.map((file) => [file.path, file.sha256!]));

describe("the words of a command", () => {
  it("keeps the words that may name a path, as the shell reads them", () => {
    expect(commandWords("git clone https://x/shop.git shop && cd shop && npm ci")).toEqual([
      "git",
      "clone",
      "https://x/shop.git",
      "shop",
      "cd",
      "shop",
      "npm",
      "ci",
    ]);
    expect(commandWords(`cat 'my dir/a.txt' "b c.md" d\\ e>out/log.txt 2>&1`)).toEqual([
      "cat",
      "my dir/a.txt",
      "b c.md",
      "d e",
      "out/log.txt",
      "2",
      "1",
    ]);
    // Flags, variables, substitutions and globs are the shell's to change: left out.
    expect(commandWords('ls -la $HOME "$X/y" `pwd` src/*.ts ~/x a?b [ab]')).toEqual(["ls"]);
  });

  it("names the workspace first, then the call's paths, up to the limit", () => {
    expect(touchedPaths("read", { path: "shop/api/routes.ts" }, 32)).toEqual([".", "shop/api/routes.ts"]);
    expect(touchedPaths("glob", { pattern: "*.ts" }, 32)).toEqual(["."]);
    expect(touchedPaths("bash", { command: "cat a b c d" }, 3)).toEqual([".", "cat", "a"]);
  });
});

describe("cleaning a file", () => {
  it("drops block HTML comments outside code fences, and Unicode tag characters", () => {
    const text = "Keep\n<!-- maintainers:\nnot for the model -->\nThis\n```\n<!-- in a fence -->\n```\nhid\u{E0041}\u{E0042}den";
    expect(cleanAgentsMd(text)).toBe("Keep\n\nThis\n```\n<!-- in a fence -->\n```\nhidden");
  });
  it("leaves no comment that removing another one joins", () => {
    expect(cleanAgentsMd("a<!<!-- x -->-- hidden -->b")).toBe("ab");
  });
});

describe("finding AGENTS.md after a call", () => {
  it("returns every file from the workspace down to the folder, broadest first", async () => {
    await put("AGENTS.md", "Answer in British English.");
    await put("shop/AGENTS.md", "Run npm test.");
    await put("shop/api/AGENTS.md", "Every route needs a schema.");
    await put("shop/api/routes.ts", "export {}");
    await put("docs/AGENTS.md", "Not on the path.");
    const files = await find("edit", { path: "shop/api/routes.ts" });
    expect(files.map((file) => [file.path, file.status, file.text])).toEqual([
      ["/workspace/AGENTS.md", "new", "Answer in British English."],
      ["/workspace/shop/AGENTS.md", "new", "Run npm test."],
      ["/workspace/shop/api/AGENTS.md", "new", "Every route needs a schema."],
    ]);
    expect(files[0]).toMatchObject({ bytes: 26, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
  });

  it("finds a folder a bash command names, such as a fresh clone", async () => {
    await put("shop/AGENTS.md", "Run npm test.");
    const files = await find("bash", { command: "git clone https://x/shop.git shop && cd shop && ls" });
    expect(files.map((file) => file.path)).toEqual(["/workspace/shop/AGENTS.md"]);
    // A word that names a file finds the file's folder.
    await put("lib/deep/AGENTS.md", "Deep rules.");
    await put("lib/deep/x.txt", "x");
    expect((await find("bash", { command: "cat lib/deep/x.txt" })).map((file) => file.path)).toEqual([
      "/workspace/lib/deep/AGENTS.md",
    ]);
  });

  it("returns a known file only when it changed, and says when it is gone", async () => {
    await put("AGENTS.md", "One.");
    await put("shop/AGENTS.md", "Two.");
    await put("shop/x", "x");
    const first = await find("read", { path: "shop/x" });
    expect(first).toHaveLength(2);
    expect(await find("read", { path: "shop/x" }, knownOf(first))).toEqual([]);
    await put("shop/AGENTS.md", "Two, changed.");
    expect(await find("grep", { path: "shop" }, knownOf(first))).toEqual([
      expect.objectContaining({ path: "/workspace/shop/AGENTS.md", status: "updated", text: "Two, changed." }),
    ]);
    await rm(join(root, "shop/AGENTS.md"));
    expect(await find("glob", { path: "shop" }, knownOf(first))).toEqual([
      { path: "/workspace/shop/AGENTS.md", status: "removed" },
    ]);
    // A known file in a folder the call did not walk is not said to be gone.
    await rm(join(root, "AGENTS.md"));
    await mkdir(join(root, "other"));
    expect(await find("glob", { path: "other" }, { "/workspace/shop/AGENTS.md": "x" })).toEqual([]);
  });

  it("follows a symlink only inside the workspace, and skips empty, binary and uploaded files", async () => {
    await writeFile(join(outside, "AGENTS.md"), "Outside.");
    await mkdir(join(root, "a"));
    await symlink(join(outside, "AGENTS.md"), join(root, "a/AGENTS.md"));
    await put("b/real.md", "Inside.");
    await mkdir(join(root, "c"));
    await symlink(join(root, "b/real.md"), join(root, "c/AGENTS.md"));
    await put("d/AGENTS.md", "  \n");
    await put("e/AGENTS.md", "PNG\u0000\u0001\u0002");
    await put("inputs/AGENTS.md", "From an upload.");
    await mkdir(join(root, "linked"));
    await symlink(outside, join(root, "linked/out"));
    const found = await find("bash", { command: "ls a c d e inputs linked/out" });
    expect(found.map((file) => [file.path, file.text])).toEqual([["/workspace/c/AGENTS.md", "Inside."]]);
  });

  it("cuts a file at a line and stops adding files at the call's limit", async () => {
    await put("AGENTS.md", "line one\nline two\nline three\n");
    await put("x", "x");
    await put("a/x", "x");
    const cut = await find("read", { path: "x" }, {}, { ...LIMITS, fileBytes: 14 });
    expect(cut).toEqual([expect.objectContaining({ text: "line one", truncated: true })]);
    await put("a/AGENTS.md", "0123456789");
    const capped = await find("read", { path: "a/x" }, {}, { ...LIMITS, callBytes: 30 });
    expect(capped.map((file) => file.path)).toEqual(["/workspace/AGENTS.md"]);
    expect(await find("read", { path: "a/x" }, {}, { ...LIMITS, callBytes: 0 })).toEqual([]);
  });

  it("orders removed and new files by depth", () => {
    const files = agentsMdFiles(
      {
        workspace: "/w",
        folders: ["/workspace", "/workspace/a"],
        files: [{ path: "/workspace/a/AGENTS.md", size: 1, bytes: new TextEncoder().encode("A") }],
      },
      { "/workspace/AGENTS.md": "old" },
      LIMITS,
    );
    expect(files.map((file) => [file.path, file.status])).toEqual([
      ["/workspace/AGENTS.md", "removed"],
      ["/workspace/a/AGENTS.md", "new"],
    ]);
  });
});

describe("a sandbox tool call with the lookup", () => {
  it("carries the files on a completed outcome, and nothing without the engine's ask", async () => {
    await put("AGENTS.md", "Root rules.");
    await put("notes.txt", "hello");
    const run = (agentsMd?: { known: Record<string, string> }) =>
      runSandboxTool(handle, "read", { path: "notes.txt" }, signal, () => undefined, DEFAULT_SANDBOX_TOOL_LIMITS, undefined, agentsMd);
    expect(await run({ known: {} })).toEqual({
      kind: "completed",
      output: "1\thello",
      agentsMd: { files: [expect.objectContaining({ path: "/workspace/AGENTS.md", text: "Root rules." })] },
    });
    expect(await run()).toEqual({ kind: "completed", output: "1\thello" });
    // A failed call brings nothing.
    expect(
      await runSandboxTool(handle, "read", { path: "missing.txt" }, signal, () => undefined, DEFAULT_SANDBOX_TOOL_LIMITS, undefined, {
        known: {},
      }),
    ).toMatchObject({ kind: "failed", code: "sandbox.not_found" });
  });

  it("leaves the outcome as it is when the lookup fails", async () => {
    const failing = {
      ...handle,
      exec: async (request: Parameters<SandboxHandle["exec"]>[0], abort: AbortSignal) => {
        if (request.command.includes("AGENTS.md")) throw new Error("gone");
        return handle.exec(request, abort);
      },
    } as SandboxHandle;
    await put("AGENTS.md", "Root rules.");
    expect(
      await runSandboxTool(failing, "bash", { command: "echo hi" }, signal, () => undefined, DEFAULT_SANDBOX_TOOL_LIMITS, undefined, {
        known: {},
      }),
    ).toEqual({ kind: "completed", output: { exitCode: 0, stdout: "hi\n", stderr: "" } });
  });
});
