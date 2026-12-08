import { describe, expect, it } from "vitest";
import { sandboxVaults, type TenantVault, type TenantVaults } from "../../src/gates/tenant-vaults.js";

/** A Tenant whose store holds the Environments `ids`, counting its reads. */
function tenant(tenantId: string, ids: string[]) {
  const counted = { reads: 0 };
  const vault = {
    tenantId,
    store: {
      tx: async (fn: (t: { environment(id: string): Promise<unknown> }) => Promise<unknown>) =>
        fn({
          environment: async (id: string) => {
            counted.reads += 1;
            return ids.includes(id) ? { id } : undefined;
          },
        }),
    },
  } as unknown as TenantVault;
  return { vault, counted };
}

function installation(...tenants: TenantVault[]): TenantVaults & { opened: string[] } {
  const opened: string[] = [];
  return {
    opened,
    all: async () => tenants,
    open: async (tenantId?: string) => {
      opened.push(tenantId ?? "own");
      const found = tenantId === undefined ? tenants[0] : tenants.find((t) => t.tenantId === tenantId);
      if (!found) throw new Error(`no Tenant ${tenantId}`);
      return found;
    },
  };
}

describe("sandboxVaults", () => {
  it("finds a hosted Tenant's sandbox, and remembers it", async () => {
    const own = tenant("tn_own", ["ws_own"]);
    const hosted = tenant("tn_hosted", ["ws_hosted"]);
    const vaultOf = sandboxVaults(installation(own.vault, hosted.vault));
    expect((await vaultOf("ws_hosted")).tenantId).toBe("tn_hosted");
    expect((await vaultOf("ws_own")).tenantId).toBe("tn_own");
    const reads = own.counted.reads + hosted.counted.reads;
    expect((await vaultOf("ws_hosted")).tenantId).toBe("tn_hosted");
    expect((await vaultOf("ws_own")).tenantId).toBe("tn_own");
    expect(own.counted.reads + hosted.counted.reads).toBe(reads);
  });

  it("answers a sandbox no Tenant holds with the Host's own, and asks again next time", async () => {
    const own = tenant("tn_own", []);
    const hosted = tenant("tn_hosted", []);
    const vaultOf = sandboxVaults(installation(own.vault, hosted.vault));
    expect((await vaultOf("ws_gone")).tenantId).toBe("tn_own");
    expect(hosted.counted.reads).toBe(1);
    await vaultOf("ws_gone");
    expect(hosted.counted.reads).toBe(2);
  });

  it("remembers at most `max` sandboxes, forgetting the oldest", async () => {
    const own = tenant("tn_own", []);
    const hosted = tenant("tn_hosted", ["ws_1", "ws_2", "ws_3"]);
    const vaultOf = sandboxVaults(installation(own.vault, hosted.vault), 2);
    await vaultOf("ws_1");
    await vaultOf("ws_2");
    await vaultOf("ws_3");
    const reads = hosted.counted.reads;
    await vaultOf("ws_3");
    expect(hosted.counted.reads).toBe(reads);
    await vaultOf("ws_1");
    expect(hosted.counted.reads).toBe(reads + 1);
  });
});
