/**
 * A workspace's sandbox follows its sessions (protocol 19). Each session pins its agent version's
 * runtime when it opens (`Session.runtime`): its kind and its recipe, resolved against the
 * Tenant's limits then. Sessions in one workspace share its sandbox and `/workspace`, so:
 *
 * - **The same sandbox settings** (kind, image, resources, network, setup, files and harness):
 *   the session runs in the sandbox as it is.
 * - **Other settings, while another session in the workspace has a turn** (running, or waiting on
 *   an approval or a question): `409 workspace_sandbox_mismatch`, naming those sessions and the
 *   settings that differ, with what to do.
 * - **Other settings, with no other turn:** the workspace is repointed. Its sandbox runs the
 *   session's recipe from the next start, on the same volume: `/workspace` is kept, and a setup
 *   that differs runs again on it (the engine's setup marker). A running pod is stopped, so the
 *   turn starts it on the new recipe; a workspace with no sandbox yet gets its pod.
 * - **Storage** is fixed once a workspace has a volume: a version with other storage runs in
 *   another workspace (`409 workspace_sandbox_mismatch`).
 * - **A version with no sandbox** (`kind: none`) never conflicts: it runs with no sandbox tools.
 *   It leaves a workspace that has a pod as it is; a workspace with no sandbox follows it as
 *   it would follow a version with the same sandbox settings, so its secret slots apply.
 *
 * Settings that do not restart a sandbox (idle, limits, secret slots) follow the session that
 * repointed it, or the session that starts a turn when no other session has one.
 *
 * Checked when a session opens and at every turn start, under the workspace's row lock.
 *
 * A workspace may hold its own computer settings (`computer`: image, network, setup, variables).
 * Each one it holds replaces the version's in every session's recipe before the comparison, so
 * sessions on versions that differ only there share the computer with no repoint. A change to
 * them (`setWorkspaceComputer`) is the workspace's recipe from its computer's next start: a
 * running computer is not stopped.
 */
import type { AgentVersionPin, EnvironmentKind, EnvironmentRecipe, WorkspaceComputer } from "@nylorun/core/contracts";
import { canonical } from "../store/canonical.js";
import type { Environment, SandboxAgent, Tx } from "../store/types.js";
import { effectiveSandboxConfig, readSandboxConfig } from "../sandbox/tenant-config.js";
import { withinCeiling } from "../sandbox/resolve.js";
import { resolvedRuntime } from "./agent-versions.js";
import { podName } from "../sandbox/pods/name.js";
import { podLifecycleConfig } from "../sandbox/pods/spec.js";
import { requirePods } from "../sandbox/placement.js";
import { reconcileAfter, revokeHost } from "./agents.js";
import type { Session, TenantContext } from "./context.js";
import { fail } from "./http.js";

/** What a session pinned of its version's runtime (protocol 19). */
export interface SessionRuntime {
  readonly kind: EnvironmentKind;
  readonly recipe: EnvironmentRecipe;
  /** The version, with its hash. */
  readonly agent: SandboxAgent;
}

/** The settings two sessions in one workspace must share: a change restarts the sandbox. */
const SANDBOX_FIELDS = ["image", "resources", "network", "setup", "files", "harness"] as const;
/** What follows the session without a restart. Variables are read at each turn start. */
const SOFT_FIELDS = ["lifecycle", "limits", "secrets", "env"] as const;
/** What a workspace's own `computer` may replace. */
const COMPUTER_FIELDS = ["image", "network", "setup", "env"] as const;

/** `recipe` with the settings workspace `computer` holds in place of the version's. */
export function withComputer(recipe: EnvironmentRecipe, computer: WorkspaceComputer | undefined): EnvironmentRecipe {
  if (!computer) return recipe;
  const out: EnvironmentRecipe = { ...recipe };
  if (computer.image !== undefined) out.image = computer.image;
  if (computer.network !== undefined)
    out.network = { allowedHosts: [...new Set(computer.network.allowedHosts.map((host) => host.toLowerCase()))].sort() };
  if (computer.setup !== undefined) {
    if (computer.setup.length > 0) out.setup = computer.setup.map((command) => ({ ...command }));
    else delete out.setup;
  }
  if (computer.env !== undefined) {
    if (Object.keys(computer.env).length > 0) out.env = { ...computer.env };
    else delete out.env;
  }
  return out;
}

