import { CliError } from "./errors.js";
import { readClusterFile } from "./sandbox/cluster-file.js";
import { contexts, localContext, NO_CLUSTER, spawnKubectl, type KubectlRunner } from "./sandbox/kubectl.js";
import {
  checkDocker,
  defaultStackDeps,
  readStackStatus,
  type Check,
  type StackDeps,
  type StackStatus,
} from "./stack/index.js";

/** Oldest Node nylorun and the developer's application run on. */
const MIN_NODE_MAJOR = 24;

export interface StackDoctorReport {
  node: { version: string; ok: boolean };
  docker: Check;
  compose?: Check;
  tenant?: Pick<
    StackStatus,
    "name" | "project" | "home" | "state" | "runtime" | "tenant" | "studio" | "gateway" | "harness"
  >;
  /** Why no Tenant was checked: none is selected here (a project without a link). */
  noTenant?: string;
  /**
   * The cluster sandboxes run on (every sandbox is a pod): the Tenant's, else a local one
   * `nylorun local sandbox enable` would pick. Not a failure: agents of kind none need none.
   */
  kubernetes?: { ok: boolean; context?: string; enabled: boolean; problem?: string };
}

/** Where this machine's sandboxes can run: the Tenant's cluster, a local one, or the fix. */
async function checkKubernetes(kubectl: KubectlRunner, home: string | undefined): Promise<StackDoctorReport["kubernetes"]> {
  const enabled = home === undefined ? undefined : await readClusterFile(home);
  if (enabled) return { ok: true, context: enabled.context, enabled: true };
  let known: string[];
  try {
    known = await contexts(kubectl);
  } catch (error) {
    return { ok: false, enabled: false, problem: `${error instanceof Error ? error.message : String(error)} ${NO_CLUSTER}` };
  }
  const context = localContext(known);
  if (context === undefined)
    return {
      ok: false,
      enabled: false,
      problem: known.length === 0 ? NO_CLUSTER : `${NO_CLUSTER} Or pass one of your contexts with --context: ${known.join(", ")}.`,
    };
  return { ok: true, context, enabled: false };
}

/**
 * `nylorun doctor`: check the prerequisites of a local Tenant (Node 24+,
 * Docker, Compose v2, and a Kubernetes cluster for its sandboxes) and, when they pass, the
 * Tenant's health. A missing cluster is a warning: agents of kind none run without one. Prints the fix
 * for each problem and returns 1 when a prerequisite is missing or a running
 * Tenant is unhealthy; installs and starts nothing.
 */
