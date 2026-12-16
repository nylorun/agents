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
 * Run the built `nylorun` in an empty directory, with an empty home directory (`HOME`, so
 * `~/.nylorun` is empty too) and without Docker on PATH.
 */
function nylorun(args: string[], env: Record<string, string> = {}, entry = "dist/cli.js") {
  const cwd = mkdtempSync(join(tmpdir(), "nylorun-cli-"));
  dirs.push(cwd);
  const result = spawnSync(process.execPath, [join(process.cwd(), entry), ...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      HOME: join(cwd, "user"),
      PATH: dirname(process.execPath),
      NYLORUN_HOME: "",
      NYLORUN_TENANT: "",
      ...env,
    },
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe("nylorun", () => {
  it("--version prints the CLI's version", () => {
    const version = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;
    for (const flag of ["--version", "-v"]) expect(nylorun([flag])).toMatchObject({ code: 0, stdout: `${version}\n` });
  });

  it("lists the installation's commands and the groups", () => {
    const { code, stdout } = nylorun(["--help"]);
    expect(code).toBe(0);
    expect(stdout).toMatch(/up\|start \[--tenant <name>\]/);
    expect(stdout).toMatch(/down\|stop/);
    expect(stdout).toMatch(/^ {2}doctor sandbox \[--tenant <name>\] \[--json\]/m);
    expect(stdout).toMatch(/^ {2}apply \[<dir>\.\.\.\] \[--dry-run\] \[--if-match <n>\] \[--watch \[--save\]\]$/m);
    expect(stdout).toMatch(/^ {2}chat <agent>\[@<n>\] \[--session <id>\] \[--message <text>\]$/m);
    expect(stdout).toMatch(
      /^ {2}migrate v8 <agent\.json> \[--runtime <environment-manifest\.json>\] \[--name <name>\] \[--out <dir>\]$/m,
    );
    expect(stdout).not.toMatch(/^ {2}agent-manifests/m);
    expect(stdout).toMatch(/^ {2}agents {8}list \| get \| versions \| diff \| rm$/m);
    expect(stdout).not.toMatch(/^ {2}workspaces/m);
    expect(stdout).toMatch(/^ {2}sessions {6}list \| create \| get \| rm \| send/m);
    expect(stdout).not.toMatch(/^ {2}environments/m);
    expect(stdout).toMatch(/^ {2}files {9}list \| get \| upload/m);
    expect(stdout).toMatch(
      /^ {2}tenant {8}reset \| keys \| signing-keys \| models \| usage \| calls \| budgets \| tool-policy \|\n {16}settings \| coverage \| mcp$/m,
    );
    expect(stdout).toMatch(/^ {2}local {9}ls \| delete \| logs \| reset \| sandbox \| telemetry/m);
    expect(stdout).not.toMatch(/\bnylo\b|legacy|\bdev\b|configure/i);
    expect(stdout).not.toMatch(/^ {2}(up|down|status|studio)\b.*--name/m);
  });

  it("lists every agents and sessions command each group's help names", () => {
    const top = nylorun(["--help"]).stdout;
    for (const name of ["agents", "sessions"]) {
      const group = top.match(new RegExp(`^ {2}${name} +.*(\\n {16}.*)*`, "m"))![0];
      const commands = [...nylorun([name, "--help"]).stdout.matchAll(/^ {2}([a-z][a-z-]*)\b/gm)].map((m) => m[1]!);
      expect(commands.length).toBeGreaterThan(3);
      for (const command of new Set(commands)) expect(group).toMatch(new RegExp(`(^|[ |])${command}( |$)`, "m"));
    }
    const sandbox = [...nylorun(["sessions", "sandbox", "--help"]).stdout.matchAll(/^ {2}([a-z][a-z-]*)\b/gm)].map((m) => m[1]!);
    expect(sandbox).toEqual(expect.arrayContaining(["get", "computer", "stop", "reset", "snapshot", "versions", "restore", "delete-version", "events"]));
  });

  it.each([
    [["migrate", "v8"], /^Usage: nylorun migrate v8 <agent\.json>.*--name <name>/],
    [["apply", "agent"], /^Usage: nylorun apply /],
    [["chat", "hello"], /^Usage: nylorun chat <agent>\[@<n>\] \[--session <id>\]/],
    [["agents", "get"], /^Usage: nylorun agents get <name>\[@<n>\]\n\nEvery command takes --tenant <name>/],
    [["agents", "diff"], /^Usage: nylorun agents diff <name> <from> <to>/],
    [["sessions", "sandbox", "get"], /^Usage: nylorun sessions sandbox get <session>\n\nEvery command takes --tenant <name>/],
    [["sessions", "sandbox"], /^nylorun sessions sandbox <command>/],
    [["sessions", "secrets"], /^nylorun sessions secrets <command>/],
    [["sessions", "exec", "s1"], /^Usage: nylorun sessions exec <id>/],
    [["files", "zip"], /^Usage: nylorun files zip/],
    [["tenant", "reset"], /^Usage: nylorun tenant reset /],
    [["tenant", "keys"], /^Usage:\n {2}keys put <id>/],
    [["tenant", "keys", "put"], /^Usage: nylorun tenant keys put <id>/],
    [["tenant", "signing-keys"], /^Usage:\n {2}signing-keys list/],
    [["tenant", "models"], /^Usage:\n {2}models catalog/],
    [["tenant", "models", "set"], /^Usage: nylorun tenant models set/],
    [["tenant", "budgets"], /^Usage: nylorun tenant budgets \[get \| put <file\|->\]/],
    [["tenant", "settings"], /^Usage:\n {2}settings sandbox [^]*settings limits/],
    [["tenant", "settings", "limits"], /^Usage: nylorun tenant settings limits/],
    [["tenant", "coverage"], /^Usage: nylorun tenant coverage --agent <name>\[@<n>\] --session <id>/],
    [["tenant", "mcp"], /^Usage:\n {2}mcp inspect <url>/],
    [["tenant", "usage"], /^Usage: nylorun tenant usage /],
    [["up"], /^Usage: nylorun (up|start) /],
    [["status"], /^Usage: nylorun status /],
    [["doctor"], /^Usage: nylorun doctor \[--json\]/],
    [["doctor", "sandbox"], /^Usage: nylorun doctor sandbox /],
    [["local", "logs"], /^Usage: nylorun local logs /],
    [["local", "sandbox", "status"], /^Usage: nylorun local sandbox status /],
    [["local", "telemetry", "enable"], /^Usage: nylorun local telemetry /],
  ])("%j --help prints its own usage (exit 0)", (args, usage) => {
    for (const help of ["--help", "-h"]) {
      const { code, stdout, stderr } = nylorun([...args, help]);
      expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
      expect(stdout).toMatch(usage);
    }
    expect(nylorun(["tenant", "settings", "--help"]).stdout).not.toMatch(/budgets|tool-policy|coverage/);
  });

  it("prints the Runtime flags once in export and pull --help, and names no retired feature", () => {
    for (const args of [["export"], ["pull"]]) {
      const { stdout } = nylorun([...args, "--help"]);
      expect(stdout.match(/^Every command takes --tenant/gm)).toHaveLength(1);
      expect(stdout).not.toMatch(/tools\/|triggers\//);
    }
    expect(nylorun(["--help"]).stdout).not.toMatch(/trigger/);
    expect(nylorun(["tenant", "settings", "--help"]).stdout).not.toMatch(/engine/);
    expect(nylorun(["migrate", "v8", "--help"]).stdout).not.toMatch(/agents save/);
  });

  it("each group has its own help", () => {
    expect(nylorun(["local", "--help"]).stdout).toMatch(/^ {2}delete <tenant> --yes/m);
    expect(nylorun(["tenant", "--help"]).stdout).toMatch(/^ {2}keys put <id> \[--management\] \[--tenant <name>\]/m);
    expect(nylorun(["sessions", "secrets", "--help"]).stdout).toMatch(/^ {2}put <session> <name> <secret\.json\|->/m);
    expect(nylorun(["sessions", "--help"]).stdout).toMatch(/^ {2}sandbox <command> /m);
    expect(nylorun(["agents", "--help"]).stdout).toMatch(/^ {2}versions <name> /m);
    expect(nylorun(["sessions", "--help"]).stdout).toMatch(/^ {2}exec <id> \[--timeout <s>\] -- <command>/m);
    expect(nylorun(["files", "--help"]).stdout).toMatch(/^ {2}upload <file\|->/m);
    expect(nylorun(["local", "sandbox", "--help"]).stdout).toMatch(/sandbox enable \[--context <name>\]/);
  });

  it("the agent commands have their own help", () => {
    expect(nylorun(["agents", "--help"]).stdout).toMatch(/^ {2}get <name>\[@<n>\]/m);
    expect(nylorun(["apply", "--help"]).stdout).toMatch(/^ {2}--if-match <n> /m);
    expect(nylorun(["migrate", "--help"]).stdout).toMatch(/^ {2}--runtime <file> /m);
  });

  it.each([
    [["dev"], /npx nylorun start/],
    [["dev", "--ephemeral"], /npx nylorun start/],
    [["legacy", "stop"], /^nylorun <command>/],
    [["stack", "start"], /^nylorun <command>/],
    [["doctor", "stack"], /Usage: nylorun doctor \[--json\]/],
    [["logs"], /^nylorun logs moved: nylorun local logs$/m],
    [["ls"], /^nylorun ls moved: nylorun local ls$/m],
    [["delete", "x", "--yes"], /^nylorun delete moved: nylorun local delete$/m],
    [["telemetry"], /^nylorun telemetry moved: nylorun local telemetry$/m],
    [["reset", "--yes"], /nylorun local reset deletes a local Tenant's volumes; nylorun tenant reset/],
    [["key", "put", "x"], /^nylorun key moved: nylorun tenant keys put\|list\|rm$/m],
    [["mcp", "inspect", "x"], /^nylorun mcp moved: nylorun tenant mcp inspect <url>$/m],
    [["configure"], /^nylorun configure is nylorun tenant models set$/m],
    [["access", "signing-keys", "list"], /nylorun tenant signing-keys/],
    [["env"], /nylorun env was removed: the SDKs read the Project link themselves/],
    [["status", "--env"], /nylorun env was removed/],
    [["sandbox", "ls"], /^nylorun sandbox ls moved: nylorun sessions list \(each session owns its sandbox\)$/m],
    [["sandbox", "rm", "x"], /^nylorun sandbox rm moved: nylorun sessions rm <session> \(its sandbox goes with it\)$/m],
    [["sandbox", "enable"], /^nylorun sandbox moved: nylorun local sandbox enable$/m],
    [["local", "sandbox", "ls"], /^nylorun sandbox ls moved: nylorun sessions list/m],
    [["local", "nothing"], /^Unknown local command nothing\./m],
    [["tenant"], /^nylorun tenant <command>/m],
    [["tenant", "list"], /^Unknown tenant command list\./m],
    [["tenant", "keys"], /keys put <id>/],
    [["tenant", "keys", "put"], /Usage: nylorun tenant keys put <id>/],
    [["tenant", "models"], /^ {2}models set --provider <id> --model <id>/m],
    [["tenant", "models", "set", "--provider", "openai"], /Pass both --provider and --model/],
    [["tenant", "budgets", "put"], /Usage: nylorun tenant budgets \[get \| put <file\|->\]/],
    [["tenant", "reset", "--sessions", "--all"], /Pass only one of --sessions, --all/],
    [["tenant", "reset", "--environments"], /--environments was removed: each session owns its sandbox/],
    [["tenant", "reset", "--agents"], /--agents was removed/],
    [["tenant", "reset", "--workspaces"], /--workspaces was removed: each session owns its sandbox, so --sessions clears every sandbox too/],
    [["environments"], /^nylorun environments was removed: each session owns its sandbox/m],
    [["environments", "list"], /^nylorun environments was removed/m],
    [["agents"], /^nylorun agents <command>/m],
    [["workspaces"], /^nylorun workspaces was removed: each session owns its sandbox and secrets/m],
    [["workspaces", "list"], /^nylorun workspaces was removed/m],
    [["agents", "save", "agent.json"], /Publish an agent with nylorun apply <dir>/],
    [["agents", "put", "a1"], /Agents are definitions now: publish one with nylorun apply <dir>/],
    [["agents", "stop", "a1"], /Agents are definitions now; this is nylorun sessions sandbox stop, by session/],
    [["agents", "secrets", "list", "a1"], /Agents are definitions now; this is nylorun sessions secrets, by session/],
    [["agents", "pin", "a1", "2"], /nylorun agents pin was removed: a session keeps the version it opened on/],
    [["agents", "fork", "a1", "a2"], /nylorun agents fork was removed/],
    [["agents", "triggers", "list", "a1"], /nylorun agents triggers was removed: memory and triggers are not served/],
    [["sessions", "create", "--agent", "a", "--workspace", "w1"], /--workspace was removed: each session owns its sandbox/],
    [["chat", "a", "--workspace", "w1"], /--workspace was removed: each session owns its sandbox/],
    [["agent-manifests"], /^nylorun agent-manifests is nylorun agents/m],
    [["agent-manifests", "get", "triage"], /^nylorun agent-manifests is nylorun agents/m],
    [["agents", "get", "bad name"], /is not an agent's name/],
    [["apply", "--agent"], /apply --agent was removed: apply publishes the agent/],
    [["apply", ".", "--agent=bot"], /apply --agent was removed/],
    [["sessions", "create", "--agent", "bad name"], /--agent is an agent's name/],
    [["sessions", "list", "--manifest", "triage"], /--manifest was removed: agents are definitions now/],
    [["migrate"], /^nylorun migrate v8 <agent\.json>/m],
    [["migrate", "v7", "a.json"], /nylorun migrate knows v8, folder and pod only/],
    [["sessions", "create", "--agent", "a", "--owner", "u", "--environment", "e"], /--environment was removed: a session names an agent/],
    [["sessions", "nope"], /^Unknown sessions command nope\./m],
    [["files"], /^nylorun files <command>/m],
    [["artifacts"], /^nylorun artifacts is nylorun files/m],
    [["sessions", "send", "s1"], /Nothing to send/],
    [["sessions", "send", "s1", "hi", "--data", "1"], /--data is a message of its own/],
    [["sessions", "exec", "s1", "ls"], /Usage: nylorun sessions exec <id>/],
    [["sessions", "list", "--scope", "sessions:own"], /--scope needs --as <subject>/],
    [["sessions", "list", "--as", "u1", "--scope", "everything"], /Unknown scope everything/],
    [["sessions", "send", "s1", "--file", "a@x"], /the version must be a positive number/],
    [["sessions", "sandbox", "restore", "s1", "v2"], /The version is a positive number or latest/],
    [["sessions", "list", "--metadata", "nokey"], /--metadata must be key=value/],
    [["sessions", "create", "--agent", "a", "--from", "s0@x"], /--from is <session>/],
    [["files", "upload", "-"], /Name the file with --name/],
    [["files", "upload", "a.txt"], /Name the session the file is for with --session/],
    [["files", "zip", "a1"], /Usage: nylorun files zip/],
    [["doctor", "sandbox", "--tenant"], /Usage: nylorun doctor sandbox \[--tenant <name>\] \[--json\]/],
  ])("%j names its replacement (exit 2)", (args, message) => {
    const { code, stderr } = nylorun(args);
    expect(code).toBe(2);
    expect(stderr).toMatch(message);
  });

  it("acts on the default Tenant outside a project, and lists none on an empty machine", () => {
    const status = nylorun(["status"]);
    expect(status.code).toBe(3);
    expect(status.stdout).toMatch(/^Tenant {6}default absent \(nothing under .*user\/\.nylorun\/tenants\/default; run "nylorun start"\)/);
    expect(nylorun(["start"]).stderr).toMatch(/docker command was not found/);
    expect(nylorun(["status", "--tenant", "tn_x"]).stderr).toMatch(/not a Tenant id/);
    const ls = nylorun(["local", "ls"]);
    expect(ls.code).toBe(0);
    expect(ls.stdout).toMatch(/^No Tenants on this machine\./);
    const deleted = nylorun(["local", "delete", "nothing", "--yes"]);
    expect(deleted.code).toBe(3);
  });

  it("the tenant and agents groups need a running local Tenant, or a remote installation", () => {
    const keys = nylorun(["tenant", "signing-keys", "list"]);
    expect(keys.code).toBe(3);
    expect(keys.stderr).toMatch(/No Tenant default under .*Run "nylorun start" first/);
    // NYLORUN_RUNTIME_URL alone is an app's: it names no installation for the Management API.
    expect(nylorun(["tenant", "reset"], { NYLORUN_RUNTIME_URL: "http://127.0.0.1:9" }).code).toBe(3);
    const remote = nylorun(["status"], {
      NYLORUN_RUNTIME_URL: "http://127.0.0.1:9",
      NYLORUN_MANAGEMENT_KEY: "cd".repeat(32),
    });
    expect(remote.code).toBe(1);
    expect(remote.stderr).toMatch(/The installation at http:\/\/127\.0\.0\.1:9 did not answer/);
  });
});

describe("nylo (part of nylorun now)", () => {
  it.each([
    [["status"], /^nylo is part of nylorun now: nylo status is nylorun status\. A later nylorun release removes nylo\.$/m],
    [["reset", "--all"], /nylo reset is nylorun tenant reset\./],
    [["access", "signing-keys", "list"], /nylo access is nylorun tenant signing-keys list\|rotate\|revoke\./],
    [["configure"], /nylo configure is nylorun tenant models set\./],
    [["doctor", "sandbox"], /nylo doctor is nylorun doctor sandbox\./],
    [["env"], /nylo env is nothing: the SDKs read the Project link themselves/],
    [[], /^nylo is part of nylorun now: run nylorun --help\. A later nylorun release removes nylo\.$/m],
  ])("%j names the nylorun command (exit 2)", (args, message) => {
    const { code, stdout, stderr } = nylorun(args, {}, "dist/nylo.js");
    expect(code).toBe(2);
    expect(stdout).toBe("");
    expect(stderr).toMatch(message);
  });
});
