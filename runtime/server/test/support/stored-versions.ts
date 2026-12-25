/** What an older Runtime left in a Tenant's store, which this one refuses to save. */
import type { AgentManifestV8 } from "@nylorun/core/contracts";
import type { SessionStore } from "../../src/store/types.js";
import { agentManifestHash } from "../../src/tenant/agent-manifests.js";

/** The Tenant's own Session Store, whose commits deliver their wakes to its execution. */
export function storeOf(runtime: { handle: unknown }): SessionStore {
  return (runtime.handle as unknown as { ctx: { store: SessionStore } }).ctx.store;
}

/** Saves `manifest` (an agent manifest v8) as the next version of its name straight into the store. */
export async function storeVersion(runtime: { handle: unknown }, manifest: AgentManifestV8): Promise<number> {
  return storeOf(runtime).tx(async (t) => {
    await t.lockAgentManifest(manifest.name);
    const version = ((await t.agentManifest(manifest.name))?.version ?? 0) + 1;
    await t.insertAgentManifest({
      name: manifest.name,
      version,
      body: manifest,
      hash: agentManifestHash(manifest),
      savedBy: { actor: "application" },
      createdAt: new Date().toISOString(),
    });
    return version;
  });
}
