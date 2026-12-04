/**
 * Placement: where a session's harness runs, checked when the session opens and
 * never downgraded afterwards. The Tenant maps harness ids (`nylorun`, or `*` for the rest) to
 * the hosts they may run on (`environments.config` `placement`): `harness-container` (the
 * Runtime's harness: in process, or the harness container) and `sandbox` (the engine in a pod).
 * Default: both. `"*": { hosts: [] }` refuses every harness the map does not name.
 *
 * A session on a pod Environment runs on `sandbox` (on `harness-container` when pod Agents are
 * computers); every other session (a `none` Environment, or none) on `harness-container`. A host the Tenant does not allow is
 * `409 placement_refused`. A pod Environment needs sandbox pods: without a cluster (`nylorun
 * sandbox enable`), or with the sandboxes service not ready, it is `409 workspace_unavailable`.
 */
import {
  DEFAULT_HARNESS,
  type EnvironmentKind,
  type PlacementHost as SandboxPlacementHost,
} from "@nylorun/core/contracts";
import type { TenantSandboxConfig } from "./tenant-config.js";
import type { TenantPods } from "../tenant/context.js";
import { fail, failRetryLater } from "../tenant/http.js";
import { hostTuning } from "../tuning.js";
import { DEFAULT_SANDBOX_IMAGE } from "./policy.js";
import type { SandboxSelectionReport } from "./select.js";

/** Our harness's id: what a session runs unless its Environment names another. */
export const HARNESS_ID = DEFAULT_HARNESS;

export const DEFAULT_PLACEMENT: readonly SandboxPlacementHost[] = ["harness-container", "sandbox"];

/** The hosts harness `harnessId` may run on. */
export function placementOf(
  config: TenantSandboxConfig,
  harnessId: string = HARNESS_ID,
): readonly SandboxPlacementHost[] {
  const placement = config.placement;
  return placement?.[harnessId]?.hosts ?? placement?.["*"]?.hosts ?? DEFAULT_PLACEMENT;
}

/** How to enable sandbox pods, for the messages that need them. */
export const ENABLE_PODS =
  "every sandbox runs as a pod on Kubernetes: create a cluster (`kind create cluster --name nylorun`, or Kubernetes in Docker Desktop or OrbStack) and run `nylorun local sandbox enable` to give this Tenant one";

/** Refuses a session whose harness, on the host its Environment needs, the Tenant does not allow. */
export function checkPlacement(
  config: TenantSandboxConfig,
  kind: EnvironmentKind | undefined,
  harness: string = HARNESS_ID,
  /** Pod Agents are computers: their harness runs in the harness container. */
  computers = false,
): void {
  const host: SandboxPlacementHost = kind === "pod" && !computers ? "sandbox" : "harness-container";
  const allowed = placementOf(config, harness);
  if (allowed.includes(host)) return;
  const where = allowed.length === 0 ? "it may run nowhere" : `placement allows ${allowed.join(", ")}`;
  fail(
    409,
    allowed.length === 0
      ? `This Tenant does not run the ${harness} harness (${where}).`
      : kind === "pod"
        ? `This Tenant does not let the ${harness} harness run in a sandbox pod (${where}).`
        : `This Tenant runs the ${harness} harness only in sandbox pods (${where}): open the session on a pod Environment.`,
    { code: "placement_refused", details: { harness, host, allowed: [...allowed] } },
  );
}

/**
 * The Tenant's sandbox backend, as `GET /v1/tenant/sandbox` and the Tenant status report it:
 * `local` (pods, the sandbox the engine runs in) while the sandboxes service is ready, else
 * none, with why. Every sandbox is a pod, so there is nothing to probe or choose.
 */
export async function podSandboxReport(pods: TenantPods | undefined): Promise<SandboxSelectionReport & { readonly defaultImage: string }> {
  const none = (reason: string) => ({
    preference: "auto" as const,
    backend: null,
    isolation: null,
    reason,
    probes: [],
    defaultImage: DEFAULT_SANDBOX_IMAGE,
  });
  if (!pods) return none(`this Tenant has no sandbox pods: ${ENABLE_PODS}`);
  if (!(await podsReady(pods).catch(() => false)))
    return none("the sandboxes service is not ready: check `nylorun local sandbox status`");
  return {
    preference: "auto",
    backend: "local",
    isolation: "container",
    reason: "every sandbox is a pod on the Tenant's cluster",
    probes: [],
    defaultImage: DEFAULT_SANDBOX_IMAGE,
  };
}

const ready = new WeakMap<TenantPods, { at: number; ready: boolean }>();

/** Whether the sandboxes service is up, the answer reused for `pods.readyCacheMs` (Host tuning). */
export async function podsReady(pods: TenantPods): Promise<boolean> {
  const cached = ready.get(pods);
  if (cached && Date.now() - cached.at < hostTuning().pods.readyCacheMs) return cached.ready;
  const answer = await pods.client.ready();
  ready.set(pods, { at: Date.now(), ready: answer });
  return answer;
}

/** Refuses a pod Environment without sandbox pods, or with the sandboxes service down. */
export async function requirePods(pods: TenantPods | undefined, what: string): Promise<TenantPods> {
  if (!pods)
    return fail(409, `${what} needs sandbox pods, and this Runtime has no cluster: ${ENABLE_PODS}.`, {
      code: "workspace_unavailable",
    });
  if (!(await podsReady(pods)))
    failRetryLater(
      `${what} needs sandbox pods, and the sandboxes service is not ready. Check \`nylorun local sandbox status\`.`,
      "workspace_unavailable",
    );
  return pods;
}