/** Refuses `computer` hosts outside the Tenant's network limit, as a version's are refused. */
export async function checkComputer(t: Tx, computer: WorkspaceComputer | null | undefined): Promise<void> {
  const hosts = computer?.network?.allowedHosts ?? [];
  if (hosts.length === 0) return;
  const ceiling = effectiveSandboxConfig(await readSandboxConfig(t)).limits.network;
  const outside = hosts.filter((host) => !withinCeiling(host, ceiling));
  if (outside.length > 0)
    fail(400, `computer.network.allowedHosts includes ${outside.join(", ")}, which this Tenant does not allow.`, {
      code: "computer_invalid",
      fix: "Name only hosts within the Tenant's network limit (environments.config limits.network).",
    });
}

/**
 * Sets workspace `workspace`'s (locked, live) own computer settings, `null` clearing them. A
 * workspace with a pod gets the recipe they make with the version it runs, from its computer's
 * next start; its running computer is not stopped. One with no pod takes them with its first.
 */
export async function setWorkspaceComputer(t: Tx, workspace: Environment, computer: WorkspaceComputer | null): Promise<void> {
  await checkComputer(t, computer);
  const now = new Date().toISOString();
  const patch: Parameters<Tx["updateEnvironment"]>[1] = { computer };
  if (workspace.kind === "pod" && workspace.sandboxAgent) {
    // What the version asks for, for each setting the computer no longer holds.
    const row = await t.agentManifest(workspace.sandboxAgent.name, workspace.sandboxAgent.version);
    const base = row ? await resolvedRuntime(t, row).catch(() => workspace.recipe) : workspace.recipe;
    const target = withComputer(base, computer ?? undefined) as Record<string, unknown>;
    const next = { ...workspace.recipe } as Record<string, unknown>;
    for (const field of COMPUTER_FIELDS) {
      if (target[field] === undefined) delete next[field];
      else next[field] = target[field];
    }
    if (canonical(next) !== canonical(workspace.recipe)) {
      patch.recipe = next as EnvironmentRecipe;
      patch.version = workspace.version + 1;
    }
  }
  await t.updateEnvironment(workspace.id, patch, now);
}

/** The sandbox settings `runtime` asks for that `workspace` does not run (its `recipe`, what its next start applies). */
export function sandboxDifferences(workspace: Pick<Environment, "kind" | "recipe">, runtime: SessionRuntime): string[] {
  if (workspace.kind !== runtime.kind) return ["kind"];
  return SANDBOX_FIELDS.filter((field) => canonical(workspace.recipe[field] ?? null) !== canonical(runtime.recipe[field] ?? null));
}

const pinOf = (agent: SandboxAgent | undefined): AgentVersionPin | null =>
  agent ? { name: agent.name, version: agent.version } : null;

/**
 * Points workspace `workspace` (locked, live) at session `session`'s runtime, or refuses: see the
 * module comment. Returns the workspace as it is now.
 */
export async function pointWorkspace(
  ctx: TenantContext,
  t: Tx,
  workspace: Environment,
  session: Pick<Session, "id">,
  runtime: SessionRuntime,
): Promise<Environment> {
  // A version with no sandbox never repoints a pod.
  if (runtime.kind === "none" && workspace.kind !== "none") return workspace;
  // The workspace's own computer settings win over the version's.
  if (runtime.kind === "pod" && workspace.computer)
    runtime = { ...runtime, recipe: withComputer(runtime.recipe, workspace.computer) };
  const others = await runningOthers(t, workspace.id, session.id);
  // With no sandbox on either side, nothing restarts: the recipe follows the session as a whole.
  const differs = runtime.kind === "none" ? [] : sandboxDifferences(workspace, runtime);
  const storage = workspace.kind === "pod" && canonical(workspace.recipe.storage ?? null) !== canonical(runtime.recipe.storage ?? null);
  if (differs.length === 0 && !storage) {
    // The same sandbox: what needs no restart follows this session while no other turn runs.
    const fields = runtime.kind === "none" ? [...SANDBOX_FIELDS, ...SOFT_FIELDS] : SOFT_FIELDS;
    const soft = fields.some((field) => canonical(workspace.recipe[field] ?? null) !== canonical(runtime.recipe[field] ?? null));
    const moved = canonical(workspace.sandboxAgent ?? null) !== canonical(runtime.agent);
    if ((!soft && !moved) || others.length > 0) return workspace;
    const now = new Date().toISOString();
    await t.updateEnvironment(
      workspace.id,
      {
        sandboxAgent: runtime.agent,
        ...(soft
          ? {
              recipe: runtime.recipe,
              version: workspace.version + 1,
              // Nothing it applies at a start changes: what runs is the recipe now.
              ...(workspace.appliedVersion === workspace.version
                ? { applied: runtime.recipe, appliedVersion: workspace.version + 1 }
                : {}),
            }
          : {}),
      },
      now,
    );
    return (await t.environment(workspace.id, { lock: true }))!;
  }
  if (others.length > 0 || storage)
    fail(
      409,
      storage
        ? `Workspace ${workspace.id} has a volume of ${workspace.recipe.storage ?? "the Tenant's default size"}, and ${runtime.agent.name}@${runtime.agent.version} asks for ${runtime.recipe.storage ?? "the Tenant's default size"}: a volume keeps its size.`
        : `Workspace ${workspace.id}'s sandbox runs ${describe(workspace.sandboxAgent)} for session${others.length === 1 ? "" : "s"} ${others.map((other) => other.sessionId).join(", ")}, and ${runtime.agent.name}@${runtime.agent.version} needs other sandbox settings (${differs.join(", ")}).`,
      {
        code: "workspace_sandbox_mismatch",
        details: {
          workspace: workspace.id,
          agent: { name: runtime.agent.name, version: runtime.agent.version },
          sandboxAgent: pinOf(workspace.sandboxAgent),
          running: others,
          differs: storage ? ["storage"] : differs,
        },
        fix: storage
          ? "Open the session in a new workspace: leave workspace out, or create one for it."
          : "Wait for those turns to end, or cancel them (POST /v1/sessions/{id}/commands {\"type\":\"cancel\"}), then send again; or open this session in another workspace.",
      },
    );
  await repoint(ctx, t, workspace, runtime);
  return (await t.environment(workspace.id, { lock: true }))!;
}

