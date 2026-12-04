/**
 * An agent version's runtime as a session pins it when it opens (`resolvedRuntime`), and how long
 * a workspace's pod idles. A session keeps the version it pinned: no turn moves it to another.
 */
import type { EnvironmentRecipe } from "@nylorun/core/contracts";
import { runtimeOf } from "@nylorun/core/define";
import type { AgentManifestRow, Environment, Tx } from "../store/types.js";
import { resolveRecipe } from "../sandbox/resolve.js";
import { effectiveSandboxConfig, readSandboxConfig } from "../sandbox/tenant-config.js";
import { manifestRecipeRequest } from "./agent-manifests.js";
import { podLifecycleConfig } from "../sandbox/pods/spec.js";
import type { TenantSandboxConfig } from "../sandbox/tenant-config.js";
import { fail } from "./http.js";
import { limitIssues, manifestShapeIssues, readTenantLimits } from "./limits.js";
import { readRuntimeLimits } from "./runtime-limits.js";

/**
 * Version `target`'s runtime resolved against the Tenant's limits now, as a create resolves it:
 * `400` when it no longer fits them. (What an Agent runs already stays, whatever its limits.)
 */
export async function resolvedRuntime(t: Tx, target: AgentManifestRow): Promise<EnvironmentRecipe> {
  const runtime = runtimeOf(target.body);
  const resolved = resolveRecipe(runtime.kind, manifestRecipeRequest(target.body), effectiveSandboxConfig(await readSandboxConfig(t)));
  const errors = [
    ...(resolved.kind === "error" ? resolved.errors : []),
    ...limitIssues(runtime.limits, await readTenantLimits(t)),
    ...manifestShapeIssues(runtime, await readRuntimeLimits(t)),
  ];
  if (resolved.kind === "error" || errors.length > 0)
    return fail(400, `${target.name}@${target.version} does not fit this Tenant's limits now: ${errors.join(" ")}`);
  return resolved.recipe;
}

/** How long workspace `agent`'s pod may idle before it stops. */
export function idleMsOf(config: TenantSandboxConfig, agent: Environment): number {
  return podLifecycleConfig(config, agent.recipe).idleMs;
}
