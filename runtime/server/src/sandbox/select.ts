import type {
  SandboxBackend,
  SandboxBackendName,
  SandboxIsolation,
  SandboxProbe,
} from "../shared/sandbox/types.js";

/**
 * The backend a SandboxManager runs its sandboxes on: the first of its backends that is
 * available. Every Runtime sandbox is a pod: its engine runs `local`, and a computer's harness
 * reaches it through `computer`, so a manager holds the one backend where it runs.
 */
export interface SandboxSelection {
  readonly backend?: SandboxBackend;
  /** Why this backend was chosen, or why none could be. */
  readonly reason: string;
  readonly probes: readonly SandboxProbe[];
}

/** Serializable view of a selection, the shape of `GET /v1/tenant/sandbox`'s report. */
export interface SandboxSelectionReport {
  /** Always `auto`: there is nothing to choose. */
  readonly preference: "auto";
  readonly backend: SandboxBackendName | null;
  readonly isolation: SandboxIsolation | null;
  readonly reason: string;
  readonly probes: readonly SandboxProbe[];
}

/** Probes the backends in order and picks the first available one. */
export async function selectSandboxBackend(backends: readonly SandboxBackend[]): Promise<SandboxSelection> {
  const probes: SandboxProbe[] = [];
  for (const backend of backends) probes.push(await backend.probe());
  const index = backends.findIndex((_, i) => probes[i]!.available);
  if (index < 0)
    return {
      reason:
        probes.length === 0
          ? "this process runs no sandbox: every sandbox is a pod"
          : `no sandbox backend is available (${probes.map((probe) => `${probe.name}: ${probe.reason}`).join("; ")})`,
      probes,
    };
  const skipped = probes.slice(0, index).map((probe) => `${probe.name} unavailable: ${probe.reason}`);
  return {
    backend: backends[index]!,
    reason: skipped.length ? skipped.join("; ") : probes[index]!.reason ?? backends[index]!.name,
    probes,
  };
}

export function reportSelection(selection: SandboxSelection): SandboxSelectionReport {
  return {
    preference: "auto",
    backend: selection.backend?.name ?? null,
    isolation: selection.backend?.isolation ?? null,
    reason: selection.reason,
    probes: selection.probes,
  };
}
