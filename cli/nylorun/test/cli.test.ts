import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * Run the built `nylorun` in an empty directory, with an empty home directory.
 */
function nylorun(args: string[]) {
  const cwd = mkdtempSync(join(tmpdir(), "nylorun-cli-"));
  dirs.push(cwd);
  const result = spawnSync(process.execPath, [join(process.cwd(), "dist/cli.js"), ...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      HOME: join(cwd, "user"),
      PATH: dirname(process.execPath),
    },
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe("nylorun", () => {
  it("--version prints the CLI's version", () => {
    const version = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;
    for (const flag of ["--version", "-v"]) expect(nylorun([flag])).toMatchObject({ code: 0, stdout: `${version}\n` });
  });

  it("lists its commands, each with its own help", () => {
    const { code, stdout } = nylorun(["--help"]);
    expect(code).toBe(0);
    expect([...stdout.matchAll(/^ {2}([a-z]+) /gm)].map((match) => match[1])).toEqual(["guide", "tasks", "run", "exec", "finish", "runs", "computers", "copy", "serve", "init", "check", "run", "migrate"]);
    for (const command of ["init", "check", "run", "serve", "migrate", "tasks", "exec", "finish", "runs", "computers", "copy"]) {
      const help = nylorun([command, "--help"]);
      expect({ code: help.code, stderr: help.stderr }).toEqual({ code: 0, stderr: "" });
      expect(help.stdout).toMatch(new RegExp(`nylorun ${command}`));
    }
  });

  it("says how to start Nylorun when it isn't running", () => {
    const { code, stderr } = nylorun(["runs"]);
    expect(code).toBe(1);
    expect(stderr).toContain("Open the Nylorun app, or run `nylorun serve`");
  });

  it.each([
    [["up"], /^Unknown command up\./],
    [["check", "--nope"], /^Unknown option --nope\./],
    [["init"], /^Usage: nylorun init <path>/],
    [["migrate", "folder", "x"], /^nylorun migrate folder <dir> --to/],
  ])("%j says what is wrong (exit 2)", (args, message) => {
    const { code, stderr } = nylorun(args);
    expect(code).toBe(2);
    expect(stderr).toMatch(message);
  });
});