export async function doctorStack(options: {
  json: boolean;
  env?: Readonly<Record<string, string | undefined>>;
  /** Command dependencies (tests). */
  deps?: StackDeps;
  /** kubectl; default the one on PATH, unless `deps` are given (tests): then none is checked. */
  kubectl?: KubectlRunner;
  log?: (line: string) => void;
}): Promise<number> {
  const log = options.log ?? ((line: string) => console.log(line));
  const deps = options.deps ?? defaultStackDeps(options.env ?? process.env);
  const nodeOk = Number(process.versions.node.split(".")[0]) >= MIN_NODE_MAJOR;
  const checks = await checkDocker(deps.docker);
  const report: StackDoctorReport = {
    node: { version: process.versions.node, ok: nodeOk },
    ...checks,
  };
  if (checks.docker.ok && checks.compose?.ok) {
    try {
      const status = await readStackStatus(deps);
      report.tenant = {
        name: status.name,
        project: status.project,
        home: status.home,
        state: status.state,
        runtime: status.runtime,
        ...(status.tenant ? { tenant: status.tenant } : {}),
        studio: status.studio,
        gateway: status.gateway,
        harness: status.harness,
      };
    } catch (error) {
      if (!(error instanceof CliError) || error.exitCode !== 2) throw error;
      report.noTenant = error.message;
    }
  }
  const kubectl = options.kubectl ?? (options.deps ? undefined : spawnKubectl(options.env ?? process.env));
  if (kubectl) report.kubernetes = await checkKubernetes(kubectl, report.tenant?.home);
  const broken =
    report.tenant?.state === "running" &&
    (!report.tenant.runtime.healthy ||
      !report.tenant.gateway.healthy ||
      (report.tenant.harness.mode === "remote" && !report.tenant.harness.healthy) ||
      (report.tenant.tenant !== undefined && report.tenant.tenant.state !== "open"));
  const failed =
    !nodeOk || !checks.docker.ok || checks.compose?.ok === false || broken;
  if (options.json) {
    log(JSON.stringify(report, null, 2));
    return failed ? 1 : 0;
  }
  const line = (check: Check | undefined) =>
    check === undefined
      ? "- not checked"
      : check.ok
        ? `✓ ${check.version}`
        : `✗ ${check.problem}`;
  const rows: [string, string][] = [
    [
      "node",
      nodeOk
        ? `✓ ${process.versions.node}`
        : `✗ ${process.versions.node}: install Node ${MIN_NODE_MAJOR} or newer`,
    ],
    ["docker", line(checks.docker)],
    ["compose", line(checks.compose)],
  ];
  const local = report.tenant;
  if (report.noTenant) rows.push(["tenant", `- ${report.noTenant}`]);
  if (local) {
    rows.push([
      "tenant",
      local.state === "absent"
        ? `- ${local.name} not created under ${local.home}: run nylorun up`
        : local.state === "stopped"
          ? `- ${local.name} stopped (Compose project ${local.project}): run nylorun up`
          : local.runtime.healthy
            ? `✓ ${local.name} running (Compose project ${local.project})`
            : `✗ ${local.name} running, but the Runtime does not answer: see nylorun status and nylorun local logs runtime`,
    ]);
    if (local.state === "running") {
      rows.push([
        "runtime",
        local.runtime.healthy
          ? `✓ ${local.runtime.url ?? "?"} · ${local.runtime.version ?? "?"}`
          : `✗ ${local.runtime.url ?? "?"} not answering`,
      ]);
      rows.push([
        "gateway",
        local.gateway.healthy
          ? `✓ ${local.gateway.state} · combined packing (runtime: core,loop; gateway: gates)`
          : `✗ ${local.gateway.state}: model calls fail; see nylorun local logs gateway`,
      ]);
      rows.push([
        "harness",
        local.harness.mode === "in-process"
          ? "- in-process (NYLORUN_HARNESS=in-process in .env)"
          : local.harness.healthy
            ? `✓ ${local.harness.state} · remote (agent turns, MCP servers, workspaces)`
            : `✗ ${local.harness.state}: turns do not run; see nylorun local logs harness`,
      ]);
      if (local.tenant)
        rows.push([
          "tenant id",
          local.tenant.state === "open"
            ? `✓ ${local.tenant.id ?? "?"} open`
            : `✗ ${local.tenant.id ?? "?"} unavailable${local.tenant.cause || local.tenant.message ? `: ${[local.tenant.cause, local.tenant.message].filter(Boolean).join(": ")}` : " (opening)"}`,
        ]);
      rows.push(["studio", `${local.studio.url ?? "?"} · ${local.studio.state}`]);
    }
  }
  const cluster = report.kubernetes;
  if (cluster)
    rows.push([
      "kubernetes",
      !cluster.ok
        ? `! ${cluster.problem}`
        : cluster.enabled
          ? `✓ sandboxes run as pods on ${cluster.context}`
          : `- ${cluster.context} found; run nylorun local sandbox enable to run this Tenant's sandboxes on it`,
    ]);
  const width = Math.max(...rows.map(([key]) => key.length)) + 2;
  for (const [key, value] of rows) log(`  ${key.padEnd(width)}${value}`);
  return failed ? 1 : 0;
}
