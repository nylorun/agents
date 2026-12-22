/**
 * The pod engine's disk setup (`harness/setup.ts`): input files then commands, once
 * per volume (the marker), a failure reported and the setup run again when core says so.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { localExec } from "../../src/adapters/sandbox/local.js";
import type { DiskSetup, DiskSetupReport } from "../../src/harness/pod.js";
import { prepareDisk } from "../../src/harness/setup.js";

let root: string;
const logger = { info: () => undefined, warn: () => undefined };

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "nylorun-disk-setup-"));
  await writeFile(join(root, "volume-id"), "vol-1\n");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** A host that serves one file and one folder, and keeps every report. */
function host(setup: DiskSetup, retries: (DiskSetup | undefined)[] = []) {
  const reports: DiskSetupReport[] = [];
  const files = new Map<string, Response>();
  return {
    reports,
    setup,
    async setupState() {
      const next = retries.shift();
      return next === undefined ? { retry: false } : { retry: true, setup: next };
    },
    async reportSetup(report: DiskSetupReport) {
      reports.push(report);
    },
    async setupFile(index: number, path?: string) {
      void files;
      if (index === 0 && path === undefined)
        return new Response("seed\n", { headers: { "x-nylorun-artifact-kind": "file" } });
      if (index === 1 && path === undefined)
        return Response.json(
          { entries: [{ path: "a.txt", size: 2 }, { path: "deep/b.txt", size: 2 }] },
          { headers: { "x-nylorun-artifact-kind": "folder" } },
        );
      if (index === 1 && path === "a.txt") return new Response("a\n");
      if (index === 1 && path === "deep/b.txt") return new Response("b\n");
      return new Response("", { status: 404 });
    },
  };
}

const exec = localExec({ env: { PATH: process.env.PATH }, workspace: "/tmp" });