function describe(agent: SandboxAgent | undefined): string {
  return agent ? `${agent.name}@${agent.version}` : "another version";
}

/** The other sessions in workspace `id` with a turn, a flow's sessions under `sessionId` aside. */
async function runningOthers(
  t: Tx,
  id: string,
  sessionId: string,
): Promise<{ sessionId: string; agent: AgentVersionPin | null }[]> {
  return (await t.sessionsInWorkspace<Session>(id))
    .filter((other) => other.id !== sessionId && other.flowRootId !== sessionId && other.activeTurnId !== null)
    .map((other) => ({
      sessionId: other.id,
      agent: other.definition ? { name: other.definition.name, version: other.definition.version } : null,
    }));
}

/**
 * Points `workspace` (locked) at `runtime`'s recipe, keeping its volume: a pod runs it from its
 * next start (a running one is stopped now), and a workspace with no sandbox yet gets a pod.
 */
async function repoint(ctx: TenantContext, t: Tx, workspace: Environment, runtime: SessionRuntime): Promise<void> {
  const now = new Date().toISOString();
  const id = workspace.id;
  const version = workspace.version + 1;
  const from = workspace.sandboxAgent;
  if (workspace.kind !== "pod" || !workspace.pod) {
    await requirePods(ctx.pods, `${runtime.agent.name}@${runtime.agent.version} runs in a pod, and its workspace`);
    await t.updateEnvironment(
      id,
      { kind: "pod", recipe: runtime.recipe, applied: runtime.recipe, version, appliedVersion: version, sandboxAgent: runtime.agent },
      now,
    );
    await t.updateEnvironmentPod(
      id,
      {
        k8sName: podName(ctx.config.tenantId, id, 0),
        volumeGen: 0,
        desired: "running",
        observed: "creating",
        hostEpoch: 0,
        rev: 1,
        startedAt: now,
        lastActiveAt: now,
      },
      now,
    );
    await reconcileAfter(t, id);
    const idleAt = Date.parse(now) + podLifecycleConfig(await readSandboxConfig(t), runtime.recipe).idleMs;
    await t.signalSandbox(id, { kind: "arm", timer: "idle", at: idleAt });
  } else {
    // What runs stays until the next start applies the new recipe (`wantRunning`).
    await t.updateEnvironment(id, { recipe: runtime.recipe, version, sandboxAgent: runtime.agent }, now);
    const pod = workspace.pod;
    if (pod.desired === "running" && pod.observed !== "lost" && pod.observed !== "failed") {
      const epoch = pod.hostEpoch + 1;
      await t.updateEnvironmentPod(id, { desired: "suspended", rev: pod.rev + 1, hostEpoch: epoch }, now);
      await reconcileAfter(t, id);
      await revokeHost(t, id, epoch);
    }
  }
  await t.workspaceEvent(id, "workspace.repointed", {
    from: pinOf(from),
    to: pinOf(runtime.agent)!,
    kept: true,
  });
}
