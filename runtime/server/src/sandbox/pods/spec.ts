/**
 * The `PUT /v1/pods/{name}` body of a pod Environment: its applied recipe, the Tenant's lifecycle
 * settings (read at every apply) and the incarnation's fences. The pod shape itself is
 * rendered only by the sandboxes service.
 */
import { parseSandboxDuration, parseSandboxSize, type SandboxManifest } from "@nylorun/core/define";
import { DEFAULT_HARNESS, type EnvironmentRecipe } from "@nylorun/core/contracts";
import type { TenantSandboxConfig } from "../tenant-config.js";
import { idleMsOf, memoryMiBOf, resolveNetwork } from "../policy.js";
import { podTuningEnv } from "../../tuning.js";
import type { SandboxPodState } from "../../store/types.js";
import type { PodSpec } from "./client.js";
import { opIdOf, type PodLifecycleConfig } from "./lifecycle.js";

/** The pod's grace period to stop when the Tenant sets none. */
export const DEFAULT_STOP_GRACE_SECONDS = 10;
/** The volume's size when the sandbox asks for none. */
export const DEFAULT_STORAGE_GIB = 5;
/** Where the engine in the pod keeps its records, plugin data and home (on the volume). */
export const POD_HARNESS_ROOT = "/harness";

/** What a pod's spec holds beyond a session's sandbox spec: its volume's size. */
export type PodSandboxSpec = SandboxManifest & { readonly storage?: string };

/**
 * The lifecycle settings with their defaults: the Tenant's, and the Environment's
 * `lifecycle.idle` within the Tenant's `limits.idle` when `recipe` is given.
 */
export function podLifecycleConfig(
  config: TenantSandboxConfig,
  recipe?: Pick<EnvironmentRecipe, "lifecycle">,
): PodLifecycleConfig & {
  readonly stopGraceSeconds: number;
} {
  const stopGrace = config.lifecycle?.stopGrace;
  const tenantIdle = idleMsOf({ ...(config.limits?.idle === undefined ? {} : { idle: config.limits.idle }) });
  const own = recipe?.lifecycle.idle === undefined ? undefined : parseSandboxDuration(recipe.lifecycle.idle);
  const graceMs = stopGrace === undefined ? undefined : parseSandboxDuration(stopGrace);
  return {
    idleMs: own === undefined ? tenantIdle : Math.min(own, tenantIdle),
    // Kubernetes counts the grace in whole seconds, at least one.
    stopGraceSeconds: graceMs === undefined ? DEFAULT_STOP_GRACE_SECONDS : Math.max(1, Math.round(graceMs / 1000)),
  };
}

/** The volume's size in GiB. */
export function storageGiBOf(spec: PodSandboxSpec): number {
  const bytes = spec.storage === undefined ? undefined : parseSandboxSize(spec.storage);
  return bytes === undefined ? DEFAULT_STORAGE_GIB : Math.max(1, Math.ceil(bytes / 1024 ** 3));
}

export interface PodSpecInput {
  /** The Tenant the pod's Agent is of: its engine names it when it joins (`NYLORUN_TENANT_ID`). */
  readonly tenantId?: string;
  readonly environmentId: string;
  readonly spec: PodSandboxSpec;
  readonly pod: SandboxPodState;
  readonly config: TenantSandboxConfig;
  readonly mode: "Running" | "Suspended";
  /** The Runtime image the engine is copied from. */
  readonly harnessImage: string;
  /**
   * The harness the pod runs: ours, copied in from `harnessImage`, or a custom one, which
   * is the workload image itself and runs as its entrypoint.
   */
  readonly harness?: string;
  /** The join token, when this apply rotates it. */
  readonly joinToken?: string;
  /** The keyed hosts (`keys.ts`), for Agent Substrate's egress. */
  readonly keys?: PodSpec["keys"];
  /** Only the keyed hosts changed: the sandbox runs on, its egress policy updated in place. */
  readonly keysOnly?: boolean;
  /**
   * The pod is a computer: our engine runs there in computer mode whatever harness the
   * Agent runs, since every harness runs outside it.
   */
  readonly computer?: boolean;
}

export function podSpecOf(input: PodSpecInput): PodSpec {
  const { spec, pod, config } = input;
  const lifecycle = podLifecycleConfig(config);
  // A reference by digest runs as it is (an image map entry); a tag is pinned by digest once a
  // pod ran it, so a stop, relaunch or reset never pulls another image under the same tag.
  const image = spec.image?.includes("@sha256:") ? spec.image : (pod.imageDigest ?? spec.image);
  const ours = input.computer === true || (input.harness ?? DEFAULT_HARNESS) === DEFAULT_HARNESS;
  return {
    opId: opIdOf(pod),
    mode: input.mode,
    ...(image ? { image } : {}),
    // A custom harness is its image: the pod runs the image's entrypoint, nothing copied in.
    ...(!ours ? { entrypoint: "image" as const } : { harnessImage: input.harnessImage }),
    cpus: spec.resources?.cpus ?? 1,
    memoryMiB: memoryMiBOf(spec),
    storageGiB: storageGiBOf(spec),
    stopGraceSeconds: lifecycle.stopGraceSeconds,
    shutdownPolicy: "Retain",
    env: {
      NYLORUN_SANDBOX_ID: input.environmentId,
      // Agent ids are a Tenant's own: the Host's join finds the sandbox in this Tenant.
      ...(input.tenantId ? { NYLORUN_TENANT_ID: input.tenantId } : {}),
      NYLORUN_HARNESS_ROOT: POD_HARNESS_ROOT,
      // The `harness` and `engine` tuning the operator set: the pod's engine runs with them.
      ...podTuningEnv(),
    },
    ...(input.joinToken ? { joinToken: input.joinToken } : {}),
    network: networkOf(spec),
    ...(input.keys ? { keys: input.keys } : {}),
    ...(input.keysOnly ? { keysOnly: true } : {}),
  };
}

/** The spec's network as the sandboxes service reads it. */
function networkOf(spec: PodSandboxSpec): NonNullable<PodSpec["network"]> {
  const network = resolveNetwork(spec);
  return { preset: network.preset, hosts: [...network.hosts], suffixes: [...network.suffixes] };
}