describe("prepareDisk", () => {
  it("copies the files, runs the commands with the variables, and skips a volume it already set up", async () => {
    const work = join(root, "workspace");
    const setup: DiskSetup = {
      recipeVersion: 2,
      files: [
        { index: 0, path: join(work, "seed.txt") },
        { index: 1, path: join(work, "tree") },
      ],
      commands: [
        { command: 'cat seed.txt tree/a.txt tree/deep/b.txt > all.txt; echo "$REGION" > region.txt', cwd: work, timeoutMs: 10_000 },
      ],
      environment: { REGION: "eu-west-1" },
    };
    const fake = host(setup);
    const options = { host: fake, exec, volumeFile: join(root, "volume-id"), markerFile: join(root, "setup.json"), logger };
    await prepareDisk(options);
    expect(await readFile(join(work, "all.txt"), "utf8")).toBe("seed\na\nb\n");
    expect(await readFile(join(work, "region.txt"), "utf8")).toBe("eu-west-1\n");
    expect(JSON.parse(await readFile(join(root, "setup.json"), "utf8"))).toEqual({
      volumeId: "vol-1",
      recipeVersion: 2,
      status: "ok",
    });
    // Each step that ran, timed, for the session's setup event.
    expect(fake.reports).toEqual([
      {
        status: "ok",
        reason: "new_disk",
        durationMs: expect.any(Number),
        steps: [
          { kind: "file", path: join(work, "seed.txt"), durationMs: expect.any(Number) },
          { kind: "file", path: join(work, "tree"), durationMs: expect.any(Number) },
          { kind: "command", command: setup.commands[0]!.command, cwd: work, exitCode: 0, durationMs: expect.any(Number) },
        ],
      },
    ]);

    // The same volume: nothing runs again.
    await rm(join(work, "all.txt"));
    await prepareDisk(options);
    await expect(readFile(join(work, "all.txt"), "utf8")).rejects.toThrow();
    expect(fake.reports).toHaveLength(1);

    // A new volume (a reset): it runs again.
    await writeFile(join(root, "volume-id"), "vol-2\n");
    await prepareDisk(options);
    expect(await readFile(join(work, "all.txt"), "utf8")).toBe("seed\na\nb\n");
  });

  it("runs a new version's setup on the same volume once its hash differs", async () => {
    const work = join(root, "workspace");
    const one: DiskSetup = {
      recipeVersion: 1,
      setupHash: "a".repeat(64),
      files: [],
      commands: [{ command: "echo one >> runs.txt", cwd: work, timeoutMs: 10_000 }],
      environment: {},
    };
    const options = (setup: DiskSetup) => ({
      host: host(setup),
      exec,
      volumeFile: join(root, "volume-id"),
      markerFile: join(root, "setup.json"),
      logger,
    });
    await prepareDisk(options(one));
    expect(JSON.parse(await readFile(join(root, "setup.json"), "utf8"))).toEqual({
      volumeId: "vol-1",
      recipeVersion: 1,
      setupHash: "a".repeat(64),
      status: "ok",
    });
    // The same setup at another recipe version (a change elsewhere): nothing runs again.
    await prepareDisk(options({ ...one, recipeVersion: 2 }));
    expect(await readFile(join(work, "runs.txt"), "utf8")).toBe("one\n");
    // Another setup: it runs on the volume as it is.
    const two: DiskSetup = { ...one, recipeVersion: 3, setupHash: "b".repeat(64), commands: [{ command: "echo two >> runs.txt", cwd: work, timeoutMs: 10_000 }] };
    await prepareDisk(options(two));
    expect(await readFile(join(work, "runs.txt"), "utf8")).toBe("one\ntwo\n");
    expect(JSON.parse(await readFile(join(root, "setup.json"), "utf8")).setupHash).toBe("b".repeat(64));
  });

  it("reports a failed command with its exit code and output, then runs the setup core hands back", async () => {
    const work = join(root, "workspace");
    const failing: DiskSetup = {
      recipeVersion: 1,
      files: [],
      commands: [{ command: "echo partial; exit 3", cwd: work, timeoutMs: 10_000 }],
      environment: {},
    };
    const fixed: DiskSetup = { ...failing, recipeVersion: 2, commands: [{ command: "echo fixed > ok.txt", cwd: work, timeoutMs: 10_000 }] };
    const fake = host(failing, [undefined, fixed]);
    await prepareDisk({
      host: fake,
      exec,
      volumeFile: join(root, "volume-id"),
      markerFile: join(root, "setup.json"),
      logger,
      pollMs: 10,
    });
    expect(fake.reports[0]).toMatchObject({
      status: "failed",
      index: 0,
      exitCode: 3,
      reason: "new_disk",
      steps: [{ kind: "command", command: "echo partial; exit 3", cwd: work, exitCode: 3 }],
    });
    expect(fake.reports[0]!.output).toContain("partial");
    expect(fake.reports[1]).toMatchObject({ status: "ok", steps: [{ kind: "command", command: "echo fixed > ok.txt", exitCode: 0 }] });
    expect(await readFile(join(work, "ok.txt"), "utf8")).toBe("fixed\n");
    expect(JSON.parse(await readFile(join(root, "setup.json"), "utf8")).recipeVersion).toBe(2);
  });

  it("skips a seeded volume, but on a fork onto other setup waits for the written disk and runs it", async () => {
    const work = join(root, "workspace");
    const setup: DiskSetup = {
      recipeVersion: 1,
      files: [],
      commands: [{ command: "cat carried.txt > seen.txt", cwd: work, timeoutMs: 10_000 }],
      environment: {},
    };
    const options = { exec, volumeFile: join(root, "volume-id"), markerFile: join(root, "setup.json"), logger, pollMs: 10 };
    // Seeded from a version of the same setup: the version holds what it made.
    const seeded = { ...host(setup), seeded: true };
    await prepareDisk({ ...options, host: seeded });
    expect(seeded.reports).toEqual([]);
    expect(JSON.parse(await readFile(join(root, "setup.json"), "utf8")).status).toBe("ok");

    // A fork onto other setup, on a new volume: core answers no retry until it has written the disk.
    await writeFile(join(root, "volume-id"), "vol-2\n");
    const fake = { ...host(setup), seeded: true, afterSeed: true };
    let written = false;
    fake.setupState = async () => (written ? { retry: true, setup } : { retry: false });
    const done = prepareDisk({ ...options, host: fake });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fake.reports).toEqual([]);
    const { mkdir } = await import("node:fs/promises");
    await mkdir(work, { recursive: true });
    await writeFile(join(work, "carried.txt"), "from the source\n");
    written = true;
    await done;
    expect(await readFile(join(work, "seen.txt"), "utf8")).toBe("from the source\n");
    expect(fake.reports).toEqual([
      expect.objectContaining({ status: "ok", reason: "forked", steps: [expect.objectContaining({ command: "cat carried.txt > seen.txt" })] }),
    ]);
    expect(JSON.parse(await readFile(join(root, "setup.json"), "utf8"))).toMatchObject({ volumeId: "vol-2", status: "ok" });
  });

  it("refuses a folder entry that would leave its path", async () => {
    const work = join(root, "workspace");
    const fake = {
      ...host({ recipeVersion: 1, files: [{ index: 1, path: join(work, "tree") }], commands: [], environment: {} }),
      async setupFile(_index: number, path?: string) {
        return path === undefined
          ? Response.json({ entries: [{ path: "../../escape.txt", size: 1 }] }, { headers: { "x-nylorun-artifact-kind": "folder" } })
          : new Response("x");
      },
    };
    const controller = new AbortController();
    const done = prepareDisk({
      host: fake,
      exec,
      volumeFile: join(root, "volume-id"),
      markerFile: join(root, "setup.json"),
      logger,
      pollMs: 10,
      signal: controller.signal,
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    controller.abort();
    await done;
    expect(fake.reports[0]).toMatchObject({ status: "failed" });
    expect(fake.reports[0]!.output).toMatch(/would leave/);
    await expect(readFile(join(root, "escape.txt"), "utf8")).rejects.toThrow();
  });
});

describe("prepareDisk with a session's setup steps", () => {
  it("runs each step once per volume, after the files and before the commands, by id and hash", async () => {
    const work = join(root, "workspace");
    const stop = new AbortController();
    const stepFiles = {
      reports: [] as DiskSetupReport[],
      async setupState() {
        return { retry: false };
      },
      async reportSetup(report: DiskSetupReport) {
        this.reports.push(report);
        // A failure waits for core to ask again: stop there.
        if (report.status === "failed") stop.abort();
      },
      async setupFile(index: number | `s${number}`, path?: string) {
        if (index === "s1" && path === undefined)
          return Response.json({ entries: [{ path: "c.txt", size: 2 }] }, { headers: { "x-nylorun-artifact-kind": "folder" } });
        if (index === "s1" && path === "c.txt") return new Response("c\n");
        return new Response("", { status: 404 });
      },
    };
    const plan = (recipeHash: string, steps: DiskSetup["steps"]): DiskSetup => ({
      recipeVersion: 1,
      setupHash: recipeHash,
      files: [],
      commands: [{ command: "echo recipe >> order.txt", cwd: work, timeoutMs: 10_000 }],
      environment: {},
      steps,
    });
    const clone = { id: "git:repo", hash: "1".repeat(64), index: 0, command: "echo step >> order.txt", cwd: work, timeoutMs: 10_000 };
    const data = { id: "data", hash: "2".repeat(64), index: 1, path: join(work, "data") };
    const run = (setup: DiskSetup) =>
      prepareDisk({
        host: { ...stepFiles, setup },
        exec,
        volumeFile: join(root, "volume-id"),
        markerFile: join(root, "setup.json"),
        logger,
        pollMs: 10,
        signal: stop.signal,
      });

    await run(plan("a".repeat(64), [clone, data]));
    expect(await readFile(join(work, "order.txt"), "utf8")).toBe("step\nrecipe\n");
    expect(await readFile(join(work, "data", "c.txt"), "utf8")).toBe("c\n");
    expect(stepFiles.reports[0]!.steps!.map((step) => ("id" in step ? step.id : step.kind))).toEqual(["git:repo", "data", "command"]);
    expect(JSON.parse(await readFile(join(root, "setup.json"), "utf8"))).toMatchObject({
      status: "ok",
      steps: { "git:repo": clone.hash, data: data.hash },
    });

    // A new version's setup on the same volume: the steps don't run again.
    await run(plan("b".repeat(64), [clone, data]));
    expect(await readFile(join(work, "order.txt"), "utf8")).toBe("step\nrecipe\nrecipe\n");
    expect(stepFiles.reports[1]!.reason).toBe("setup_changed");

    // A step added since: only it runs, with reason `added`.
    const more = { id: "more", hash: "3".repeat(64), index: 2, command: "echo more >> order.txt", cwd: work, timeoutMs: 10_000 };
    await run(plan("b".repeat(64), [clone, data, more]));
    expect(await readFile(join(work, "order.txt"), "utf8")).toBe("step\nrecipe\nrecipe\nmore\n");
    expect(stepFiles.reports[2]).toMatchObject({ status: "ok", reason: "added", steps: [{ id: "more" }] });

    // A step that fails on a new volume: the marker keeps the steps that ran, the setup pending.
    await writeFile(join(root, "volume-id"), "vol-2\n");
    const bad = { id: "bad", hash: "4".repeat(64), index: 3, command: "exit 3", cwd: work, timeoutMs: 10_000 };
    await run(plan("b".repeat(64), [clone, bad]));
    expect(stepFiles.reports[3]).toMatchObject({ status: "failed", step: "bad", exitCode: 3, reason: "new_disk" });
    expect(JSON.parse(await readFile(join(root, "setup.json"), "utf8"))).toMatchObject({
      volumeId: "vol-2",
      status: "pending",
      steps: { "git:repo": clone.hash },
    });
  });
  it("runs a step marked `after` once the commands ran, and a retry runs only that step", async () => {
    const work = join(root, "workspace");
    const reports: DiskSetupReport[] = [];
    let retried = false;
    const stop = new AbortController();
    const setup = (command: string): DiskSetup => ({
      recipeVersion: 1,
      setupHash: "a".repeat(64),
      files: [],
      commands: [{ command: "echo recipe >> order.txt", cwd: work, timeoutMs: 10_000 }],
      environment: {},
      steps: [
        { id: "late", hash: "5".repeat(64), index: 0, command, cwd: work, timeoutMs: 10_000, after: true },
        { id: "early", hash: "6".repeat(64), index: 1, command: "echo early >> order.txt", cwd: work, timeoutMs: 10_000 },
      ],
    });
    const fixed = setup("echo late >> order.txt");
    await prepareDisk({
      host: {
        setup: setup("echo late >> order.txt; exit 4"),
        async setupState() {
          if (retried) return { retry: false };
          retried = true;
          return { retry: true, setup: { ...fixed, steps: [{ ...fixed.steps![0]!, hash: "7".repeat(64) }, fixed.steps![1]!] } };
        },
        async reportSetup(report: DiskSetupReport) {
          reports.push(report);
          if (report.status === "ok") stop.abort();
        },
        async setupFile() {
          return new Response("", { status: 404 });
        },
      },
      exec,
      volumeFile: join(root, "volume-id"),
      markerFile: join(root, "setup.json"),
      logger,
      pollMs: 10,
      signal: stop.signal,
    });
    expect(reports[0]).toMatchObject({ status: "failed", step: "late", exitCode: 4 });
    expect(reports[0]!.steps!.map((step) => ("id" in step ? step.id : step.kind))).toEqual(["early", "command", "late"]);
    // The commands ran before the failure: the retry runs the late step alone.
    expect(reports[1]).toMatchObject({ status: "ok", steps: [{ id: "late" }] });
    expect(await readFile(join(work, "order.txt"), "utf8")).toBe("early\nrecipe\nlate\nlate\n");
    expect(JSON.parse(await readFile(join(root, "setup.json"), "utf8"))).toMatchObject({ status: "ok" });
  });
});
